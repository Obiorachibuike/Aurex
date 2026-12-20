import { and, asc, desc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/db";
import {
  cycleCountLines,
  cycleCounts,
  inventory,
  locationStock,
  orderItems,
  orders,
  pickListItems,
  pickLists,
  productBarcodes,
  productVariants,
  reorderRules,
  serialNumbers,
  stockAvailabilityAlerts,
  stockBatches,
  users,
  warehouseLocations,
  warehouses,
  warehouseStock,
  warehouseZones,
} from "@/db/schema";
import { recordInventoryMovementTx } from "./inventory-ledger";
import { randomToken } from "@/lib/crypto";
import { AppError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { audit } from "./audit";
import { hasPermission, type SessionUser } from "./auth";
import { assertWarehouseAccess, getAccessScope, hasGranularPermission, scopeAllowsWarehouse } from "./rbac";
import { consumeLocationStockTx } from "./warehouse-ops";

const ref = (prefix: string) => `${prefix}-${new Date().toISOString().slice(2, 10).replaceAll("-", "")}-${randomToken(4).replace(/[^A-Z0-9]/gi, "").slice(0, 6).toUpperCase()}`;

export const zoneSchema = z.object({ warehouseId: z.string().uuid(), name: z.string().trim().min(2).max(100), code: z.string().trim().min(1).max(30), type: z.enum(["RECEIVING", "STORAGE", "PICKING", "PACKING", "DISPATCH", "RETURNS", "DAMAGED"]).default("STORAGE") });
export const locationSchema = z.object({
  warehouseId: z.string().uuid(),
  zoneId: z.string().uuid().optional().or(z.literal("")),
  name: z.string().trim().min(1).max(100),
  code: z.string().trim().min(1).max(40),
  aisle: z.string().trim().max(20).optional(),
  rack: z.string().trim().max(20).optional(),
  shelf: z.string().trim().max(20).optional(),
  bin: z.string().trim().max(20).optional(),
  barcode: z.string().trim().max(80).optional(),
});

export async function createWarehouseZone(raw: unknown, actor: SessionUser) {
  if (!hasGranularPermission(actor, "warehouses", "create") && !hasPermission(actor, "inventory.manage")) throw new ForbiddenError();
  const v = zoneSchema.parse(raw);
  const scope = await getAccessScope(actor);
  const [warehouse] = await db.select({ id: warehouses.id, branchId: warehouses.branchId }).from(warehouses).where(eq(warehouses.id, v.warehouseId)).limit(1);
  if (!warehouse || !scopeAllowsWarehouse(scope, warehouse.id, warehouse.branchId)) throw new ForbiddenError("Warehouse access denied.", "WAREHOUSE_ACCESS_DENIED");
  const [row] = await db.insert(warehouseZones).values({ ...v, code: v.code.toUpperCase() }).onConflictDoUpdate({ target: [warehouseZones.warehouseId, warehouseZones.code], set: { name: v.name, type: v.type, isActive: true } }).returning();
  await audit({ actorId: actor.id, action: "warehouse.zone_saved", entityType: "warehouse_zone", entityId: row!.id, metadata: v });
  return row!;
}

export async function createWarehouseLocation(raw: unknown, actor: SessionUser) {
  if (!hasGranularPermission(actor, "warehouses", "create") && !hasPermission(actor, "inventory.manage")) throw new ForbiddenError();
  const v = locationSchema.parse(raw);
  const scope = await getAccessScope(actor);
  const [warehouse] = await db.select({ id: warehouses.id, branchId: warehouses.branchId, code: warehouses.code }).from(warehouses).where(eq(warehouses.id, v.warehouseId)).limit(1);
  if (!warehouse || !scopeAllowsWarehouse(scope, warehouse.id, warehouse.branchId)) throw new ForbiddenError("Warehouse access denied.", "WAREHOUSE_ACCESS_DENIED");
  const code = v.code.toUpperCase();
  const barcode = v.barcode?.trim() || `LOC-${warehouse.code}-${code}`.replace(/[^A-Z0-9-]/gi, "").toUpperCase();
  const [row] = await db
    .insert(warehouseLocations)
    .values({ warehouseId: v.warehouseId, zoneId: v.zoneId || null, name: v.name, code, aisle: v.aisle || null, rack: v.rack || null, shelf: v.shelf || null, bin: v.bin || null, barcode })
    .onConflictDoUpdate({ target: [warehouseLocations.warehouseId, warehouseLocations.code], set: { name: v.name, zoneId: v.zoneId || null, aisle: v.aisle || null, rack: v.rack || null, shelf: v.shelf || null, bin: v.bin || null, barcode, isActive: true } })
    .returning();
  await audit({ actorId: actor.id, action: "warehouse.location_saved", entityType: "warehouse_location", entityId: row!.id, metadata: { warehouseId: v.warehouseId, code } });
  return row!;
}

export async function listWarehouseLayout(actor?: SessionUser | null) {
  if (actor && !hasGranularPermission(actor, "warehouses", "view") && !hasGranularPermission(actor, "inventory", "view")) throw new ForbiddenError();
  const scope = actor ? await getAccessScope(actor) : null;
  // Qualify outer references explicitly: unqualified columns in correlated subqueries
  // would otherwise bind to a same-named id column on the inner table.
  const warehouseId = sql.raw('"warehouses"."id"');
  const rows = await db
    .select({
      id: warehouses.id,
      name: warehouses.name,
      code: warehouses.code,
      branchId: warehouses.branchId,
      isActive: warehouses.isActive,
      zones: sql<number>`(select count(*)::int from ${warehouseZones} z where z.warehouse_id = ${warehouseId})`,
      locations: sql<number>`(select count(*)::int from ${warehouseLocations} l where l.warehouse_id = ${warehouseId})`,
      units: sql<number>`coalesce((select sum(ws.on_hand)::int from ${warehouseStock} ws where ws.warehouse_id = ${warehouseId}), 0)`,
    })
    .from(warehouses)
    .orderBy(asc(warehouses.name));
  return rows.filter((r) => !scope || scopeAllowsWarehouse(scope, r.id, r.branchId));
}

export async function getWarehouseLocations(warehouseId: string, actor?: SessionUser | null) {
  if (actor) {
    if (!hasGranularPermission(actor, "warehouses", "view") && !hasGranularPermission(actor, "inventory", "view")) throw new ForbiddenError();
    await assertWarehouseAccess(actor, warehouseId);
  }
  const [locations, zones] = await Promise.all([
    db.select().from(warehouseLocations).where(eq(warehouseLocations.warehouseId, warehouseId)).orderBy(asc(warehouseLocations.code)),
    db.select().from(warehouseZones).where(eq(warehouseZones.warehouseId, warehouseId)).orderBy(asc(warehouseZones.code)),
  ]);
  return { zones, locations };
}

/** Active warehouse options are limited to the caller's branch/warehouse assignment. */
export async function listAccessibleWarehouses(actor: SessionUser) {
  if (!hasGranularPermission(actor, "warehouses", "view") && !hasGranularPermission(actor, "inventory", "view")) throw new ForbiddenError();
  const scope = await getAccessScope(actor);
  const rows = await db
    .select({ id: warehouses.id, name: warehouses.name, code: warehouses.code, branchId: warehouses.branchId })
    .from(warehouses)
    .where(eq(warehouses.isActive, true))
    .orderBy(desc(warehouses.isDefault), asc(warehouses.name));
  return rows.filter((row) => scopeAllowsWarehouse(scope, row.id, row.branchId));
}

/** Staff who may be assigned work at a warehouse (explicitly scoped staff only; unassigned staff remain available). */
export async function listWarehouseOperators(actor: SessionUser, warehouseId?: string | null) {
  if (!hasGranularPermission(actor, "warehouses", "view") && !hasGranularPermission(actor, "inventory", "view")) throw new ForbiddenError();
  let warehouseBranchId: string | null = null;
  if (warehouseId) {
    await assertWarehouseAccess(actor, warehouseId);
    const [warehouse] = await db.select({ branchId: warehouses.branchId }).from(warehouses).where(eq(warehouses.id, warehouseId)).limit(1);
    warehouseBranchId = warehouse?.branchId ?? null;
  }
  const rows = await db
    .select({ id: users.id, name: users.name, email: users.email, roleName: sql<string>`r.name` })
    .from(users)
    .innerJoin(sql`roles r`, sql`r.id = ${users.roleId}`)
    .where(sql`r.is_staff = true and ${users.deletedAt} is null and ${users.isSuspended} = false`)
    .orderBy(asc(users.name))
    .limit(500);
  if (!warehouseId) return rows;
  const eligible = [];
  for (const row of rows) {
    const scope = await getAccessScope(row);
    if (scopeAllowsWarehouse(scope, warehouseId, warehouseBranchId)) eligible.push(row);
  }
  return eligible;
}

async function assertAssignableOperator(userId: string | null | undefined, warehouseId: string) {
  if (!userId) return;
  const [staff] = await db
    .select({ id: users.id })
    .from(users)
    .innerJoin(sql`roles r`, sql`r.id = ${users.roleId}`)
    .where(and(eq(users.id, userId), sql`r.is_staff = true`, isNull(users.deletedAt), eq(users.isSuspended, false)))
    .limit(1);
  if (!staff) throw new AppError("Choose an active staff member for this warehouse task.", "ASSIGNEE_INVALID", 400);
  const [warehouse] = await db.select({ branchId: warehouses.branchId }).from(warehouses).where(eq(warehouses.id, warehouseId)).limit(1);
  const scope = await getAccessScope(staff);
  if (!scopeAllowsWarehouse(scope, warehouseId, warehouse?.branchId ?? null)) {
    throw new ForbiddenError("That staff member is not assigned to this warehouse.", "ASSIGNEE_WAREHOUSE_DENIED");
  }
}

/* ─────────────────────────────── Barcodes ─────────────────────────────── */

export function ean13CheckDigit(twelve: string): string {
  const digits = twelve.replace(/\D/g, "").padStart(12, "0").slice(0, 12);
  let sum = 0;
  for (let i = 0; i < 12; i++) sum += Number(digits[i]) * (i % 2 === 0 ? 1 : 3);
  return String((10 - (sum % 10)) % 10);
}

export function makeEan13(seed: string): string {
  const digits = seed.replace(/\D/g, "").padStart(12, "0").slice(-12);
  return `${digits}${ean13CheckDigit(digits)}`;
}

export async function ensureVariantBarcode(variantId: string, actor: SessionUser, symbology: "CODE128" | "EAN13" | "QR" = "CODE128") {
  if (!hasGranularPermission(actor, "inventory", "create") && !hasPermission(actor, "products.manage")) throw new ForbiddenError();
  const [variant] = await db.select({ id: productVariants.id, sku: productVariants.sku, barcode: productVariants.barcode }).from(productVariants).where(eq(productVariants.id, variantId)).limit(1);
  if (!variant) throw new NotFoundError("Product variant not found.", "VARIANT_NOT_FOUND");
  const code = symbology === "EAN13" ? makeEan13(`${Date.now()}${variant.id.replace(/\D/g, "")}`) : (variant.barcode || variant.sku).toUpperCase();
  const [existing] = await db.select().from(productBarcodes).where(eq(productBarcodes.code, code)).limit(1);
  if (existing && existing.variantId !== variantId) throw new AppError("That barcode is already assigned.", "BARCODE_DUPLICATE", 409);
  const [row] = await db
    .insert(productBarcodes)
    .values({ variantId, code, symbology, isPrimary: true, createdBy: actor.id })
    .onConflictDoUpdate({ target: productBarcodes.code, set: { symbology, isPrimary: true } })
    .returning();
  if (!variant.barcode) await db.update(productVariants).set({ barcode: code }).where(eq(productVariants.id, variantId));
  await audit({ actorId: actor.id, action: "warehouse.barcode_created", entityType: "product_variant", entityId: variantId, metadata: { code, symbology } });
  return row!;
}

export async function scanCode(code: string, warehouseId?: string | null, actor?: SessionUser | null) {
  if (actor) {
    if (!hasGranularPermission(actor, "inventory", "view") && !hasGranularPermission(actor, "warehouses", "view")) throw new ForbiddenError();
    if (warehouseId) await assertWarehouseAccess(actor, warehouseId);
  }
  const clean = code.trim();
  if (!clean) throw new AppError("Scan a product or location barcode.", "SCAN_REQUIRED", 400);
  const variantId = sql.raw('"product_variants"."id"');
  const [location] = await db.select().from(warehouseLocations).where(eq(warehouseLocations.barcode, clean.toUpperCase())).limit(1);
  if (location) return { type: "LOCATION" as const, location };
  const [row] = await db
    .select({
      barcode: productBarcodes.code,
      symbology: productBarcodes.symbology,
      variantId: productVariants.id,
      sku: productVariants.sku,
      variantName: productVariants.name,
      productName: sql<string>`p.name`,
      onHand: sql<number>`coalesce(${inventory.onHand}, 0)::int`,
      reserved: sql<number>`coalesce(${inventory.reserved}, 0)::int`,
      locationOnHand: warehouseId ? sql<number | null>`(select ls.on_hand from ${locationStock} ls where ls.warehouse_id = ${warehouseId} and ls.variant_id = ${variantId} order by ls.updated_at asc limit 1)` : sql<number | null>`null`,
      locationCode: warehouseId ? sql<string | null>`(select l.code from ${locationStock} ls join ${warehouseLocations} l on l.id = ls.location_id where ls.warehouse_id = ${warehouseId} and ls.variant_id = ${variantId} order by ls.updated_at asc limit 1)` : sql<string | null>`null`,
    })
    .from(productBarcodes)
    .innerJoin(productVariants, eq(productVariants.id, productBarcodes.variantId))
    .innerJoin(sql`products p`, sql`p.id = ${productVariants.productId}`)
    .leftJoin(inventory, eq(inventory.variantId, productVariants.id))
    .where(eq(productBarcodes.code, clean))
    .limit(1);
  if (row) return { type: "PRODUCT" as const, product: row };
  const [variant] = await db.select({ variantId: productVariants.id, sku: productVariants.sku, variantName: productVariants.name, productName: sql<string>`p.name` }).from(productVariants).innerJoin(sql`products p`, sql`p.id = ${productVariants.productId}`).where(eq(productVariants.barcode, clean)).limit(1);
  if (variant) return { type: "PRODUCT" as const, product: variant };
  throw new NotFoundError("No product or location matches that barcode.", "BARCODE_NOT_FOUND");
}

/* ─────────────────────────── Picking / packing ─────────────────────────── */

export async function createPickList(input: { orderId: string; warehouseId: string; assignedTo?: string | null }, actor: SessionUser) {
  if (!hasGranularPermission(actor, "inventory", "create") && !hasPermission(actor, "orders.edit")) throw new ForbiddenError();
  await assertWarehouseAccess(actor, input.warehouseId);
  await assertAssignableOperator(input.assignedTo, input.warehouseId);
  const [order] = await db.select({ id: orders.id, status: orders.status, paymentState: orders.paymentState, number: orders.number }).from(orders).where(eq(orders.id, input.orderId)).limit(1);
  if (!order) throw new NotFoundError("Order not found.", "ORDER_NOT_FOUND");
  const pickableFulfilment = ["PENDING", "PROCESSING", "SOURCING", "READY_FOR_DISPATCH"].includes(order.status);
  const funded = ["PAID", "OVERPAID"].includes(order.paymentState);
  if (!pickableFulfilment || !funded) {
    throw new AppError(`Order ${order.number} is ${order.status.toLowerCase().replaceAll("_", " ")} (${order.paymentState.toLowerCase().replace(/_/g, " ")}). Pick lists can only be created for fully paid orders that are ready to fulfil.`, "ORDER_NOT_PICKABLE", 409);
  }
  const [existing] = await db.select().from(pickLists).where(and(eq(pickLists.orderId, input.orderId), eq(pickLists.warehouseId, input.warehouseId))).limit(1);
  if (existing) return existing;
  const lines = await db.select({ variantId: orderItems.variantId, quantity: orderItems.quantity }).from(orderItems).where(eq(orderItems.orderId, input.orderId));
  const validLines = lines.filter((l): l is { variantId: string; quantity: number } => !!l.variantId && l.quantity > 0);
  if (!validLines.length) throw new AppError("This order has no pickable stock lines.", "PICK_LIST_EMPTY", 409);
  return db.transaction(async (tx) => {
    const [list] = await tx.insert(pickLists).values({ number: ref("PICK"), orderId: input.orderId, warehouseId: input.warehouseId, assignedTo: input.assignedTo ?? null, status: "PENDING" }).returning();
    await tx.insert(pickListItems).values(validLines.map((l) => ({ pickListId: list!.id, variantId: l.variantId, quantity: l.quantity })));
    await audit({ actorId: actor.id, action: "warehouse.pick_list_created", entityType: "pick_list", entityId: list!.id, metadata: { orderId: input.orderId, orderNumber: order.number, warehouseId: input.warehouseId, assignedTo: input.assignedTo ?? null, lines: validLines.length } }, tx);
    return list!;
  });
}

export async function assignPickList(id: string, assignedTo: string | null, actor: SessionUser) {
  if (!hasGranularPermission(actor, "inventory", "edit") && !hasPermission(actor, "orders.edit")) throw new ForbiddenError();
  const [list] = await db.select().from(pickLists).where(eq(pickLists.id, id)).limit(1);
  if (!list) throw new NotFoundError("Pick list not found.", "PICK_LIST_NOT_FOUND");
  if (list.status === "DISPATCHED" || list.status === "CANCELLED") throw new AppError("A dispatched or cancelled pick list cannot be reassigned.", "PICK_LIST_LOCKED", 409);
  await assertWarehouseAccess(actor, list.warehouseId);
  await assertAssignableOperator(assignedTo, list.warehouseId);
  const [row] = await db.update(pickLists).set({ assignedTo }).where(eq(pickLists.id, id)).returning();
  await audit({ actorId: actor.id, action: "warehouse.pick_list_assigned", entityType: "pick_list", entityId: id, metadata: { number: list.number, assignedTo } });
  return row!;
}

export async function listPickLists(limit = 100, actor?: SessionUser | null) {
  const conditions: SQL[] = [];
  if (actor) {
    if (!hasGranularPermission(actor, "warehouses", "view") && !hasGranularPermission(actor, "inventory", "view")) throw new ForbiddenError();
    const scope = await getAccessScope(actor);
    if (!scope.unrestricted) {
      const allowed = [];
      if (scope.warehouseIds.length) allowed.push(inArray(pickLists.warehouseId, scope.warehouseIds));
      if (scope.branchIds.length) allowed.push(inArray(warehouses.branchId, scope.branchIds));
      if (allowed.length) conditions.push(or(...allowed)!);
    }
  }
  return db
    .select({
      id: pickLists.id,
      number: pickLists.number,
      status: pickLists.status,
      warehouseId: pickLists.warehouseId,
      orderId: pickLists.orderId,
      assignedTo: pickLists.assignedTo,
      orderNumber: orders.number,
      orderStatus: orders.status,
      warehouseName: warehouses.name,
      assignedToName: users.name,
      carrier: pickLists.carrier,
      trackingNumber: pickLists.trackingNumber,
      createdAt: pickLists.createdAt,
      packedAt: pickLists.packedAt,
      dispatchedAt: pickLists.dispatchedAt,
    })
    .from(pickLists)
    .leftJoin(orders, eq(orders.id, pickLists.orderId))
    .innerJoin(warehouses, eq(warehouses.id, pickLists.warehouseId))
    .leftJoin(users, eq(users.id, pickLists.assignedTo))
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(pickLists.createdAt))
    .limit(Math.min(limit, 300));
}

export async function getPickList(id: string, actor?: SessionUser | null) {
  const [list] = await db.select().from(pickLists).where(eq(pickLists.id, id)).limit(1);
  if (!list) throw new NotFoundError("Pick list not found.", "PICK_LIST_NOT_FOUND");
  if (actor) {
    if (!hasGranularPermission(actor, "warehouses", "view") && !hasGranularPermission(actor, "inventory", "view") && !hasPermission(actor, "orders.view")) throw new ForbiddenError();
    await assertWarehouseAccess(actor, list.warehouseId);
  }
  const items = await db
    .select({ id: pickListItems.id, variantId: pickListItems.variantId, quantity: pickListItems.quantity, pickedQuantity: pickListItems.pickedQuantity, status: pickListItems.status, sku: productVariants.sku, variantName: productVariants.name, productName: sql<string>`p.name`, locationId: pickListItems.locationId, locationCode: warehouseLocations.code })
    .from(pickListItems)
    .innerJoin(productVariants, eq(productVariants.id, pickListItems.variantId))
    .innerJoin(sql`products p`, sql`p.id = ${productVariants.productId}`)
    .leftJoin(warehouseLocations, eq(warehouseLocations.id, pickListItems.locationId))
    .where(eq(pickListItems.pickListId, id));
  return { list, items };
}

export async function pickItem(input: { pickListId: string; itemId: string; barcode: string; locationId?: string; quantity?: number }, actor: SessionUser) {
  if (!hasGranularPermission(actor, "inventory", "edit") && !hasPermission(actor, "orders.edit")) throw new ForbiddenError();
  const [visible] = await db.select({ warehouseId: pickLists.warehouseId }).from(pickLists).where(eq(pickLists.id, input.pickListId)).limit(1);
  if (!visible) throw new NotFoundError("Pick list not found.", "PICK_LIST_NOT_FOUND");
  await assertWarehouseAccess(actor, visible.warehouseId);
  const scanned = await scanCode(input.barcode, visible.warehouseId, actor);
  return db.transaction(async (tx) => {
    const [list] = await tx.select().from(pickLists).where(eq(pickLists.id, input.pickListId)).for("update");
    if (!list) throw new NotFoundError("Pick list not found.", "PICK_LIST_NOT_FOUND");
    if (!["PENDING", "PICKING"].includes(list.status)) throw new AppError("This pick list is no longer open for scanning.", "PICK_LIST_LOCKED", 409);
    const [item] = await tx.select().from(pickListItems).where(and(eq(pickListItems.id, input.itemId), eq(pickListItems.pickListId, input.pickListId))).limit(1).for("update");
    if (!item) throw new NotFoundError("Pick line not found.", "PICK_ITEM_NOT_FOUND");
    if (scanned.type !== "PRODUCT" || scanned.product.variantId !== item.variantId) throw new AppError("The scanned product does not match this pick line.", "PICK_BARCODE_MISMATCH", 409);
    const remaining = item.quantity - item.pickedQuantity;
    if (remaining <= 0) return item;
    const requested = input.quantity ?? 1;
    if (!Number.isInteger(requested) || requested < 1) throw new AppError("Pick quantity must be at least one whole unit.", "PICK_QUANTITY_INVALID", 400);
    const quantity = Math.min(remaining, requested);

    let locationId = input.locationId || item.locationId || null;
    if (locationId) {
      const [location] = await tx.select({ id: warehouseLocations.id }).from(warehouseLocations).where(and(eq(warehouseLocations.id, locationId), eq(warehouseLocations.warehouseId, list.warehouseId), eq(warehouseLocations.isActive, true))).limit(1);
      if (!location) throw new AppError("The selected bin does not belong to this warehouse.", "LOCATION_WAREHOUSE_MISMATCH", 400);
      const [stock] = await tx.select({ onHand: locationStock.onHand, reserved: locationStock.reserved, damaged: locationStock.damaged }).from(locationStock).where(and(eq(locationStock.locationId, locationId), eq(locationStock.variantId, item.variantId))).limit(1);
      const available = Math.max(0, (stock?.onHand ?? 0) - (stock?.reserved ?? 0) - (stock?.damaged ?? 0));
      if (available < quantity) throw new AppError(`Only ${available} unit(s) are available in the selected bin.`, "LOCATION_INSUFFICIENT_STOCK", 409);
    } else {
      const stockRows = await tx.select({ locationId: locationStock.locationId }).from(locationStock).where(and(eq(locationStock.warehouseId, list.warehouseId), eq(locationStock.variantId, item.variantId), sql`${locationStock.onHand} - ${locationStock.reserved} - ${locationStock.damaged} > 0`)).limit(2);
      if (stockRows.length === 1) locationId = stockRows[0]!.locationId;
      else if (stockRows.length > 1) throw new AppError("Select the bin this stock is being picked from.", "PICK_LOCATION_REQUIRED", 409);
    }

    const [updated] = await tx.update(pickListItems).set({ pickedQuantity: item.pickedQuantity + quantity, status: item.pickedQuantity + quantity >= item.quantity ? "PICKED" : "PENDING", locationId }).where(eq(pickListItems.id, item.id)).returning();
    await tx.update(pickLists).set({ status: "PICKING" }).where(and(eq(pickLists.id, input.pickListId), eq(pickLists.status, "PENDING")));
    return updated!;
  });
}

export async function packPickList(id: string, actor: SessionUser) {
  if (!hasGranularPermission(actor, "inventory", "edit") && !hasPermission(actor, "orders.edit")) throw new ForbiddenError();
  const { list } = await getPickList(id);
  await assertWarehouseAccess(actor, list.warehouseId);
  return db.transaction(async (tx) => {
    const [locked] = await tx.select().from(pickLists).where(eq(pickLists.id, id)).for("update");
    if (!locked) throw new NotFoundError("Pick list not found.", "PICK_LIST_NOT_FOUND");
    if (locked.status === "PACKED" || locked.status === "DISPATCHED") return locked;
    if (!["PENDING", "PICKING"].includes(locked.status)) throw new AppError("This pick list cannot be packed.", "PICK_LIST_LOCKED", 409);
    const items = await tx.select({ quantity: pickListItems.quantity, pickedQuantity: pickListItems.pickedQuantity }).from(pickListItems).where(eq(pickListItems.pickListId, id));
    if (!items.length || !items.every((i) => i.pickedQuantity >= i.quantity)) throw new AppError("Every item must be scanned before packing.", "PICK_INCOMPLETE", 409);
    const [row] = await tx.update(pickLists).set({ status: "PACKED", packedBy: actor.id, packedAt: new Date() }).where(eq(pickLists.id, id)).returning();
    await audit({ actorId: actor.id, action: "warehouse.packed", entityType: "pick_list", entityId: id, metadata: { number: locked.number } }, tx);
    return row!;
  });
}

export async function dispatchPickList(id: string, actor: SessionUser, input: { carrier?: string; trackingNumber?: string; trackingUrl?: string }) {
  if (!hasGranularPermission(actor, "inventory", "edit") && !hasPermission(actor, "orders.edit")) throw new ForbiddenError();
  const [visible] = await db.select({ warehouseId: pickLists.warehouseId }).from(pickLists).where(eq(pickLists.id, id)).limit(1);
  if (!visible) throw new NotFoundError("Pick list not found.", "PICK_LIST_NOT_FOUND");
  await assertWarehouseAccess(actor, visible.warehouseId);
  return db.transaction(async (tx) => {
    const [list] = await tx.select().from(pickLists).where(eq(pickLists.id, id)).for("update");
    if (!list) throw new NotFoundError("Pick list not found.", "PICK_LIST_NOT_FOUND");
    if (list.status === "DISPATCHED") return list;
    if (list.status !== "PACKED") throw new AppError("Pack and verify the pick list before dispatch.", "PICK_NOT_PACKED", 409);
    const items = await tx.select().from(pickListItems).where(eq(pickListItems.pickListId, id));
    const [warehouse] = await tx.select({ branchId: warehouses.branchId }).from(warehouses).where(eq(warehouses.id, list.warehouseId)).limit(1);
    for (const item of items) {
      const [ws] = await tx.select().from(warehouseStock).where(and(eq(warehouseStock.warehouseId, list.warehouseId), eq(warehouseStock.variantId, item.variantId))).for("update");
      const available = ws ? ws.onHand - ws.reserved - ws.damaged : 0;
      if (!ws || available < item.quantity) throw new AppError(`Insufficient warehouse stock for one or more picked items.`, "WAREHOUSE_STOCK_SHORT", 409);
      await tx.update(warehouseStock).set({ onHand: ws.onHand - item.quantity, updatedAt: new Date() }).where(and(eq(warehouseStock.warehouseId, list.warehouseId), eq(warehouseStock.variantId, item.variantId)));
      await tx.update(pickListItems).set({ status: "PACKED" }).where(eq(pickListItems.id, item.id));
      if (item.locationId) await consumeLocationStockTx(tx, list.warehouseId, { variantId: item.variantId, locationId: item.locationId, quantity: item.quantity, referenceType: "PICK_LIST", referenceId: id, note: `Dispatched on ${list.number}` }, actor.id, false);
      await recordInventoryMovementTx(tx, {
        variantId: item.variantId,
        type: "SALE",
        quantity: 0,
        physicalQuantity: -item.quantity,
        warehouseId: list.warehouseId,
        branchId: warehouse?.branchId ?? null,
        locationId: item.locationId,
        referenceType: "PICK_LIST",
        referenceId: id,
        transactionRef: `PICK:${list.id}`,
        idempotencyKey: `pick-dispatch:${id}:${item.id}`,
        note: `Picked, packed and dispatched on ${list.number}`,
        actorId: actor.id,
        beforeQuantity: ws.onHand,
        afterQuantity: ws.onHand - item.quantity,
      });
    }
    const [row] = await tx.update(pickLists).set({ status: "DISPATCHED", dispatchedBy: actor.id, dispatchedAt: new Date(), carrier: input.carrier || null, trackingNumber: input.trackingNumber || null }).where(eq(pickLists.id, id)).returning();
    await audit({ actorId: actor.id, action: "warehouse.dispatched", entityType: "pick_list", entityId: id, metadata: { number: list.number, orderId: list.orderId, carrier: input.carrier } }, tx);
    return row!;
  });
}

/* ───────────────────────────── Cycle counts ───────────────────────────── */

export async function listCycleCounts(actor: SessionUser, limit = 20) {
  if (!hasGranularPermission(actor, "warehouses", "view") && !hasGranularPermission(actor, "inventory", "view")) throw new ForbiddenError();
  const scope = await getAccessScope(actor);
  const take = Math.min(Math.max(limit, 1), 100);
  if (scope.unrestricted) return db.select().from(cycleCounts).orderBy(desc(cycleCounts.createdAt)).limit(take);
  const allowed = await db.select({ id: warehouses.id, branchId: warehouses.branchId }).from(warehouses);
  const ids = allowed.filter((w) => scopeAllowsWarehouse(scope, w.id, w.branchId)).map((w) => w.id);
  if (!ids.length) return [];
  return db.select().from(cycleCounts).where(inArray(cycleCounts.warehouseId, ids)).orderBy(desc(cycleCounts.createdAt)).limit(take);
}

export async function createCycleCount(input: { warehouseId: string; type: "SCHEDULED" | "RANDOM" | "LOCATION" | "BARCODE"; locationId?: string; variantIds?: string[]; scheduledAt?: string; note?: string }, actor: SessionUser) {
  if (!hasGranularPermission(actor, "inventory", "create") && !hasPermission(actor, "warehouses.manage")) throw new ForbiddenError();
  await assertWarehouseAccess(actor, input.warehouseId);
  return db.transaction(async (tx) => {
    if (input.locationId) {
      const [location] = await tx.select({ id: warehouseLocations.id }).from(warehouseLocations).where(and(eq(warehouseLocations.id, input.locationId), eq(warehouseLocations.warehouseId, input.warehouseId), eq(warehouseLocations.isActive, true))).limit(1);
      if (!location) throw new AppError("The selected bin does not belong to this warehouse.", "LOCATION_WAREHOUSE_MISMATCH", 400);
    }
    let variantIds = input.variantIds ?? [];
    if (!variantIds.length && input.locationId) {
      const rows = await tx.select({ variantId: locationStock.variantId }).from(locationStock).where(eq(locationStock.locationId, input.locationId));
      variantIds = rows.map((r) => r.variantId);
    }
    if (!variantIds.length) {
      const rows = await tx.select({ variantId: warehouseStock.variantId }).from(warehouseStock).where(eq(warehouseStock.warehouseId, input.warehouseId)).limit(500);
      variantIds = rows.map((r) => r.variantId);
    }
    variantIds = [...new Set(variantIds)];
    if (!variantIds.length) throw new AppError("There is no stock to count at this warehouse.", "CYCLE_COUNT_EMPTY", 409);
    const scheduledAt = input.scheduledAt ? new Date(input.scheduledAt) : null;
    if (scheduledAt && Number.isNaN(scheduledAt.getTime())) throw new AppError("Enter a valid schedule date.", "SCHEDULE_INVALID", 400);
    const future = !!scheduledAt && scheduledAt.getTime() > Date.now();
    const now = new Date();
    const [count] = await tx.insert(cycleCounts).values({
      number: ref("CC"),
      warehouseId: input.warehouseId,
      type: input.type,
      locationId: input.locationId ?? null,
      scheduledAt,
      status: future ? "DRAFT" : "COUNTING",
      startedAt: future ? null : now,
      createdBy: actor.id,
      note: input.note ?? null,
    }).returning();
    const lines = [];
    for (const variantId of variantIds.slice(0, 2000)) {
      const [stock] = await tx
        .select({ expected: sql<number>`coalesce(sum(${locationStock.onHand} - ${locationStock.damaged}), 0)::int` })
        .from(locationStock)
        .where(and(eq(locationStock.warehouseId, input.warehouseId), eq(locationStock.variantId, variantId), input.locationId ? eq(locationStock.locationId, input.locationId) : undefined));
      const [aggregate] = await tx.select({ onHand: warehouseStock.onHand, damaged: warehouseStock.damaged }).from(warehouseStock).where(and(eq(warehouseStock.warehouseId, input.warehouseId), eq(warehouseStock.variantId, variantId))).limit(1);
      const expected = input.locationId ? Number(stock?.expected ?? 0) : Math.max(0, (aggregate?.onHand ?? 0) - (aggregate?.damaged ?? 0));
      lines.push({ cycleCountId: count!.id, variantId, locationId: input.locationId ?? null, expectedQuantity: expected });
    }
    await tx.insert(cycleCountLines).values(lines);
    await audit({ actorId: actor.id, action: "warehouse.cycle_count_started", entityType: "cycle_count", entityId: count!.id, metadata: { type: input.type, lines: lines.length, scheduledAt: scheduledAt?.toISOString() ?? null } }, tx);
    return count!;
  });
}

export async function recordCycleCountLine(input: { cycleCountId: string; lineId: string; countedQuantity: number; reason?: string }, actor: SessionUser) {
  if (!hasGranularPermission(actor, "inventory", "edit") && !hasPermission(actor, "warehouses.manage")) throw new ForbiddenError();
  const [count] = await db.select({ status: cycleCounts.status, warehouseId: cycleCounts.warehouseId }).from(cycleCounts).where(eq(cycleCounts.id, input.cycleCountId)).limit(1);
  if (!count) throw new NotFoundError("Cycle count not found.", "CYCLE_COUNT_NOT_FOUND");
  await assertWarehouseAccess(actor, count.warehouseId);
  if (count.status !== "COUNTING") throw new AppError(count.status === "DRAFT" ? "Start this scheduled count before entering quantities." : "This count is not open for editing.", "CYCLE_COUNT_LOCKED", 409);
  if (!Number.isInteger(input.countedQuantity) || input.countedQuantity < 0) throw new AppError("Counted quantity must be zero or more.", "COUNT_INVALID", 400);
  const [line] = await db.update(cycleCountLines).set({ countedQuantity: input.countedQuantity, variance: sql`${input.countedQuantity} - ${cycleCountLines.expectedQuantity}`, reason: input.reason ?? null, countedBy: actor.id, countedAt: new Date() }).where(and(eq(cycleCountLines.id, input.lineId), eq(cycleCountLines.cycleCountId, input.cycleCountId))).returning();
  if (!line) throw new NotFoundError("Count line not found.", "CYCLE_COUNT_LINE_NOT_FOUND");
  return line;
}

export async function startCycleCount(id: string, actor: SessionUser) {
  if (!hasGranularPermission(actor, "inventory", "edit") && !hasPermission(actor, "warehouses.manage")) throw new ForbiddenError();
  const [count] = await db.select({ warehouseId: cycleCounts.warehouseId }).from(cycleCounts).where(eq(cycleCounts.id, id)).limit(1);
  if (!count) throw new NotFoundError("Cycle count not found.", "CYCLE_COUNT_NOT_FOUND");
  await assertWarehouseAccess(actor, count.warehouseId);
  const [row] = await db.update(cycleCounts).set({ status: "COUNTING", startedAt: new Date(), updatedAt: new Date() }).where(and(eq(cycleCounts.id, id), eq(cycleCounts.status, "DRAFT"))).returning();
  if (!row) throw new AppError("Only a scheduled draft count can be started.", "CYCLE_COUNT_INVALID_STATE", 409);
  await audit({ actorId: actor.id, action: "warehouse.cycle_count_started", entityType: "cycle_count", entityId: id, metadata: { number: row.number } });
  return row;
}

export async function submitCycleCount(id: string, actor: SessionUser) {
  if (!hasGranularPermission(actor, "inventory", "edit") && !hasPermission(actor, "warehouses.manage")) throw new ForbiddenError();
  const [count] = await db.select({ warehouseId: cycleCounts.warehouseId }).from(cycleCounts).where(eq(cycleCounts.id, id)).limit(1);
  if (!count) throw new NotFoundError("Cycle count not found.", "CYCLE_COUNT_NOT_FOUND");
  await assertWarehouseAccess(actor, count.warehouseId);
  const [counted] = await db.select({ n: sql<number>`count(*)::int` }).from(cycleCountLines).where(and(eq(cycleCountLines.cycleCountId, id), sql`${cycleCountLines.countedQuantity} is not null`));
  if (!Number(counted?.n ?? 0)) throw new AppError("Enter at least one counted quantity before submitting.", "CYCLE_COUNT_NO_COUNTS", 409);
  const [row] = await db.update(cycleCounts).set({ status: "PENDING_APPROVAL", submittedAt: new Date(), updatedAt: new Date() }).where(and(eq(cycleCounts.id, id), eq(cycleCounts.status, "COUNTING"))).returning();
  if (!row) throw new AppError("Only an open count can be submitted.", "CYCLE_COUNT_INVALID_STATE", 409);
  return row;
}

/** Keeps bin-level stock aligned when an aggregate warehouse count is approved. */
async function applyCountVarianceToLocations(
  tx: DbOrTx,
  input: { warehouseId: string; variantId: string; variance: number; locationId?: string | null },
) {
  if (input.variance === 0) return;
  if (input.locationId) {
    const [loc] = await tx.select().from(locationStock).where(and(eq(locationStock.locationId, input.locationId), eq(locationStock.variantId, input.variantId))).for("update");
    if (loc) {
      const next = loc.onHand + input.variance;
      if (next < loc.reserved + loc.damaged) throw new AppError("The count would reduce bin stock below reserved or damaged units.", "CYCLE_COUNT_NEGATIVE", 409);
      await tx.update(locationStock).set({ onHand: next, updatedAt: new Date() }).where(and(eq(locationStock.locationId, loc.locationId), eq(locationStock.variantId, loc.variantId)));
    } else if (input.variance > 0) {
      await tx.insert(locationStock).values({ locationId: input.locationId, variantId: input.variantId, warehouseId: input.warehouseId, onHand: input.variance });
    } else {
      throw new AppError("The counted bin has no stock record to reduce.", "LOCATION_STOCK_MISSING", 409);
    }
    return;
  }
  const rows = await tx.select().from(locationStock).where(and(eq(locationStock.warehouseId, input.warehouseId), eq(locationStock.variantId, input.variantId))).orderBy(asc(locationStock.locationId)).for("update");
  if (!rows.length) return;
  let remaining = input.variance;
  if (remaining > 0) {
    await tx.update(locationStock).set({ onHand: rows[0]!.onHand + remaining, updatedAt: new Date() }).where(and(eq(locationStock.locationId, rows[0]!.locationId), eq(locationStock.variantId, input.variantId)));
    return;
  }
  for (const row of rows) {
    if (remaining >= 0) break;
    const available = Math.max(0, row.onHand - row.reserved - row.damaged);
    const take = Math.min(available, -remaining);
    if (take > 0) {
      await tx.update(locationStock).set({ onHand: row.onHand - take, updatedAt: new Date() }).where(and(eq(locationStock.locationId, row.locationId), eq(locationStock.variantId, row.variantId)));
      remaining += take;
    }
  }
  if (remaining < 0) throw new AppError("The count would reduce bin stock below zero.", "CYCLE_COUNT_NEGATIVE", 409);
}

/** Approval posts variances to both physical and sellable ledgers. Counts without a variance do not move stock. */
export async function approveCycleCount(id: string, actor: SessionUser, approve: boolean, note?: string) {
  if (!hasPermission(actor, "warehouses.approve") && !hasPermission(actor, "inventory.approve") && !hasPermission(actor, "inventory.manage")) throw new ForbiddenError();
  const [visible] = await db.select({ warehouseId: cycleCounts.warehouseId }).from(cycleCounts).where(eq(cycleCounts.id, id)).limit(1);
  if (!visible) throw new NotFoundError("Cycle count not found.", "CYCLE_COUNT_NOT_FOUND");
  await assertWarehouseAccess(actor, visible.warehouseId);
  return db.transaction(async (tx) => {
    const [count] = await tx.select().from(cycleCounts).where(eq(cycleCounts.id, id)).for("update");
    if (!count) throw new NotFoundError("Cycle count not found.", "CYCLE_COUNT_NOT_FOUND");
    if (count.status !== "PENDING_APPROVAL") throw new AppError("This count is not awaiting approval.", "CYCLE_COUNT_INVALID_STATE", 409);
    if (!approve) {
      const [row] = await tx.update(cycleCounts).set({ status: "COUNTING", note: note ?? count.note }).where(eq(cycleCounts.id, id)).returning();
      return row!;
    }
    const lines = await tx.select().from(cycleCountLines).where(eq(cycleCountLines.cycleCountId, id));
    const [warehouse] = await tx.select({ branchId: warehouses.branchId }).from(warehouses).where(eq(warehouses.id, count.warehouseId)).limit(1);
    let posted = 0;
    for (const line of lines) {
      if (line.countedQuantity == null || line.countedQuantity === line.expectedQuantity) continue;
      const variance = line.countedQuantity - line.expectedQuantity;
      const [stock] = await tx.select().from(warehouseStock).where(and(eq(warehouseStock.warehouseId, count.warehouseId), eq(warehouseStock.variantId, line.variantId))).for("update");
      if (!stock) throw new AppError("A warehouse stock row is missing for a counted line.", "WAREHOUSE_STOCK_MISSING", 409);
      const next = stock.onHand + variance;
      if (next < stock.reserved + stock.damaged) throw new AppError("The count would reduce stock below reserved or damaged units.", "CYCLE_COUNT_NEGATIVE", 409);
      await tx.update(warehouseStock).set({ onHand: next, updatedAt: new Date() }).where(and(eq(warehouseStock.warehouseId, count.warehouseId), eq(warehouseStock.variantId, line.variantId)));
      await tx.insert(inventory).values({ variantId: line.variantId }).onConflictDoNothing();
      const [inv] = await tx.select().from(inventory).where(eq(inventory.variantId, line.variantId)).for("update");
      if (!inv || inv.onHand + variance < inv.reserved) throw new AppError("The count would reduce network stock below reserved units.", "CYCLE_COUNT_NEGATIVE", 409);
      await tx.update(inventory).set({ onHand: inv.onHand + variance, lowStockNotifiedAt: null }).where(eq(inventory.variantId, line.variantId));
      await applyCountVarianceToLocations(tx, { warehouseId: count.warehouseId, variantId: line.variantId, variance, locationId: line.locationId });
      await recordInventoryMovementTx(tx, {
        variantId: line.variantId,
        type: "COUNT",
        quantity: variance,
        physicalQuantity: variance,
        warehouseId: count.warehouseId,
        branchId: warehouse?.branchId ?? null,
        locationId: line.locationId,
        referenceType: "CYCLE_COUNT",
        referenceId: id,
        transactionRef: `COUNT:${count.id}`,
        idempotencyKey: `cycle-count:${id}:${line.id}`,
        note: `Approved cycle count ${count.number}: expected ${line.expectedQuantity}, counted ${line.countedQuantity}`,
        actorId: actor.id,
        beforeQuantity: inv.onHand,
        afterQuantity: inv.onHand + variance,
      });
      posted++;
    }
    const [row] = await tx.update(cycleCounts).set({ status: "APPROVED", approvedAt: new Date(), approvedBy: actor.id, note: note ?? count.note }).where(eq(cycleCounts.id, id)).returning();
    await audit({ actorId: actor.id, action: "warehouse.cycle_count_approved", entityType: "cycle_count", entityId: id, metadata: { number: count.number, adjustments: posted } }, tx);
    return row!;
  });
}

/* ────────────────────────── Reorder & availability ────────────────────────── */

export const reorderRuleSchema = z.object({
  variantId: z.string().uuid(),
  warehouseId: z.string().uuid().optional().or(z.literal("")),
  reorderPoint: z.number().int().min(0).max(1_000_000),
  safetyStock: z.number().int().min(0).max(1_000_000).default(0),
  reorderQuantity: z.number().int().min(1).max(1_000_000),
  maxStock: z.number().int().min(1).max(1_000_000).nullable().optional(),
  leadTimeDays: z.number().int().min(0).max(365).nullable().optional(),
});

export async function upsertReorderRule(raw: unknown, actor: SessionUser) {
  if (!hasPermission(actor, "inventory.manage") && !hasPermission(actor, "procurement.manage")) throw new ForbiddenError();
  const v = reorderRuleSchema.parse(raw);
  const warehouseId = v.warehouseId || null;
  if (warehouseId) await assertWarehouseAccessForRule(actor, warehouseId);
  else if (!(await getAccessScope(actor)).unrestricted) throw new ForbiddenError("A company-wide reorder rule requires unrestricted branch access.", "WAREHOUSE_ACCESS_DENIED");
  const values = { variantId: v.variantId, warehouseId, reorderPoint: v.reorderPoint, safetyStock: v.safetyStock, reorderQuantity: v.reorderQuantity, maxStock: v.maxStock ?? null, leadTimeDays: v.leadTimeDays ?? null };
  // Postgres unique indexes treat NULLs as distinct, so ON CONFLICT cannot upsert a company-wide
  // rule (warehouse_id IS NULL). Resolve that case explicitly to avoid duplicate active rules.
  const [row] = await db.transaction(async (tx) => {
    if (!warehouseId) {
      const [existing] = await tx.select({ id: reorderRules.id }).from(reorderRules).where(and(eq(reorderRules.variantId, v.variantId), isNull(reorderRules.warehouseId))).orderBy(asc(reorderRules.createdAt)).limit(1);
      if (existing) {
        return tx.update(reorderRules).set({ ...values, isActive: true, updatedAt: new Date() }).where(eq(reorderRules.id, existing.id)).returning();
      }
      return tx.insert(reorderRules).values({ ...values, createdBy: actor.id }).returning();
    }
    return tx
      .insert(reorderRules)
      .values({ ...values, createdBy: actor.id })
      .onConflictDoUpdate({ target: [reorderRules.variantId, reorderRules.warehouseId], set: { reorderPoint: v.reorderPoint, safetyStock: v.safetyStock, reorderQuantity: v.reorderQuantity, maxStock: v.maxStock ?? null, leadTimeDays: v.leadTimeDays ?? null, isActive: true, updatedAt: new Date() } })
      .returning();
  });
  await audit({ actorId: actor.id, action: "inventory.reorder_rule_saved", entityType: "reorder_rule", entityId: row!.id, metadata: v });
  return row!;
}

async function assertWarehouseAccessForRule(actor: SessionUser, warehouseId: string) {
  const scope = await getAccessScope(actor);
  const [warehouse] = await db.select({ branchId: warehouses.branchId }).from(warehouses).where(eq(warehouses.id, warehouseId)).limit(1);
  if (!warehouse || !scopeAllowsWarehouse(scope, warehouseId, warehouse.branchId)) throw new ForbiddenError("Warehouse access denied.", "WAREHOUSE_ACCESS_DENIED");
}

export async function getReorderRecommendations(limit = 100, actor?: SessionUser | null) {
  const conditions: SQL[] = [eq(reorderRules.isActive, true)];
  if (actor) {
    if (!hasGranularPermission(actor, "warehouses", "view") && !hasGranularPermission(actor, "inventory", "view")) throw new ForbiddenError();
    const scope = await getAccessScope(actor);
    if (!scope.unrestricted) {
      const allowed = [];
      if (scope.warehouseIds.length) allowed.push(inArray(reorderRules.warehouseId, scope.warehouseIds));
      if (scope.branchIds.length) allowed.push(inArray(warehouses.branchId, scope.branchIds));
      if (!allowed.length) return [];
      conditions.push(or(...allowed)!);
    }
  }
  const variantId = sql.raw('"product_variants"."id"');
  const reorderWarehouseId = sql.raw('"reorder_rules"."warehouse_id"');
  const rows = await db
    .select({
      ruleId: reorderRules.id,
      variantId: productVariants.id,
      sku: productVariants.sku,
      productName: sql<string>`p.name`,
      warehouseId: reorderRules.warehouseId,
      reorderPoint: reorderRules.reorderPoint,
      safetyStock: reorderRules.safetyStock,
      reorderQuantity: reorderRules.reorderQuantity,
      leadTimeDays: reorderRules.leadTimeDays,
      available: sql<number>`coalesce((select sum(ws.on_hand - ws.reserved - ws.damaged)::int from ${warehouseStock} ws where ws.variant_id = ${variantId} and (${reorderWarehouseId}::uuid is null or ws.warehouse_id = ${reorderWarehouseId})), 0)`,
      onOrder: sql<number>`coalesce((select sum(poi.quantity_ordered - poi.quantity_received - poi.quantity_damaged)::int from purchase_order_items poi join purchase_orders po on po.id = poi.purchase_order_id where poi.variant_id = ${variantId} and po.status in ('SUBMITTED','APPROVED','PARTIALLY_RECEIVED')), 0)`,
    })
    .from(reorderRules)
    .innerJoin(productVariants, eq(productVariants.id, reorderRules.variantId))
    .leftJoin(warehouses, eq(warehouses.id, reorderRules.warehouseId))
    .innerJoin(sql`products p`, sql`p.id = ${productVariants.productId}`)
    .where(and(...conditions))
    .limit(Math.min(limit, 500));
  return rows
    .map((r) => {
      const available = Number(r.available);
      const onOrder = Number(r.onOrder);
      const target = Math.max(r.reorderPoint, r.safetyStock);
      const shouldReorder = available + onOrder <= target;
      const suggestedQuantity = shouldReorder ? Math.max(r.reorderQuantity, target + r.reorderQuantity - available - onOrder) : 0;
      return { ...r, available, onOrder, shouldReorder, suggestedQuantity, reason: shouldReorder ? `${available} available plus ${onOrder} on order is at/below the reorder point ${target}.` : "Stock and open purchase orders cover the reorder point." };
    })
    .filter((r) => r.shouldReorder);
}

export async function createAvailabilityAlert(input: { variantId: string; email?: string | null; phone?: string | null; channel?: "EMAIL" | "WHATSAPP"; userId?: string | null }) {
  if (!input.email && !input.phone) throw new AppError("Enter an email or WhatsApp number for the availability alert.", "ALERT_CONTACT_REQUIRED", 400);
  const [row] = await db.insert(stockAvailabilityAlerts).values({ variantId: input.variantId, email: input.email || null, phone: input.phone || null, userId: input.userId ?? null, channel: input.channel ?? (input.phone ? "WHATSAPP" : "EMAIL"), status: "ACTIVE" }).returning();
  return row!;
}

/** Notifies subscribers when stock becomes available. Called after receipt/count adjustments. */
export async function notifyAvailabilityAlerts(variantId: string, actor?: SessionUser | null): Promise<{ notified: number }> {
  if (actor && !hasPermission(actor, "inventory.manage") && !hasPermission(actor, "procurement.manage") && !hasGranularPermission(actor, "inventory", "edit")) throw new ForbiddenError();
  const [available] = await db.select({ onHand: inventory.onHand, reserved: inventory.reserved }).from(inventory).where(eq(inventory.variantId, variantId)).limit(1);
  if (!available || available.onHand <= available.reserved) return { notified: 0 };
  const alerts = await db.select().from(stockAvailabilityAlerts).where(and(eq(stockAvailabilityAlerts.variantId, variantId), eq(stockAvailabilityAlerts.status, "ACTIVE"))).limit(200);
  const [product] = await db
    .select({ name: sql<string>`p.name`, slug: sql<string>`p.slug` })
    .from(productVariants)
    .innerJoin(sql`products p`, sql`p.id = ${productVariants.productId}`)
    .where(eq(productVariants.id, variantId))
    .limit(1);
  const { queueNotification } = await import("./notifications");
  for (const alert of alerts) {
    if (alert.channel === "WHATSAPP" && alert.phone) {
      const { listWhatsAppConversations, sendConversationMessage } = await import("./whatsapp/service");
      const normalized = `+${alert.phone.replace(/\D/g, "")}`;
      const conversation = (await listWhatsAppConversations({ limit: 300 })).find((c) => c.phone === normalized);
      if (conversation) await sendConversationMessage({ conversationId: conversation.id, kind: "SERVICE", body: "Good news — an item you asked about is back in stock at AVALON." });
    } else if (alert.email) {
      await queueNotification({ template: "availability_alert", recipient: alert.email, payload: { name: "Customer", productName: product?.name ?? "Your saved item", url: `${process.env.NEXT_PUBLIC_APP_URL ?? ""}/products/${product?.slug ?? ""}` }, dedupeKey: `availability:${alert.id}` });
    }
    await db.update(stockAvailabilityAlerts).set({ status: "NOTIFIED", notifiedAt: new Date() }).where(eq(stockAvailabilityAlerts.id, alert.id));
  }
  return { notified: alerts.length };
}

export { eq, and, inArray, warehouseStock, inventory, stockBatches, serialNumbers };
