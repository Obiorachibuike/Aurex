import { asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  branches,
  productRequests,
  productVariants,
  purchaseOrders,
  purchaseRequisitionItems,
  purchaseRequisitions,
  suppliers,
  users,
  warehouses,
} from "@/db/schema";
import { randomToken } from "@/lib/crypto";
import { AppError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { audit } from "./audit";
import { hasPermission, type SessionUser } from "./auth";
import { getBranchScope, scopeAllowsBranch, type BranchScope } from "./locations";
import { createPurchaseOrderTx } from "./procurement";
import { recordCustomerActivity } from "./crm-directory";

const lineSchema = z.object({
  variantId: z.string().uuid().optional().or(z.literal("")),
  description: z.string().trim().min(2).max(300),
  quantity: z.number().int().min(1).max(1_000_000),
  /** Major units. This is an estimate until a supplier invoice or PO confirms it. */
  estimatedUnitCost: z.number().min(0).max(1_000_000_000).default(0),
  supplierId: z.string().uuid().optional().or(z.literal("")),
  productRequestId: z.string().uuid().optional().or(z.literal("")),
});

export const requisitionSchema = z.object({
  branchId: z.string().uuid().optional().or(z.literal("")),
  warehouseId: z.string().uuid().optional().or(z.literal("")),
  supplierId: z.string().uuid().optional().or(z.literal("")),
  neededBy: z.string().optional().or(z.literal("")),
  notes: z.string().trim().max(1500).optional().or(z.literal("")),
  lines: z.array(lineSchema).min(1).max(200),
});

function number(prefix: string) {
  return `${prefix}-${new Date().toISOString().slice(2, 10).replace(/-/g, "")}-${randomToken(4).replace(/[^a-z0-9]/gi, "").slice(0, 6).toUpperCase()}`;
}

function canView(actor: SessionUser) {
  if (!hasPermission(actor, "procurement.manage") && !hasPermission(actor, "procurement.approve") && !hasPermission(actor, "inventory.view") && !hasPermission(actor, "finance.view")) throw new ForbiddenError();
}
function canManage(actor: SessionUser) {
  if (!hasPermission(actor, "procurement.manage")) throw new ForbiddenError();
}
function canApprove(actor: SessionUser) {
  if (!hasPermission(actor, "procurement.approve")) throw new ForbiddenError();
}
function assertScope(scope: BranchScope, branchId: string | null | undefined) {
  if (!scopeAllowsBranch(scope, branchId)) throw new AppError("You do not have access to this requisition's branch.", "BRANCH_ACCESS_DENIED", 403);
}

export async function createRequisition(raw: unknown, actor: SessionUser) {
  canManage(actor);
  const v = requisitionSchema.parse(raw);
  const scope = await getBranchScope(actor);
  assertScope(scope, v.branchId || null);
  if (v.warehouseId) {
    const [warehouse] = await db.select({ branchId: warehouses.branchId, isActive: warehouses.isActive }).from(warehouses).where(eq(warehouses.id, v.warehouseId)).limit(1);
    if (!warehouse || !warehouse.isActive) throw new AppError("Select an active warehouse.", "WAREHOUSE_NOT_AVAILABLE", 400);
    assertScope(scope, warehouse.branchId);
  }
  if (v.supplierId) {
    const [supplier] = await db.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, v.supplierId)).limit(1);
    if (!supplier) throw new NotFoundError("Supplier not found.", "SUPPLIER_NOT_FOUND");
  }
  return db.transaction(async (tx) => {
    const [requisition] = await tx
      .insert(purchaseRequisitions)
      .values({
        number: number("REQ"),
        status: "DRAFT",
        branchId: v.branchId || null,
        warehouseId: v.warehouseId || null,
        supplierId: v.supplierId || null,
        neededBy: v.neededBy ? new Date(`${v.neededBy}T00:00:00+01:00`) : null,
        notes: v.notes || null,
        requestedBy: actor.id,
      })
      .returning();
    for (const line of v.lines) {
      if (line.variantId) {
        const [variant] = await tx.select({ id: productVariants.id }).from(productVariants).where(eq(productVariants.id, line.variantId)).limit(1);
        if (!variant) throw new AppError("One of the selected variants no longer exists.", "VARIANT_NOT_FOUND", 400);
      }
      await tx.insert(purchaseRequisitionItems).values({
        requisitionId: requisition!.id,
        variantId: line.variantId || null,
        description: line.description,
        quantity: line.quantity,
        estimatedUnitCost: Math.round(line.estimatedUnitCost * 100),
        supplierId: line.supplierId || v.supplierId || null,
        productRequestId: line.productRequestId || null,
      });
    }
    await audit({ actorId: actor.id, action: "requisition.create", entityType: "purchase_requisition", entityId: requisition!.id, metadata: { number: requisition!.number, lines: v.lines.length } }, tx);
    return requisition!;
  });
}

