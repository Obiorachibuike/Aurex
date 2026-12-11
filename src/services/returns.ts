import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/db";
import {
  customerReturnItems,
  customerReturns,
  orderItems,
  orders,
  productVariants,
  products,
  refunds,
  warehouses,
} from "@/db/schema";
import { AppError, ForbiddenError } from "@/lib/errors";
import { randomToken } from "@/lib/crypto";
import type { SessionUser } from "./auth";
import { audit } from "./audit";
import { type BranchScope, scopeAllowsBranch } from "./locations";
import { addWarehouseStock } from "./stock-ops";
import { applyNetworkMovementTx, movementIdempotencyKey } from "./inventory-ledger";

function returnNumber() {
  return `RTN-${new Date().toISOString().slice(2, 10).replace(/-/g, "")}-${randomToken(4).replace(/[^A-Za-z0-9]/g, "").slice(0, 6).toUpperCase()}`;
}

function baseAmountFor(order: typeof orders.$inferSelect, amount: number) {
  if (!order.baseTotal || order.baseTotal === order.total) return amount;
  // Integer-minor-unit conversion using the order's immutable checkout snapshot.
  return Number((BigInt(amount) * BigInt(order.baseTotal) + BigInt(Math.floor(order.total / 2))) / BigInt(order.total));
}

function assertBranch(scope: BranchScope, branchId: string | null) {
  if (!scopeAllowsBranch(scope, branchId)) throw new ForbiddenError("This return belongs to another branch.", "BRANCH_ACCESS_DENIED");
}

/**
 * Locks the order before the return. Refund decisions use the same order → return lock order,
 * so a refund and a physical restock cannot race and both restore sellable stock.
 */
async function lockReturnWithOrder(tx: DbOrTx, returnId: string) {
  const [ref] = await tx
    .select({ orderId: customerReturns.orderId })
    .from(customerReturns)
    .where(eq(customerReturns.id, returnId))
    .limit(1);
  if (!ref) throw new AppError("Return not found.", "RETURN_NOT_FOUND", 404);
  const [order] = await tx
    .select({ id: orders.id, inventoryState: orders.inventoryState })
    .from(orders)
    .where(eq(orders.id, ref.orderId))
    .for("update")
    .limit(1);
  if (!order) throw new AppError("Return not found.", "RETURN_NOT_FOUND", 404);
  const [row] = await tx
    .select()
    .from(customerReturns)
    .where(eq(customerReturns.id, returnId))
    .for("update")
    .limit(1);
  if (!row) throw new AppError("Return not found.", "RETURN_NOT_FOUND", 404);
  return { row, order };
}

export const createReturnSchema = z.object({
  orderId: z.string().uuid(),
  reason: z.string().trim().min(3).max(1000),
  note: z.string().trim().max(2000).optional(),
  refundId: z.string().uuid().optional().or(z.literal("")),
  exchangeOrderId: z.string().uuid().optional().or(z.literal("")),
  warehouseId: z.string().uuid().optional().or(z.literal("")),
  lines: z.array(z.object({
    orderItemId: z.string().uuid(),
    quantity: z.number().int().min(1).max(100_000),
    restock: z.boolean().default(true),
    condition: z.enum(["UNOPENED", "OPENED", "DAMAGED", "DEFECTIVE"]).default("UNOPENED"),
    note: z.string().trim().max(500).optional(),
  })).min(1).max(200),
});

