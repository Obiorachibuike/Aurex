import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/db";
import {
  permissionChangeLogs,
  permissions,
  rolePermissions,
  roles,
  roleRestrictions,
  userBranches,
  users,
  userSessions,
  userWarehouseAssignments,
  warehouses,
} from "@/db/schema";
import { getMainAdminEmail, isMainAdminEmail, PERMISSIONS, SYSTEM_ROLES, type PermissionKey } from "@/lib/auth/permissions";
import { AppError, ForbiddenError } from "@/lib/errors";
import { audit } from "./audit";
import { hasPermission, type SessionUser } from "./auth";

export type AccessScope = {
  unrestricted: boolean;
  branchIds: string[];
  warehouseIds: string[];
  /** True when the user has no explicit assignments and therefore inherits the whole operation. */
  implicitAll: boolean;
};

/**
 * Server-side branch and warehouse scope. An explicit warehouse assignment narrows access even
 * when the user also belongs to a branch; no assignments preserves the legacy single-site behaviour.
 */
export async function getAccessScope(user: Pick<SessionUser, "id"> | null, conn: DbOrTx = db): Promise<AccessScope> {
  if (!user) return { unrestricted: true, branchIds: [], warehouseIds: [], implicitAll: true };
  const [branchRows, warehouseRows] = await Promise.all([
    conn.select({ branchId: userBranches.branchId }).from(userBranches).where(eq(userBranches.userId, user.id)),
    conn.select({ warehouseId: userWarehouseAssignments.warehouseId }).from(userWarehouseAssignments).where(eq(userWarehouseAssignments.userId, user.id)),
  ]);
  const branchIds = branchRows.map((r) => r.branchId);
  const warehouseIds = warehouseRows.map((r) => r.warehouseId);
  return {
    unrestricted: branchIds.length === 0 && warehouseIds.length === 0,
    branchIds,
    warehouseIds,
    implicitAll: branchIds.length === 0 && warehouseIds.length === 0,
  };
}

export function scopeAllowsWarehouse(scope: AccessScope, warehouseId: string | null | undefined, branchId?: string | null): boolean {
  if (scope.unrestricted) return true;
  if (warehouseId && scope.warehouseIds.includes(warehouseId)) return true;
  if (branchId && scope.branchIds.includes(branchId)) return true;
  // Records with neither warehouse nor branch are company-wide only when there is no warehouse-only scope.
  if (!warehouseId && !branchId) return scope.branchIds.length > 0 && scope.warehouseIds.length === 0;
  return false;
}

export async function assertWarehouseAccess(actor: SessionUser | null, warehouseId: string | null | undefined, label = "warehouse"): Promise<void> {
  if (!actor) throw new ForbiddenError();
  if (!warehouseId) return;
  const [warehouse] = await db.select({ id: warehouses.id, branchId: warehouses.branchId }).from(warehouses).where(eq(warehouses.id, warehouseId)).limit(1);
  if (!warehouse) throw new AppError("That warehouse no longer exists.", "WAREHOUSE_NOT_FOUND", 404);
  const scope = await getAccessScope(actor);
  if (!scopeAllowsWarehouse(scope, warehouse.id, warehouse.branchId)) {
    throw new ForbiddenError(`You do not have access to this ${label}.`, "WAREHOUSE_ACCESS_DENIED", {
      description: "Your staff account is not assigned to this warehouse or its branch.",
      action: "Ask an administrator to assign the warehouse, or use a warehouse within your scope.",
    });
  }
}

/** Permission expansion: `manage` implies every action on the same resource. */
export function hasGranularPermission(user: SessionUser | null | undefined, resource: string, action: string): boolean {
  if (!user) return false;
  return hasPermission(user, `${resource}.${action}` as PermissionKey) || hasPermission(user, `${resource}.manage` as PermissionKey);
}

export async function requireWarehousePermission(actor: SessionUser, resource: string, action: string, warehouseId: string | null | undefined): Promise<void> {
  if (!hasGranularPermission(actor, resource, action)) throw new ForbiddenError(`Missing required permission (${resource}.${action}).`, "FORBIDDEN");
  await assertWarehouseAccess(actor, warehouseId);
}

export async function getRoleRestrictions(roleId: string, conn: DbOrTx = db) {
  const [row] = await conn.select().from(roleRestrictions).where(eq(roleRestrictions.roleId, roleId)).limit(1);
  return row ?? null;
}

