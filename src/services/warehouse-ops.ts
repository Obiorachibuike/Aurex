import { and, eq, sql } from "drizzle-orm";
import { db, type DbOrTx } from "@/db";
import { locationStock, serialNumbers, stockBatches, warehouseLocations, warehouses } from "@/db/schema";
import { recordInventoryMovementTx } from "./inventory-ledger";
import { AppError } from "@/lib/errors";

export type LocationStockDelta = {
  variantId: string;
  locationId: string;
  quantity: number;
  damaged?: number;
  batchId?: string | null;
  referenceType?: string | null;
  referenceId?: string | null;
  note?: string | null;
};

/** Applies a bin-level stock change and writes an immutable, attributed movement row. */
export async function applyLocationStockTx(
  tx: DbOrTx,
  warehouseId: string,
  delta: LocationStockDelta,
  actorId: string | null,
  writeMovement = true,
): Promise<void> {
  const [location] = await tx.select().from(warehouseLocations).where(and(eq(warehouseLocations.id, delta.locationId), eq(warehouseLocations.warehouseId, warehouseId))).limit(1);
  if (!location) throw new AppError("The selected storage location does not belong to this warehouse.", "LOCATION_WAREHOUSE_MISMATCH", 400);
  if (!location.isActive) throw new AppError("That storage location is inactive.", "LOCATION_INACTIVE", 409);
  const damaged = Math.max(0, delta.damaged ?? 0);
  const good = Math.max(0, delta.quantity - damaged);
  const signed = good + damaged;
  if (!signed) return;
  await tx
    .insert(locationStock)
    .values({ locationId: delta.locationId, variantId: delta.variantId, warehouseId, batchId: delta.batchId ?? null, onHand: 0 })
    .onConflictDoNothing();
  const [current] = await tx.select().from(locationStock).where(and(eq(locationStock.locationId, delta.locationId), eq(locationStock.variantId, delta.variantId))).for("update");
  if (!current) throw new AppError("Could not create the location stock row.", "LOCATION_STOCK_MISSING", 500);
  const nextOnHand = current.onHand + signed;
  const nextDamaged = current.damaged + damaged;
  if (nextOnHand < 0 || nextDamaged < 0 || current.reserved > nextOnHand) throw new AppError("Location stock cannot become negative.", "LOCATION_STOCK_NEGATIVE", 409);
  await tx
    .update(locationStock)
    .set({ onHand: nextOnHand, damaged: nextDamaged, batchId: delta.batchId ?? current.batchId, updatedAt: new Date() })
    .where(and(eq(locationStock.locationId, delta.locationId), eq(locationStock.variantId, delta.variantId)));
  if (writeMovement) {
    const [warehouse] = await tx.select({ branchId: warehouses.branchId }).from(warehouses).where(eq(warehouses.id, warehouseId)).limit(1);
    await recordInventoryMovementTx(tx, {
      variantId: delta.variantId,
      type: signed > 0 ? "RECEIVE" : "ADJUST",
      quantity: 0,
      physicalQuantity: signed,
      warehouseId,
      branchId: warehouse?.branchId ?? null,
      locationId: delta.locationId,
      referenceType: delta.referenceType ?? null,
      referenceId: delta.referenceId ?? null,
      note: delta.note ?? null,
      actorId,
      beforeQuantity: current.onHand,
      afterQuantity: nextOnHand,
    });
  }
}