/** Creates the physical return document. It does not move money or stock by itself. */
export async function createCustomerReturn(raw: unknown, actor: SessionUser, scope: BranchScope) {
  const input = createReturnSchema.parse(raw);
  return db.transaction(async (tx) => {
    const [order] = await tx.select().from(orders).where(eq(orders.id, input.orderId)).for("update").limit(1);
    if (!order) throw new AppError("Order not found.", "ORDER_NOT_FOUND", 404);
    assertBranch(scope, order.branchId);
    const items = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
    const byId = new Map(items.map((item) => [item.id, item]));
    const existing = await tx
      .select({
        orderItemId: customerReturnItems.orderItemId,
        quantity: customerReturnItems.quantity,
        returnId: customerReturns.id,
        warehouseId: customerReturns.warehouseId,
        status: customerReturns.status,
      })
      .from(customerReturnItems)
      .innerJoin(customerReturns, eq(customerReturns.id, customerReturnItems.returnId))
      .where(and(eq(customerReturns.orderId, order.id), inArray(customerReturns.status, ["REQUESTED", "APPROVED", "RECEIVED", "RESTOCKED"])));
    // A refund's automatic restock record is a financial/inventory marker, not a physical return.
    // It has no warehouse and cannot be restocked through the returns workflow, so it must not
    // consume the quantity available for recording the actual physical return.
    const refundReturnRows = await tx
      .select({ linkedReturnId: refunds.returnId })
      .from(refunds)
      .where(eq(refunds.orderId, order.id));
    const refundReturnIds = new Set(refundReturnRows.map((row) => row.linkedReturnId).filter((id): id is string => !!id));
    const returned = new Map<string, number>();
    for (const row of existing) {
      if (!row.orderItemId) continue;
      const refundRestockRecord = row.status === "RESTOCKED" && row.warehouseId === null && refundReturnIds.has(row.returnId);
      if (refundRestockRecord) continue;
      returned.set(row.orderItemId, (returned.get(row.orderItemId) ?? 0) + row.quantity);
    }
    for (const line of input.lines) {
      const item = byId.get(line.orderItemId);
      if (!item) throw new AppError("A return line does not belong to this order.", "RETURN_LINE_MISMATCH", 400);
      if (!item.variantId) throw new AppError("A historical item has no product variant; it cannot be restocked.", "RETURN_VARIANT_MISSING", 409);
      const available = item.quantity - (returned.get(item.id) ?? 0);
      if (line.quantity > available) throw new AppError(`Only ${available} unit(s) of ${item.productName} can still be returned.`, "RETURN_QUANTITY_EXCEEDED", 409, { available });
    }
    if (input.refundId) {
      const [refund] = await tx.select({ id: refunds.id, orderId: refunds.orderId }).from(refunds).where(eq(refunds.id, input.refundId)).limit(1);
      if (!refund || refund.orderId !== order.id) throw new AppError("That refund belongs to a different order.", "RETURN_REFUND_MISMATCH", 400);
    }
    if (input.warehouseId) {
      const [warehouse] = await tx.select({ id: warehouses.id, branchId: warehouses.branchId }).from(warehouses).where(eq(warehouses.id, input.warehouseId)).limit(1);
      if (!warehouse) throw new AppError("Receiving warehouse not found.", "WAREHOUSE_NOT_FOUND", 404);
      if (warehouse.branchId && order.branchId && warehouse.branchId !== order.branchId) throw new AppError("Choose a warehouse in the order's branch.", "RETURN_WAREHOUSE_BRANCH", 400);
      assertBranch(scope, warehouse.branchId);
    }
    const [created] = await tx.insert(customerReturns).values({
      number: returnNumber(),
      orderId: order.id,
      customerId: order.userId,
      refundId: input.refundId || null,
      exchangeOrderId: input.exchangeOrderId || null,
      branchId: order.branchId,
      warehouseId: input.warehouseId || null,
      reason: input.reason,
      note: input.note || null,
      requestedBy: actor.id,
      status: "REQUESTED",
      // Released orders have already returned their sellable stock to the pool (normally via a
      // refund), so a later physical return may only record warehouse stock.
      stockMode: order.inventoryState === "RELEASED" ? "PHYSICAL_ONLY" : "FULL",
    }).returning();
    await tx.insert(customerReturnItems).values(input.lines.map((line) => {
      const item = byId.get(line.orderItemId)!;
      return {
        returnId: created!.id,
        orderItemId: item.id,
        variantId: item.variantId,
        sku: item.sku,
        productName: item.productName,
        quantity: line.quantity,
        restock: line.restock,
        condition: line.condition,
        note: line.note || null,
      };
    }));
    await audit({ actorId: actor.id, action: "customer_return.created", entityType: "customer_return", entityId: created!.id, branchId: order.branchId, newValues: { orderId: order.id, lines: input.lines.length, refundId: input.refundId || null } }, tx);
    return created!;
  });
}

