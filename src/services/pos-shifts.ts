import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/db";
import { branches, orders, posCashMovements, posDevices, posShifts, users } from "@/db/schema";
import { AppError } from "@/lib/errors";
import { audit } from "./audit";

/**
 * Cashier shifts and drawer reconciliation.
 *
 * Expected closing cash is always recomputed from the recorded movements:
 *   opening cash + cash sales − cash refunds + pay-ins − pay-outs
 * The discrepancy is `actual − expected`, so a short drawer is a negative number. Nothing here is
 * inferred or estimated — every figure traces to a `pos_cash_movements` row.
 */

export const openShiftSchema = z.object({
  branchId: z.string().uuid().optional(),
  deviceKey: z.string().trim().min(4).max(80).optional(),
  /** Major units in the drawer at open. */
  openingCash: z.number().min(0).max(20_000_000),
  note: z.string().trim().max(300).optional(),
});

export async function registerDevice(raw: { deviceKey: string; name?: string; branchId?: string | null }, actorId: string | null) {
  const deviceKey = raw.deviceKey.trim().slice(0, 80);
  if (deviceKey.length < 4) throw new AppError("This POS device could not be identified. Reload the POS page.", "POS_DEVICE_KEY_INVALID", 400);
  const [row] = await db
    .insert(posDevices)
    .values({ deviceKey, name: (raw.name || "POS terminal").slice(0, 120), branchId: raw.branchId ?? null, registeredBy: actorId, lastSeenAt: new Date() })
    .onConflictDoUpdate({ target: posDevices.deviceKey, set: { lastSeenAt: new Date(), branchId: raw.branchId ?? undefined } })
    .returning();
  return row!;
}

export async function getOpenShift(cashierId: string, conn: DbOrTx = db) {
  const [row] = await conn
    .select({
      id: posShifts.id,
      branchId: posShifts.branchId,
      branchName: branches.name,
      deviceId: posShifts.deviceId,
      status: posShifts.status,
      openingCash: posShifts.openingCash,
      openedAt: posShifts.openedAt,
      note: posShifts.note,
      cashSales: sql<number>`coalesce((select sum(m.amount) from ${posCashMovements} m where m.shift_id = ${posShifts.id} and m.type = 'SALE'), 0)::bigint`,
      cashRefunds: sql<number>`coalesce((select sum(m.amount) from ${posCashMovements} m where m.shift_id = ${posShifts.id} and m.type = 'REFUND'), 0)::bigint`,
      payIns: sql<number>`coalesce((select sum(m.amount) from ${posCashMovements} m where m.shift_id = ${posShifts.id} and m.type = 'PAY_IN'), 0)::bigint`,
      payOuts: sql<number>`coalesce((select sum(m.amount) from ${posCashMovements} m where m.shift_id = ${posShifts.id} and m.type = 'PAY_OUT'), 0)::bigint`,
    })
    .from(posShifts)
    .leftJoin(branches, eq(branches.id, posShifts.branchId))
    .where(and(eq(posShifts.cashierId, cashierId), eq(posShifts.status, "OPEN")))
    .orderBy(desc(posShifts.openedAt))
    .limit(1);
  if (!row) return null;
  const expected = row.openingCash + Number(row.cashSales) - Number(row.cashRefunds) + Number(row.payIns) - Number(row.payOuts);
  return {
    ...row,
    cashSales: Number(row.cashSales),
    cashRefunds: Number(row.cashRefunds),
    payIns: Number(row.payIns),
    payOuts: Number(row.payOuts),
    expectedCash: expected,
  };
}

export async function openShift(raw: unknown, cashierId: string) {
  const v = openShiftSchema.parse(raw);
  const existing = await getOpenShift(cashierId);
  if (existing) {
    throw new AppError("You already have an open shift. Close it before opening another.", "POS_SHIFT_ALREADY_OPEN", 409, { shiftId: existing.id });
  }
  const openingCash = Math.round(v.openingCash * 100);
  const device = v.deviceKey ? await registerDevice({ deviceKey: v.deviceKey, branchId: v.branchId ?? null }, cashierId) : null;

  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(posShifts)
      .values({ branchId: v.branchId ?? null, deviceId: device?.id ?? null, cashierId, status: "OPEN", openingCash, expectedCash: openingCash, note: v.note || null })
      .returning();
    await audit({ actorId: cashierId, action: "pos.shift.open", entityType: "pos_shift", entityId: row!.id, metadata: { openingCash, branchId: v.branchId ?? null } }, tx);
    return row!;
  });
}

