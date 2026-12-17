import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db";
import { productVariants, purchaseOrderItems, purchaseOrders, supplierInvoices, supplierPayments } from "@/db/schema";
import {
  approvePurchaseOrder,
  cancelPurchaseOrder,
  createPurchaseOrder,
  linkSupplierProduct,
  listPurchaseOrders,
  receiveGoods,
  recordSupplierInvoice,
  recordSupplierPayment,
  submitPurchaseOrder,
} from "@/services/procurement";
import { getPayablesSummary } from "@/services/accounting";
import { makeBranch, makeProduct, makeSupplier, makeWarehouse, stockOf, uniq, warehouseStockOf } from "../helpers/fixtures";

afterAll(async () => closeDb());

describe("procurement lifecycle", () => {
  it("rejects duplicate product lines within one PO while allowing the variant on separate POs", async () => {
    const supplier = await makeSupplier();
    const { product, variant } = await makeProduct({ stock: 0 });
    const [otherVariant] = await db.insert(productVariants).values({ productId: product.id, sku: uniq("SKU").toUpperCase(), name: "Alternate pack", retailPrice: 1_000_000 }).returning();
    const line = { variantId: variant.id, quantity: 2, unitCost: 10 };
    const alternateLine = { variantId: otherVariant!.id, quantity: 3, unitCost: 12 };
    await expect(createPurchaseOrder({ supplierId: supplier.id, lines: [line, alternateLine] }, null)).rejects.toMatchObject({ code: "PO_DUPLICATE_PRODUCT_LINE" });
    const first = await createPurchaseOrder({ supplierId: supplier.id, lines: [line] }, null);
    const second = await createPurchaseOrder({ supplierId: supplier.id, lines: [line] }, null);
    expect(first.id).not.toBe(second.id);
    expect(await db.select().from(purchaseOrderItems).where(eq(purchaseOrderItems.purchaseOrderId, first.id))).toHaveLength(1);
    expect(await db.select().from(purchaseOrderItems).where(eq(purchaseOrderItems.purchaseOrderId, second.id))).toHaveLength(1);
  });
  it("never touches stock or payables until goods are received, then updates cost and sellable stock", async () => {
    const supplier = await makeSupplier();
    const { branch } = await makeBranch();
    const warehouse = await makeWarehouse(branch.id);
    const { variant } = await makeProduct({ stock: 0, retail: 50_000 });
    await linkSupplierProduct({ supplierId: supplier.id, variantId: variant.id, unitCost: 20, leadTimeDays: 5, isPreferred: true }, null);

    const draft = await createPurchaseOrder(
      { supplierId: supplier.id, warehouseId: warehouse.id, lines: [{ variantId: variant.id, quantity: 10, unitCost: 20 }], discount: 0, shippingCost: 0 },
      null,
    );
    expect(draft.status).toBe("DRAFT");
    // A purchase order is a promise, not stock.
    expect(await stockOf(variant.id)).toMatchObject({ onHand: 0 });
    expect(await warehouseStockOf(warehouse.id, variant.id)).toMatchObject({ onHand: 0 });
    // The payables summary is company-wide, so scope the check to this supplier.
    expect((await getPayablesSummary()).accounts.find((a) => a.supplierId === supplier.id)).toBeUndefined();

    const submitted = await submitPurchaseOrder(draft.id, null);
    expect(submitted.status).toBe("SUBMITTED");
    await expect(receiveGoods({ purchaseOrderId: draft.id, warehouseId: warehouse.id, lines: [{ purchaseOrderItemId: "00000000-0000-0000-0000-000000000000", received: 1 }] }, null)).rejects.toThrow();

    const approved = await approvePurchaseOrder(draft.id, null, true);
    expect(approved.status).toBe("APPROVED");

    const [poItems] = await db.select().from(purchaseOrderItems).where(eq(purchaseOrderItems.purchaseOrderId, draft.id));
    const grn = await receiveGoods(
      { purchaseOrderId: draft.id, warehouseId: warehouse.id, lines: [{ purchaseOrderItemId: poItems!.id, received: 10, damaged: 0 }] },
      null,
    );
    expect(grn).toMatchObject({ receivedUnits: 10, damagedUnits: 0 });
    expect(await warehouseStockOf(warehouse.id, variant.id)).toMatchObject({ onHand: 10, available: 10 });
    expect(await stockOf(variant.id)).toMatchObject({ onHand: 10 });

    // Weighted-average cost is set from the received unit cost.
    const [v] = await db.select({ costPrice: productVariants.costPrice }).from(productVariants).where(eq(productVariants.id, variant.id));
    expect(v!.costPrice).toBe(2_000);

    const [after] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, draft.id));
    expect(after!.status).toBe("RECEIVED");

    // Receiving still has not created a payable — an invoice does that.
    // The payables summary is company-wide, so scope the check to this supplier.
    expect((await getPayablesSummary()).accounts.find((a) => a.supplierId === supplier.id)).toBeUndefined();
    const flat = await listPurchaseOrders("RECEIVED", 10);
    expect(flat.some((p) => p.id === draft.id)).toBe(true);
  });

  it("records damaged and missing units separately and keeps the remainder outstanding", async () => {
    const supplier = await makeSupplier();
    const { branch } = await makeBranch();
    const warehouse = await makeWarehouse(branch.id);
    const { variant } = await makeProduct({ stock: 0, retail: 10_000 });
    const po = await createPurchaseOrder({ supplierId: supplier.id, warehouseId: warehouse.id, lines: [{ variantId: variant.id, quantity: 12, unitCost: 4 }], submit: true }, null);
    await approvePurchaseOrder(po.id, null, true);
    const [item] = await db.select().from(purchaseOrderItems).where(eq(purchaseOrderItems.purchaseOrderId, po.id));

    const first = await receiveGoods(
      { purchaseOrderId: po.id, warehouseId: warehouse.id, lines: [{ purchaseOrderItemId: item!.id, received: 6, damaged: 2, missing: 1 }] },
      null,
    );
    expect(first).toMatchObject({ receivedUnits: 6, damagedUnits: 2 });
    // Damaged units are on hand at the warehouse but never sellable.
    expect(await warehouseStockOf(warehouse.id, variant.id)).toMatchObject({ onHand: 8, damaged: 2, available: 6 });
    expect(await stockOf(variant.id)).toMatchObject({ onHand: 6 });
    const [partial] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, po.id));
    expect(partial!.status).toBe("PARTIALLY_RECEIVED");

    // Over-receipt past what is still outstanding is refused.
    await expect(
      receiveGoods({ purchaseOrderId: po.id, warehouseId: warehouse.id, lines: [{ purchaseOrderItemId: item!.id, received: 10 }] }, null),
    ).rejects.toMatchObject({ code: "GRN_OVER_RECEIPT" });

    const second = await receiveGoods({ purchaseOrderId: po.id, warehouseId: warehouse.id, lines: [{ purchaseOrderItemId: item!.id, received: 3 }] }, null);
    expect(second.receivedUnits).toBe(3);
    const [closed] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, po.id));
    expect(closed!.status).toBe("RECEIVED");
  });

  it("refuses to receive against a draft or rejected order and records a rejection reason", async () => {
    const supplier = await makeSupplier();
    const { branch } = await makeBranch();
    const warehouse = await makeWarehouse(branch.id);
    const { variant } = await makeProduct({ stock: 0 });
    const po = await createPurchaseOrder({ supplierId: supplier.id, warehouseId: warehouse.id, lines: [{ variantId: variant.id, quantity: 5, unitCost: 1 }] }, null);
    const [item] = await db.select().from(purchaseOrderItems).where(eq(purchaseOrderItems.purchaseOrderId, po.id));
    await expect(receiveGoods({ purchaseOrderId: po.id, warehouseId: warehouse.id, lines: [{ purchaseOrderItemId: item!.id, received: 5 }] }, null)).rejects.toMatchObject({ code: "PO_NOT_RECEIVABLE" });

    await submitPurchaseOrder(po.id, null);
    const rejected = await approvePurchaseOrder(po.id, null, false, "Prices moved; re-quote needed");
    expect(rejected.status).toBe("REJECTED");
    expect(rejected.rejectedReason).toBe("Prices moved; re-quote needed");
    await expect(receiveGoods({ purchaseOrderId: po.id, warehouseId: warehouse.id, lines: [{ purchaseOrderItemId: item!.id, received: 5 }] }, null)).rejects.toMatchObject({ code: "PO_NOT_RECEIVABLE" });

    const cancelled = await createPurchaseOrder({ supplierId: supplier.id, warehouseId: warehouse.id, lines: [{ variantId: variant.id, quantity: 5, unitCost: 1 }] }, null);
    await cancelPurchaseOrder(cancelled.id, null, "No longer needed");
    const [row] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, cancelled.id));
    expect(row!.status).toBe("CANCELLED");
  });

  it("refuses to raise an order against an inactive supplier", async () => {
    const created = await makeSupplier();
    const { setSupplierActive } = await import("@/services/procurement");
    const supplier = await setSupplierActive(created.id, false, null);
    expect(supplier.isActive).toBe(false);
    const { variant } = await makeProduct({ stock: 0 });
    await expect(createPurchaseOrder({ supplierId: supplier.id, lines: [{ variantId: variant.id, quantity: 1, unitCost: 1 }] }, null)).rejects.toMatchObject({ code: "SUPPLIER_INACTIVE" });
  });

  it("raises payables from an invoice and reduces them with a payment, rejecting overpayment", async () => {
    const supplier = await makeSupplier();
    const invoice = await recordSupplierInvoice({ supplierId: supplier.id, number: `INV-${uniq()}`, subtotal: 1_000, taxPercent: 0 }, null);
    expect(invoice.total).toBe(100_000);
    const summary = await getPayablesSummary();
    expect(summary.outstanding).toBeGreaterThanOrEqual(100_000);
    expect(summary.accounts.find((a) => a.supplierId === supplier.id)?.outstanding).toBe(100_000);

    const partial = await recordSupplierPayment({ supplierId: supplier.id, invoiceId: invoice.id, amount: 400, method: "BANK_TRANSFER", reference: `PAY-${uniq()}` }, null);
    expect(partial.amount).toBe(40_000);
    const [inv] = await db.select().from(supplierInvoices).where(eq(supplierInvoices.id, invoice.id));
    expect(inv!.paidTotal).toBe(40_000);
    expect(inv!.status).toBe("PARTIAL");

    await expect(recordSupplierPayment({ supplierId: supplier.id, invoiceId: invoice.id, amount: 10_000, method: "BANK_TRANSFER", reference: `PAY-${uniq()}` }, null)).rejects.toMatchObject({
      code: "SUPPLIER_PAYMENT_OVERPAY",
    });

    const rest = await recordSupplierPayment({ supplierId: supplier.id, invoiceId: invoice.id, amount: 600, method: "BANK_TRANSFER", reference: `PAY-${uniq()}` }, null);
    expect(rest.amount).toBe(60_000);
    const [paid] = await db.select().from(supplierInvoices).where(eq(supplierInvoices.id, invoice.id));
    expect(paid!.status).toBe("PAID");
    expect((await getPayablesSummary()).accounts.find((a) => a.supplierId === supplier.id)).toBeUndefined();

    // A duplicate payment reference is refused.
    const first = await db.select().from(supplierPayments).limit(1);
    const second = await recordSupplierInvoice({ supplierId: supplier.id, number: `INV-${uniq()}`, subtotal: 50 }, null);
    await expect(recordSupplierPayment({ supplierId: supplier.id, invoiceId: second.id, amount: 1, method: "CASH", reference: first[0]!.reference }, null)).rejects.toMatchObject({
      code: "SUPPLIER_PAYMENT_REFERENCE_DUPLICATE",
    });
    // A fully settled invoice cannot be paid again.
    await expect(recordSupplierPayment({ supplierId: supplier.id, invoiceId: invoice.id, amount: 1, method: "CASH", reference: `PAY-${uniq()}` }, null)).rejects.toMatchObject({
      code: "SUPPLIER_INVOICE_SETTLED",
    });
    // A payment must name the invoice it settles.
    await expect(recordSupplierPayment({ supplierId: supplier.id, amount: 1, method: "CASH", reference: `PAY-${uniq()}` }, null)).rejects.toThrow();
  });

  it("computes purchase order totals with discount and tax in minor units", async () => {
    const supplier = await makeSupplier();
    const { variant } = await makeProduct({ stock: 0 });
    const po = await createPurchaseOrder(
      { supplierId: supplier.id, lines: [{ variantId: variant.id, quantity: 4, unitCost: 1_000 }], discount: 500, shippingCost: 200 },
      null,
    );
    // 4 × ₦1,000 = ₦4,000 subtotal, minus ₦500 discount, plus ₦200 freight = ₦3,700 taxable.
    expect(po.subtotal).toBe(400_000);
    expect(po.discountTotal).toBe(50_000);
    expect(po.shippingCost).toBe(20_000);
    expect(po.total).toBeGreaterThan(po.subtotal - po.discountTotal);
    await expect(createPurchaseOrder({ supplierId: supplier.id, lines: [{ variantId: variant.id, quantity: 1, unitCost: 100 }], discount: 500 }, null)).rejects.toMatchObject({
      code: "PO_DISCOUNT_TOO_LARGE",
    });
  });
});
