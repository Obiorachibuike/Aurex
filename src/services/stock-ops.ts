import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/db";
import {
  inventory,
  inventoryMovements,
  inventoryValuationRuns,
  orderItems,
  productVariants,
  products,
  stockAdjustments,
  stockTransferItems,
  stockTransfers,
  users,
  warehouses,
  warehouseStock,
} from "@/db/schema";
import { randomToken } from "@/lib/crypto";
import { AppError } from "@/lib/errors";
import { audit } from "./audit";
import { applyNetworkMovementTx, movementIdempotencyKey, recordInventoryMovementTx } from "./inventory-ledger";
import { applyLocationStockTx } from "./warehouse-ops";

/**
 * Physical stock operations by location.
 *
 * Two ledgers are maintained and they mean different things:
 *  - `inventory`  — the network-wide *sellable* counter the storefront and POS reserve against.
 *  - `warehouse_stock` — the physical balance of one warehouse (on hand / reserved / damaged).
 *
 * Rules implemented here:
 *  - A transfer moves units between locations. The network total is unchanged, so `inventory`
 *    is NOT touched by a transfer.
 *  - Receiving new goods, and damage/loss/count adjustments, change both ledgers.
 *  - Available stock at a location is always `on_hand − reserved − damaged`.
 */

/* ─────────────────────────── Warehouse stock primitives ─────────────────────────── */

export type StockDelta = { variantId: string; quantity: number; productName?: string };

async function ensureStockRow(tx: DbOrTx, warehouseId: string, variantId: string) {
  await tx.insert(warehouseStock).values({ warehouseId, variantId }).onConflictDoNothing();
}

/** Adds units to a warehouse. `damaged` units are recorded separately and never become available. */
export async function addWarehouseStock(
  tx: DbOrTx,
  warehouseId: string,
  lines: { variantId: string; quantity: number; damaged?: number; locationId?: string; batchId?: string | null }[],
  meta: { type: "RECEIVE" | "RETURN" | "ADJUST" | "TRANSFER_IN"; note: string; actorId: string | null; orderId?: string | null; referenceType?: string; referenceId?: string },
) {
  for (const line of [...lines].sort((a, b) => a.variantId.localeCompare(b.variantId))) {
    const damaged = Math.max(0, line.damaged ?? 0);
    const good = Math.max(0, line.quantity - damaged);
    await ensureStockRow(tx, warehouseId, line.variantId);
    const [row] = await tx
      .update(warehouseStock)
      .set({ onHand: sql`${warehouseStock.onHand} + ${good + damaged}`, damaged: sql`${warehouseStock.damaged} + ${damaged}` })
      .where(and(eq(warehouseStock.warehouseId, warehouseId), eq(warehouseStock.variantId, line.variantId)))
      .returning();
    if (!row) throw new AppError(`Stock record for warehouse could not be created.`, "WAREHOUSE_STOCK_ROW_MISSING", 500);
    if (good + damaged !== 0) {
      if (line.locationId) {
        await applyLocationStockTx(tx, warehouseId, {
          variantId: line.variantId,
          locationId: line.locationId,
          quantity: good + damaged,
          damaged,
          batchId: line.batchId ?? null,
          referenceType: meta.referenceType ?? null,
          referenceId: meta.referenceId ?? null,
          note: meta.note,
        }, meta.actorId, false);
      }
    }
  }
}

/**
 * Removes sellable units from a warehouse. Fails loudly when the location cannot cover the
 * request — a shortage is a conflict a human must resolve, never a silent negative.
 */