export const cashMovementSchema = z.object({
  type: z.enum(["PAY_IN", "PAY_OUT"]),
  /** Major units. */
  amount: z.number().positive().max(20_000_000),
  reason: z.string().trim().min(3).max(200),
});

export async function recordCashMovement(raw: unknown, cashierId: string) {
  const v = cashMovementSchema.parse(raw);
  const amount = Math.round(v.amount * 100);
  return db.transaction(async (tx) => {
    const shift = await getOpenShift(cashierId, tx);
    if (!shift) throw new AppError("Open a shift before recording drawer movements.", "POS_SHIFT_NOT_OPEN", 409);
    const [row] = await tx.insert(posCashMovements).values({ shiftId: shift.id, type: v.type, amount, reason: v.reason, actorId: cashierId }).returning();
    await audit({ actorId: cashierId, action: `pos.cash.${v.type.toLowerCase()}`, entityType: "pos_cash_movement", entityId: row!.id, metadata: { amount, reason: v.reason } }, tx);
    return row!;
  });
}

/** Called from the POS checkout and offline-sync paths so the drawer total stays accurate. */
export async function recordSaleCashMovement(
  tx: DbOrTx,
  input: { shiftId: string | null | undefined; type: "SALE" | "REFUND"; amount: number; reference: string; actorId: string | null },
): Promise<void> {
  if (!input.shiftId || input.amount <= 0) return;
  await tx.insert(posCashMovements).values({ shiftId: input.shiftId, type: input.type, amount: input.amount, reason: input.type === "SALE" ? "Cash sale" : "Cash refund", reference: input.reference, actorId: input.actorId });
  const sign = input.type === "SALE" ? 1 : -1;
  await tx.update(posShifts).set({ expectedCash: sql`${posShifts.expectedCash} + ${sign * input.amount}` }).where(eq(posShifts.id, input.shiftId));
}

export const closeShiftSchema = z.object({
  /** Major units counted in the drawer. */
  actualCash: z.number().min(0).max(20_000_000),
  note: z.string().trim().max(500).optional(),
});

export async function closeShift(raw: unknown, cashierId: string) {
  const v = closeShiftSchema.parse(raw);
  const actualCash = Math.round(v.actualCash * 100);
  return db.transaction(async (tx) => {
    const shift = await getOpenShift(cashierId, tx);
    if (!shift) throw new AppError("You do not have an open shift to close.", "POS_SHIFT_NOT_OPEN", 409);
    const expectedCash = shift.expectedCash;
    const discrepancy = actualCash - expectedCash;
    const [row] = await tx
      .update(posShifts)
      .set({ status: "CLOSED", actualCash, expectedCash, discrepancy, closedAt: new Date(), closedBy: cashierId, note: v.note || shift.note })
      .where(and(eq(posShifts.id, shift.id), eq(posShifts.status, "OPEN")))
      .returning();
    if (!row) throw new AppError("That shift has already been closed.", "POS_SHIFT_NOT_OPEN", 409);
    await audit({ actorId: cashierId, action: "pos.shift.close", entityType: "pos_shift", entityId: shift.id, metadata: { expectedCash, actualCash, discrepancy } }, tx);
    return row!;
  });
}