/** Creates a draft requisition directly from advisory low-stock suggestions. */
export async function createRequisitionFromSuggestions(
  suggestions: { variantId: string; description: string; quantity: number; supplierId?: string | null; estimatedUnitCost: number }[],
  actor: SessionUser,
  opts: { branchId?: string | null; warehouseId?: string | null; supplierId?: string | null; note?: string } = {},
) {
  if (!suggestions.length) throw new AppError("Select at least one low-stock item.", "REQUISITION_EMPTY", 400);
  return createRequisition(
    {
      branchId: opts.branchId ?? "",
      warehouseId: opts.warehouseId ?? "",
      supplierId: opts.supplierId ?? "",
      notes: opts.note ?? "Created from advisory low-stock suggestions.",
      lines: suggestions.map((s) => ({ variantId: s.variantId, description: s.description, quantity: s.quantity, supplierId: s.supplierId ?? "", estimatedUnitCost: s.estimatedUnitCost / 100 })),
    },
    actor,
  );
}

export async function listRequisitions(actor: SessionUser, opts: { status?: string; limit?: number } = {}) {
  canView(actor);
  const scope = await getBranchScope(actor);
  const rows = await db
    .select({
      requisition: purchaseRequisitions,
      branchName: branches.name,
      warehouseName: warehouses.name,
      supplierName: suppliers.name,
      requestedByName: users.name,
      purchaseOrderNumber: purchaseOrders.number,
      itemCount: sql<number>`(select count(*)::int from ${purchaseRequisitionItems} pri where pri.requisition_id = ${purchaseRequisitions.id})`,
      estimatedTotal: sql<number>`coalesce((select sum(pri.quantity * pri.estimated_unit_cost)::bigint from ${purchaseRequisitionItems} pri where pri.requisition_id = ${purchaseRequisitions.id}), 0)`,
    })
    .from(purchaseRequisitions)
    .leftJoin(branches, eq(branches.id, purchaseRequisitions.branchId))
    .leftJoin(warehouses, eq(warehouses.id, purchaseRequisitions.warehouseId))
    .leftJoin(suppliers, eq(suppliers.id, purchaseRequisitions.supplierId))
    .leftJoin(users, eq(users.id, purchaseRequisitions.requestedBy))
    .leftJoin(purchaseOrders, eq(purchaseOrders.id, purchaseRequisitions.purchaseOrderId))
    .where(opts.status && opts.status !== "ALL" ? eq(purchaseRequisitions.status, opts.status as never) : undefined)
    .orderBy(desc(purchaseRequisitions.createdAt))
    .limit(Math.min(Math.max(opts.limit ?? 100, 1), 300));
  return rows.filter((row) => scopeAllowsBranch(scope, row.requisition.branchId));
}

export async function getRequisition(id: string, actor: SessionUser) {
  canView(actor);
  const [row] = await db
    .select({
      requisition: purchaseRequisitions,
      branchName: branches.name,
      warehouseName: warehouses.name,
      supplierName: suppliers.name,
      requestedByName: users.name,
      purchaseOrderNumber: purchaseOrders.number,
    })
    .from(purchaseRequisitions)
    .leftJoin(branches, eq(branches.id, purchaseRequisitions.branchId))
    .leftJoin(warehouses, eq(warehouses.id, purchaseRequisitions.warehouseId))
    .leftJoin(suppliers, eq(suppliers.id, purchaseRequisitions.supplierId))
    .leftJoin(users, eq(users.id, purchaseRequisitions.requestedBy))
    .leftJoin(purchaseOrders, eq(purchaseOrders.id, purchaseRequisitions.purchaseOrderId))
    .where(eq(purchaseRequisitions.id, id))
    .limit(1);
  if (!row) throw new NotFoundError("Requisition not found.", "REQUISITION_NOT_FOUND");
  assertScope(await getBranchScope(actor), row.requisition.branchId);
  const items = await db
    .select({ item: purchaseRequisitionItems, sku: productVariants.sku, supplierName: suppliers.name, requestNumber: productRequests.requestNumber })
    .from(purchaseRequisitionItems)
    .leftJoin(productVariants, eq(productVariants.id, purchaseRequisitionItems.variantId))
    .leftJoin(suppliers, eq(suppliers.id, purchaseRequisitionItems.supplierId))
    .leftJoin(productRequests, eq(productRequests.id, purchaseRequisitionItems.productRequestId))
    .where(eq(purchaseRequisitionItems.requisitionId, id))
    .orderBy(asc(purchaseRequisitionItems.description));
  return { ...row, items };
}

