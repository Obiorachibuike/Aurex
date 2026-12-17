import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/db";
import { branches, inventory, productVariants, userBranches, users, warehouses, warehouseStock } from "@/db/schema";
import { AppError } from "@/lib/errors";
import type { SessionUser } from "./auth";
import { audit } from "./audit";

/**
 * Multi-branch / warehouse location management.
 *
 * Branch scoping rule (documented in docs/PERMISSIONS.md):
 *  - Holders of `branches.manage` (and the main administrator) always see every branch.
 *  - Any other staff member with at least one row in `user_branches` is restricted to those branches.
 *  - A staff member with no branch assignment is unrestricted, which keeps single-location
 *    installs working exactly as before this feature existed.
 */

export type BranchScope = { unrestricted: boolean; branchIds: string[] };

export const UNRESTRICTED_SCOPE: BranchScope = { unrestricted: true, branchIds: [] };

export async function getBranchScope(user: Pick<SessionUser, "id"> | null, conn: DbOrTx = db): Promise<BranchScope> {
  if (!user) return UNRESTRICTED_SCOPE;
  const rows = await conn.select({ branchId: userBranches.branchId }).from(userBranches).where(eq(userBranches.userId, user.id));
  if (!rows.length) return UNRESTRICTED_SCOPE;
  return { unrestricted: false, branchIds: rows.map((r) => r.branchId) };
}

/** True when the user may act on this branch. Unrestricted users may act everywhere. */
export function scopeAllowsBranch(scope: BranchScope, branchId: string | null | undefined): boolean {
  if (scope.unrestricted) return true;
  // Records with no branch belong to the whole business and stay visible to scoped staff.
  if (!branchId) return true;
  return scope.branchIds.includes(branchId);
}

export async function assertBranchAccess(scope: BranchScope, branchId: string | null | undefined, label = "branch"): Promise<void> {
  if (!scopeAllowsBranch(scope, branchId)) {
    throw new AppError(`You do not have access to this ${label}.`, "BRANCH_ACCESS_DENIED", 403, { branchId }, {
      category: "PERMISSION",
      retryable: false,
      description: "This record belongs to a branch your account is not assigned to.",
      action: "Ask a super administrator to assign your account to the branch, or work on records from your own branches.",
    });
  }
}

/* ─────────────────────────────── Branches ─────────────────────────────── */

export const branchSchema = z.object({
  name: z.string().trim().min(2).max(120),
  code: z.string().trim().min(2).max(30).regex(/^[A-Za-z0-9_-]+$/, "Use letters, numbers, dashes or underscores only."),
  address: z.string().trim().max(300).optional(),
  city: z.string().trim().max(80).optional(),
  state: z.string().trim().max(80).optional(),
  phone: z.string().trim().max(40).optional(),
  email: z.string().trim().email().max(200).optional().or(z.literal("")),
  managerId: z.string().uuid().optional().or(z.literal("")),
  isDefault: z.boolean().optional(),
});

export async function listBranches(conn: DbOrTx = db) {
  return conn
    .select({
      id: branches.id,
      name: branches.name,
      code: branches.code,
      address: branches.address,
      city: branches.city,
      state: branches.state,
      phone: branches.phone,
      email: branches.email,
      isActive: branches.isActive,
      isDefault: branches.isDefault,
      managerName: users.name,
      managerId: branches.managerId,
      warehouseCount: sql<number>`(select count(*)::int from ${warehouses} w where w.branch_id = ${branches.id})`,
      staffCount: sql<number>`(select count(*)::int from ${userBranches} ub where ub.branch_id = ${branches.id})`,
      stockUnits: sql<number>`coalesce((select sum(ws.on_hand)::int from ${warehouseStock} ws join ${warehouses} w2 on w2.id = ws.warehouse_id where w2.branch_id = ${branches.id}), 0)`,
    })
    .from(branches)
    .leftJoin(users, eq(users.id, branches.managerId))
    .orderBy(desc(branches.isDefault), asc(branches.name));
}