export async function removeWarehouseStock(
  tx: DbOrTx,
  warehouseId: string,
  lines: StockDelta[],
  _meta: { type: "SALE" | "TRANSFER_OUT" | "ADJUST"; note: string; actorId: string | null; orderId?: string | null },
) {
  for (const line of [...lines].sort((a, b) => a.variantId.localeCompare(b.variantId))) {
    await ensureStockRow(tx, warehouseId, line.variantId);
    // Read-and-check before writing: the table carries a non-negative CHECK, so subtracting first
    // would surface as a raw constraint violation instead of an actionable shortage error.
    const [current] = await tx
      .select()
      .from(warehouseStock)
      .where(and(eq(warehouseStock.warehouseId, warehouseId), eq(warehouseStock.variantId, line.variantId)))
      .for("update")
      .limit(1);
    if (!current) throw new AppError("That warehouse has no stock record for this product.", "WAREHOUSE_STOCK_ROW_MISSING", 404);
    const available = Math.max(0, current.onHand - current.reserved - current.damaged);
    if (line.quantity > available) {
      throw new AppError(
        `${line.productName ?? "This product"} only has ${available} available unit(s) at this location.`,
        "WAREHOUSE_INSUFFICIENT_STOCK",
        409,
        { available },
        { category: "INVENTORY", retryable: false, action: "Reduce the quantity or transfer stock into this location first." },
      );
    }
    await tx
      .update(warehouseStock)
      .set({ onHand: sql`${warehouseStock.onHand} - ${line.quantity}` })
      .where(and(eq(warehouseStock.warehouseId, warehouseId), eq(warehouseStock.variantId, line.variantId)));
  }
}

export async function markWarehouseStockDamaged(tx: DbOrTx, warehouseId: string, variantId: string, quantity: number, _meta: { note: string; actorId: string | null }) {
  if (quantity <= 0) return;
  const [current] = await tx
    .select()
    .from(warehouseStock)
    .where(and(eq(warehouseStock.warehouseId, warehouseId), eq(warehouseStock.variantId, variantId)))
    .for("update")
    .limit(1);
  if (!current) throw new AppError("That warehouse has no stock record for this product.", "WAREHOUSE_STOCK_ROW_MISSING", 404);
  const available = current.onHand - current.reserved - current.damaged;
  if (quantity > available) {
    throw new AppError(`Only ${Math.max(0, available)} unit(s) are available to mark damaged at this warehouse.`, "WAREHOUSE_INSUFFICIENT_STOCK", 409, { available: Math.max(0, available) });
  }
  const [row] = await tx
    .update(warehouseStock)
    .set({ damaged: sql`${warehouseStock.damaged} + ${quantity}` })
    .where(and(eq(warehouseStock.warehouseId, warehouseId), eq(warehouseStock.variantId, variantId)))
    .returning();
  if (!row) throw new AppError("That warehouse has no stock record for this product.", "WAREHOUSE_STOCK_ROW_MISSING", 404);
}

/* ─────────────────────────── Stock transfers ─────────────────────────── */