export async function approveCustomerReturn(returnId: string, actor: SessionUser, scope: BranchScope, note?: string) {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(customerReturns).where(eq(customerReturns.id, returnId)).for("update").limit(1);
    if (!row) throw new AppError("Return not found.", "RETURN_NOT_FOUND", 404);
    assertBranch(scope, row.branchId);
    if (row.status !== "REQUESTED") throw new AppError("Only a requested return can be approved.", "RETURN_NOT_APPROVABLE", 409);
    const [updated] = await tx.update(customerReturns).set({ status: "APPROVED", approvedBy: actor.id, approvedAt: new Date(), note: note?.trim() || row.note, updatedAt: new Date() }).where(eq(customerReturns.id, returnId)).returning();
    await audit({ actorId: actor.id, action: "customer_return.approved", entityType: "customer_return", entityId: returnId, branchId: row.branchId, oldValues: { status: row.status }, newValues: { status: "APPROVED" }, reason: note }, tx);
    return updated!;
  });
}

export const receiveReturnSchema = z.object({
  lines: z.array(z.object({ itemId: z.string().uuid(), received: z.number().int().min(0).max(100_000), damaged: z.number().int().min(0).max(100_000).default(0) })).min(1).max(200),
  note: z.string().trim().max(1000).optional(),
});

/** Records physical receipt only. No stock becomes sellable and no refund is posted here. */
export async function receiveCustomerReturn(returnId: string, raw: unknown, actor: SessionUser, scope: BranchScope) {
  const input = receiveReturnSchema.parse(raw);
  return db.transaction(async (tx) => {
    const { row } = await lockReturnWithOrder(tx, returnId);
    assertBranch(scope, row.branchId);
    if (!["APPROVED", "RECEIVED"].includes(row.status)) throw new AppError("Approve the return before recording received goods.", "RETURN_NOT_RECEIVABLE", 409);
    const items = await tx.select().from(customerReturnItems).where(eq(customerReturnItems.returnId, returnId));
    const byId = new Map(items.map((item) => [item.id, item]));
    let receivedNow = 0;
    for (const line of input.lines) {
      const item = byId.get(line.itemId);
      if (!item) throw new AppError("A receipt line does not belong to this return.", "RETURN_LINE_MISMATCH", 400);
      if (line.received + line.damaged === 0) continue;
      if (item.receivedQuantity + item.damagedQuantity + line.received + line.damaged > item.quantity) {
        throw new AppError(`Only ${item.quantity - item.receivedQuantity - item.damagedQuantity} unit(s) remain to receive.`, "RETURN_OVER_RECEIPT", 409);
      }
      await tx.update(customerReturnItems).set({
        receivedQuantity: sql`${customerReturnItems.receivedQuantity} + ${line.received}`,
        damagedQuantity: sql`${customerReturnItems.damagedQuantity} + ${line.damaged}`,
      }).where(eq(customerReturnItems.id, item.id));
      receivedNow += line.received + line.damaged;
    }
    if (!receivedNow) throw new AppError("Record at least one received or damaged unit.", "RETURN_RECEIPT_EMPTY", 400);
    const [updated] = await tx.update(customerReturns).set({ status: "RECEIVED", receivedBy: actor.id, receivedAt: new Date(), note: input.note?.trim() || row.note, updatedAt: new Date() }).where(eq(customerReturns.id, returnId)).returning();
    if (row.refundId) await tx.update(refunds).set({ physicalStatus: "RECEIVED", updatedAt: new Date() }).where(eq(refunds.id, row.refundId));
    await audit({ actorId: actor.id, action: "customer_return.received", entityType: "customer_return", entityId: returnId, branchId: row.branchId, oldValues: { status: row.status }, newValues: { status: "RECEIVED", receivedNow }, reason: input.note }, tx);
    return updated!;
  });
}

/**
 * Restocks only after physical receipt and an explicit restock decision. Financial refunds remain
 * independent: calling this never changes the customer ledger, and refunding never calls this.
 */