export async function createBranch(raw: unknown, actorId: string | null) {
  const v = branchSchema.parse(raw);
  const code = v.code.toUpperCase();
  const [dupe] = await db.select({ id: branches.id }).from(branches).where(eq(branches.code, code)).limit(1);
  if (dupe) throw new AppError(`A branch with code "${code}" already exists.`, "BRANCH_CODE_TAKEN", 409);

  return db.transaction(async (tx) => {
    if (v.isDefault) await tx.update(branches).set({ isDefault: false }).where(eq(branches.isDefault, true));
    const [row] = await tx
      .insert(branches)
      .values({
        name: v.name,
        code,
        address: v.address || null,
        city: v.city || null,
        state: v.state || null,
        phone: v.phone || null,
        email: v.email || null,
        managerId: v.managerId || null,
        isDefault: !!v.isDefault,
      })
      .returning();
    // Every branch gets a default stock room so location-level balances exist from day one.
    await tx.insert(warehouses).values({
      branchId: row!.id,
      name: `${v.name} — Shop floor`,
      code: `${code}-MAIN`,
      city: v.city || null,
      state: v.state || null,
      managerId: v.managerId || null,
      isDefault: false,
    });
    await audit({ actorId, action: "branch.create", entityType: "branch", entityId: row!.id, metadata: { name: v.name, code } }, tx);
    return row!;
  });
}

export async function updateBranch(id: string, raw: unknown, actorId: string | null) {
  const patch = branchSchema.partial().parse(raw);
  const [existing] = await db.select().from(branches).where(eq(branches.id, id)).limit(1);
  if (!existing) throw new AppError("That branch no longer exists.", "BRANCH_NOT_FOUND", 404);
  const next: Partial<typeof branches.$inferInsert> = {};
  if (patch.name !== undefined) next.name = patch.name;
  if (patch.address !== undefined) next.address = patch.address || null;
  if (patch.city !== undefined) next.city = patch.city || null;
  if (patch.state !== undefined) next.state = patch.state || null;
  if (patch.phone !== undefined) next.phone = patch.phone || null;
  if (patch.email !== undefined) next.email = patch.email || null;
  if (patch.managerId !== undefined) next.managerId = patch.managerId || null;

  return db.transaction(async (tx) => {
    if (patch.isDefault) await tx.update(branches).set({ isDefault: false }).where(eq(branches.isDefault, true));
    if (patch.isDefault !== undefined) next.isDefault = patch.isDefault;
    const [row] = await tx.update(branches).set(next).where(eq(branches.id, id)).returning();
    await audit({ actorId, action: "branch.update", entityType: "branch", entityId: id, metadata: { fields: Object.keys(next) } }, tx);
    return row!;
  });
}

/** Deactivating keeps history intact — branches are never deleted. */
export async function setBranchActive(id: string, isActive: boolean, actorId: string | null) {
  const [row] = await db.update(branches).set({ isActive }).where(eq(branches.id, id)).returning();
  if (!row) throw new AppError("That branch no longer exists.", "BRANCH_NOT_FOUND", 404);
  await audit({ actorId, action: isActive ? "branch.activate" : "branch.deactivate", entityType: "branch", entityId: id, metadata: { isActive } });
  return row;
}

/* ─────────────────────────────── Staff assignment ─────────────────────────────── */

export async function assignStaffToBranch(branchId: string, userId: string, scope: "LOCAL" | "MANAGER", actorId: string | null) {
  const [branch] = await db.select({ id: branches.id }).from(branches).where(eq(branches.id, branchId)).limit(1);
  if (!branch) throw new AppError("That branch no longer exists.", "BRANCH_NOT_FOUND", 404);
  const [user] = await db.select({ id: users.id, isSuspended: users.isSuspended }).from(users).where(and(eq(users.id, userId), isNull(users.deletedAt))).limit(1);
  if (!user) throw new AppError("That staff account could not be found.", "USER_NOT_FOUND", 404);
  if (user.isSuspended) throw new AppError("That account is suspended and cannot be assigned to a branch.", "USER_SUSPENDED", 409);
  await db
    .insert(userBranches)
    .values({ branchId, userId, scope, assignedBy: actorId })
    .onConflictDoUpdate({ target: [userBranches.userId, userBranches.branchId], set: { scope, assignedBy: actorId } });
  await audit({ actorId, action: "branch.assign_staff", entityType: "branch", entityId: branchId, metadata: { userId, scope } });
}

export async function unassignStaffFromBranch(branchId: string, userId: string, actorId: string | null) {
  await db.delete(userBranches).where(and(eq(userBranches.branchId, branchId), eq(userBranches.userId, userId)));
  await audit({ actorId, action: "branch.unassign_staff", entityType: "branch", entityId: branchId, metadata: { userId } });
}

export async function listBranchStaff(branchId: string) {
  return db
    .select({
      userId: users.id,
      name: users.name,
      email: users.email,
      scope: userBranches.scope,
      assignedAt: userBranches.createdAt,
    })
    .from(userBranches)
    .innerJoin(users, eq(users.id, userBranches.userId))
    .where(eq(userBranches.branchId, branchId))
    .orderBy(asc(users.name));
}