function transferReference() {
  const d = new Date();
  const stamp = `${String(d.getUTCFullYear()).slice(-2)}${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  return `TRF-${stamp}-${randomToken(4).replace(/[^A-Za-z0-9]/g, "").slice(0, 6).toUpperCase()}`;
}

export const transferRequestSchema = z.object({
  fromWarehouseId: z.string().uuid(),
  toWarehouseId: z.string().uuid(),
  note: z.string().trim().max(500).optional(),
  lines: z.array(z.object({ variantId: z.string().uuid(), quantity: z.number().int().min(1).max(100_000) })).min(1).max(100),
  submitForApproval: z.boolean().default(true),
});

export async function createTransfer(raw: unknown, actorId: string | null) {
  const v = transferRequestSchema.parse(raw);
  if (v.fromWarehouseId === v.toWarehouseId) {
    throw new AppError("The source and destination locations must be different.", "TRANSFER_SAME_LOCATION", 400);
  }
  const [from] = await db.select().from(warehouses).where(and(eq(warehouses.id, v.fromWarehouseId), eq(warehouses.isActive, true))).limit(1);
  const [to] = await db.select().from(warehouses).where(and(eq(warehouses.id, v.toWarehouseId), eq(warehouses.isActive, true))).limit(1);
  if (!from || !to) throw new AppError("One of the selected locations is inactive or does not exist.", "WAREHOUSE_NOT_FOUND", 404);

  return db.transaction(async (tx) => {
    const [transfer] = await tx
      .insert(stockTransfers)
      .values({
        reference: transferReference(),
        fromWarehouseId: v.fromWarehouseId,
        toWarehouseId: v.toWarehouseId,
        status: v.submitForApproval ? "PENDING_APPROVAL" : "DRAFT",
        note: v.note || null,
        requestedBy: actorId,
        createdBy: actorId,
      })
      .returning();
    const variants = await tx.select({ id: productVariants.id, name: productVariants.name }).from(productVariants).where(inArray(productVariants.id, v.lines.map((l) => l.variantId)));
    const byId = new Map(variants.map((x) => [x.id, x]));
    for (const line of v.lines) {
      if (!byId.has(line.variantId)) throw new AppError("One of the selected products no longer exists.", "VARIANT_NOT_FOUND", 404);
    }
    const items = await tx
      .insert(stockTransferItems)
      .values(v.lines.map((l) => ({ transferId: transfer!.id, variantId: l.variantId, quantity: l.quantity })))
      .returning();
    await audit({ actorId, action: v.submitForApproval ? "stock_transfer.request" : "stock_transfer.draft", entityType: "stock_transfer", entityId: transfer!.id, metadata: { reference: transfer!.reference, from: from.code, to: to.code, lines: v.lines.length } }, tx);
    return { ...transfer!, items };
  });
}

export async function listTransfers(status?: string) {
  const rows = await db
    .select({
      id: stockTransfers.id,
      reference: stockTransfers.reference,
      status: stockTransfers.status,
      note: stockTransfers.note,
      fromName: sql<string>`fw.name`,
      fromCode: sql<string>`fw.code`,
      toName: sql<string>`tw.name`,
      toCode: sql<string>`tw.code`,
      requestedBy: users.name,
      createdAt: stockTransfers.createdAt,
      receivedAt: stockTransfers.receivedAt,
      lineCount: sql<number>`(select count(*)::int from ${stockTransferItems} sti where sti.transfer_id = ${stockTransfers.id})`,
      units: sql<number>`coalesce((select sum(sti.quantity)::int from ${stockTransferItems} sti where sti.transfer_id = ${stockTransfers.id}), 0)`,
      receivedUnits: sql<number>`coalesce((select sum(sti.received_quantity)::int from ${stockTransferItems} sti where sti.transfer_id = ${stockTransfers.id}), 0)`,
    })
    .from(stockTransfers)
    .innerJoin(sql`warehouses fw`, sql`fw.id = ${stockTransfers.fromWarehouseId}`)
    .innerJoin(sql`warehouses tw`, sql`tw.id = ${stockTransfers.toWarehouseId}`)
    .leftJoin(users, eq(users.id, stockTransfers.requestedBy))
    .where(status && status !== "ALL" ? eq(stockTransfers.status, status as never) : undefined)
    .orderBy(desc(stockTransfers.createdAt))
    .limit(100);
  return rows;
}

async function loadTransfer(tx: DbOrTx, id: string) {
  const [transfer] = await tx.select().from(stockTransfers).where(eq(stockTransfers.id, id)).for("update").limit(1);
  if (!transfer) throw new AppError("That stock transfer no longer exists.", "TRANSFER_NOT_FOUND", 404);
  const items = await tx
    .select({
      id: stockTransferItems.id,
      variantId: stockTransferItems.variantId,
      quantity: stockTransferItems.quantity,
      receivedQuantity: stockTransferItems.receivedQuantity,
      damagedQuantity: stockTransferItems.damagedQuantity,
      sku: productVariants.sku,
      productName: sql<string>`p.name`,
      variantName: productVariants.name,
    })
    .from(stockTransferItems)
    .innerJoin(productVariants, eq(productVariants.id, stockTransferItems.variantId))
    .innerJoin(sql`products p`, sql`p.id = ${productVariants.productId}`)
    .where(eq(stockTransferItems.transferId, id));
  const [fromWarehouse, toWarehouse] = await Promise.all([
    tx.select({ branchId: warehouses.branchId }).from(warehouses).where(eq(warehouses.id, transfer.fromWarehouseId)).limit(1),
    tx.select({ branchId: warehouses.branchId }).from(warehouses).where(eq(warehouses.id, transfer.toWarehouseId)).limit(1),
  ]);
  return {
    transfer: { ...transfer, fromBranchId: fromWarehouse[0]?.branchId ?? null, toBranchId: toWarehouse[0]?.branchId ?? null },
    items,
  };
}

export async function getTransfer(id: string) {
  return db.transaction(async (tx) => loadTransfer(tx, id));
}

export async function approveTransfer(id: string, actorId: string | null, approve: boolean, reason?: string) {
  return db.transaction(async (tx) => {
    const { transfer } = await loadTransfer(tx, id);
    if (transfer.status !== "PENDING_APPROVAL") {
      throw new AppError(`This transfer is ${transfer.status.toLowerCase()} and can no longer be approved.`, "TRANSFER_NOT_APPROVABLE", 409);
    }
    const [row] = await tx
      .update(stockTransfers)
      .set(approve ? { status: "APPROVED", approvedBy: actorId, approvedAt: new Date() } : { status: "REJECTED", approvedBy: actorId, approvedAt: new Date(), rejectedReason: reason || "No reason given" })
      .where(eq(stockTransfers.id, id))
      .returning();
    await audit({ actorId, action: approve ? "stock_transfer.approve" : "stock_transfer.reject", entityType: "stock_transfer", entityId: id, metadata: { reference: transfer.reference, reason } }, tx);
    return row!;
  });
}

/** Dispatch moves the units out of the source location and puts them in transit. */
export async function dispatchTransfer(id: string, actorId: string | null) {
  return db.transaction(async (tx) => {
    const { transfer, items } = await loadTransfer(tx, id);
    if (transfer.status !== "APPROVED") {
      throw new AppError("Only an approved transfer can be dispatched.", "TRANSFER_NOT_DISPATCHABLE", 409);
    }
    await removeWarehouseStock(
      tx,
      transfer.fromWarehouseId,
      items.map((i) => ({ variantId: i.variantId, quantity: i.quantity, productName: i.productName })),
      { type: "TRANSFER_OUT", note: `Transferred out on ${transfer.reference}`, actorId },
    );
    for (const item of items) {
      await recordInventoryMovementTx(tx, {
        variantId: item.variantId,
        type: "TRANSFER",
        quantity: 0,
        physicalQuantity: -item.quantity,
        warehouseId: transfer.fromWarehouseId,
        branchId: transfer.fromBranchId ?? null,
        transferId: transfer.id,
        referenceType: "STOCK_TRANSFER",
        referenceId: transfer.id,
        transactionRef: `TRANSFER:${transfer.id}`,
        idempotencyKey: movementIdempotencyKey("transfer-out", transfer.id, item.id),
        note: `Dispatched on ${transfer.reference} — in transit`,
        actorId,
        effect: "NONE",
      });
    }
    const [row] = await tx.update(stockTransfers).set({ status: "IN_TRANSIT", dispatchedAt: new Date(), dispatchedBy: actorId }).where(eq(stockTransfers.id, id)).returning();
    await audit({ actorId, action: "stock_transfer.dispatch", entityType: "stock_transfer", entityId: id, metadata: { reference: transfer.reference } }, tx);
    return row!;
  });
}

export const transferReceiptSchema = z.object({
  lines: z
    .array(z.object({ itemId: z.string().uuid(), received: z.number().int().min(0), damaged: z.number().int().min(0).default(0) }))
    .min(1)
    .max(100),
  note: z.string().trim().max(500).optional(),
});

/**
 * Confirms receipt at the destination. Received units become available there; damaged units are
 * recorded as damaged stock. Anything not received stays in transit so a follow-up receipt can
 * close the transfer — partial receipts never silently lose units.
 */
export async function receiveTransfer(id: string, raw: unknown, actorId: string | null) {
  const v = transferReceiptSchema.parse(raw);
  return db.transaction(async (tx) => {
    const { transfer, items } = await loadTransfer(tx, id);
    if (transfer.status !== "IN_TRANSIT" && transfer.status !== "PARTIALLY_RECEIVED") {
      throw new AppError("Only a dispatched transfer can be received.", "TRANSFER_NOT_RECEIVABLE", 409);
    }
    const byId = new Map(items.map((i) => [i.id, i]));
    let receivedUnits = 0;
    let damagedUnits = 0;
    let outstanding = 0;
    for (const line of v.lines) {
      const item = byId.get(line.itemId);
      if (!item) throw new AppError("One of the receipt lines does not belong to this transfer.", "TRANSFER_LINE_MISMATCH", 400);
      if (line.received + line.damaged === 0) continue;
      if (item.receivedQuantity + item.damagedQuantity + line.received + line.damaged > item.quantity) {
        throw new AppError(
          `${item.productName} has only ${item.quantity - item.receivedQuantity - item.damagedQuantity} unit(s) still in transit.`,
          "TRANSFER_OVER_RECEIPT",
          400,
        );
      }
      await tx
        .update(stockTransferItems)
        .set({ receivedQuantity: sql`${stockTransferItems.receivedQuantity} + ${line.received}`, damagedQuantity: sql`${stockTransferItems.damagedQuantity} + ${line.damaged}` })
        .where(eq(stockTransferItems.id, line.itemId));
      const receiptEventId = crypto.randomUUID();
      if (line.received + line.damaged > 0) {
        await addWarehouseStock(tx, transfer.toWarehouseId, [{ variantId: item.variantId, quantity: line.received + line.damaged, damaged: line.damaged }], {
          type: "TRANSFER_IN",
          note: `Received on ${transfer.reference}`,
          actorId,
        });
      }
      if (line.received > 0) {
        const [outbound] = await tx.select({ id: inventoryMovements.id }).from(inventoryMovements).where(eq(inventoryMovements.idempotencyKey, movementIdempotencyKey("transfer-out", transfer.id, item.id))).limit(1);
        await recordInventoryMovementTx(tx, {
          variantId: item.variantId,
          type: "TRANSFER",
          quantity: 0,
          physicalQuantity: line.received,
          warehouseId: transfer.toWarehouseId,
          branchId: transfer.toBranchId ?? null,
          transferId: transfer.id,
          counterpartMovementId: outbound?.id ?? null,
          referenceType: "STOCK_TRANSFER",
          referenceId: transfer.id,
          transactionRef: `TRANSFER:${transfer.id}`,
          idempotencyKey: movementIdempotencyKey("transfer-in", transfer.id, item.id, receiptEventId),
          note: `Received on ${transfer.reference}`,
          actorId,
          effect: "NONE",
        });
      }
      // A transfer never changes the network sellable total, but units that arrive damaged stop being
      // sellable. The physical units are recorded at the destination, while sellable stock drops.
      if (line.damaged > 0) {
        await applyNetworkMovementTx(tx, {
          variantId: item.variantId,
          type: "DAMAGE",
          quantity: -line.damaged,
          physicalQuantity: line.damaged,
          warehouseId: transfer.toWarehouseId,
          branchId: transfer.toBranchId ?? null,
          transferId: transfer.id,
          referenceType: "STOCK_TRANSFER",
          referenceId: transfer.id,
          transactionRef: `TRANSFER:${transfer.id}`,
          idempotencyKey: movementIdempotencyKey("transfer-damaged", transfer.id, item.id, receiptEventId),
          note: `${line.damaged} damaged unit(s) on ${transfer.reference}`,
          actorId,
        });
      }
      receivedUnits += line.received;
      damagedUnits += line.damaged;
    }

    const [updatedItems] = await Promise.all([
      tx.select({ quantity: stockTransferItems.quantity, received: stockTransferItems.receivedQuantity, damaged: stockTransferItems.damagedQuantity }).from(stockTransferItems).where(eq(stockTransferItems.transferId, id)),
    ]);
    for (const it of updatedItems) outstanding += Math.max(0, it.quantity - it.received - it.damaged);

    const status = outstanding === 0 ? "RECEIVED" : "PARTIALLY_RECEIVED";
    const [row] = await tx
      .update(stockTransfers)
      .set({ status, receivedAt: outstanding === 0 ? new Date() : transfer.receivedAt, receivedBy: actorId, completedAt: outstanding === 0 ? new Date() : transfer.completedAt })
      .where(eq(stockTransfers.id, id))
      .returning();
    await audit(
      {
        actorId,
        action: "stock_transfer.receive",
        entityType: "stock_transfer",
        entityId: id,
        metadata: { reference: transfer.reference, receivedUnits, damagedUnits, outstandingUnits: outstanding, status },
      },
      tx,
    );
    return { transfer: row!, receivedUnits, damagedUnits, outstandingUnits: outstanding };
  });
}

export async function cancelTransfer(id: string, actorId: string | null, reason?: string) {
  return db.transaction(async (tx) => {
    const { transfer, items } = await loadTransfer(tx, id);
    if (transfer.status === "IN_TRANSIT" || transfer.status === "RECEIVED") {
      throw new AppError("A dispatched or received transfer cannot be cancelled. Record the receipt and adjust stock instead.", "TRANSFER_NOT_CANCELLABLE", 409);
    }
    const [row] = await tx.update(stockTransfers).set({ status: "CANCELLED", rejectedReason: reason || null }).where(eq(stockTransfers.id, id)).returning();
    await audit({ actorId, action: "stock_transfer.cancel", entityType: "stock_transfer", entityId: id, metadata: { reference: transfer.reference, lines: items.length, reason } }, tx);
    return row!;
  });
}

/* ─────────────────────────── Stock adjustments (audited) ─────────────────────────── */

export const stockAdjustmentSchema = z.object({
  variantId: z.string().uuid(),
  warehouseId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  type: z.enum(["DAMAGE", "LOSS", "COUNT", "CORRECTION", "RETURN", "WRITE_OFF"]),
  /** Signed for COUNT/CORRECTION; forced negative for DAMAGE/LOSS/WRITE_OFF. */
  quantityDelta: z.number().int().min(-1_000_000).max(1_000_000),
  reason: z.string().trim().min(3).max(300),
  referenceType: z.string().trim().max(40).optional(),
  referenceId: z.string().trim().max(80).optional(),
});

/**
 * Records a stock change with previous/new quantity, reason, location and actor, and keeps the
 * sellable counter and the location ledger consistent. Posted inside one transaction.
 */
export async function adjustStockWithAudit(raw: unknown, actorId: string | null) {
  const v = stockAdjustmentSchema.parse(raw);
  const forcesNegative = v.type === "DAMAGE" || v.type === "LOSS" || v.type === "WRITE_OFF";
  const delta = forcesNegative ? -Math.abs(v.quantityDelta) : v.quantityDelta;
  if (delta === 0) throw new AppError("Enter a non-zero quantity change.", "ADJUSTMENT_ZERO", 400);

  return db.transaction(async (tx) => {
    const [variant] = await tx.select({ id: productVariants.id, name: productVariants.name }).from(productVariants).where(eq(productVariants.id, v.variantId)).limit(1);
    if (!variant) throw new AppError("That product variant no longer exists.", "VARIANT_NOT_FOUND", 404);

    await tx.insert(inventory).values({ variantId: v.variantId }).onConflictDoNothing();
    const [inv] = await tx.select().from(inventory).where(eq(inventory.variantId, v.variantId)).for("update").limit(1);
    const previous = inv?.onHand ?? 0;
    const next = previous + delta;
    if (next < 0) throw new AppError(`Stock cannot go below zero — only ${previous} unit(s) are on hand.`, "ADJUSTMENT_NEGATIVE_STOCK", 400);
    if (next < (inv?.reserved ?? 0)) {
      throw new AppError(`${inv?.reserved ?? 0} unit(s) are reserved by unpaid orders; stock cannot go below that.`, "ADJUSTMENT_BELOW_RESERVED", 409);
    }
    // Physical and sellable counters both drop for damage/loss/write-offs. Damage is additionally
    // flagged at the warehouse so staff can identify the affected units.
    const physicalDelta = v.warehouseId ? delta : 0;
    await applyNetworkMovementTx(tx, {
      variantId: v.variantId,
      type: v.type === "RETURN" ? "RETURN" : v.type,
      quantity: delta,
      physicalQuantity: physicalDelta,
      warehouseId: v.warehouseId ?? null,
      branchId: v.branchId ?? null,
      referenceType: v.referenceType ?? "STOCK_ADJUSTMENT",
      referenceId: v.referenceId ?? null,
      idempotencyKey: movementIdempotencyKey("stock-adjustment", v.variantId, Date.now(), Math.random()),
      note: `${v.type}: ${v.reason}`,
      actorId,
    });

    if (v.warehouseId) {
      if (delta > 0) {
        await addWarehouseStock(tx, v.warehouseId, [{ variantId: v.variantId, quantity: delta }], { type: "ADJUST", note: `${v.type}: ${v.reason}`, actorId });
      } else if (v.type === "DAMAGE") {
        await removeWarehouseStock(tx, v.warehouseId, [{ variantId: v.variantId, quantity: -delta, productName: variant.name }], { type: "ADJUST", note: `${v.type}: ${v.reason}`, actorId });
        await markWarehouseStockDamaged(tx, v.warehouseId, v.variantId, -delta, { note: `${v.type}: ${v.reason}`, actorId });
      } else {
        await removeWarehouseStock(tx, v.warehouseId, [{ variantId: v.variantId, quantity: -delta, productName: variant.name }], { type: "ADJUST", note: `${v.type}: ${v.reason}`, actorId });
      }
    }

    const [row] = await tx
      .insert(stockAdjustments)
      .values({
        variantId: v.variantId,
        warehouseId: v.warehouseId ?? null,
        branchId: v.branchId ?? null,
        type: v.type,
        quantityDelta: delta,
        previousQuantity: previous,
        newQuantity: next,
        reason: v.reason,
        referenceType: v.referenceType ?? null,
        referenceId: v.referenceId ?? null,
        actorId,
      })
      .returning();
    await audit({ actorId, action: "stock.adjust", entityType: "stock_adjustment", entityId: row!.id, metadata: { variantId: v.variantId, type: v.type, from: previous, to: next, reason: v.reason } }, tx);
    return row!;
  });
}

export async function listStockAdjustments(limit = 100) {
  return db
    .select({
      id: stockAdjustments.id,
      type: stockAdjustments.type,
      quantityDelta: stockAdjustments.quantityDelta,
      previousQuantity: stockAdjustments.previousQuantity,
      newQuantity: stockAdjustments.newQuantity,
      reason: stockAdjustments.reason,
      createdAt: stockAdjustments.createdAt,
      sku: productVariants.sku,
      productName: sql<string>`p.name`,
      warehouseName: warehouses.name,
      actorName: users.name,
    })
    .from(stockAdjustments)
    .innerJoin(productVariants, eq(productVariants.id, stockAdjustments.variantId))
    .innerJoin(sql`products p`, sql`p.id = ${productVariants.productId}`)
    .leftJoin(warehouses, eq(warehouses.id, stockAdjustments.warehouseId))
    .leftJoin(users, eq(users.id, stockAdjustments.actorId))
    .orderBy(desc(stockAdjustments.createdAt))
    .limit(Math.min(Math.max(limit, 1), 500));
}

/** Movement history for a variant — the audit trail behind every quantity. */
export async function getMovementHistory(variantId: string, limit = 100) {
  return db
    .select({
      id: inventoryMovements.id,
      type: inventoryMovements.type,
      quantity: inventoryMovements.quantity,
      note: inventoryMovements.note,
      createdAt: inventoryMovements.createdAt,
      warehouseName: warehouses.name,
      actorName: users.name,
    })
    .from(inventoryMovements)
    .leftJoin(warehouses, eq(warehouses.id, inventoryMovements.warehouseId))
    .leftJoin(users, eq(users.id, inventoryMovements.actorId))
    .where(eq(inventoryMovements.variantId, variantId))
    .orderBy(desc(inventoryMovements.createdAt))
    .limit(Math.min(Math.max(limit, 1), 500));
}

/* ─────────────────────────── Inventory valuation ─────────────────────────── */

/**
 * Weighted-average costing.
 *
 * `product_variants.cost_price` holds the current weighted-average unit cost, updated on every
 * goods receipt. Valuation is therefore `on_hand × weighted-average cost` and never mixes methods.
 * Retail value is shown for reference only (it is not an accounting figure).
 */
export async function runInventoryValuation(actorId: string | null, branchId?: string | null) {
  const scopeSql = branchId
    ? sql`and exists (select 1 from ${warehouseStock} ws join ${warehouses} w on w.id = ws.warehouse_id where ws.variant_id = ${productVariants.id} and w.branch_id = ${branchId}::uuid)`
    : undefined;

  const rows = await db
    .select({
      variantId: productVariants.id,
      sku: productVariants.sku,
      productName: sql<string>`p.name`,
      onHand: sql<number>`coalesce(${inventory.onHand}, 0)::int`,
      costPrice: sql<number>`coalesce(${productVariants.costPrice}, 0)::int`,
      retailPrice: productVariants.retailPrice,
    })
    .from(productVariants)
    .innerJoin(sql`products p`, sql`p.id = ${productVariants.productId}`)
    .leftJoin(inventory, eq(inventory.variantId, productVariants.id))
    .where(and(sql`${productVariants.deletedAt} is null`, scopeSql))
    .orderBy(asc(sql`p.name`));

  const totalUnits = rows.reduce((s, r) => s + r.onHand, 0);
  const totalCost = rows.reduce((s, r) => s + r.onHand * r.costPrice, 0);
  const totalRetail = rows.reduce((s, r) => s + r.onHand * r.retailPrice, 0);

  const [run] = await db
    .insert(inventoryValuationRuns)
    .values({ method: "WEIGHTED_AVERAGE", branchId: branchId ?? null, totalUnits, totalCost, totalRetail, lines: rows.length, generatedBy: actorId })
    .returning();

  return {
    run: run!,
    totals: { totalUnits, totalCost, totalRetail, potentialGrossProfit: totalRetail - totalCost },
    lines: rows
      .map((r) => ({ ...r, costValue: r.onHand * r.costPrice, retailValue: r.onHand * r.retailPrice, marginBps: r.retailPrice > 0 ? Math.round(((r.retailPrice - r.costPrice) / r.retailPrice) * 10_000) : 0 }))
      .sort((a, b) => b.costValue - a.costValue),
  };
}

export async function listValuationRuns(limit = 20) {
  return db
    .select({
      id: inventoryValuationRuns.id,
      method: inventoryValuationRuns.method,
      totalUnits: inventoryValuationRuns.totalUnits,
      totalCost: inventoryValuationRuns.totalCost,
      totalRetail: inventoryValuationRuns.totalRetail,
      lines: inventoryValuationRuns.lines,
      createdAt: inventoryValuationRuns.createdAt,
      generatedBy: users.name,
    })
    .from(inventoryValuationRuns)
    .leftJoin(users, eq(users.id, inventoryValuationRuns.generatedBy))
    .orderBy(desc(inventoryValuationRuns.createdAt))
    .limit(limit);
}

/** Updates the weighted-average cost when goods are received at a known unit cost. */
export async function applyWeightedAverageCost(tx: DbOrTx, variantId: string, receivedQty: number, unitCost: number) {
  if (receivedQty <= 0 || unitCost <= 0) return;
  const [variant] = await tx.select({ costPrice: productVariants.costPrice }).from(productVariants).where(eq(productVariants.id, variantId)).limit(1);
  if (!variant) return;
  const [inv] = await tx.select({ onHand: inventory.onHand }).from(inventory).where(eq(inventory.variantId, variantId)).limit(1);
  const existingQty = Math.max(0, inv?.onHand ?? 0);
  const existingCost = variant.costPrice ?? 0;
  // Weighted average over integer arithmetic, rounded to the nearest kobo.
  const nextCost = Math.round((existingQty * existingCost + receivedQty * unitCost) / (existingQty + receivedQty));
  await tx.update(productVariants).set({ costPrice: nextCost }).where(eq(productVariants.id, variantId));
}

/** Restocks sold units back into the sellable pool (used by counter refunds). */
export async function restockToSellablePool(tx: DbOrTx, orderId: string, actorId: string | null) {
  const lines = await tx.select({ variantId: orderItems.variantId, quantity: orderItems.quantity, productName: orderItems.productName, productId: orderItems.productId }).from(orderItems).where(eq(orderItems.orderId, orderId));
  for (const l of lines) {
    if (!l.variantId) continue;
    const movement = await applyNetworkMovementTx(tx, {
      variantId: l.variantId,
      type: "RETURN",
      quantity: l.quantity,
      physicalQuantity: l.quantity,
      orderId,
      actorId,
      note: "Restocked after refund",
      referenceType: "ORDER",
      referenceId: orderId,
      transactionRef: `ORDER:${orderId}`,
      idempotencyKey: movementIdempotencyKey("refund-restock", orderId, l.variantId),
    });
    if (movement.inserted && l.productId) await tx.update(products).set({ soldCount: sql`greatest(${products.soldCount} - ${l.quantity}, 0)` }).where(eq(products.id, l.productId));
  }
}