export async function submitRequisition(id: string, actor: SessionUser) {
  canManage(actor);
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(purchaseRequisitions).where(eq(purchaseRequisitions.id, id)).for("update").limit(1);
    if (!row) throw new NotFoundError("Requisition not found.", "REQUISITION_NOT_FOUND");
    assertScope(await getBranchScope(actor), row.branchId);
    if (!["DRAFT", "REJECTED"].includes(row.status)) throw new AppError("Only a draft or returned requisition can be submitted.", "REQUISITION_NOT_SUBMITTABLE", 409);
    const [updated] = await tx.update(purchaseRequisitions).set({ status: "SUBMITTED", submittedAt: new Date(), rejectedReason: null, updatedAt: new Date() }).where(eq(purchaseRequisitions.id, id)).returning();
    await audit({ actorId: actor.id, action: "requisition.submit", entityType: "purchase_requisition", entityId: id, metadata: { number: row.number } }, tx);
    return updated!;
  });
}

export async function reviewRequisition(id: string, approve: boolean, note: string, actor: SessionUser) {
  canApprove(actor);
  if (!note.trim()) throw new AppError("Record an approval or rejection note.", "REQUISITION_NOTE_REQUIRED", 400);
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(purchaseRequisitions).where(eq(purchaseRequisitions.id, id)).for("update").limit(1);
    if (!row) throw new NotFoundError("Requisition not found.", "REQUISITION_NOT_FOUND");
    assertScope(await getBranchScope(actor), row.branchId);
    if (row.status !== "SUBMITTED") throw new AppError("Only a submitted requisition can be reviewed.", "REQUISITION_NOT_REVIEWABLE", 409);
    if (row.requestedBy === actor.id) throw new AppError("A requisition must be approved by someone other than its requester.", "REQUISITION_SELF_APPROVAL", 409);
    const [updated] = await tx
      .update(purchaseRequisitions)
      .set({ status: approve ? "APPROVED" : "REJECTED", approvedBy: approve ? actor.id : null, approvedAt: approve ? new Date() : null, rejectedReason: approve ? null : note.trim(), updatedAt: new Date() })
      .where(eq(purchaseRequisitions.id, id))
      .returning();
    await audit({ actorId: actor.id, action: approve ? "requisition.approve" : "requisition.reject", entityType: "purchase_requisition", entityId: id, metadata: { number: row.number, note: note.trim() } }, tx);
    return updated!;
  });
}

/**
 * Converts an independently approved requisition into a submitted purchase order in one
 * transaction. Any linked customer product request is advanced to ORDERED in the same commit.
 */