export async function listShifts(opts: { cashierId?: string; status?: "OPEN" | "CLOSED"; limit?: number } = {}) {
  return db
    .select({
      id: posShifts.id,
      status: posShifts.status,
      openingCash: posShifts.openingCash,
      expectedCash: posShifts.expectedCash,
      actualCash: posShifts.actualCash,
      discrepancy: posShifts.discrepancy,
      openedAt: posShifts.openedAt,
      closedAt: posShifts.closedAt,
      note: posShifts.note,
      cashierName: users.name,
      branchName: branches.name,
      saleCount: sql<number>`(select count(*)::int from ${orders} o where o.cashier_id = ${posShifts.cashierId} and o.source = 'POS' and o.created_at >= ${posShifts.openedAt} and (${posShifts.closedAt} is null or o.created_at <= ${posShifts.closedAt}))`,
    })
    .from(posShifts)
    .innerJoin(users, eq(users.id, posShifts.cashierId))
    .leftJoin(branches, eq(branches.id, posShifts.branchId))
    .where(and(opts.cashierId ? eq(posShifts.cashierId, opts.cashierId) : undefined, opts.status ? eq(posShifts.status, opts.status) : undefined))
    .orderBy(desc(posShifts.openedAt))
    .limit(Math.min(Math.max(opts.limit ?? 50, 1), 500));
}

export async function getShiftReport(shiftId: string) {
  const [shift] = await db
    .select({
      id: posShifts.id,
      status: posShifts.status,
      openingCash: posShifts.openingCash,
      expectedCash: posShifts.expectedCash,
      actualCash: posShifts.actualCash,
      discrepancy: posShifts.discrepancy,
      openedAt: posShifts.openedAt,
      closedAt: posShifts.closedAt,
      note: posShifts.note,
      cashierId: posShifts.cashierId,
      cashierName: users.name,
      branchName: branches.name,
    })
    .from(posShifts)
    .innerJoin(users, eq(users.id, posShifts.cashierId))
    .leftJoin(branches, eq(branches.id, posShifts.branchId))
    .where(eq(posShifts.id, shiftId))
    .limit(1);
  if (!shift) throw new AppError("That shift does not exist.", "POS_SHIFT_NOT_FOUND", 404);

  const movements = await db
    .select({ id: posCashMovements.id, type: posCashMovements.type, amount: posCashMovements.amount, reason: posCashMovements.reason, reference: posCashMovements.reference, createdAt: posCashMovements.createdAt, actorName: users.name })
    .from(posCashMovements)
    .leftJoin(users, eq(users.id, posCashMovements.actorId))
    .where(eq(posCashMovements.shiftId, shiftId))
    .orderBy(posCashMovements.createdAt);

  const sales = await db
    .select({ id: orders.id, number: orders.number, total: orders.total, createdAt: orders.createdAt, customerName: orders.customerName })
    .from(orders)
    .where(
      and(
        eq(orders.cashierId, shift.cashierId),
        eq(orders.source, "POS"),
        sql`${orders.createdAt} >= ${shift.openedAt}`,
        shift.closedAt ? sql`${orders.createdAt} <= ${shift.closedAt}` : undefined,
      ),
    )
    .orderBy(orders.createdAt);

  const totals = {
    saleCount: sales.length,
    salesTotal: sales.reduce((s, o) => s + o.total, 0),
    payIns: movements.filter((m) => m.type === "PAY_IN").reduce((s, m) => s + m.amount, 0),
    payOuts: movements.filter((m) => m.type === "PAY_OUT").reduce((s, m) => s + m.amount, 0),
    cashSales: movements.filter((m) => m.type === "SALE").reduce((s, m) => s + m.amount, 0),
    cashRefunds: movements.filter((m) => m.type === "REFUND").reduce((s, m) => s + m.amount, 0),
  };

  return { shift, movements, sales, totals, balanced: shift.status === "CLOSED" ? shift.discrepancy === 0 : null };
}

export async function listDevices(limit = 50) {
  return db
    .select({
      id: posDevices.id,
      name: posDevices.name,
      deviceKey: posDevices.deviceKey,
      lastSeenAt: posDevices.lastSeenAt,
      isActive: posDevices.isActive,
      branchName: branches.name,
      registeredByName: users.name,
    })
    .from(posDevices)
    .leftJoin(branches, eq(branches.id, posDevices.branchId))
    .leftJoin(users, eq(users.id, posDevices.registeredBy))
    .orderBy(desc(posDevices.lastSeenAt))
    .limit(limit);
}