export async function consumeLocationStockTx(
  tx: DbOrTx,
  warehouseId: string,
  input: { variantId: string; locationId: string; quantity: number; referenceType?: string; referenceId?: string; note?: string },
  actorId: string | null,
  writeMovement = true,
): Promise<void> {
  if (input.quantity <= 0) return;
  const [current] = await tx
    .select()
    .from(locationStock)
    .where(and(eq(locationStock.locationId, input.locationId), eq(locationStock.variantId, input.variantId)))
    .for("update");
  if (!current || current.warehouseId !== warehouseId) throw new AppError("No stock record exists for this product at the scanned location.", "LOCATION_STOCK_MISSING", 404);
  const available = current.onHand - current.reserved - current.damaged;
  if (available < input.quantity) throw new AppError(`Only ${Math.max(0, available)} unit(s) are available at this location.`, "LOCATION_INSUFFICIENT_STOCK", 409);
  await tx.update(locationStock).set({ onHand: current.onHand - input.quantity, updatedAt: new Date() }).where(and(eq(locationStock.locationId, input.locationId), eq(locationStock.variantId, input.variantId)));
  if (writeMovement) {
    const [warehouse] = await tx.select({ branchId: warehouses.branchId }).from(warehouses).where(eq(warehouses.id, warehouseId)).limit(1);
    await recordInventoryMovementTx(tx, {
      variantId: input.variantId,
      type: "ADJUST",
      quantity: 0,
      physicalQuantity: -input.quantity,
      warehouseId,
      branchId: warehouse?.branchId ?? null,
      locationId: input.locationId,
      referenceType: input.referenceType ?? null,
      referenceId: input.referenceId ?? null,
      note: input.note ?? null,
      actorId,
      beforeQuantity: current.onHand,
      afterQuantity: current.onHand - input.quantity,
    });
  }
}

export async function recordReceiptTraceabilityTx(
  tx: DbOrTx,
  input: {
    variantId: string;
    warehouseId: string;
    locationId?: string | null;
    batchNumber?: string | null;
    serialNumbers?: string[];
    expiresAt?: Date | null;
    unitCost: number;
    goodQuantity: number;
    damagedQuantity: number;
    referenceId: string;
  },
  _actorId: string | null,
): Promise<{ batchId: string | null }> {
  let batchId: string | null = null;
  if (input.batchNumber) {
    const [batch] = await tx
      .insert(stockBatches)
      .values({
        variantId: input.variantId,
        warehouseId: input.warehouseId,
        locationId: input.locationId ?? null,
        batchNumber: input.batchNumber,
        quantity: input.goodQuantity + input.damagedQuantity,
        unitCost: input.unitCost,
        expiresAt: input.expiresAt ?? null,
        referenceType: "GOODS_RECEIVED",
        referenceId: input.referenceId,
      })
      .onConflictDoUpdate({
        target: [stockBatches.variantId, stockBatches.warehouseId, stockBatches.batchNumber],
        set: { quantity: sql`${stockBatches.quantity} + ${input.goodQuantity + input.damagedQuantity}`, expiresAt: input.expiresAt ?? null, unitCost: input.unitCost },
      })
      .returning();
    batchId = batch?.id ?? null;
  }
  const serials = [...new Set((input.serialNumbers ?? []).map((s) => s.trim()).filter(Boolean))];
  if (serials.length > input.goodQuantity + input.damagedQuantity) throw new AppError("More serial numbers were entered than units received.", "SERIAL_COUNT_MISMATCH", 400);
  for (const serial of serials) {
    const [existing] = await tx.select({ id: serialNumbers.id }).from(serialNumbers).where(and(eq(serialNumbers.variantId, input.variantId), eq(serialNumbers.serial, serial))).limit(1);
    if (existing) throw new AppError(`Serial number "${serial}" already exists for this product.`, "SERIAL_DUPLICATE", 409);
    await tx.insert(serialNumbers).values({ variantId: input.variantId, serial, status: input.damagedQuantity > 0 && serials.indexOf(serial) >= input.goodQuantity ? "DAMAGED" : "IN_STOCK", warehouseId: input.warehouseId, locationId: input.locationId ?? null, batchId, receivedAt: new Date() });
  }
  return { batchId };
}

export async function getLocationStock(warehouseId: string, variantId?: string) {
  return db
    .select()
    .from(locationStock)
    .where(and(eq(locationStock.warehouseId, warehouseId), variantId ? eq(locationStock.variantId, variantId) : undefined));
}
