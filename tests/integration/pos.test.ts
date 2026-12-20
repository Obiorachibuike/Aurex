import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db";
import { inventoryMovements, orderItems, orders, payments, productVariants, refunds } from "@/db/schema";
import { getTopProducts } from "@/services/analytics";
import { decideRefund, recordStaffRefund, requestRefund } from "@/services/orders";
import { checkoutPos, getPosDailySummary, searchPosCustomers, searchPosProducts } from "@/services/pos";
import { verifyPayment } from "@/services/payments";
import { makeProduct, makeUser, stockOf, uniq } from "../helpers/fixtures";

afterAll(async () => closeDb());

describe("unified point of sale", () => {
  it("records a cash POS order, payment, staff-attributed stock movements and idempotent replays", async () => {
    const { product, variant } = await makeProduct({ stock: 4, retail: 125_000, cost: 40_000 });
    const cashier = await makeUser({ role: "cashier" });
    const idempotencyKey = crypto.randomUUID();
    const input = {
      idempotencyKey,
      customerName: "Walk-in buyer",
      phone: "08031234567",
      email: "",
      lines: [{ variantId: variant.id, quantity: 2, price: 1 }], // client prices are ignored by the server schema
    };
    const result = await checkoutPos(input, cashier.id, cashier.name);

    expect(result).toMatchObject({ status: "COMPLETED", total: 250_000, replayed: false, cashierName: cashier.name });
    expect(result.items).toEqual([{ productName: product.name, sku: variant.sku, quantity: 2, unitPrice: 125_000, lineTotal: 250_000 }]);
    const [order] = await db.select().from(orders).where(eq(orders.id, result.id));
    expect(order).toMatchObject({ source: "POS", cashierId: cashier.id, inventoryState: "COMMITTED", paidAt: expect.any(Date) });
    const [payment] = await db.select().from(payments).where(eq(payments.orderId, result.id));
    expect(payment).toMatchObject({ provider: null, paymentMethod: "CASH", status: "SUCCESS", amount: 250_000, verifiedAt: expect.any(Date) });
    const [item] = await db.select({ cost: orderItems.baseUnitCost }).from(orderItems).where(eq(orderItems.orderId, result.id));
    expect(item).toEqual({ cost: 40_000 });
    // Profit history is fixed at the sale cost, even if the replacement cost changes later.
    await db.update(productVariants).set({ costPrice: 90_000 }).where(eq(productVariants.id, variant.id));
    const now = new Date();
    const { products } = await getTopProducts({ from: new Date(now.getTime() - 3_600_000), to: new Date(now.getTime() + 3_600_000) }, { limit: 100, sortBy: "profit" });
    expect(products.find((row) => row.variantId === variant.id)).toMatchObject({ units: 2, revenue: 250_000, cost: 80_000, profit: 170_000 });
    expect(await verifyPayment(payment!.reference, "test")).toMatchObject({ outcome: "UNKNOWN_REFERENCE", orderId: result.id });
    expect(await stockOf(variant.id)).toEqual({ onHand: 2, reserved: 0, available: 2 });

    const otherCashier = await makeUser({ role: "cashier" });
    const replays = await Promise.all([checkoutPos(input, cashier.id, cashier.name), checkoutPos(input, otherCashier.id, otherCashier.name)]);
    expect(replays).toHaveLength(2);
    expect(replays.every((replay) => replay.id === result.id && replay.number === result.number && replay.replayed && replay.cashierName === cashier.name)).toBe(true);
    expect(await stockOf(variant.id)).toEqual({ onHand: 2, reserved: 0, available: 2 });
    const movements = await db.select().from(inventoryMovements).where(and(eq(inventoryMovements.orderId, result.id), eq(inventoryMovements.type, "SALE")));
    expect(movements).toHaveLength(1);
    expect(movements[0]).toMatchObject({ quantity: -2, actorId: cashier.id });
  });

  it("uses shared catalogue barcode lookup and refuses unavailable stock without creating an order", async () => {
    const { product, variant } = await makeProduct({ stock: 0, retail: 25_000 });
    const actualBarcode = `AUR${uniq("barcode").replace(/[^a-z0-9]/gi, "").slice(-12).toUpperCase()}`;
    const { productVariants } = await import("@/db/schema");
    await db.update(productVariants).set({ barcode: actualBarcode }).where(eq(productVariants.id, variant.id));
    const other = await makeProduct({ stock: 1 });
    await expect(db.update(productVariants).set({ barcode: actualBarcode.toLowerCase() }).where(eq(productVariants.id, other.variant.id))).rejects.toThrow();
    const byBarcode = await searchPosProducts(actualBarcode);
    expect(byBarcode[0]).toMatchObject({ productId: product.id, barcode: actualBarcode, available: 0 });

    const cashier = await makeUser({ role: "cashier" });
    const before = await db.select({ id: orders.id }).from(orders);
    await expect(checkoutPos({ idempotencyKey: crypto.randomUUID(), lines: [{ variantId: variant.id, quantity: 1 }] }, cashier.id, cashier.name)).rejects.toMatchObject({ code: "INSUFFICIENT_STOCK" });
    const after = await db.select({ id: orders.id }).from(orders);
    expect(after).toHaveLength(before.length);
    expect(await stockOf(variant.id)).toEqual({ onHand: 0, reserved: 0, available: 0 });
  });

  it("supports wholesale customer pricing, split tender reconciliation, discount authorization, and POS counter refunds with restock", async () => {
    const { variant } = await makeProduct({ stock: 10, retail: 500_000, wholesale: 400_000, minQty: 3 });
    const cashier = await makeUser({ role: "cashier" });
    const manager = await makeUser({ role: "super_admin" });
    const wholesaleBuyer = await makeUser({ wholesale: true });

    const foundCustomers = await searchPosCustomers(wholesaleBuyer.email.slice(0, 10));
    expect(foundCustomers.some((c) => c.id === wholesaleBuyer.id && c.wholesaleApproved)).toBe(true);

    // Cashier without orders.manage/marketing.manage cannot apply manual discount
    await expect(
      checkoutPos(
        {
          idempotencyKey: crypto.randomUUID(),
          discountAmount: 10_000,
          lines: [{ variantId: variant.id, quantity: 1 }],
        },
        cashier.id,
        cashier.name,
        { canDiscount: false },
      ),
    ).rejects.toMatchObject({ code: "POS_DISCOUNT_FORBIDDEN" });

    // Wholesale buyer buying 3 units gets 400,000 * 3 = 1,200,000, minus 100,000 manager discount = 1,100,000 split across CASH + CARD_TERMINAL
    const sale = await checkoutPos(
      {
        idempotencyKey: crypto.randomUUID(),
        customerId: wholesaleBuyer.id,
        paymentMethod: "SPLIT",
        splitPayments: [
          { method: "CASH", amount: 500_000 },
          { method: "CARD_TERMINAL", amount: 600_000 },
        ],
        discountAmount: 100_000,
        lines: [{ variantId: variant.id, quantity: 3 }],
      },
      manager.id,
      manager.name,
      { canDiscount: true },
    );

    expect(sale).toMatchObject({
      status: "COMPLETED",
      pricingTier: "WHOLESALE",
      paymentMethod: "SPLIT",
      subtotal: 1_200_000,
      discountTotal: 100_000,
      total: 1_100_000,
    });
    const payLegs = await db.select().from(payments).where(eq(payments.orderId, sale.id));
    expect(payLegs).toHaveLength(2);
    expect(payLegs.map((p) => p.paymentMethod).sort()).toEqual(["CARD_TERMINAL", "CASH"]);
    expect(await stockOf(variant.id)).toEqual({ onHand: 7, reserved: 0, available: 7 });

    const summary = await getPosDailySummary();
    expect(summary.salesCount).toBeGreaterThanOrEqual(1);
    expect(summary.byTender.CASH).toBeGreaterThanOrEqual(500_000);
    expect(summary.byTender.CARD_TERMINAL).toBeGreaterThanOrEqual(600_000);

    // Full POS counter refund with restock returns stock from 7 -> 10 and derives REFUNDED standing
    const refundRes = await recordStaffRefund(sale.id, manager, {
      reason: "Customer exchanged for another model at counter",
      restock: true,
    });
    const [refundRow] = await db.select().from(refunds).where(eq(refunds.id, refundRes.refundId));
    expect(refundRow!.status).toBe("PROCESSED");
    expect(refundRow!.providerReference).toMatch(/^MANUAL-/);
    expect(await stockOf(variant.id)).toEqual({ onHand: 10, reserved: 0, available: 10 });

    const [refundedOrder] = await db.select().from(orders).where(eq(orders.id, sale.id));
    expect(refundedOrder!.paymentState).toBe("REFUNDED");

    // Also verify customer-requested refund approved via decideRefund on a CARD_TERMINAL POS sale
    const terminalSale = await checkoutPos(
      {
        idempotencyKey: crypto.randomUUID(),
        customerId: wholesaleBuyer.id,
        paymentMethod: "CARD_TERMINAL",
        lines: [{ variantId: variant.id, quantity: 1 }],
      },
      cashier.id,
      cashier.name,
    );
    await requestRefund(
      terminalSale.id,
      { user: wholesaleBuyer },
      "Screen flex cable damaged on inspection",
    );
    const [pendingRefund] = await db.select().from(refunds).where(eq(refunds.orderId, terminalSale.id));
    await decideRefund(pendingRefund!.id, manager, { approve: true, restock: true, note: "Verified at counter" });
    expect(await stockOf(variant.id)).toEqual({ onHand: 10, reserved: 0, available: 10 });
  });
});