/** Enforce refund, discount and price-override limits on the server. */
export async function assertFinancialLimit(actor: SessionUser | null, kind: "refund" | "discount" | "priceOverride", amount: number, baseAmount?: number): Promise<void> {
  if (!actor) throw new ForbiddenError();
  if (actor.isMainAdmin) return;
  const restrictions = await getRoleRestrictions(await roleIdFor(actor));
  if (!restrictions) return;
  if (kind === "refund" && restrictions.maxRefundAmount != null && amount > restrictions.maxRefundAmount) {
    throw new ForbiddenError(`This refund exceeds your role limit of ${(restrictions.maxRefundAmount / 100).toFixed(2)}.`, "REFUND_LIMIT_EXCEEDED");
  }
  if (kind === "discount" && restrictions.maxDiscountBps != null && baseAmount != null && baseAmount > 0) {
    const allowed = Math.floor((baseAmount * restrictions.maxDiscountBps) / 10_000);
    if (amount > allowed) throw new ForbiddenError(`This discount exceeds your role limit of ${(restrictions.maxDiscountBps / 100).toFixed(2)}%.`, "DISCOUNT_LIMIT_EXCEEDED");
  }
  if (kind === "priceOverride" && restrictions.maxPriceOverrideBps != null && baseAmount != null && baseAmount > 0) {
    const allowed = Math.floor((baseAmount * restrictions.maxPriceOverrideBps) / 10_000);
    if (Math.abs(baseAmount - amount) > allowed) throw new ForbiddenError("This price override exceeds your role limit.", "PRICE_OVERRIDE_LIMIT_EXCEEDED");
  }
}

async function roleIdFor(actor: SessionUser): Promise<string> {
  const [row] = await db.select({ id: roles.id }).from(roles).where(eq(roles.key, actor.roleKey)).limit(1);
  if (!row) throw new AppError("Your role could not be resolved.", "ROLE_NOT_FOUND", 500);
  return row.id;
}

export const roleSchema = z.object({
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(300).optional(),
  key: z.string().trim().min(2).max(50).regex(/^[a-z][a-z0-9_]*$/).optional(),
  permissions: z.array(z.string()).min(1).max(500),
  maxRefundAmount: z.number().int().nonnegative().nullable().optional(),
  maxDiscountBps: z.number().int().min(0).max(10_000).nullable().optional(),
  maxPriceOverrideBps: z.number().int().min(0).max(10_000).nullable().optional(),
  requireConfirmationFor: z.array(z.string().max(80)).max(30).optional(),
});

export async function listRolesWithPermissions() {
  const roleId = sql.raw('"roles"."id"');
  const [roleRows, mappings] = await Promise.all([
    db.select({ id: roles.id, key: roles.key, name: roles.name, description: roles.description, isStaff: roles.isStaff, isSystem: roles.isSystem, userCount: sql<number>`(select count(*)::int from ${users} u where u.role_id = ${roleId})` }).from(roles).orderBy(asc(roles.isSystem), asc(roles.name)),
    db.select({ roleId: rolePermissions.roleId, key: permissions.key }).from(rolePermissions).innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId)),
  ]);
  const byRole = new Map<string, string[]>();
  for (const m of mappings) byRole.set(m.roleId, [...(byRole.get(m.roleId) ?? []), m.key]);
  const restrictionRows = await db.select().from(roleRestrictions);
  const restrictions = new Map(restrictionRows.map((r) => [r.roleId, r]));
  return roleRows.map((r) => ({ ...r, permissions: byRole.get(r.id) ?? [], restrictions: restrictions.get(r.id) ?? null }));
}

export async function createCustomRole(raw: unknown, actor: SessionUser) {
  if (!hasPermission(actor, "staff.manage") && !hasPermission(actor, "configuration.manage")) throw new ForbiddenError();
  const v = roleSchema.parse(raw);
  const key = (v.key ?? `custom_${v.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 38)}_${Math.random().toString(36).slice(2, 6)}`).slice(0, 50);
  const validPerms = [...new Set(v.permissions)].filter((p): p is PermissionKey => p in PERMISSIONS);
  if (validPerms.length !== new Set(v.permissions).size) throw new AppError("One of the selected permissions is invalid.", "PERMISSION_INVALID", 400);
  return db.transaction(async (tx) => {
    const [role] = await tx.insert(roles).values({ key, name: v.name, description: v.description || null, isStaff: true, isSystem: false }).returning();
    const permRows = await tx.select({ id: permissions.id, key: permissions.key }).from(permissions).where(inArray(permissions.key, validPerms));
    const found = new Set(permRows.map((p) => p.key));
    for (const key of validPerms) {
      if (!found.has(key)) {
        const [created] = await tx.insert(permissions).values({ key, description: PERMISSIONS[key] }).onConflictDoUpdate({ target: permissions.key, set: { description: PERMISSIONS[key] } }).returning({ id: permissions.id });
        if (created) permRows.push({ id: created.id, key });
      }
    }
    if (permRows.length) await tx.insert(rolePermissions).values(permRows.map((p) => ({ roleId: role!.id, permissionId: p.id }))).onConflictDoNothing();
    await tx.insert(roleRestrictions).values({ roleId: role!.id, maxRefundAmount: v.maxRefundAmount ?? null, maxDiscountBps: v.maxDiscountBps ?? null, maxPriceOverrideBps: v.maxPriceOverrideBps ?? null, requireConfirmationFor: v.requireConfirmationFor ?? [] });
    await tx.insert(permissionChangeLogs).values({ roleId: role!.id, actorId: actor.id, action: "CREATE_ROLE", after: { key, name: v.name, permissions: validPerms, limits: { maxRefundAmount: v.maxRefundAmount, maxDiscountBps: v.maxDiscountBps, maxPriceOverrideBps: v.maxPriceOverrideBps } } });
    await audit({ actorId: actor.id, action: "rbac.role_created", entityType: "role", entityId: role!.id, metadata: { key, permissions: validPerms.length } }, tx);
    return role!;
  });
}

