import { and, desc, eq, sql } from "drizzle-orm";
import { db, type DbOrTx } from "@/db";
import {
  inventory,
  inventoryMovements,
  inventoryOpeningBalances,
  inventoryReconciliationItems,
  inventoryReconciliationRuns,
  productVariants,
  products,
  warehouseStock,
  warehouses,
} from "@/db/schema";
import { AppError } from "@/lib/errors";

export type MovementType = typeof inventoryMovements.$inferInsert.type;

export type MovementInput = {
  variantId: string;
  type: MovementType;
  /** Signed effect on the network sellable ledger. */
  quantity: number;
  /** Signed effect on physical stock at the named warehouse/branch. */
  physicalQuantity?: number;
  warehouseId?: string | null;
  locationId?: string | null;
  branchId?: string | null;
  orderId?: string | null;
  transferId?: string | null;
  counterpartMovementId?: string | null;
  referenceType?: string | null;
  referenceId?: string | null;
  transactionRef?: string | null;
  idempotencyKey?: string | null;
  unitCost?: number | null;
  note?: string | null;
  actorId?: string | null;
  /** Network counter affected by this row. NONE is for reservation markers/audits. */
  effect?: "ON_HAND" | "RESERVED" | "NONE";
  /** Simultaneous change to reserved units; used when a reservation becomes a sale. */
  reservedDelta?: number;
  /** Use the caller's already-written inventory row when it is not being updated here. */
  beforeQuantity?: number | null;
  afterQuantity?: number | null;
};

export function movementIdempotencyKey(...parts: (string | number | null | undefined)[]): string {
  return parts.map((p) => String(p ?? "-")).join(":").slice(0, 180);
}

/**
 * Appends one immutable movement. When an idempotency key is supplied, the unique index makes a
 * repeated delivery/retry return the original row instead of posting a second movement.
 *
 * The caller is responsible for updating warehouse stock, but network `inventory` changes should
 * be made through `applyNetworkEffectTx` so the movement and counter always share a transaction.
 */