/* ─────────────────────────────── Warehouses ─────────────────────────────── */

export const warehouseSchema = z.object({
  name: z.string().trim().min(2).max(120),
  code: z.string().trim().min(2).max(30).regex(/^[A-Za-z0-9_-]+$/),
  branchId: z.string().uuid().optional().or(z.literal("")),
  managerId: z.string().uuid().optional().or(z.literal("")),
  address: z.string().trim().max(300).optional(),
  city: z.string().trim().max(80).optional(),
  state: z.string().trim().max(80).optional(),
  isDefault: z.boolean().optional(),
});

export async function listWarehousesDetailed(scope: BranchScope = UNRESTRICTED_SCOPE, conn: DbOrTx = db) {
  const rows = await conn
    .select({
      id: warehouses.id,
      name: warehouses.name,
      code: warehouses.code,
      city: warehouses.city,
      state: warehouses.state,
      branchId: warehouses.branchId,
      branchName: branches.name,
      managerName: users.name,
      isActive: warehouses.isActive,
      isDefault: warehouses.isDefault,
      units: sql<number>`coalesce((select sum(ws.on_hand)::int from ${warehouseStock} ws where ws.warehouse_id = ${warehouses.id}), 0)`,
      reservedUnits: sql<number>`coalesce((select sum(ws.reserved)::int from ${warehouseStock} ws where ws.warehouse_id = ${warehouses.id}), 0)`,
      damagedUnits: sql<number>`coalesce((select sum(ws.damaged)::int from ${warehouseStock} ws where ws.warehouse_id = ${warehouses.id}), 0)`,
      costValue: sql<number>`coalesce((select sum(ws.on_hand::bigint * coalesce(pv.cost_price, 0)) from ${warehouseStock} ws join ${productVariants} pv on pv.id = ws.variant_id where ws.warehouse_id = ${warehouses.id}), 0)`,
    })
    .from(warehouses)
    .leftJoin(branches, eq(branches.id, warehouses.branchId))
    .leftJoin(users, eq(users.id, warehouses.managerId))
    .orderBy(desc(warehouses.isDefault), asc(warehouses.name));
  return rows.filter((r) => scopeAllowsBranch(scope, r.branchId));
}

export async function createWarehouseDetailed(raw: unknown, actorId: string | null) {
  const v = warehouseSchema.parse(raw);
  const code = v.code.toUpperCase();
  const [dupe] = await db.select({ id: warehouses.id }).from(warehouses).where(eq(warehouses.code, code)).limit(1);
  if (dupe) throw new AppError(`A warehouse with code "${code}" already exists.`, "WAREHOUSE_CODE_TAKEN", 409);
  return db.transaction(async (tx) => {
    if (v.isDefault) await tx.update(warehouses).set({ isDefault: false }).where(eq(warehouses.isDefault, true));
    const [row] = await tx
      .insert(warehouses)
      .values({
        name: v.name,
        code,
        branchId: v.branchId || null,
        managerId: v.managerId || null,
        address: v.address || null,
        city: v.city || null,
        state: v.state || null,
        isDefault: !!v.isDefault,
      })
      .returning();
    await audit({ actorId, action: "warehouse.create", entityType: "warehouse", entityId: row!.id, metadata: { name: v.name, code } }, tx);
    return row!;
  });
}

export async function setWarehouseActive(id: string, isActive: boolean, actorId: string | null) {
  const [row] = await db.update(warehouses).set({ isActive }).where(eq(warehouses.id, id)).returning();
  if (!row) throw new AppError("That warehouse no longer exists.", "WAREHOUSE_NOT_FOUND", 404);
  await audit({ actorId, action: isActive ? "warehouse.activate" : "warehouse.deactivate", entityType: "warehouse", entityId: id, metadata: { isActive } });
  return row;
}

/* ─────────────────────────── Per-location balances ─────────────────────────── */

/**
 * Location balances for one variant across warehouses.
 * `available` deliberately excludes reserved and damaged units.
 */