export async function restockCustomerReturn(returnId: string, actor: SessionUser, scope: BranchScope) {
  return db.transaction(async (tx) => {
    const { row, order } = await lockReturnWithOrder(tx, returnId);
    assertBranch(scope, row.branchId);
    if (row.status !== "RECEIVED") throw new AppError("Only received returns can be restocked.", "RETURN_NOT_RESTOCKABLE", 409);
    if (!row.warehouseId) throw new AppError("Choose the receiving warehouse before restocking.", "RETURN_WAREHOUSE_REQUIRED", 400);
    const items = await tx.select().from(customerReturnItems).where(eq(customerReturnItems.returnId, returnId));
    const incomplete = items.find((item) => item.restock && item.receivedQuantity + item.damagedQuantity < item.quantity);
    if (incomplete) {
      throw new AppError(
        `Receive all ${incomplete.quantity} unit(s) of ${incomplete.sku} before restocking (${incomplete.receivedQuantity + incomplete.damagedQuantity} received so far).`,
        "RETURN_RECEIPT_INCOMPLETE",
        409,
      );
    }

    // Once the order's sellable stock has been returned to the pool (normally by a refund), this
    // return may only restore physical warehouse stock. Re-evaluate at execution time because
    // the refund may have been approved after this return was created; the order lock above
    // serializes that decision with the refund decision.
    const stockMode = row.stockMode === "PHYSICAL_ONLY" || order.inventoryState === "RELEASED" ? "PHYSICAL_ONLY" : "FULL";
    const variantIds = [...new Set(items.map((item) => item.variantId).filter((id): id is string => !!id))];
    const variantRows = variantIds.length
      ? await tx.select({ id: productVariants.id, productId: productVariants.productId }).from(productVariants).where(inArray(productVariants.id, variantIds))
      : [];
    const productByVariant = new Map(variantRows.map((variant) => [variant.id, variant.productId]));

    let restockedUnits = 0;
    for (const item of items) {
      if (!item.restock || !item.variantId) continue;
      const good = item.receivedQuantity;
      const damaged = item.damagedQuantity;
      if (good + damaged <= 0) continue;
      await addWarehouseStock(tx, row.warehouseId, [{ variantId: item.variantId, quantity: good + damaged, damaged }], {
        type: "RETURN",
        note: `Customer return ${row.number}`,
        actorId: actor.id,
        referenceType: "CUSTOMER_RETURN",
        referenceId: row.id,
      });
      if (stockMode === "FULL") {
        if (good > 0) {
          await applyNetworkMovementTx(tx, {
            variantId: item.variantId,
            type: "RETURN",
            quantity: good,
            physicalQuantity: good + damaged,
            warehouseId: row.warehouseId,
            branchId: row.branchId,
            orderId: row.orderId,
            referenceType: "CUSTOMER_RETURN",
            referenceId: row.id,
            transactionRef: `RETURN:${row.id}`,
            idempotencyKey: movementIdempotencyKey("customer-return", row.id, item.id),
            note: `Restocked after physical return ${row.number}`,
            actorId: actor.id,
          });
          const productId = productByVariant.get(item.variantId);
          if (productId) {
            await tx.update(products).set({ soldCount: sql`greatest(${products.soldCount} - ${good}, 0)` }).where(eq(products.id, productId));
          }
        } else if (damaged > 0) {
          await applyNetworkMovementTx(tx, {
            variantId: item.variantId,
            type: "DAMAGE",
            quantity: 0,
            physicalQuantity: damaged,
            warehouseId: row.warehouseId,
            branchId: row.branchId,
            orderId: row.orderId,
            referenceType: "CUSTOMER_RETURN",
            referenceId: row.id,
            transactionRef: `RETURN:${row.id}`,
            idempotencyKey: movementIdempotencyKey("customer-return-damaged", row.id, item.id),
            note: `Damaged return received on ${row.number}`,
            actorId: actor.id,
          });
        }
      } else {
        // The refund already changed the network sellable counter. Record the warehouse movement
        // for traceability and reconciliation without applying it to the network a second time.
        await applyNetworkMovementTx(tx, {
          variantId: item.variantId,
          type: good > 0 ? "RETURN" : "DAMAGE",
          quantity: 0,
          physicalQuantity: good + damaged,
          warehouseId: row.warehouseId,
          branchId: row.branchId,
          orderId: row.orderId,
          referenceType: "CUSTOMER_RETURN",
          referenceId: row.id,
          transactionRef: `RETURN:${row.id}`,
          idempotencyKey: movementIdempotencyKey("customer-return-physical", row.id, item.id),
          note: `Physical return ${row.number}; sellable stock was already restored by the refund`,
          actorId: actor.id,
          effect: "NONE",
        });
      }
      await tx.update(customerReturnItems).set({ restockedQuantity: good }).where(eq(customerReturnItems.id, item.id));
      restockedUnits += good;
    }
    const now = new Date();
    const [updated] = await tx
      .update(customerReturns)
      .set({ status: "RESTOCKED", stockMode, restockedBy: actor.id, restockedAt: now, updatedAt: now })
      .where(eq(customerReturns.id, returnId))
      .returning();
    if (row.refundId) await tx.update(refunds).set({ physicalStatus: "RESTOCKED", restockedAt: now, restockedBy: actor.id }).where(eq(refunds.id, row.refundId));
    await audit({
      actorId: actor.id,
      action: "customer_return.restocked",
      entityType: "customer_return",
      entityId: returnId,
      branchId: row.branchId,
      oldValues: { status: row.status, stockMode: row.stockMode },
      newValues: { status: "RESTOCKED", stockMode, restockedUnits, networkQuantity: stockMode === "FULL" ? restockedUnits : 0 },
    }, tx);
    return updated!;
  });
}

