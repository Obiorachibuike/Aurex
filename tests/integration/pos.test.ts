import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db";
import { inventoryMovements, orders, payments } from "@/db/schema";
import { checkoutPos, searchPosProducts } from "@/services/pos";
import { verifyPayment } from "@/services/payments";
import { makeProduct, makeUser, stockOf, uniq } from "../helpers/fixtures";

afterAll(async () => closeDb());

describe("unified point of sale", () => {
  it("records a cash POS order, payment, staff-attributed stock movements and idempotent replays", async () => {
    const { product, variant } = await makeProduct({ stock: 4, retail: 125_000 });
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

    expect(result).toMatchObject({ status: "PAID", total: 250_000, replayed: false, cashierName: cashier.name });
    expect(result.items).toEqual([{ productName: product.name, sku: variant.sku, quantity: 2, unitPrice: 125_000, lineTotal: 250_000 }]);
    const [order] = await db.select().from(orders).where(eq(orders.id, result.id));
    expect(order).toMatchObject({ source: "POS", cashierId: cashier.id, inventoryState: "COMMITTED", paidAt: expect.any(Date) });
    const [payment] = await db.select().from(payments).where(eq(payments.orderId, result.id));
    expect(payment).toMatchObject({ provider: null, paymentMethod: "CASH", status: "SUCCESS", amount: 250_000, verifiedAt: expect.any(Date) });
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
});