export async function recordInventoryMovementTx(
  tx: DbOrTx,
  input: MovementInput,
): Promise<{ id: string; inserted: boolean }> {
  if (!Number.isInteger(input.quantity)) {
    throw new AppError("Inventory quantities must be whole units.", "INVENTORY_QUANTITY_INVALID", 400);
  }
  if (input.idempotencyKey) {
    const [existing] = await tx
      .select({ id: inventoryMovements.id })
      .from(inventoryMovements)
      .where(eq(inventoryMovements.idempotencyKey, input.idempotencyKey))
      .limit(1);
    if (existing) return { id: existing.id, inserted: false };
  }
  const [variant] = await tx
    .select({
      productId: productVariants.productId,
      sku: productVariants.sku,
      variantName: productVariants.name,
      productName: products.name,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(eq(productVariants.id, input.variantId))
    .limit(1);
  if (!variant) throw new AppError("That product variant no longer exists.", "VARIANT_NOT_FOUND", 404);
  const id = crypto.randomUUID();
  const [row] = await tx
    .insert(inventoryMovements)
    .values({
      id,
      variantId: input.variantId,
      type: input.type,
      quantity: input.quantity,
      physicalQuantity: input.physicalQuantity ?? input.quantity,
      productId: variant.productId,
      sku: variant.sku,
      productName: variant.productName,
      variantName: variant.variantName,
      orderId: input.orderId ?? null,
      note: input.note ?? null,
      actorId: input.actorId ?? null,
      warehouseId: input.warehouseId ?? null,
      locationId: input.locationId ?? null,
      branchId: input.branchId ?? null,
      transferId: input.transferId ?? null,
      counterpartMovementId: input.counterpartMovementId ?? null,
      referenceType: input.referenceType ?? null,
      referenceId: input.referenceId ?? null,
      transactionRef: input.transactionRef ?? null,
      idempotencyKey: input.idempotencyKey ?? null,
      unitCost: input.unitCost ?? null,
      beforeQuantity: input.beforeQuantity ?? null,
      afterQuantity: input.afterQuantity ?? null,
    })
    .onConflictDoNothing({ target: inventoryMovements.idempotencyKey })
    .returning({ id: inventoryMovements.id });
  if (!row) {
    const [existing] = await tx
      .select({ id: inventoryMovements.id })
      .from(inventoryMovements)
      .where(eq(inventoryMovements.idempotencyKey, input.idempotencyKey!))
      .limit(1);
    if (!existing) throw new AppError("The inventory movement could not be recorded.", "INVENTORY_MOVEMENT_FAILED", 500);
    return { id: existing.id, inserted: false };
  }
  return { id: row.id, inserted: true };
}

/**
 * Atomically applies a network inventory change and its immutable movement. The caller decides
 * whether warehouse stock changes too; if it does, it must run in the same transaction.
 */
export async function applyNetworkMovementTx(
  tx: DbOrTx,
  input: MovementInput,
): Promise<{ id: string; inserted: boolean; before: number; after: number }> {
  await tx.insert(inventory).values({ variantId: input.variantId }).onConflictDoNothing();
  const [current] = await tx
    .select({ onHand: inventory.onHand, reserved: inventory.reserved })
    .from(inventory)
    .where(eq(inventory.variantId, input.variantId))
    .for("update")
    .limit(1);
  if (!current) throw new AppError("Inventory record could not be created.", "INVENTORY_ROW_MISSING", 500);
  const effect = input.effect ?? "ON_HAND";
  const reservedDelta = input.reservedDelta ?? 0;
  const before = effect === "RESERVED" ? current.reserved : current.onHand;
  const after = effect === "NONE" ? before : before + input.quantity;
  const nextReserved = current.reserved + reservedDelta;
  if (effect === "ON_HAND" && (after < 0 || after < nextReserved || nextReserved < 0)) {
    throw new AppError(
      `Stock cannot go below zero or below ${nextReserved} reserved unit(s).`,
      "INVENTORY_NEGATIVE_STOCK",
      409,
    );
  }
  if (effect === "RESERVED" && (after < 0 || after > current.onHand)) {
    throw new AppError("Reserved stock cannot be negative or exceed on-hand stock.", "INVENTORY_RESERVATION_INVALID", 409);
  }
  const movement = await recordInventoryMovementTx(tx, { ...input, beforeQuantity: before, afterQuantity: after });
  if (!movement.inserted) return { ...movement, before, after };
  if (effect === "ON_HAND") {
    await tx.update(inventory).set({ onHand: after, reserved: nextReserved, lowStockNotifiedAt: null }).where(eq(inventory.variantId, input.variantId));
  } else if (effect === "RESERVED") {
    await tx.update(inventory).set({ reserved: after }).where(eq(inventory.variantId, input.variantId));
  }
  return { ...movement, before, after };
}

/** Adds an opening movement when tracking began, so the ledger can be reconciled without rewriting history. */
export async function seedOpeningMovementTx(
  tx: DbOrTx,
  input: { variantId: string; warehouseId?: string | null; branchId?: string | null; quantity: number; snapshotAt?: Date; actorId?: string | null; source?: string },
): Promise<{ id: string; inserted: boolean }> {
  if (input.quantity === 0) return { id: "", inserted: false };
  const movement = await recordInventoryMovementTx(tx, {
    variantId: input.variantId,
    type: "OPENING_BALANCE",
    quantity: input.quantity,
    physicalQuantity: input.quantity,
    warehouseId: input.warehouseId ?? null,
    branchId: input.branchId ?? null,
    referenceType: "OPENING_BALANCE",
    referenceId: input.source ?? "MIGRATION_OPENING_SNAPSHOT",
    transactionRef: `OPENING:${input.variantId}:${input.warehouseId ?? "network"}`,
    idempotencyKey: movementIdempotencyKey("opening", input.variantId, input.warehouseId ?? "network"),
    note: "Opening inventory snapshot — prior movement history may be incomplete",
    actorId: input.actorId ?? null,
    effect: "NONE",
  });
  if (movement.inserted) {
    const [existingOpening] = await tx
      .select({ id: inventoryOpeningBalances.id })
      .from(inventoryOpeningBalances)
      .where(and(
        eq(inventoryOpeningBalances.variantId, input.variantId),
        input.warehouseId ? eq(inventoryOpeningBalances.warehouseId, input.warehouseId) : sql`${inventoryOpeningBalances.warehouseId} is null`,
      ))
      .limit(1);
    if (!existingOpening) {
      await tx.insert(inventoryOpeningBalances).values({
        variantId: input.variantId,
        warehouseId: input.warehouseId ?? null,
        quantity: input.quantity,
        snapshotAt: input.snapshotAt ?? new Date(),
        source: input.source ?? "OPENING_MOVEMENT",
      });
    }
  }
  return movement;
}

/** Product activity feed, including archived products and variant snapshots. */
export async function getProductActivity(variantOrProductId: string, limit = 200) {
  const rows = await db
    .select()
    .from(inventoryMovements)
    .where(sql`${inventoryMovements.productId} = ${variantOrProductId} or ${inventoryMovements.variantId} = ${variantOrProductId}`)
    .orderBy(desc(inventoryMovements.createdAt))
    .limit(Math.min(Math.max(limit, 1), 500));
  return rows;
}

type ReconciliationItem = {
  variantId: string;
  warehouseId: string | null;
  expectedQuantity: number;
  actualQuantity: number;
  movementQuantity: number;
  openingQuantity: number;
  difference: number;
  status: "MATCH" | "DISCREPANCY" | "INCOMPLETE_HISTORY";
  detail: Record<string, unknown>;
};

async function reconcileBranchInventoryTx(tx: DbOrTx, actorId: string | null, branchId: string, repair: boolean) {
  const openingRows = await tx.execute(sql`
    select variant_id, warehouse_id, coalesce(sum(quantity), 0)::int as quantity
    from (
      select ob.variant_id, ob.warehouse_id, ob.quantity
      from ${inventoryOpeningBalances} ob
      inner join ${warehouses} w on w.id = ob.warehouse_id
      where w.branch_id = ${branchId}
      union all
      select m.variant_id, m.warehouse_id, m.quantity
      from ${inventoryMovements} m
      left join ${warehouses} w on w.id = m.warehouse_id
      where coalesce(m.branch_id, w.branch_id) = ${branchId}
        and m.warehouse_id is not null
        and m.type = 'OPENING_BALANCE'
        and not exists (
          select 1 from ${inventoryOpeningBalances} ob
          where ob.variant_id = m.variant_id and ob.warehouse_id = m.warehouse_id
        )
    ) opening
    group by variant_id, warehouse_id
  `);
  const movementRows = await tx.execute(sql`
    select m.variant_id, m.warehouse_id,
      coalesce(sum(case when m.type in ('RESERVE','RELEASE','OPENING_BALANCE') or m.reference_type = 'INVENTORY_RECONCILIATION' then 0 else m.physical_quantity end), 0)::int as quantity
    from ${inventoryMovements} m
    left join ${warehouses} w on w.id = m.warehouse_id
    where coalesce(m.branch_id, w.branch_id) = ${branchId}
      and m.warehouse_id is not null
    group by m.variant_id, m.warehouse_id
  `);
  const stockRows = await tx
    .select({ variantId: warehouseStock.variantId, warehouseId: warehouseStock.warehouseId, onHand: warehouseStock.onHand })
    .from(warehouseStock)
    .innerJoin(warehouses, eq(warehouses.id, warehouseStock.warehouseId))
    .where(eq(warehouses.branchId, branchId));
  const key = (variantId: string, warehouseId: string | null) => `${variantId}:${warehouseId ?? "network"}`;
  const openings = new Map((openingRows.rows as { variant_id: string; warehouse_id: string | null; quantity: number }[]).map((r) => [key(r.variant_id, r.warehouse_id), Number(r.quantity)]));
  const movements = new Map((movementRows.rows as { variant_id: string; warehouse_id: string | null; quantity: number }[]).map((r) => [key(r.variant_id, r.warehouse_id), Number(r.quantity)]));
  const actual = new Map(stockRows.map((r) => [key(r.variantId, r.warehouseId), r.onHand]));
  const meta = new Map<string, { variantId: string; warehouseId: string | null }>();
  for (const row of openingRows.rows as { variant_id: string; warehouse_id: string | null }[]) meta.set(key(row.variant_id, row.warehouse_id), { variantId: row.variant_id, warehouseId: row.warehouse_id });
  for (const row of movementRows.rows as { variant_id: string; warehouse_id: string | null }[]) meta.set(key(row.variant_id, row.warehouse_id), { variantId: row.variant_id, warehouseId: row.warehouse_id });
  for (const row of stockRows) meta.set(key(row.variantId, row.warehouseId), { variantId: row.variantId, warehouseId: row.warehouseId });
  const items: ReconciliationItem[] = [];
  for (const [id, ids] of meta) {
    const opening = openings.get(id) ?? 0;
    const movement = movements.get(id) ?? 0;
    const expected = opening + movement;
    const current = actual.get(id) ?? 0;
    const difference = current - expected;
    const incomplete = !openings.has(id) && movement === 0 && current !== 0;
    items.push({
      ...ids,
      expectedQuantity: expected,
      actualQuantity: current,
      movementQuantity: movement,
      openingQuantity: opening,
      difference,
      status: incomplete ? "INCOMPLETE_HISTORY" : difference !== 0 ? "DISCREPANCY" : "MATCH",
      detail: { note: incomplete ? "No branch opening snapshot; verify historical physical movement coverage." : "Reconciled from branch opening snapshots and physical movements." },
    });
  }
  const discrepancyCount = items.filter((i) => i.status === "DISCREPANCY").length;
  const incompleteCount = items.filter((i) => i.status === "INCOMPLETE_HISTORY").length;
  const [run] = await tx.insert(inventoryReconciliationRuns).values({
    scope: "BRANCH",
    branchId,
    status: discrepancyCount ? "DISCREPANCY" : incompleteCount ? "INCOMPLETE_HISTORY" : "MATCH",
    variantsChecked: items.length,
    discrepancyCount,
    incompleteCount,
    runBy: actorId,
    detail: { repair },
  }).returning();
  if (items.length) await tx.insert(inventoryReconciliationItems).values(items.map((i) => ({ ...i, runId: run!.id })));
  if (repair) {
    for (const item of items) {
      if (item.status !== "DISCREPANCY" || !item.warehouseId) continue;
      await tx
        .insert(warehouseStock)
        .values({ warehouseId: item.warehouseId, variantId: item.variantId })
        .onConflictDoNothing();
      const [row] = await tx
        .select({ onHand: warehouseStock.onHand })
        .from(warehouseStock)
        .where(and(eq(warehouseStock.warehouseId, item.warehouseId), eq(warehouseStock.variantId, item.variantId)))
        .for("update")
        .limit(1);
      const delta = item.expectedQuantity - item.actualQuantity;
      if (delta === 0 || !row) continue;
      // Apply the correction to the latest physical count. Concurrent legitimate movements made
      // after the scan remain in place; the correction only bridges the observed discrepancy.
      await tx
        .update(warehouseStock)
        .set({ onHand: sql`${warehouseStock.onHand} + ${delta}` })
        .where(and(eq(warehouseStock.warehouseId, item.warehouseId), eq(warehouseStock.variantId, item.variantId)));
      // Physical-only correction: branch reconciliation must never change network sellable stock.
      await recordInventoryMovementTx(tx, {
        variantId: item.variantId,
        type: "CORRECTION",
        quantity: 0,
        physicalQuantity: delta,
        warehouseId: item.warehouseId,
        branchId,
        referenceType: "INVENTORY_RECONCILIATION",
        referenceId: run!.id,
        transactionRef: `RECON:${run!.id}`,
        idempotencyKey: movementIdempotencyKey("recon-branch", run!.id, item.warehouseId, item.variantId),
        note: "Branch physical-stock reconciliation correction",
        actorId,
        effect: "NONE",
      });
    }
  }
  return { run: run!, items };
}

/** Reconciles cached counters against opening snapshots plus immutable movements. */
export async function reconcileInventory(actorId: string | null, opts: { repair?: boolean; branchId?: string | null; variantId?: string | null } = {}) {
  return db.transaction(async (tx) => {
    if (opts.branchId) return reconcileBranchInventoryTx(tx, actorId, opts.branchId, Boolean(opts.repair));
    const openingRows = await tx.execute(sql`
      select variant_id, coalesce(sum(quantity), 0)::int as quantity
      from (
        select ob.variant_id, ob.quantity
        from ${inventoryOpeningBalances} ob
        where ob.warehouse_id is null
        union all
        select m.variant_id, m.quantity
        from ${inventoryMovements} m
        where m.warehouse_id is null
          and m.type = 'OPENING_BALANCE'
          and not exists (
            select 1 from ${inventoryOpeningBalances} ob
            where ob.variant_id = m.variant_id and ob.warehouse_id is null
          )
      ) opening
      group by variant_id
    `);
    const movementRows = await tx.execute(sql`
      select variant_id, coalesce(sum(case when type in ('RESERVE','RELEASE','OPENING_BALANCE') or reference_type = 'INVENTORY_RECONCILIATION' then 0 else quantity end), 0)::int as quantity
      from ${inventoryMovements}
      group by variant_id
    `);
    const invRows = await tx.select({ variantId: inventory.variantId, onHand: inventory.onHand }).from(inventory);
    const openings = new Map((openingRows.rows as { variant_id: string; quantity: number }[]).map((r) => [r.variant_id, Number(r.quantity)]));
    const movements = new Map((movementRows.rows as { variant_id: string; quantity: number }[]).map((r) => [r.variant_id, Number(r.quantity)]));
    const actual = new Map(invRows.map((r) => [r.variantId, r.onHand]));
    const ids = new Set([...openings.keys(), ...movements.keys(), ...actual.keys()]);
    const items: ReconciliationItem[] = [];
    for (const variantId of ids) {
      const opening = openings.get(variantId) ?? 0;
      const movement = movements.get(variantId) ?? 0;
      const expected = opening + movement;
      const current = actual.get(variantId) ?? 0;
      const difference = current - expected;
      const incomplete = !openings.has(variantId) && movement === 0 && current !== 0;
      items.push({
        variantId,
        warehouseId: null,
        expectedQuantity: expected,
        actualQuantity: current,
        movementQuantity: movement,
        openingQuantity: opening,
        difference,
        status: incomplete ? "INCOMPLETE_HISTORY" : difference !== 0 ? "DISCREPANCY" : "MATCH",
        detail: { note: incomplete ? "No opening snapshot; verify historical movement coverage before correcting stock." : "Reconciled from opening snapshot and immutable movements." },
      });
    }
    const selected = opts.variantId ? items.filter((item) => item.variantId === opts.variantId) : items;
    const discrepancyCount = selected.filter((i) => i.status === "DISCREPANCY").length;
    const incompleteCount = selected.filter((i) => i.status === "INCOMPLETE_HISTORY").length;
    const [run] = await tx
      .insert(inventoryReconciliationRuns)
      .values({
        scope: "NETWORK",
        branchId: null,
        status: discrepancyCount ? "DISCREPANCY" : incompleteCount ? "INCOMPLETE_HISTORY" : "MATCH",
        variantsChecked: items.length,
        discrepancyCount,
        incompleteCount,
        runBy: actorId,
        detail: { repair: Boolean(opts.repair) },
      })
      .returning();
    if (selected.length) {
      await tx.insert(inventoryReconciliationItems).values(selected.map((i) => ({ ...i, runId: run!.id })));
    }
    if (opts.repair) {
      // Repairs only create adjustment movements; they never rewrite the immutable ledger.
      for (const item of selected) {
        if (item.status !== "DISCREPANCY") continue;
        const delta = item.expectedQuantity - item.actualQuantity;
        if (delta === 0) continue;
        await applyNetworkMovementTx(tx, {
          variantId: item.variantId,
          type: "CORRECTION",
          quantity: delta,
          physicalQuantity: 0,
          referenceType: "INVENTORY_RECONCILIATION",
          referenceId: run!.id,
          transactionRef: `RECON:${run!.id}`,
          idempotencyKey: movementIdempotencyKey("recon", run!.id, item.variantId),
          note: "Reconciliation correction from immutable ledger",
          actorId,
        });
      }
    }
    return { run: run!, items: selected };
  });
}
