import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/db";
import {
  branches,
  goodsReceivedItems,
  goodsReceivedNotes,
  inventory,
  productVariants,
  purchaseOrderItems,
  purchaseOrders,
  supplierInvoices,
  supplierPayments,
  supplierPriceHistory,
  supplierProducts,
  suppliers,
  warehouses,
} from "@/db/schema";
import { decryptField, encryptField, maskAccountNumber, randomToken } from "@/lib/crypto";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";
import { audit } from "./audit";
import { effectiveTaxConfig, postSupplierInvoiceJournal, postSupplierPaymentJournal } from "./accounting";
import { applyNetworkMovementTx, movementIdempotencyKey } from "./inventory-ledger";
import { addWarehouseStock, applyWeightedAverageCost } from "./stock-ops";
import { recordReceiptTraceabilityTx } from "./warehouse-ops";
import { createWarehouseDetailed, listWarehousesDetailed } from "./locations";

/**
 * Supplier and procurement management.
 *
 * The financial and physical sides are kept strictly separate:
 *  - A purchase order NEVER changes stock. Only a posted goods received note does.
 *  - A purchase order NEVER counts as paid. Only supplier payments reduce the outstanding balance.
 *  - Partial deliveries are supported: the PO moves to PARTIALLY_RECEIVED until every line is closed.
 */

/* ─────────────────────────── Suppliers ─────────────────────────── */

export const supplierSchema = z.object({
  name: z.string().trim().min(2).max(120),
  businessName: z.string().trim().max(120).optional(),
  contactName: z.string().trim().max(120).optional(),
  email: z.string().trim().email().max(200).optional().or(z.literal("")),
  phone: z.string().trim().max(40).optional(),
  address: z.string().trim().max(300).optional(),
  city: z.string().trim().max(80).optional(),
  state: z.string().trim().max(80).optional(),
  taxId: z.string().trim().max(40).optional(),
  bankName: z.string().trim().max(80).optional(),
  bankAccountName: z.string().trim().max(120).optional(),
  /** Plaintext on the way in; stored encrypted and only ever returned masked. */
  bankAccountNumber: z.string().trim().max(40).optional(),
  leadTimeDays: z.number().int().min(0).max(365).optional(),
  paymentTermsDays: z.number().int().min(0).max(365).optional(),
  paymentTerms: z.string().trim().max(200).optional(),
  creditLimit: z.number().min(0).max(2_000_000_000).optional(),
  notes: z.string().trim().max(2000).optional(),
});

export type SupplierSummary = {
  id: string;
  name: string;
  businessName: string | null;
  contactName: string | null;
  email: string | null;
  phone: string | null;
  taxId: string | null;
  bankName: string | null;
  bankAccountName: string | null;
  bankAccountMasked: string | null;
  paymentTerms: string | null;
  paymentTermsDays: number | null;
  leadTimeDays: number | null;
  isActive: boolean;
  productsSupplied: number;
  purchaseOrders: number;
  totalPurchased: number;
  invoiced: number;
  paid: number;
  outstandingBalance: number;
};

export async function listSuppliersDetailed(): Promise<SupplierSummary[]> {
  const rows = await db
    .select({
      id: suppliers.id,
      name: suppliers.name,
      businessName: suppliers.businessName,
      contactName: suppliers.contactName,
      email: suppliers.email,
      phone: suppliers.phone,
      taxId: suppliers.taxId,
      bankName: suppliers.bankName,
      bankAccountName: suppliers.bankAccountName,
      bankAccountNumber: suppliers.bankAccountNumber,
      paymentTerms: suppliers.paymentTerms,
      paymentTermsDays: suppliers.paymentTermsDays,
      leadTimeDays: suppliers.leadTimeDays,
      isActive: suppliers.isActive,
      productsSupplied: sql<number>`(select count(*)::int from ${supplierProducts} sp where sp.supplier_id = ${suppliers.id})`,
      purchaseOrders: sql<number>`(select count(*)::int from ${purchaseOrders} po where po.supplier_id = ${suppliers.id})`,
      totalPurchased: sql<number>`coalesce((select sum(po.total) from ${purchaseOrders} po where po.supplier_id = ${suppliers.id} and po.status not in ('DRAFT', 'CANCELLED', 'REJECTED')), 0)::bigint`,
      invoiced: sql<number>`coalesce((select sum(si.total) from ${supplierInvoices} si where si.supplier_id = ${suppliers.id} and si.status <> 'VOID'), 0)::bigint`,
      paid: sql<number>`coalesce((select sum(sp2.amount) from ${supplierPayments} sp2 where sp2.supplier_id = ${suppliers.id}), 0)::bigint`,
    })
    .from(suppliers)
    .orderBy(asc(suppliers.name));

  return rows.map((r) => ({
    ...r,
    bankAccountMasked: maskAccountNumber(decryptField(r.bankAccountNumber, env.authSecret)),
    outstandingBalance: Math.max(0, Number(r.invoiced) - Number(r.paid)),
    totalPurchased: Number(r.totalPurchased),
    invoiced: Number(r.invoiced),
    paid: Number(r.paid),
    bankAccountNumber: undefined as never,
  })) as unknown as SupplierSummary[];
}

export async function getSupplier(id: string) {
  const [row] = await db.select().from(suppliers).where(eq(suppliers.id, id)).limit(1);
  if (!row) throw new AppError("That supplier no longer exists.", "SUPPLIER_NOT_FOUND", 404);
  const productsSupplied = await db
    .select({ id: supplierProducts.id, variantId: supplierProducts.variantId, supplierSku: supplierProducts.supplierSku, unitCost: supplierProducts.unitCost, leadTimeDays: supplierProducts.leadTimeDays, isPreferred: supplierProducts.isPreferred, sku: productVariants.sku, productName: sql<string>`p.name` })
    .from(supplierProducts)
    .innerJoin(productVariants, eq(productVariants.id, supplierProducts.variantId))
    .innerJoin(sql`products p`, sql`p.id = ${productVariants.productId}`)
    .where(eq(supplierProducts.supplierId, id))
    .orderBy(asc(productVariants.sku));
  const orders = await db
    .select({ id: purchaseOrders.id, number: purchaseOrders.number, status: purchaseOrders.status, total: purchaseOrders.total, createdAt: purchaseOrders.createdAt, expectedAt: purchaseOrders.expectedAt })
    .from(purchaseOrders)
    .where(eq(purchaseOrders.supplierId, id))
    .orderBy(desc(purchaseOrders.createdAt))
    .limit(25);
  const invoices = await db.select().from(supplierInvoices).where(eq(supplierInvoices.supplierId, id)).orderBy(desc(supplierInvoices.invoiceDate)).limit(25);
  const paymentsRows = await db.select().from(supplierPayments).where(eq(supplierPayments.supplierId, id)).orderBy(desc(supplierPayments.paidAt)).limit(25);
  return {
    supplier: { ...row, bankAccountNumber: undefined, bankAccountMasked: maskAccountNumber(decryptField(row.bankAccountNumber, env.authSecret)) },
    productsSupplied,
    orders,
    invoices,
    payments: paymentsRows,
    outstandingBalance: Math.max(0, invoices.filter((i) => i.status !== "VOID").reduce((s, i) => s + i.total, 0) - paymentsRows.reduce((s, p) => s + p.amount, 0)),
  };
}