export async function getLocationBalances(variantId: string, scope: BranchScope = UNRESTRICTED_SCOPE, conn: DbOrTx = db) {
  const rows = await conn
    .select({
      warehouseId: warehouseStock.warehouseId,
      warehouseName: warehouses.name,
      warehouseCode: warehouses.code,
      branchId: warehouses.branchId,
      branchName: branches.name,
      onHand: warehouseStock.onHand,
      reserved: warehouseStock.reserved,
      damaged: warehouseStock.damaged,
    })
    .from(warehouseStock)
    .innerJoin(warehouses, eq(warehouses.id, warehouseStock.warehouseId))
    .leftJoin(branches, eq(branches.id, warehouses.branchId))
    .where(eq(warehouseStock.variantId, variantId))
    .orderBy(asc(warehouses.name));
  return rows.filter((r) => scopeAllowsBranch(scope, r.branchId)).map((r) => ({ ...r, available: Math.max(0, r.onHand - r.reserved - r.damaged) }));
}

/**
 * Network-wide stock overview with per-location totals alongside the sellable counter that the
 * storefront and POS actually reserve against.
 */
export async function getStockOverview(opts: { scope?: BranchScope; query?: string; filter?: "ALL" | "LOW" | "OUT" | "OVERSTOCK"; limit?: number } = {}) {
  const scope = opts.scope ?? UNRESTRICTED_SCOPE;
  /**
   * `inventory.on_hand` is a network-wide sellable counter and cannot be attributed to a branch,
   * so a scoped reader sees the network figures but only the stock physically held in their
   * branches — those two warehouse columns are the ones the branch filter applies to.
   */
  const warehouseScope =
    !scope.unrestricted && scope.branchIds.length
      ? sql`and exists (select 1 from ${warehouses} w2 where w2.id = ws.warehouse_id and w2.branch_id = any(${scope.branchIds}::uuid[]))`
      : undefined;
  const like = opts.query?.trim() ? `%${opts.query.trim().replace(/[%_\\]/g, (m) => `\\${m}`)}%` : null;
  const rows = await db
    .select({
      variantId: productVariants.id,
      sku: productVariants.sku,
      barcode: productVariants.barcode,
      productName: sql<string>`p.name`,
      variantName: productVariants.name,
      retailPrice: productVariants.retailPrice,
      costPrice: productVariants.costPrice,
      onHand: sql<number>`coalesce(${inventory.onHand}, 0)::int`,
      reserved: sql<number>`coalesce(${inventory.reserved}, 0)::int`,
      lowStockThreshold: sql<number>`coalesce(${inventory.lowStockThreshold}, 0)::int`,
      reorderQuantity: sql<number>`coalesce(${inventory.reorderQuantity}, 0)::int`,
      overstockThreshold: sql<number | null>`${inventory.overstockThreshold}`,
      warehouseUnits: sql<number>`coalesce((select sum(ws.on_hand)::int from ${warehouseStock} ws where ws.variant_id = ${productVariants.id} ${warehouseScope}), 0)`,
      damagedUnits: sql<number>`coalesce((select sum(ws.damaged)::int from ${warehouseStock} ws where ws.variant_id = ${productVariants.id} ${warehouseScope}), 0)`,
    })
    .from(productVariants)
    .innerJoin(sql`products p`, sql`p.id = ${productVariants.productId}`)
    .leftJoin(inventory, eq(inventory.variantId, productVariants.id))
    .where(and(isNull(productVariants.deletedAt), eq(productVariants.isActive, true), like ? sql`(p.name ilike ${like} or ${productVariants.sku} ilike ${like} or ${productVariants.barcode} ilike ${like})` : undefined))
    .orderBy(asc(sql`p.name`))
    .limit(Math.min(Math.max(opts.limit ?? 200, 1), 500));

  const withDerived = rows.map((r) => {
    const available = Math.max(0, r.onHand - r.reserved);
    return {
      ...r,
      available,
      stockValue: r.onHand * (r.costPrice ?? 0),
      state: available === 0 ? ("OUT" as const) : available <= r.lowStockThreshold ? ("LOW" as const) : r.overstockThreshold != null && available >= r.overstockThreshold ? ("OVERSTOCK" as const) : ("OK" as const),
    };
  });
  const filtered = opts.filter && opts.filter !== "ALL" ? withDerived.filter((r) => r.state === opts.filter) : withDerived;
  return {
    rows: filtered,
    totals: {
      lines: filtered.length,
      units: filtered.reduce((s, r) => s + r.onHand, 0),
      availableUnits: filtered.reduce((s, r) => s + r.available, 0),
      damagedUnits: filtered.reduce((s, r) => s + r.damagedUnits, 0),
      costValue: filtered.reduce((s, r) => s + r.stockValue, 0),
      retailValue: filtered.reduce((s, r) => s + r.onHand * r.retailPrice, 0),
      low: filtered.filter((r) => r.state === "LOW").length,
      out: filtered.filter((r) => r.state === "OUT").length,
      overstock: filtered.filter((r) => r.state === "OVERSTOCK").length,
    },
  };
}