export async function updateCustomRole(id: string, raw: unknown, actor: SessionUser, reason?: string) {
  if (!hasPermission(actor, "staff.manage") && !hasPermission(actor, "configuration.manage")) throw new ForbiddenError();
  const v = roleSchema.parse(raw);
  const [role] = await db.select().from(roles).where(eq(roles.id, id)).limit(1);
  if (!role) throw new AppError("Role not found.", "ROLE_NOT_FOUND", 404);
  if (role.isSystem && actor.roleKey !== "super_admin") throw new ForbiddenError("System roles can only be changed by a super administrator.", "SYSTEM_ROLE_PROTECTED");
  if (role.key === "super_admin" && !actor.isMainAdmin) throw new ForbiddenError("The protected super administrator role cannot be reduced.", "SYSTEM_ROLE_PROTECTED");
  const uniquePerms = [...new Set(v.permissions)];
  const validPerms = uniquePerms.filter((p): p is PermissionKey => p in PERMISSIONS);
  if (validPerms.length !== uniquePerms.length) throw new AppError("One of the selected permissions is invalid.", "PERMISSION_INVALID", 400);
  const beforePerms = await db.select({ key: permissions.key }).from(rolePermissions).innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId)).where(eq(rolePermissions.roleId, id));
  return db.transaction(async (tx) => {
    await tx.update(roles).set({ name: v.name, description: v.description || null }).where(eq(roles.id, id));
    await tx.delete(rolePermissions).where(eq(rolePermissions.roleId, id));
    const permRows = await tx.select({ id: permissions.id, key: permissions.key }).from(permissions).where(inArray(permissions.key, validPerms));
    for (const key of validPerms) {
      if (!permRows.some((p) => p.key === key)) {
        const [created] = await tx.insert(permissions).values({ key, description: PERMISSIONS[key] }).onConflictDoUpdate({ target: permissions.key, set: { description: PERMISSIONS[key] } }).returning({ id: permissions.id });
        if (created) permRows.push({ id: created.id, key });
      }
    }
    if (permRows.length) await tx.insert(rolePermissions).values(permRows.map((p) => ({ roleId: id, permissionId: p.id }))).onConflictDoNothing();
    await tx.insert(roleRestrictions).values({ roleId: id, maxRefundAmount: v.maxRefundAmount ?? null, maxDiscountBps: v.maxDiscountBps ?? null, maxPriceOverrideBps: v.maxPriceOverrideBps ?? null, requireConfirmationFor: v.requireConfirmationFor ?? [], updatedAt: new Date() }).onConflictDoUpdate({ target: roleRestrictions.roleId, set: { maxRefundAmount: v.maxRefundAmount ?? null, maxDiscountBps: v.maxDiscountBps ?? null, maxPriceOverrideBps: v.maxPriceOverrideBps ?? null, requireConfirmationFor: v.requireConfirmationFor ?? [], updatedAt: new Date() } });
    await tx.insert(permissionChangeLogs).values({ roleId: id, actorId: actor.id, action: "UPDATE_ROLE", before: { name: role.name, permissions: beforePerms.map((p) => p.key) }, after: { name: v.name, permissions: validPerms }, reason: reason ?? null });
    await audit({ actorId: actor.id, action: "rbac.role_updated", entityType: "role", entityId: id, metadata: { permissions: validPerms.length } }, tx);
  });
}