export async function createSupplier(raw: unknown, actorId: string | null) {
  const v = supplierSchema.parse(raw);
  const [row] = await db
    .insert(suppliers)
    .values({
      name: v.name,
      businessName: v.businessName || null,
      contactName: v.contactName || null,
      email: v.email || null,
      phone: v.phone || null,
      address: v.address || null,
      city: v.city || null,
      state: v.state || null,
      taxId: v.taxId || null,
      bankName: v.bankName || null,
      bankAccountName: v.bankAccountName || null,
      bankAccountNumber: v.bankAccountNumber ? encryptField(v.bankAccountNumber, env.authSecret) : null,
      leadTimeDays: v.leadTimeDays ?? null,
      paymentTermsDays: v.paymentTermsDays ?? null,
      paymentTerms: v.paymentTerms || null,
      creditLimit: v.creditLimit ?? null,
      notes: v.notes || null,
    })
    .returning();
  // Bank details are deliberately excluded from audit metadata — the audit scrubber would keep them,
  // but they should never leave the encrypted column at all.
  await audit({ actorId, action: "supplier.create", entityType: "supplier", entityId: row!.id, metadata: { name: v.name, hasBankDetails: !!v.bankAccountNumber } });
  return row!;
}

export async function updateSupplier(id: string, raw: unknown, actorId: string | null) {
  const v = supplierSchema.partial().parse(raw);
  const [existing] = await db.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, id)).limit(1);
  if (!existing) throw new AppError("That supplier no longer exists.", "SUPPLIER_NOT_FOUND", 404);
  const patch: Partial<typeof suppliers.$inferInsert> = {};
  const simple: (keyof typeof v)[] = ["name", "businessName", "contactName", "email", "phone", "address", "city", "state", "taxId", "bankName", "bankAccountName", "paymentTerms", "notes"];
  for (const key of simple) {
    const value = v[key];
    if (value === undefined) continue;
    (patch as Record<string, unknown>)[key] = typeof value === "string" ? value || null : value;
  }
  if (v.leadTimeDays !== undefined) patch.leadTimeDays = v.leadTimeDays;
  if (v.paymentTermsDays !== undefined) patch.paymentTermsDays = v.paymentTermsDays;
  if (v.creditLimit !== undefined) patch.creditLimit = v.creditLimit;
  if (v.bankAccountNumber) patch.bankAccountNumber = encryptField(v.bankAccountNumber, env.authSecret);

  const [row] = await db.update(suppliers).set(patch).where(eq(suppliers.id, id)).returning();
  await audit({ actorId, action: "supplier.update", entityType: "supplier", entityId: id, metadata: { fields: Object.keys(patch) } });
  return row!;
}

export async function setSupplierActive(id: string, isActive: boolean, actorId: string | null) {
  const [row] = await db.update(suppliers).set({ isActive }).where(eq(suppliers.id, id)).returning();
  if (!row) throw new AppError("That supplier no longer exists.", "SUPPLIER_NOT_FOUND", 404);
  await audit({ actorId, action: isActive ? "supplier.activate" : "supplier.deactivate", entityType: "supplier", entityId: id, metadata: {} });
  return row;
}

export const supplierProductSchema = z.object({
  supplierId: z.string().uuid(),
  variantId: z.string().uuid(),
  supplierSku: z.string().trim().max(80).optional(),
  /** Major units per item. */
  unitCost: z.number().min(0).max(20_000_000),
  leadTimeDays: z.number().int().min(0).max(365).optional(),
  isPreferred: z.boolean().default(false),
});

export async function linkSupplierProduct(raw: unknown, actorId: string | null) {
  const v = supplierProductSchema.parse(raw);
  const unitCost = Math.round(v.unitCost * 100);
  const [row] = await db
    .insert(supplierProducts)
    .values({ supplierId: v.supplierId, variantId: v.variantId, supplierSku: v.supplierSku || null, unitCost, leadTimeDays: v.leadTimeDays ?? null, isPreferred: v.isPreferred })
    .onConflictDoUpdate({ target: [supplierProducts.supplierId, supplierProducts.variantId], set: { supplierSku: v.supplierSku || null, unitCost, leadTimeDays: v.leadTimeDays ?? null, isPreferred: v.isPreferred } })
    .returning();
  if (unitCost > 0) await db.insert(supplierPriceHistory).values({ supplierId: v.supplierId, variantId: v.variantId, unitCost, currency: "NGN", source: "SUPPLIER_PRODUCT", sourceId: row!.id, actorId });
  await audit({ actorId, action: "supplier_product.link", entityType: "supplier_products", entityId: row!.id, metadata: { supplierId: v.supplierId, variantId: v.variantId, unitCost } });
  return row!;
}

/* ─────────────────────────── Purchase orders ─────────────────────────── */