export async function rejectCustomerReturn(returnId: string, actor: SessionUser, scope: BranchScope, reason: string) {
  if (reason.trim().length < 3) throw new AppError("Give a reason for rejecting the return.", "RETURN_REASON_REQUIRED", 400);
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(customerReturns).where(eq(customerReturns.id, returnId)).for("update").limit(1);
    if (!row) throw new AppError("Return not found.", "RETURN_NOT_FOUND", 404);
    assertBranch(scope, row.branchId);
    if (row.status === "RESTOCKED") throw new AppError("A restocked return cannot be rejected.", "RETURN_NOT_REJECTABLE", 409);
    const [updated] = await tx.update(customerReturns).set({ status: "REJECTED", note: reason.trim(), updatedAt: new Date() }).where(eq(customerReturns.id, returnId)).returning();
    await audit({ actorId: actor.id, action: "customer_return.rejected", entityType: "customer_return", entityId: returnId, branchId: row.branchId, oldValues: { status: row.status }, newValues: { status: "REJECTED" }, reason }, tx);
    return updated!;
  });
}

export async function listCustomerReturns(scope: BranchScope, opts: { status?: string; orderId?: string } = {}) {
  const conditions = [];
  if (opts.status) conditions.push(eq(customerReturns.status, opts.status as typeof customerReturns.$inferSelect.status));
  if (opts.orderId) conditions.push(eq(customerReturns.orderId, opts.orderId));
  if (!scope.unrestricted) {
    conditions.push(scope.branchIds.length
      ? or(inArray(customerReturns.branchId, scope.branchIds), isNull(customerReturns.branchId))
      : isNull(customerReturns.branchId));
  }
  return db.select({ return: customerReturns, orderNumber: orders.number, customerName: orders.customerName }).from(customerReturns).innerJoin(orders, eq(orders.id, customerReturns.orderId)).where(and(...conditions)).orderBy(asc(customerReturns.createdAt)).limit(500);
}

export async function getCustomerReturn(returnId: string) {
  const [row] = await db.select().from(customerReturns).where(eq(customerReturns.id, returnId)).limit(1);
  if (!row) return null;
  const items = await db.select().from(customerReturnItems).where(eq(customerReturnItems.returnId, returnId));
  return { ...row, items };
}

export { baseAmountFor };