export async function assignRoleToUser(userId: string, roleId: string, actor: SessionUser) {
  if (!hasPermission(actor, "staff.manage") && !hasPermission(actor, "configuration.manage")) throw new ForbiddenError();
  if (userId === actor.id) throw new AppError("You cannot change your own role.", "SELF_CHANGE", 400);
  return db.transaction(async (tx) => {
    const [target] = await tx.select({ id: users.id, email: users.email, roleKey: roles.key }).from(users).innerJoin(roles, eq(roles.id, users.roleId)).where(eq(users.id, userId)).limit(1);
    if (!target) throw new AppError("User not found.", "USER_NOT_FOUND", 404);
    const [role] = await tx.select({ id: roles.id, key: roles.key, name: roles.name, isStaff: roles.isStaff }).from(roles).where(eq(roles.id, roleId)).limit(1);
    if (!role || !role.isStaff) throw new AppError("Choose a valid staff role.", "ROLE_INVALID", 400);
    if (isMainAdminEmail(target.email)) throw new ForbiddenError("The main administrator's role cannot be changed.", "MAIN_ADMIN_PROTECTED");
    if (role.key === "super_admin" && !actor.isMainAdmin) throw new ForbiddenError("Only the main administrator can assign the super administrator role.", "MAIN_ADMIN_PROTECTED");
    await tx.update(users).set({ roleId: role.id, updatedAt: new Date() }).where(eq(users.id, userId));
    await tx.delete(userSessions).where(eq(userSessions.userId, userId));
    await tx.insert(permissionChangeLogs).values({ roleId: role.id, actorId: actor.id, action: "ASSIGN_ROLE", before: { userId, roleKey: target.roleKey }, after: { userId, roleKey: role.key } });
    await audit({ actorId: actor.id, action: "rbac.role_assigned", entityType: "user", entityId: userId, metadata: { from: target.roleKey, to: role.key } }, tx);
    return { userId, roleKey: role.key, roleName: role.name };
  });
}

export async function assignWarehouseToUser(userId: string, warehouseId: string, scope: "LOCAL" | "MANAGER", actor: SessionUser) {
  if (!hasPermission(actor, "staff.manage") && !hasPermission(actor, "branches.manage")) throw new ForbiddenError();
  await db.insert(userWarehouseAssignments).values({ userId, warehouseId, scope, assignedBy: actor.id }).onConflictDoUpdate({ target: [userWarehouseAssignments.userId, userWarehouseAssignments.warehouseId], set: { scope, assignedBy: actor.id } });
  await db.insert(permissionChangeLogs).values({ roleId: await roleIdFor(actor), actorId: actor.id, action: "SET_SCOPE", after: { userId, warehouseId, scope } });
  await audit({ actorId: actor.id, action: "rbac.warehouse_assigned", entityType: "user", entityId: userId, metadata: { warehouseId, scope } });
}

export async function revokeWarehouseFromUser(userId: string, warehouseId: string, actor: SessionUser) {
  if (!hasPermission(actor, "staff.manage") && !hasPermission(actor, "branches.manage")) throw new ForbiddenError();
  await db.delete(userWarehouseAssignments).where(and(eq(userWarehouseAssignments.userId, userId), eq(userWarehouseAssignments.warehouseId, warehouseId)));
  await audit({ actorId: actor.id, action: "rbac.warehouse_revoked", entityType: "user", entityId: userId, metadata: { warehouseId } });
}

export async function listPermissionCatalogue() {
  return db.select().from(permissions).orderBy(asc(permissions.key));
}

export async function listPermissionChanges(limit = 100) {
  return db.select({ id: permissionChangeLogs.id, action: permissionChangeLogs.action, before: permissionChangeLogs.before, after: permissionChangeLogs.after, reason: permissionChangeLogs.reason, createdAt: permissionChangeLogs.createdAt, roleName: roles.name, actorName: users.name }).from(permissionChangeLogs).leftJoin(roles, eq(roles.id, permissionChangeLogs.roleId)).leftJoin(users, eq(users.id, permissionChangeLogs.actorId)).orderBy(desc(permissionChangeLogs.createdAt)).limit(Math.min(limit, 300));
}

/** Idempotently seeds every granular permission and the requested system roles. */
export async function seedRbac(conn: DbOrTx = db): Promise<void> {
  for (const [key, description] of Object.entries(PERMISSIONS)) {
    await conn.insert(permissions).values({ key, description }).onConflictDoUpdate({ target: permissions.key, set: { description } });
  }
  for (const [key, def] of Object.entries(SYSTEM_ROLES)) {
    const [role] = await conn.insert(roles).values({ key, name: def.name, description: def.description, isStaff: def.isStaff, isSystem: true }).onConflictDoUpdate({ target: roles.key, set: { name: def.name, description: def.description, isStaff: def.isStaff, isSystem: true } }).returning({ id: roles.id });
    if (!role) continue;
    const permRows = await conn.select({ id: permissions.id, key: permissions.key }).from(permissions).where(inArray(permissions.key, def.permissions as unknown as string[]));
    await conn.delete(rolePermissions).where(eq(rolePermissions.roleId, role.id));
    if (permRows.length) await conn.insert(rolePermissions).values(permRows.map((p) => ({ roleId: role.id, permissionId: p.id }))).onConflictDoNothing();
  }
}

export { isNull, getMainAdminEmail };