/** Inventory alerts: low, out of stock, overstock and unusual movement. */
export async function getInventoryAlerts(scope: BranchScope = UNRESTRICTED_SCOPE) {
  const overview = await getStockOverview({ scope, limit: 500 });
  const alerts: { kind: string; severity: "HIGH" | "MEDIUM" | "LOW"; variantId: string; sku: string; product: string; detail: string }[] = [];
  for (const r of overview.rows) {
    if (r.state === "OUT" && r.onHand === 0) {
      alerts.push({ kind: "OUT_OF_STOCK", severity: "HIGH", variantId: r.variantId, sku: r.sku, product: r.productName, detail: `${r.productName} (${r.sku}) is out of stock.` });
    } else if (r.state === "LOW") {
      alerts.push({ kind: "LOW_STOCK", severity: "MEDIUM", variantId: r.variantId, sku: r.sku, product: r.productName, detail: `${r.available} available against a reorder point of ${r.lowStockThreshold}.` });
    } else if (r.state === "OVERSTOCK") {
      alerts.push({ kind: "OVERSTOCK", severity: "LOW", variantId: r.variantId, sku: r.sku, product: r.productName, detail: `${r.available} on hand exceeds the overstock level of ${r.overstockThreshold}.` });
    }
  }
  return alerts.slice(0, 120);
}

export async function getActiveWarehouses(conn: DbOrTx = db) {
  return conn
    .select({ id: warehouses.id, name: warehouses.name, code: warehouses.code, branchId: warehouses.branchId })
    .from(warehouses)
    .where(eq(warehouses.isActive, true))
    .orderBy(desc(warehouses.isDefault), asc(warehouses.name));
}

export async function getBranchOptions(scope: BranchScope = UNRESTRICTED_SCOPE) {
  const rows = await db
    .select({ id: branches.id, name: branches.name, code: branches.code, isDefault: branches.isDefault })
    .from(branches)
    .where(eq(branches.isActive, true))
    .orderBy(desc(branches.isDefault), asc(branches.name));
  return scope.unrestricted ? rows : rows.filter((r) => scope.branchIds.includes(r.id));
}

/* ─────────────────────────── Picker helpers (admin forms) ─────────────────────────── */

/**
 * Product variant options for the multi-line document forms (PO, GRN, transfer, adjustment).
 * Variants are network-wide — every branch sells the same catalogue — so there is no branch
 * filter here; stock availability per location comes from the warehouse pickers.
 */
export async function listVariantOptions(limit = 2000) {
  const rows = await db
    .select({
      id: productVariants.id,
      productId: productVariants.productId,
      sku: productVariants.sku,
      name: productVariants.name,
      productName: sql<string>`p.name`,
      costPrice: productVariants.costPrice,
      available: sql<number>`coalesce(${inventory.onHand}, 0) - coalesce(${inventory.reserved}, 0)`,
    })
    .from(productVariants)
    .innerJoin(sql`products p`, sql`p.id = ${productVariants.productId}`)
    .leftJoin(inventory, eq(inventory.variantId, productVariants.id))
    .where(and(isNull(productVariants.deletedAt), eq(productVariants.isActive, true)))
    .orderBy(asc(sql`p.name`), asc(productVariants.sku))
    .limit(Math.min(Math.max(limit, 1), 5000));
  return rows;
}

/** Warehouse balances for one variant, used to pick a source warehouse for a transfer. */
export async function listWarehouseStockOptions(warehouseId: string, limit = 2000) {
  const rows = await db
    .select({
      id: productVariants.id,
      sku: productVariants.sku,
      name: productVariants.name,
      productName: sql<string>`p.name`,
      onHand: warehouseStock.onHand,
      reserved: warehouseStock.reserved,
      damaged: warehouseStock.damaged,
      available: sql<number>`greatest(0, ${warehouseStock.onHand} - ${warehouseStock.reserved} - ${warehouseStock.damaged})`,
    })
    .from(warehouseStock)
    .innerJoin(productVariants, eq(productVariants.id, warehouseStock.variantId))
    .innerJoin(sql`products p`, sql`p.id = ${productVariants.productId}`)
    .where(and(eq(warehouseStock.warehouseId, warehouseId), sql`${warehouseStock.onHand} > 0`))
    .orderBy(asc(sql`p.name`), asc(productVariants.sku))
    .limit(Math.min(Math.max(limit, 1), 5000));
  return rows;
}
