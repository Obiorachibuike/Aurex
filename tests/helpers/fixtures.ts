import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { brands, categories, customerProfiles, deviceModels, inventory, productCompatibility, productVariants, products } from "@/db/schema";
import { randomToken } from "@/lib/crypto";
import { createUser, getUserContext, setUserRole, type SessionUser } from "@/services/auth";
import type { RoleKey } from "@/lib/auth/permissions";
import { clearCatalogCache } from "@/services/catalog";

export const uniq = (p = "t") => `${p}-${randomToken(5).replace(/[^a-z0-9]/gi, "").toLowerCase()}`;

export async function makeUser(opts: { role?: RoleKey; wholesale?: boolean; groupId?: string } = {}): Promise<SessionUser> {
  const u = await createUser({ name: "Test User", email: `${uniq("user")}@example.com`, password: "Password12345", emailVerified: true, phone: "+2348031234567" });
  if (opts.role) await setUserRole(u.id, opts.role);
  if (opts.wholesale) await db.update(customerProfiles).set({ wholesaleStatus: "APPROVED", groupId: opts.groupId ?? null }).where(eq(customerProfiles.userId, u.id));
  return (await getUserContext(u.id))!;
}

export async function makeProduct(opts: { stock?: number; retail?: number; cost?: number; wholesale?: number | null; minQty?: number; category?: string; deviceLabels?: string[]; name?: string; status?: "ACTIVE" | "DRAFT" } = {}) {
  const [cat] = await db.select().from(categories).where(eq(categories.slug, opts.category ?? "tools"));
  const name = opts.name ?? `Test Part ${uniq()}`;
  const [product] = await db.insert(products).values({ name, slug: uniq("prod"), categoryId: cat!.id, status: opts.status ?? "ACTIVE", warrantyMonths: 3, qualityGrade: "Original" }).returning();
  const [variant] = await db.insert(productVariants).values({ productId: product!.id, sku: uniq("SKU").toUpperCase(), retailPrice: opts.retail ?? 1_000_000, costPrice: opts.cost, wholesalePrice: opts.wholesale === undefined ? 800_000 : opts.wholesale, minWholesaleQty: opts.minQty ?? 5, isDefault: true }).returning();
  await db.insert(inventory).values({ variantId: variant!.id, onHand: opts.stock ?? 10 });
  if (opts.deviceLabels?.length) {
    const devs = await db.select({ id: deviceModels.id, name: deviceModels.name, brand: brands.name }).from(deviceModels).innerJoin(brands, eq(brands.id, deviceModels.brandId));
    for (const label of opts.deviceLabels) await db.insert(productCompatibility).values({ productId: product!.id, deviceModelId: devs.find((d) => `${d.brand} ${d.name}` === label)!.id });
  }
  clearCatalogCache();
  return { product: product!, variant: variant! };
}

export async function stockOf(variantId: string) {
  const [row] = await db.select().from(inventory).where(eq(inventory.variantId, variantId));
  return { onHand: row!.onHand, reserved: row!.reserved, available: row!.onHand - row!.reserved };
}

export const LAGOS_ADDRESS = { fullName: "Ada Obi", phone: "08031234567", line1: "12 Allen Avenue, Ikeja", city: "Ikeja", state: "Lagos" };

/* ─────────────────────────── ERP fixtures ─────────────────────────── */

/** Creates a branch with one active warehouse and returns both. */
export async function makeBranch(opts: { name?: string } = {}) {
  const { createBranch, listWarehousesDetailed } = await import("@/services/locations");
  const code = uniq("BR").replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 12);
  const branch = await createBranch({ name: opts.name ?? `Branch ${code}`, code, city: "Lagos", state: "Lagos" }, null);
  const warehouses = await listWarehousesDetailed();
  const warehouse = warehouses.find((w) => w.branchId === branch.id)!;
  return { branch, warehouse };
}

/** Creates a second warehouse under an existing branch. */
export async function makeWarehouse(branchId: string, opts: { name?: string } = {}) {
  const { createWarehouseDetailed } = await import("@/services/locations");
  const code = uniq("WH").replace(/[^A-Za-z0-9]/g, "").toUpperCase().slice(0, 12);
  const warehouse = await createWarehouseDetailed({ branchId, name: opts.name ?? `Store ${code}`, code }, null);
  return warehouse;
}

export async function makeSupplier(opts: { name?: string } = {}) {
  const { createSupplier } = await import("@/services/procurement");
  return createSupplier({ name: opts.name ?? `Supplier ${uniq()}`, email: `${uniq("sup")}@example.com`, leadTimeDays: 7, paymentTermsDays: 30 }, null);
}

/** Puts `quantity` units of a variant into a specific warehouse (bypasses purchasing). */
export async function seedWarehouseStock(warehouseId: string, variantId: string, quantity: number, opts: { unitCost?: number } = {}) {
  const { warehouseStock, productVariants } = await import("@/db/schema");
  const where = and(eq(warehouseStock.warehouseId, warehouseId), eq(warehouseStock.variantId, variantId));
  const [existing] = await db.select().from(warehouseStock).where(where);
  if (existing) {
    await db.update(warehouseStock).set({ onHand: quantity }).where(where);
  } else {
    await db.insert(warehouseStock).values({ warehouseId, variantId, onHand: quantity });
  }
  await db.update(inventory).set({ onHand: quantity }).where(eq(inventory.variantId, variantId));
  if (opts.unitCost !== undefined) await db.update(productVariants).set({ costPrice: opts.unitCost }).where(eq(productVariants.id, variantId));
}

export async function warehouseStockOf(warehouseId: string, variantId: string) {
  const { warehouseStock } = await import("@/db/schema");
  const [row] = await db.select().from(warehouseStock).where(and(eq(warehouseStock.warehouseId, warehouseId), eq(warehouseStock.variantId, variantId)));
  if (!row) return { onHand: 0, reserved: 0, damaged: 0, available: 0 };
  return { onHand: row.onHand, reserved: row.reserved, damaged: row.damaged, available: row.onHand - row.reserved - row.damaged };
}

export async function accountBalance(code: string) {
  const { chartOfAccounts, journalEntries, journalEntryLines } = await import("@/db/schema");
  const [row] = await db
    .select({ debit: sql<number>`coalesce(sum(${journalEntryLines.debit}), 0)::bigint`, credit: sql<number>`coalesce(sum(${journalEntryLines.credit}), 0)::bigint` })
    .from(journalEntryLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalEntryLines.entryId))
    .innerJoin(chartOfAccounts, eq(chartOfAccounts.id, journalEntryLines.accountId))
    .where(and(eq(chartOfAccounts.code, code), eq(journalEntries.status, "POSTED")));
  return { debit: Number(row?.debit ?? 0), credit: Number(row?.credit ?? 0), balance: Number(row?.debit ?? 0) - Number(row?.credit ?? 0) };
}