export async function convertRequisitionToPurchaseOrder(id: string, actor: SessionUser) {
  canManage(actor);
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(purchaseRequisitions).where(eq(purchaseRequisitions.id, id)).for("update").limit(1);
    if (!row) throw new NotFoundError("Requisition not found.", "REQUISITION_NOT_FOUND");
    assertScope(await getBranchScope(actor), row.branchId);
    if (row.status !== "APPROVED") throw new AppError("Only an approved requisition can become a purchase order.", "REQUISITION_NOT_APPROVED", 409);
    if (!row.supplierId) throw new AppError("Select the supplier before converting this requisition.", "REQUISITION_SUPPLIER_REQUIRED", 400);
    const lines = await tx.select().from(purchaseRequisitionItems).where(eq(purchaseRequisitionItems.requisitionId, id));
    if (!lines.length) throw new AppError("This requisition has no lines.", "REQUISITION_EMPTY", 400);
    const missing = lines.filter((line) => !line.variantId);
    if (missing.length) throw new AppError("Link every requisition line to a product variant before raising the purchase order.", "REQUISITION_VARIANT_REQUIRED", 400);
    const po = await createPurchaseOrderTx(tx, {
      supplierId: row.supplierId,
      warehouseId: row.warehouseId ?? undefined,
      branchId: row.branchId ?? undefined,
      currency: "NGN",
      discount: 0,
      shippingCost: 0,
      expectedAt: row.neededBy ? row.neededBy.toISOString().slice(0, 10) : undefined,
      notes: `From requisition ${row.number}${row.notes ? ` — ${row.notes}` : ""}`,
      lines: lines.map((line) => ({ variantId: line.variantId!, quantity: line.quantity, unitCost: line.estimatedUnitCost / 100 })),
      submit: true,
    }, actor.id);
    await tx.update(purchaseRequisitions).set({ status: "CONVERTED", purchaseOrderId: po.id, updatedAt: new Date() }).where(eq(purchaseRequisitions.id, id));
    for (const line of lines.filter((entry) => entry.productRequestId)) {
      const [request] = await tx.select().from(productRequests).where(eq(productRequests.id, line.productRequestId!)).for("update").limit(1);
      if (!request || ["FULFILLED", "REJECTED", "CANCELLED"].includes(request.status)) continue;
      await tx.update(productRequests).set({ status: "ORDERED", purchaseOrderId: po.id, supplierId: row.supplierId, expectedAt: po.expectedAt, updatedAt: new Date() }).where(eq(productRequests.id, request.id));
      await tx.insert((await import("@/db/schema")).productRequestEvents).values({ requestId: request.id, fromStatus: request.status, toStatus: "ORDERED", note: `Purchase order ${po.number} raised from requisition ${row.number}.`, actorId: actor.id });
      await recordCustomerActivity({ contactId: request.contactId, userId: request.userId, type: "PRODUCT_REQUEST", title: `Request ${request.requestNumber}: ordered from supplier`, description: `Purchase order ${po.number}.`, entityType: "product_request", entityId: request.id, branchId: request.branchId, actorId: actor.id }, tx);
    }
    await audit({ actorId: actor.id, action: "requisition.convert", entityType: "purchase_requisition", entityId: id, metadata: { number: row.number, purchaseOrderId: po.id, purchaseOrderNumber: po.number } }, tx);
    return { requisitionId: id, purchaseOrder: po };
  });
}

export async function cancelRequisition(id: string, reason: string, actor: SessionUser) {
  canManage(actor);
  if (reason.trim().length < 3) throw new AppError("Enter a cancellation reason.", "REQUISITION_REASON_REQUIRED", 400);
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(purchaseRequisitions).where(eq(purchaseRequisitions.id, id)).for("update").limit(1);
    if (!row) throw new NotFoundError("Requisition not found.", "REQUISITION_NOT_FOUND");
    assertScope(await getBranchScope(actor), row.branchId);
    if (["CONVERTED", "CANCELLED"].includes(row.status)) throw new AppError("This requisition can no longer be cancelled.", "REQUISITION_CLOSED", 409);
    const [updated] = await tx.update(purchaseRequisitions).set({ status: "CANCELLED", rejectedReason: reason.trim(), updatedAt: new Date() }).where(eq(purchaseRequisitions.id, id)).returning();
    await audit({ actorId: actor.id, action: "requisition.cancel", entityType: "purchase_requisition", entityId: id, metadata: { number: row.number, reason: reason.trim() } }, tx);
    return updated!;
  });
}

export async function supplierPriceHistoryForVariant(variantId: string, limit = 50) {
  const { supplierPriceHistory } = await import("@/db/schema");
  return db
    .select({ id: supplierPriceHistory.id, supplierName: suppliers.name, unitCost: supplierPriceHistory.unitCost, currency: supplierPriceHistory.currency, source: supplierPriceHistory.source, recordedAt: supplierPriceHistory.recordedAt })
    .from(supplierPriceHistory)
    .innerJoin(suppliers, eq(suppliers.id, supplierPriceHistory.supplierId))
    .where(eq(supplierPriceHistory.variantId, variantId))
    .orderBy(desc(supplierPriceHistory.recordedAt))
    .limit(Math.min(Math.max(limit, 1), 200));
}