function docNumber(prefix: string) {
  const d = new Date();
  const stamp = `${String(d.getUTCFullYear()).slice(-2)}${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  return `${prefix}-${stamp}-${randomToken(4).replace(/[^A-Za-z0-9]/g, "").slice(0, 6).toUpperCase()}`;
}

export const purchaseOrderSchema = z.object({
  supplierId: z.string().uuid(),
  warehouseId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  currency: z.string().trim().length(3).default("NGN"),
  /** Major units. */
  discount: z.number().min(0).max(20_000_000).default(0),
  shippingCost: z.number().min(0).max(20_000_000).default(0),
  expectedAt: z.string().optional(),
  notes: z.string().trim().max(1000).optional(),
  lines: z.array(z.object({ variantId: z.string().uuid(), quantity: z.number().int().min(1).max(1_000_000), unitCost: z.number().min(0).max(20_000_000) })).min(1).max(200),
  submit: z.boolean().default(false),
});

export async function createPurchaseOrderTx(conn: DbOrTx, raw: unknown, actorId: string | null) {
  const v = purchaseOrderSchema.parse(raw);
  const [supplier] = await conn.select({ id: suppliers.id, isActive: suppliers.isActive }).from(suppliers).where(eq(suppliers.id, v.supplierId)).limit(1);
  if (!supplier) throw new AppError("That supplier no longer exists.", "SUPPLIER_NOT_FOUND", 404);
  if (!supplier.isActive) throw new AppError("That supplier is inactive. Reactivate the supplier before raising a purchase order.", "SUPPLIER_INACTIVE", 409);

  const discount = Math.round(v.discount * 100);
  const shippingCost = Math.round(v.shippingCost * 100);
  const variantRows = await conn.select({ id: productVariants.id, productId: productVariants.productId }).from(productVariants).where(inArray(productVariants.id, v.lines.map((line) => line.variantId)));
  if (variantRows.length !== new Set(v.lines.map((line) => line.variantId)).size) throw new AppError("One or more selected products no longer exist. Refresh the purchase order and try again.", "PO_PRODUCT_NOT_FOUND", 404);
  const productByVariant = new Map(variantRows.map((row) => [row.id, row.productId]));
  const seenProducts = new Set<string>();
  for (const line of v.lines) {
    const productId = productByVariant.get(line.variantId)!;
    if (seenProducts.has(productId)) throw new AppError("This product is already in the purchase order. Combine its quantity into the existing line before saving.", "PO_DUPLICATE_PRODUCT_LINE", 409, { action: "Keep one line per product and adjust its quantity and unit cost." });
    seenProducts.add(productId);
  }
  const lines = v.lines.map((l) => ({ ...l, unitCost: Math.round(l.unitCost * 100) }));
  const subtotal = lines.reduce((s, l) => s + l.quantity * l.unitCost, 0);
  if (discount > subtotal) throw new AppError("The discount cannot exceed the purchase order subtotal.", "PO_DISCOUNT_TOO_LARGE", 400);
  const tax = await effectiveTaxConfig();
  const taxable = subtotal - discount + shippingCost;
  const taxTotal = tax.ratePercent > 0 ? (tax.pricesIncludeTax ? Math.round((taxable * tax.ratePercent * 100) / (10000 + tax.ratePercent * 100)) : Math.round((taxable * tax.ratePercent * 100) / 10000)) : 0;
  const total = taxable + (tax.pricesIncludeTax ? 0 : taxTotal);

  const [po] = await conn
    .insert(purchaseOrders)
    .values({
      number: docNumber("PO"),
      supplierId: v.supplierId,
      warehouseId: v.warehouseId || null,
      branchId: v.branchId || null,
      status: v.submit ? "SUBMITTED" : "DRAFT",
      currency: v.currency.toUpperCase(),
      subtotal,
      discountTotal: discount,
      shippingCost,
      taxTotal,
      total,
      expectedAt: v.expectedAt ? new Date(`${v.expectedAt}T00:00:00+01:00`) : null,
      notes: v.notes || null,
      createdBy: actorId,
    })
    .returning();
  await conn.insert(purchaseOrderItems).values(lines.map((l) => ({ purchaseOrderId: po!.id, variantId: l.variantId, quantityOrdered: l.quantity, unitCost: l.unitCost, lineTotal: l.quantity * l.unitCost })));
  for (const line of lines) {
    if (line.unitCost > 0) {
      await conn.insert(supplierPriceHistory).values({ supplierId: v.supplierId, variantId: line.variantId, unitCost: line.unitCost, currency: v.currency.toUpperCase(), source: "PURCHASE_ORDER", sourceId: po!.id, actorId });
    }
  }
  await audit({ actorId, action: v.submit ? "purchase_order.submit" : "purchase_order.draft", entityType: "purchase_order", entityId: po!.id, metadata: { number: po!.number, supplierId: v.supplierId, total, lines: lines.length } }, conn);
  return po!;
}

export async function createPurchaseOrder(raw: unknown, actorId: string | null) {
  return db.transaction((tx) => createPurchaseOrderTx(tx, raw, actorId));
}

export async function listPurchaseOrdersDetailed(status?: string, limit = 100) {
  return db
    .select({
      id: purchaseOrders.id,
      number: purchaseOrders.number,
      status: purchaseOrders.status,
      supplierName: suppliers.name,
      warehouseName: warehouses.name,
      branchName: branches.name,
      subtotal: purchaseOrders.subtotal,
      discountTotal: purchaseOrders.discountTotal,
      taxTotal: purchaseOrders.taxTotal,
      total: purchaseOrders.total,
      currency: purchaseOrders.currency,
      expectedAt: purchaseOrders.expectedAt,
      createdAt: purchaseOrders.createdAt,
      approvedByName: sql<string | null>`au.name`,
      createdByName: sql<string | null>`cu.name`,
      orderedUnits: sql<number>`coalesce((select sum(poi.quantity_ordered)::int from ${purchaseOrderItems} poi where poi.purchase_order_id = ${purchaseOrders.id}), 0)`,
      receivedUnits: sql<number>`coalesce((select sum(poi.quantity_received)::int from ${purchaseOrderItems} poi where poi.purchase_order_id = ${purchaseOrders.id}), 0)`,
    })
    .from(purchaseOrders)
    .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
    .leftJoin(warehouses, eq(warehouses.id, purchaseOrders.warehouseId))
    .leftJoin(branches, eq(branches.id, purchaseOrders.branchId))
    .leftJoin(sql`users au`, sql`au.id = ${purchaseOrders.approvedBy}`)
    .leftJoin(sql`users cu`, sql`cu.id = ${purchaseOrders.createdBy}`)
    .where(status && status !== "ALL" ? eq(purchaseOrders.status, status as never) : undefined)
    .orderBy(desc(purchaseOrders.createdAt))
    .limit(Math.min(Math.max(limit, 1), 500));
}

export async function getPurchaseOrder(id: string) {
  const [po] = await db
    .select({
      po: purchaseOrders,
      supplierName: suppliers.name,
      supplierId: suppliers.id,
      warehouseId: warehouses.id,
      warehouseName: warehouses.name,
      branchName: branches.name,
    })
    .from(purchaseOrders)
    .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
    .leftJoin(warehouses, eq(warehouses.id, purchaseOrders.warehouseId))
    .leftJoin(branches, eq(branches.id, purchaseOrders.branchId))
    .where(eq(purchaseOrders.id, id))
    .limit(1);
  if (!po) throw new AppError("That purchase order no longer exists.", "PURCHASE_ORDER_NOT_FOUND", 404);
  const items = await db
    .select({
      id: purchaseOrderItems.id,
      variantId: purchaseOrderItems.variantId,
      sku: productVariants.sku,
      productName: sql<string>`p.name`,
      variantName: productVariants.name,
      quantityOrdered: purchaseOrderItems.quantityOrdered,
      quantityReceived: purchaseOrderItems.quantityReceived,
      quantityDamaged: purchaseOrderItems.quantityDamaged,
      unitCost: purchaseOrderItems.unitCost,
      lineTotal: purchaseOrderItems.lineTotal,
    })
    .from(purchaseOrderItems)
    .innerJoin(productVariants, eq(productVariants.id, purchaseOrderItems.variantId))
    .innerJoin(sql`products p`, sql`p.id = ${productVariants.productId}`)
    .where(eq(purchaseOrderItems.purchaseOrderId, id))
    .orderBy(asc(productVariants.sku));
  const grns = await db.select().from(goodsReceivedNotes).where(eq(goodsReceivedNotes.purchaseOrderId, id)).orderBy(desc(goodsReceivedNotes.receivedAt));
  const invoices = await db.select().from(supplierInvoices).where(eq(supplierInvoices.purchaseOrderId, id)).orderBy(desc(supplierInvoices.invoiceDate));
  return { ...po, items, grns, invoices };
}

export async function submitPurchaseOrder(id: string, actorId: string | null) {
  const [po] = await db.update(purchaseOrders).set({ status: "SUBMITTED" }).where(and(eq(purchaseOrders.id, id), eq(purchaseOrders.status, "DRAFT"))).returning();
  if (!po) throw new AppError("Only a draft purchase order can be submitted for approval.", "PO_NOT_DRAFT", 409);
  await audit({ actorId, action: "purchase_order.submit", entityType: "purchase_order", entityId: id, metadata: { number: po.number } });
  return po;
}

export async function approvePurchaseOrder(id: string, actorId: string | null, approve: boolean, reason?: string) {
  const [po] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, id)).for("update").limit(1);
  if (!po) throw new AppError("That purchase order no longer exists.", "PURCHASE_ORDER_NOT_FOUND", 404);
  if (po.status !== "SUBMITTED") throw new AppError(`This purchase order is ${po.status.toLowerCase().replace(/_/g, " ")} and cannot be approved.`, "PO_NOT_APPROVABLE", 409);
  const [row] = await db
    .update(purchaseOrders)
    .set(approve ? { status: "APPROVED", approvedBy: actorId, approvedAt: new Date() } : { status: "REJECTED", approvedBy: actorId, approvedAt: new Date(), rejectedReason: reason || "No reason given" })
    .where(eq(purchaseOrders.id, id))
    .returning();
  await audit({ actorId, action: approve ? "purchase_order.approve" : "purchase_order.reject", entityType: "purchase_order", entityId: id, metadata: { number: po.number, reason } });
  return row!;
}

export async function cancelPurchaseOrder(id: string, actorId: string | null, reason?: string) {
  const [po] = await db.select().from(purchaseOrders).where(eq(purchaseOrders.id, id)).for("update").limit(1);
  if (!po) throw new AppError("That purchase order no longer exists.", "PURCHASE_ORDER_NOT_FOUND", 404);
  const closed: string[] = ["RECEIVED", "PARTIALLY_RECEIVED", "CANCELLED"];
  if (closed.includes(po.status)) throw new AppError(`A ${po.status.toLowerCase().replace(/_/g, " ")} purchase order cannot be cancelled.`, "PO_NOT_CANCELLABLE", 409);
  const [grn] = await db.select({ id: goodsReceivedNotes.id }).from(goodsReceivedNotes).where(eq(goodsReceivedNotes.purchaseOrderId, id)).limit(1);
  if (grn) throw new AppError("Goods have already been received against this purchase order, so it cannot be cancelled.", "PO_HAS_RECEIPTS", 409);
  const [row] = await db.update(purchaseOrders).set({ status: "CANCELLED", rejectedReason: reason || null }).where(eq(purchaseOrders.id, id)).returning();
  await audit({ actorId, action: "purchase_order.cancel", entityType: "purchase_order", entityId: id, metadata: { number: po.number, reason } });
  return row!;
}

/* ─────────────────────────── Goods received notes ─────────────────────────── */

export const grnSchema = z.object({
  purchaseOrderId: z.string().uuid(),
  warehouseId: z.string().uuid().optional(),
  note: z.string().trim().max(500).optional(),
  /** Major units. When omitted the invoice defaults to the received goods value with no VAT. */
  invoiceNumber: z.string().trim().max(60).optional(),
  invoiceDueDate: z.string().optional(),
  createInvoice: z.boolean().default(false),
  invoiceTaxPercent: z.number().min(0).max(100).default(0),
  lines: z
    .array(
      z.object({
        purchaseOrderItemId: z.string().uuid(),
        received: z.number().int().min(0).max(1_000_000),
        damaged: z.number().int().min(0).max(1_000_000).default(0),
        missing: z.number().int().min(0).max(1_000_000).default(0),
        batchNumber: z.string().trim().max(60).optional(),
        serialNumbers: z.array(z.string().trim().max(80)).max(2000).optional(),
        expiresAt: z.string().datetime().optional(),
        locationId: z.string().uuid().optional(),
      }),
    )
    .min(1)
    .max(200),
});

/**
 * Records goods that physically arrived. This is the ONLY place purchase quantities enter stock:
 * ordered units never touch inventory until a GRN is posted.
 */
export async function receiveGoods(raw: unknown, actorId: string | null) {
  const v = grnSchema.parse(raw);
  const result = await db.transaction(async (tx) => {
    const [po] = await tx.select().from(purchaseOrders).where(eq(purchaseOrders.id, v.purchaseOrderId)).for("update").limit(1);
    if (!po) throw new AppError("That purchase order no longer exists.", "PURCHASE_ORDER_NOT_FOUND", 404);
    if (!["SUBMITTED", "APPROVED", "PARTIALLY_RECEIVED"].includes(po.status)) {
      throw new AppError(`Goods can only be received against a submitted, approved or partially received purchase order (this one is ${po.status.toLowerCase().replace(/_/g, " ")}).`, "PO_NOT_RECEIVABLE", 409);
    }
    const items = await tx.select().from(purchaseOrderItems).where(eq(purchaseOrderItems.purchaseOrderId, po.id));
    const byId = new Map(items.map((i) => [i.id, i]));

    const warehouseId = v.warehouseId ?? po.warehouseId;
    if (!warehouseId) throw new AppError("Choose the warehouse these goods are being received into.", "GRN_WAREHOUSE_REQUIRED", 400);
    const [warehouse] = await tx.select({ id: warehouses.id, isActive: warehouses.isActive }).from(warehouses).where(eq(warehouses.id, warehouseId)).limit(1);
    if (!warehouse) throw new AppError("That warehouse no longer exists.", "WAREHOUSE_NOT_FOUND", 404);
    if (!warehouse.isActive) throw new AppError("That warehouse is inactive.", "WAREHOUSE_INACTIVE", 409);

    const [grn] = await tx
      .insert(goodsReceivedNotes)
      .values({ number: docNumber("GRN"), purchaseOrderId: po.id, warehouseId, note: v.note || null, status: "POSTED", receivedBy: actorId })
      .returning();

    let receivedUnits = 0;
    let damagedUnits = 0;
    let receivedValue = 0;
    const stockLines: { itemId: string; variantId: string; quantity: number; damaged: number; unitCost: number; locationId?: string; batchId?: string | null }[] = [];

    for (const line of v.lines) {
      const item = byId.get(line.purchaseOrderItemId);
      if (!item) throw new AppError("One of the receipt lines does not belong to this purchase order.", "GRN_LINE_MISMATCH", 400);
      const totalQty = line.received + line.damaged + line.missing;
      if (totalQty === 0) continue;
      const remaining = item.quantityOrdered - item.quantityReceived - item.quantityDamaged;
      if (line.received + line.damaged > remaining) {
        throw new AppError(`Only ${remaining} unit(s) of this line are still outstanding.`, "GRN_OVER_RECEIPT", 400);
      }
      await tx
        .update(purchaseOrderItems)
        .set({
          quantityReceived: sql`${purchaseOrderItems.quantityReceived} + ${line.received}`,
          quantityDamaged: sql`${purchaseOrderItems.quantityDamaged} + ${line.damaged}`,
        })
        .where(eq(purchaseOrderItems.id, item.id));
      await tx.insert(goodsReceivedItems).values({
        grnId: grn!.id,
        purchaseOrderItemId: item.id,
        variantId: item.variantId,
        quantityReceived: line.received,
        quantityDamaged: line.damaged,
        quantityMissing: line.missing,
        unitCost: item.unitCost,
        batchNumber: line.batchNumber || null,
        serialNumbers: line.serialNumbers ?? [],
        expiresAt: line.expiresAt ? new Date(line.expiresAt) : null,
        locationId: line.locationId ?? null,
      });
      const traced = line.received + line.damaged > 0 ? await recordReceiptTraceabilityTx(tx, {
        variantId: item.variantId,
        warehouseId,
        locationId: line.locationId ?? null,
        batchNumber: line.batchNumber || null,
        serialNumbers: line.serialNumbers ?? [],
        expiresAt: line.expiresAt ? new Date(line.expiresAt) : null,
        unitCost: item.unitCost,
        goodQuantity: line.received,
        damagedQuantity: line.damaged,
        referenceId: grn!.id,
      }, actorId) : { batchId: null };
      if (line.received + line.damaged > 0) stockLines.push({ itemId: item.id, variantId: item.variantId, quantity: line.received + line.damaged, damaged: line.damaged, unitCost: item.unitCost, locationId: line.locationId, batchId: traced.batchId });
      receivedUnits += line.received;
      damagedUnits += line.damaged;
      receivedValue += line.received * item.unitCost;
      if (line.received > 0) await applyWeightedAverageCost(tx, item.variantId, line.received, item.unitCost);
    }

    if (stockLines.length === 0) throw new AppError("Record at least one received unit before posting the goods received note.", "GRN_EMPTY", 400);

    // Damaged units are stored as damaged stock: they are on hand but never available to sell.
    await addWarehouseStock(tx, warehouseId, stockLines, { type: "RECEIVE", note: `Received on GRN ${grn!.number}`, actorId, referenceType: "GOODS_RECEIVED", referenceId: grn!.id });

    // One immutable receipt movement per PO line covers both sellable and physically damaged
    // units. Only confirmed received (good) quantities join the sellable pool; ordered or missing
    // quantities never touch stock.
    for (const line of stockLines) {
      const good = line.quantity - line.damaged;
      await applyNetworkMovementTx(tx, {
        variantId: line.variantId,
        type: line.damaged > 0 && good === 0 ? "DAMAGE" : "RECEIVE",
        quantity: good,
        physicalQuantity: line.quantity,
        warehouseId,
        locationId: line.locationId ?? null,
        branchId: po.branchId,
        referenceType: "GOODS_RECEIVED",
        referenceId: grn!.id,
        transactionRef: `GRN:${grn!.id}`,
        idempotencyKey: movementIdempotencyKey("grn", grn!.id, line.itemId),
        unitCost: line.unitCost,
        note: `Goods received (GRN ${grn!.number})${line.damaged ? ` — ${line.damaged} damaged` : ""}`,
        actorId,
      });
    }

    // Re-evaluate PO receiving status from the item rows. Units recorded as MISSING on a goods
    // received note close their line too — otherwise a short delivery could never finish the order.
    const after = await tx
      .select({
        ordered: purchaseOrderItems.quantityOrdered,
        received: purchaseOrderItems.quantityReceived,
        damaged: purchaseOrderItems.quantityDamaged,
        missing: sql<number>`coalesce(sum(${goodsReceivedItems.quantityMissing}), 0)::int`,
      })
      .from(purchaseOrderItems)
      .leftJoin(goodsReceivedItems, eq(goodsReceivedItems.purchaseOrderItemId, purchaseOrderItems.id))
      .where(eq(purchaseOrderItems.purchaseOrderId, po.id))
      .groupBy(purchaseOrderItems.id);
    const allClosed = after.every((i) => i.received + i.damaged + i.missing >= i.ordered);
    const anyReceived = after.some((i) => i.received + i.damaged > 0);
    const nextStatus = allClosed ? "RECEIVED" : anyReceived ? "PARTIALLY_RECEIVED" : po.status;
    await tx
      .update(purchaseOrders)
      .set({ status: nextStatus as never, receivedAt: allClosed ? new Date() : po.receivedAt })
      .where(eq(purchaseOrders.id, po.id));

    let invoice: typeof supplierInvoices.$inferSelect | null = null;
    if (v.createInvoice && receivedValue > 0) {
      if (!v.invoiceNumber) throw new AppError("Enter the supplier's invoice number to record the invoice.", "GRN_INVOICE_NUMBER_REQUIRED", 400);
      const taxBps = Math.round(v.invoiceTaxPercent * 100);
      const taxTotal = Math.round((receivedValue * taxBps) / 10000);
      const [existing] = await tx.select({ id: supplierInvoices.id }).from(supplierInvoices).where(and(eq(supplierInvoices.supplierId, po.supplierId), sql`lower(${supplierInvoices.number}) = lower(${v.invoiceNumber})`)).limit(1);
      if (existing) throw new AppError(`Invoice "${v.invoiceNumber}" has already been recorded for this supplier.`, "SUPPLIER_INVOICE_DUPLICATE", 409);
      const [created] = await tx
        .insert(supplierInvoices)
        .values({
          number: v.invoiceNumber,
          supplierId: po.supplierId,
          purchaseOrderId: po.id,
          invoiceDate: new Date(),
          dueDate: v.invoiceDueDate ? new Date(`${v.invoiceDueDate}T00:00:00+01:00`) : null,
          currency: po.currency,
          subtotal: receivedValue,
          taxTotal,
          total: receivedValue + taxTotal,
          status: "OPEN",
          createdBy: actorId,
        })
        .returning();
      invoice = created!;
      await postSupplierInvoiceJournal(tx, invoice, { branchId: po.branchId, actorId });
    }

    await audit(
      {
        actorId,
        action: "grn.post",
        entityType: "goods_received_note",
        entityId: grn!.id,
        metadata: { number: grn!.number, purchaseOrder: po.number, warehouseId, receivedUnits, damagedUnits, receivedValue, invoice: invoice?.number ?? null, poStatus: nextStatus },
      },
      tx,
    );
    return { grn: grn!, receivedUnits, damagedUnits, receivedValue, invoice, purchaseOrderStatus: nextStatus };
  });
  if (result.invoice) await matchSupplierInvoice(result.invoice.id, actorId);
  return result;
}

export async function listGoodsReceivedNotes(limit = 50) {
  return db
    .select({
      id: goodsReceivedNotes.id,
      number: goodsReceivedNotes.number,
      status: goodsReceivedNotes.status,
      receivedAt: goodsReceivedNotes.receivedAt,
      note: goodsReceivedNotes.note,
      purchaseOrderNumber: purchaseOrders.number,
      supplierName: suppliers.name,
      warehouseName: warehouses.name,
      receivedByName: sql<string | null>`u.name`,
      units: sql<number>`coalesce((select sum(gri.quantity_received)::int from ${goodsReceivedItems} gri where gri.grn_id = ${goodsReceivedNotes.id}), 0)`,
      damaged: sql<number>`coalesce((select sum(gri.quantity_damaged)::int from ${goodsReceivedItems} gri where gri.grn_id = ${goodsReceivedNotes.id}), 0)`,
    })
    .from(goodsReceivedNotes)
    .innerJoin(purchaseOrders, eq(purchaseOrders.id, goodsReceivedNotes.purchaseOrderId))
    .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
    .leftJoin(warehouses, eq(warehouses.id, goodsReceivedNotes.warehouseId))
    .leftJoin(sql`users u`, sql`u.id = ${goodsReceivedNotes.receivedBy}`)
    .orderBy(desc(goodsReceivedNotes.receivedAt))
    .limit(Math.min(Math.max(limit, 1), 500));
}

/* ─────────────────────────── Supplier invoices & payments ─────────────────────────── */

export const supplierInvoiceSchema = z.object({
  supplierId: z.string().uuid(),
  purchaseOrderId: z.string().uuid().optional(),
  number: z.string().trim().min(1).max(60),
  /** Major units. */
  subtotal: z.number().min(0).max(2_000_000_000),
  taxPercent: z.number().min(0).max(100).default(0),
  invoiceDate: z.string().optional(),
  dueDate: z.string().optional(),
  notes: z.string().trim().max(500).optional(),
});

export async function recordSupplierInvoice(raw: unknown, actorId: string | null) {
  const v = supplierInvoiceSchema.parse(raw);
  const subtotal = Math.round(v.subtotal * 100);
  const taxTotal = Math.round((subtotal * Math.round(v.taxPercent * 100)) / 10000);
  const row = await db.transaction(async (tx) => {
    const [dupe] = await tx.select({ id: supplierInvoices.id }).from(supplierInvoices).where(and(eq(supplierInvoices.supplierId, v.supplierId), sql`lower(${supplierInvoices.number}) = lower(${v.number})`)).limit(1);
    if (dupe) throw new AppError(`Invoice "${v.number}" has already been recorded for this supplier.`, "SUPPLIER_INVOICE_DUPLICATE", 409);
    const [row] = await tx
      .insert(supplierInvoices)
      .values({
        number: v.number,
        supplierId: v.supplierId,
        purchaseOrderId: v.purchaseOrderId ?? null,
        invoiceDate: v.invoiceDate ? new Date(`${v.invoiceDate}T00:00:00+01:00`) : new Date(),
        dueDate: v.dueDate ? new Date(`${v.dueDate}T00:00:00+01:00`) : null,
        subtotal,
        taxTotal,
        total: subtotal + taxTotal,
        status: "OPEN",
        notes: v.notes || null,
        createdBy: actorId,
      })
      .returning();
    await postSupplierInvoiceJournal(tx, row!, { actorId });
    await audit({ actorId, action: "supplier_invoice.record", entityType: "supplier_invoices", entityId: row!.id, metadata: { number: v.number, total: row!.total } }, tx);
    return row!;
  });
  if (row.purchaseOrderId) await matchSupplierInvoice(row.id, actorId);
  return row;
}

export const supplierPaymentSchema = z.object({
  supplierId: z.string().uuid(),
  /**
   * Required on purpose: a payment only reduces a payable if it says which debt it settles.
   * Guessing the invoice (oldest first) would silently misattribute money between suppliers'
   * documents and make the payable unprovable.
   */
  invoiceId: z.string().uuid(),
  /** Major units. Partial payments are expected and normal. */
  amount: z.number().positive().max(2_000_000_000),
  method: z.enum(["BANK_TRANSFER", "CASH", "CHEQUE", "CARD", "OTHER"]).default("BANK_TRANSFER"),
  reference: z.string().trim().min(3).max(80),
  paidAt: z.string().optional(),
  note: z.string().trim().max(300).optional(),
});

export async function recordSupplierPayment(raw: unknown, actorId: string | null) {
  const v = supplierPaymentSchema.parse(raw);
  const amount = Math.round(v.amount * 100);
  return db.transaction(async (tx) => {
    const [dupe] = await tx.select({ id: supplierPayments.id }).from(supplierPayments).where(eq(supplierPayments.reference, v.reference)).limit(1);
    if (dupe) throw new AppError(`A supplier payment with reference "${v.reference}" has already been recorded.`, "SUPPLIER_PAYMENT_REFERENCE_DUPLICATE", 409);

    const [supplier] = await tx.select({ id: suppliers.id, isActive: suppliers.isActive }).from(suppliers).where(eq(suppliers.id, v.supplierId)).limit(1);
    if (!supplier) throw new AppError("That supplier no longer exists.", "SUPPLIER_NOT_FOUND", 404);

    const [invoice] = await tx
      .select()
      .from(supplierInvoices)
      .where(and(eq(supplierInvoices.id, v.invoiceId), eq(supplierInvoices.supplierId, v.supplierId)))
      .for("update")
      .limit(1);
    if (!invoice) throw new AppError("That invoice does not belong to this supplier.", "SUPPLIER_INVOICE_MISMATCH", 400);
    if (invoice.status === "VOID") throw new AppError("That invoice is void and cannot be paid.", "SUPPLIER_INVOICE_VOID", 409);
    if (invoice.status === "PAID") throw new AppError("That invoice is already fully paid.", "SUPPLIER_INVOICE_SETTLED", 409);
    if (invoice.purchaseOrderId && !["MATCHED", "APPROVED_OVERRIDE"].includes(invoice.matchStatus)) {
      throw new AppError("This invoice has not passed three-way matching. Re-run matching after goods are received or record an authorised variance override.", "SUPPLIER_INVOICE_NOT_MATCHED", 409);
    }
    if (invoice.paidTotal + amount > invoice.total) {
      throw new AppError(
        `This payment would overpay the invoice by ₦${((invoice.paidTotal + amount - invoice.total) / 100).toFixed(2)}. Only ₦${((invoice.total - invoice.paidTotal) / 100).toFixed(2)} is outstanding.`,
        "SUPPLIER_PAYMENT_OVERPAY",
        400,
      );
    }
    const invoiceId: string = invoice.id;
    const paidTotal = invoice.paidTotal + amount;
    await tx.update(supplierInvoices).set({ paidTotal, status: paidTotal >= invoice.total ? "PAID" : "PARTIAL" }).where(eq(supplierInvoices.id, invoiceId));

    const [row] = await tx
      .insert(supplierPayments)
      .values({
        supplierId: v.supplierId,
        invoiceId,
        amount,
        method: v.method,
        reference: v.reference,
        note: v.note || null,
        paidAt: v.paidAt ? new Date(`${v.paidAt}T00:00:00+01:00`) : new Date(),
        recordedBy: actorId,
      })
      .returning();
    await postSupplierPaymentJournal(tx, row!, { actorId });
    await audit({ actorId, action: "supplier_payment.record", entityType: "supplier_payments", entityId: row!.id, metadata: { amount, reference: v.reference, invoiceId } }, tx);
    return row!;
  });
}

export async function listSupplierInvoices(opts: { status?: string; supplierId?: string; limit?: number } = {}) {
  return db
    .select({
      id: supplierInvoices.id,
      number: supplierInvoices.number,
      status: supplierInvoices.status,
      invoiceDate: supplierInvoices.invoiceDate,
      dueDate: supplierInvoices.dueDate,
      subtotal: supplierInvoices.subtotal,
      taxTotal: supplierInvoices.taxTotal,
      total: supplierInvoices.total,
      paidTotal: supplierInvoices.paidTotal,
      outstanding: sql<number>`(${supplierInvoices.total} - ${supplierInvoices.paidTotal})::int`,
      matchStatus: supplierInvoices.matchStatus,
      matchVariance: supplierInvoices.matchVariance,
      matchDetail: supplierInvoices.matchDetail,
      matchedAt: supplierInvoices.matchedAt,
      supplierName: suppliers.name,
      purchaseOrderId: supplierInvoices.purchaseOrderId,
      purchaseOrderNumber: purchaseOrders.number,
      isOverdue: sql<boolean>`(${supplierInvoices.status} in ('OPEN', 'PARTIAL') and ${supplierInvoices.dueDate} is not null and ${supplierInvoices.dueDate} < now())`,
    })
    .from(supplierInvoices)
    .innerJoin(suppliers, eq(suppliers.id, supplierInvoices.supplierId))
    .leftJoin(purchaseOrders, eq(purchaseOrders.id, supplierInvoices.purchaseOrderId))
    .where(and(opts.status && opts.status !== "ALL" ? eq(supplierInvoices.status, opts.status as never) : undefined, opts.supplierId ? eq(supplierInvoices.supplierId, opts.supplierId) : undefined))
    .orderBy(desc(supplierInvoices.invoiceDate))
    .limit(Math.min(Math.max(opts.limit ?? 100, 1), 500));
}

export async function listSupplierPayments(limit = 100) {
  return db
    .select({
      id: supplierPayments.id,
      reference: supplierPayments.reference,
      amount: supplierPayments.amount,
      method: supplierPayments.method,
      paidAt: supplierPayments.paidAt,
      note: supplierPayments.note,
      supplierName: suppliers.name,
      invoiceNumber: supplierInvoices.number,
      recordedByName: sql<string | null>`u.name`,
    })
    .from(supplierPayments)
    .innerJoin(suppliers, eq(suppliers.id, supplierPayments.supplierId))
    .leftJoin(supplierInvoices, eq(supplierInvoices.id, supplierPayments.invoiceId))
    .leftJoin(sql`users u`, sql`u.id = ${supplierPayments.recordedBy}`)
    .orderBy(desc(supplierPayments.paidAt))
    .limit(Math.min(Math.max(limit, 1), 500));
}

/* ─────────────────────────── Supplier invoice matching ─────────────────────────── */

/**
 * Recomputes the three-way match from evidence: purchase order, posted goods receipts and the
 * supplier invoice. A variance never changes money by itself; it blocks payment until the
 * supplier document is corrected or an authorised override is recorded.
 */
export async function matchSupplierInvoice(invoiceId: string, actorId: string | null, opts: { override?: boolean; note?: string } = {}) {
  return db.transaction(async (tx) => {
    const [invoice] = await tx.select().from(supplierInvoices).where(eq(supplierInvoices.id, invoiceId)).for("update").limit(1);
    if (!invoice) throw new AppError("Supplier invoice not found.", "SUPPLIER_INVOICE_NOT_FOUND", 404);
    if (opts.override && !opts.note?.trim()) throw new AppError("Record why the variance is being approved.", "MATCH_OVERRIDE_NOTE_REQUIRED", 400);

    let status: "UNMATCHED" | "MATCHED" | "VARIANCE" | "APPROVED_OVERRIDE" = "UNMATCHED";
    let variance = 0;
    const detail: Record<string, unknown> = { invoiceSubtotal: invoice.subtotal, invoiceTotal: invoice.total };
    if (invoice.purchaseOrderId) {
      const [po] = await tx.select().from(purchaseOrders).where(eq(purchaseOrders.id, invoice.purchaseOrderId)).limit(1);
      const received = await tx
        .select({
          value: sql<number>`coalesce(sum(${goodsReceivedItems.quantityReceived} * ${goodsReceivedItems.unitCost}), 0)::bigint`,
          units: sql<number>`coalesce(sum(${goodsReceivedItems.quantityReceived}), 0)::int`,
          damaged: sql<number>`coalesce(sum(${goodsReceivedItems.quantityDamaged}), 0)::int`,
          missing: sql<number>`coalesce(sum(${goodsReceivedItems.quantityMissing}), 0)::int`,
          receipts: sql<number>`count(distinct ${goodsReceivedItems.grnId})::int`,
        })
        .from(goodsReceivedItems)
        .where(sql`${goodsReceivedItems.grnId} in (select id from goods_received_notes where purchase_order_id = ${invoice.purchaseOrderId})`);
      const [ordered] = await tx
        .select({ units: sql<number>`coalesce(sum(${purchaseOrderItems.quantityOrdered}), 0)::int` })
        .from(purchaseOrderItems)
        .where(eq(purchaseOrderItems.purchaseOrderId, invoice.purchaseOrderId));
      const receivedValue = Number(received[0]?.value ?? 0);
      const receivedUnits = Number(received[0]?.units ?? 0);
      const orderedUnits = Number(ordered?.units ?? 0);
      const quantityVariance = receivedUnits - orderedUnits;
      variance = invoice.subtotal - receivedValue;
      detail.purchaseOrder = po?.number ?? null;
      detail.purchaseOrderTotal = po?.total ?? null;
      detail.receivedValue = receivedValue;
      detail.orderedUnits = orderedUnits;
      detail.receivedUnits = receivedUnits;
      detail.damagedUnits = Number(received[0]?.damaged ?? 0);
      detail.missingUnits = Number(received[0]?.missing ?? 0);
      detail.quantityVariance = quantityVariance;
      detail.valueVariance = variance;
      detail.goodsReceipts = Number(received[0]?.receipts ?? 0);
      detail.variance = variance;
      if (!Number(received[0]?.receipts ?? 0)) detail.reason = "No posted goods receipt exists for this purchase order.";
      else if (variance !== 0) detail.reason = variance > 0 ? "Invoice exceeds the value of goods received." : "Invoice is below the value of goods received.";
      else if (quantityVariance !== 0) detail.reason = `Invoice value agrees with the posted receipt. ${Math.abs(quantityVariance)} unit(s) ${quantityVariance > 0 ? "more" : "fewer"} were received than ordered; the remaining quantity stays open.`;
      else detail.reason = "Invoice subtotal and received quantity agree with the purchase order.";
      // A partial receipt can be invoiced for exactly what arrived; the open quantity remains
      // visible without falsely rejecting a correctly valued partial invoice.
      status = Number(received[0]?.receipts ?? 0) > 0 && variance === 0 ? "MATCHED" : "VARIANCE";
      // Record the supplier's invoiced unit economics against the received PO lines.
      if (po) {
        const poLines = await tx.select().from(purchaseOrderItems).where(eq(purchaseOrderItems.purchaseOrderId, po.id));
        for (const line of poLines) {
          await tx.insert(supplierPriceHistory).values({ supplierId: invoice.supplierId, variantId: line.variantId, unitCost: line.unitCost, currency: invoice.currency, source: "SUPPLIER_INVOICE", sourceId: invoice.id, actorId });
        }
      }
    } else {
      detail.reason = "No purchase order is linked. Match manually or attach the source purchase order.";
    }
    if (opts.override) {
      status = "APPROVED_OVERRIDE";
      detail.overrideNote = opts.note!.trim();
    }
    const [updated] = await tx
      .update(supplierInvoices)
      .set({ matchStatus: status, matchVariance: variance, matchDetail: detail, matchedAt: new Date(), matchedBy: actorId, updatedAt: new Date() })
      .where(eq(supplierInvoices.id, invoiceId))
      .returning();
    await audit({ actorId, action: opts.override ? "supplier_invoice.match_override" : "supplier_invoice.match", entityType: "supplier_invoices", entityId: invoiceId, metadata: { matchStatus: status, variance, note: opts.note ?? null } }, tx);
    return updated!;
  });
}

export async function getSupplierPriceHistory(variantId: string, limit = 50) {
  return db
    .select({ id: supplierPriceHistory.id, supplierId: supplierPriceHistory.supplierId, supplierName: suppliers.name, unitCost: supplierPriceHistory.unitCost, currency: supplierPriceHistory.currency, source: supplierPriceHistory.source, sourceId: supplierPriceHistory.sourceId, recordedAt: supplierPriceHistory.recordedAt })
    .from(supplierPriceHistory)
    .innerJoin(suppliers, eq(suppliers.id, supplierPriceHistory.supplierId))
    .where(eq(supplierPriceHistory.variantId, variantId))
    .orderBy(desc(supplierPriceHistory.recordedAt))
    .limit(Math.min(Math.max(limit, 1), 200));
}

/* ─────────────────────────── Procurement reporting ─────────────────────────── */

export async function getProcurementReport(range: { from: Date; to: Date }) {
  const inRange = and(gte(purchaseOrders.createdAt, range.from), lte(purchaseOrders.createdAt, range.to));
  const [totals] = await db
    .select({
      totalPurchases: sql<number>`coalesce(sum(${purchaseOrders.total}), 0)::bigint`,
      orders: sql<number>`count(*)::int`,
      pending: sql<number>`count(*) filter (where ${purchaseOrders.status} in ('DRAFT', 'SUBMITTED', 'APPROVED'))::int`,
      partiallyReceived: sql<number>`count(*) filter (where ${purchaseOrders.status} = 'PARTIALLY_RECEIVED')::int`,
      fullyReceived: sql<number>`count(*) filter (where ${purchaseOrders.status} = 'RECEIVED')::int`,
      cancelled: sql<number>`count(*) filter (where ${purchaseOrders.status} in ('CANCELLED', 'REJECTED'))::int`,
    })
    .from(purchaseOrders)
    .where(inRange);

  const bySupplier = await db
    .select({
      supplierId: suppliers.id,
      supplierName: suppliers.name,
      orders: sql<number>`count(*)::int`,
      total: sql<number>`coalesce(sum(${purchaseOrders.total}), 0)::bigint`,
      received: sql<number>`count(*) filter (where ${purchaseOrders.status} = 'RECEIVED')::int`,
      onTime: sql<number>`count(*) filter (where ${purchaseOrders.receivedAt} is not null and ${purchaseOrders.expectedAt} is not null and ${purchaseOrders.receivedAt} <= ${purchaseOrders.expectedAt})::int`,
      late: sql<number>`count(*) filter (where ${purchaseOrders.receivedAt} is not null and ${purchaseOrders.expectedAt} is not null and ${purchaseOrders.receivedAt} > ${purchaseOrders.expectedAt})::int`,
    })
    .from(purchaseOrders)
    .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId))
    .where(inRange)
    .groupBy(suppliers.id)
    .orderBy(desc(sql`coalesce(sum(${purchaseOrders.total}), 0)`))
    .limit(25);

  const monthly = await db
    .select({
      month: sql<string>`to_char(${purchaseOrders.createdAt} at time zone 'Africa/Lagos', 'YYYY-MM')`,
      total: sql<number>`coalesce(sum(${purchaseOrders.total}), 0)::bigint`,
    })
    .from(purchaseOrders)
    .where(and(inRange, sql`${purchaseOrders.status} not in ('DRAFT', 'CANCELLED', 'REJECTED')`))
    .groupBy(sql`to_char(${purchaseOrders.createdAt} at time zone 'Africa/Lagos', 'YYYY-MM')`)
    .orderBy(asc(sql`to_char(${purchaseOrders.createdAt} at time zone 'Africa/Lagos', 'YYYY-MM')`));

  const payables = await db
    .select({ outstanding: sql<number>`coalesce(sum(${supplierInvoices.total} - ${supplierInvoices.paidTotal}), 0)::bigint`, overdue: sql<number>`coalesce(sum(case when ${supplierInvoices.dueDate} < now() then ${supplierInvoices.total} - ${supplierInvoices.paidTotal} else 0 end), 0)::bigint` })
    .from(supplierInvoices)
    .where(sql`${supplierInvoices.status} in ('OPEN', 'PARTIAL')`);

  return {
    range,
    totals: {
      totalPurchases: Number(totals?.totalPurchases ?? 0),
      orders: Number(totals?.orders ?? 0),
      pending: Number(totals?.pending ?? 0),
      partiallyReceived: Number(totals?.partiallyReceived ?? 0),
      fullyReceived: Number(totals?.fullyReceived ?? 0),
      cancelled: Number(totals?.cancelled ?? 0),
    },
    bySupplier: bySupplier.map((s) => ({ ...s, total: Number(s.total), orders: Number(s.orders), received: Number(s.received), onTime: Number(s.onTime), late: Number(s.late) })),
    monthly: monthly.map((m) => ({ month: m.month, total: Number(m.total) })),
    outstandingPayables: Number(payables[0]?.outstanding ?? 0),
    overduePayables: Number(payables[0]?.overdue ?? 0),
  };
}

/* ─────────────────────────── Reorder suggestions ─────────────────────────── */

/**
 * Advisory reorder list. Suggestions are computed from the reorder threshold, current available
 * stock, supplier lead time and recent sales velocity. Nothing here creates a purchase order —
 * an authorized employee must approve and raise one explicitly.
 */
export async function getReorderSuggestions(opts: { days?: number; limit?: number } = {}) {
  const days = Math.min(Math.max(opts.days ?? 30, 7), 180);
  const since = new Date(Date.now() - days * 86_400_000);
  const rows = await db
    .select({
      variantId: productVariants.id,
      sku: productVariants.sku,
      productName: sql<string>`p.name`,
      variantName: productVariants.name,
      onHand: sql<number>`coalesce(${inventory.onHand}, 0)::int`,
      reserved: sql<number>`coalesce(${inventory.reserved}, 0)::int`,
      lowStockThreshold: sql<number>`coalesce(${inventory.lowStockThreshold}, 0)::int`,
      reorderQuantity: sql<number>`coalesce(${inventory.reorderQuantity}, 0)::int`,
      costPrice: sql<number>`coalesce(${productVariants.costPrice}, 0)::int`,
      retailPrice: productVariants.retailPrice,
      soldRecently: sql<number>`coalesce((select sum(oi.quantity)::int from ${sql`order_items oi`} join ${sql`orders o`} on o.id = oi.order_id where oi.variant_id = ${productVariants.id} and o.paid_at >= ${since} and o.status not in ('CANCELLED', 'REFUNDED')), 0)`,
      supplierId: sql<string | null>`(select sp.supplier_id from ${supplierProducts} sp where sp.variant_id = ${productVariants.id} order by sp.is_preferred desc, sp.unit_cost asc limit 1)`,
      supplierName: sql<string | null>`(select s.name from ${supplierProducts} sp join ${suppliers} s on s.id = sp.supplier_id where sp.variant_id = ${productVariants.id} order by sp.is_preferred desc, sp.unit_cost asc limit 1)`,
      supplierUnitCost: sql<number | null>`(select sp.unit_cost from ${supplierProducts} sp where sp.variant_id = ${productVariants.id} order by sp.is_preferred desc, sp.unit_cost asc limit 1)`,
      leadTimeDays: sql<number | null>`(select coalesce(sp.lead_time_days, s.lead_time_days) from ${supplierProducts} sp join ${suppliers} s on s.id = sp.supplier_id where sp.variant_id = ${productVariants.id} order by sp.is_preferred desc, sp.unit_cost asc limit 1)`,
    })
    .from(productVariants)
    .innerJoin(sql`products p`, sql`p.id = ${productVariants.productId}`)
    .leftJoin(inventory, eq(inventory.variantId, productVariants.id))
    .where(and(isNull(productVariants.deletedAt), eq(productVariants.isActive, true)))
    .orderBy(asc(sql`p.name`))
    .limit(1000);

  const suggestions = rows
    .map((r) => {
      const available = Math.max(0, r.onHand - r.reserved);
      const perDay = r.soldRecently / days;
      const leadTime = r.leadTimeDays ?? 7;
      const coverDays = perDay > 0 ? available / perDay : Number.POSITIVE_INFINITY;
      const needsReorder = available <= r.lowStockThreshold || (perDay > 0 && coverDays <= leadTime);
      if (!needsReorder) return null;
      // Cover lead time plus one sales cycle, never less than the configured reorder quantity.
      const demandDuringLead = Math.ceil(perDay * (leadTime + 14));
      const target = Math.max(r.reorderQuantity, demandDuringLead);
      const quantity = Math.max(1, target - available);
      const unitCost = r.supplierUnitCost ?? r.costPrice;
      return {
        variantId: r.variantId,
        sku: r.sku,
        product: r.productName,
        variant: r.variantName,
        available,
        reorderThreshold: r.lowStockThreshold,
        soldRecently: r.soldRecently,
        avgDailyUnits: Math.round(perDay * 100) / 100,
        coverDays: Number.isFinite(coverDays) ? Math.round(coverDays) : null,
        leadTimeDays: leadTime,
        suggestedQuantity: quantity,
        supplierId: r.supplierId,
        supplierName: r.supplierName,
        unitCost,
        estimatedCost: quantity * unitCost,
        urgency: available === 0 ? ("OUT_OF_STOCK" as const) : coverDays <= leadTime ? ("BELOW_LEAD_TIME" as const) : ("BELOW_THRESHOLD" as const),
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .sort((a, b) => (a.available === 0 ? -1 : b.available === 0 ? 1 : (a.coverDays ?? 9999) - (b.coverDays ?? 9999)));

  return {
    sampleDays: days,
    generatedAt: new Date(),
    advisory: true,
    suggestions: suggestions.slice(0, Math.min(Math.max(opts.limit ?? 50, 1), 200)),
    totalEstimatedCost: suggestions.reduce((s, x) => s + x.estimatedCost, 0),
  };
}


/* ─────────────────────────── Backwards-compatible aliases ───────────────────────────
 * These names are used by the existing admin screens and server actions; the detailed
 * versions above are the current API.
 */
export const listSuppliers = listSuppliersDetailed;
export const listWarehouses = listWarehousesDetailed;
export const listPurchaseOrders = listPurchaseOrdersDetailed;
export const createWarehouse = createWarehouseDetailed;
