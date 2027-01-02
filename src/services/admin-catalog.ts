import { and, asc, desc, eq, ilike, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { brands, categories, subBrands, categoryBrands, coupons, deviceModels, inventory, knowledgeDocuments, permissions, priceHistory, productCompatibility, productImages, productRequests, productVariants, products, rolePermissions, roles, savedViews, shippingMethods, shippingZones, users, wholesalePriceRules, customerGroups } from "@/db/schema";
import { AppError, NotFoundError } from "@/lib/errors";
import { NIGERIAN_STATES } from "@/lib/nigeria";
import { escapeLike, slugify } from "@/lib/utils";
import { audit } from "./audit";
import { clearCatalogCache } from "./catalog";
import { allocateSku, assertValidSku, deriveSkuPrefix, normalizeSkuPrefix } from "./sku";
import { applyNetworkMovementTx, movementIdempotencyKey, seedOpeningMovementTx } from "./inventory-ledger";
import { generateProductDescription } from "./ai/product-description";
import { queueNotification } from "./notifications";
import { getSetting } from "./settings";
import { parseCsv } from "./stocktake";
import { env } from "@/lib/env";
import { reserveProductName } from "./product-name";

/* All money inputs are integer minor units (kobo); forms convert from naira before calling. */
const money = z.number().int().positive().max(2_000_000_000);
const optionalMoney = money.nullable().optional();

export const variantInputSchema = z.object({
  id: z.string().uuid().optional(),
  /** Blank = generate automatically (AUR-{PREFIX}-000001). Existing variants keep their SKU unless an admin edits it. */
  sku: z.string().trim().max(64).regex(/^[A-Za-z0-9._-]*$/, "SKU may contain letters, numbers, dots, dashes and underscores only").default(""),
  barcode: z.string().trim().max(80).nullable().optional(),
  name: z.string().trim().min(1).max(80).default("Standard"),
  /** Free-form variant attributes, e.g. { Colour: "Black", Storage: "128GB" }. */
  attributes: z.record(z.string().trim().min(1).max(60), z.string().trim().max(120)).default({}),
  retailPrice: money,
  compareAtPrice: optionalMoney,
  wholesalePrice: optionalMoney,
  costPrice: optionalMoney,
  minWholesaleQty: z.number().int().min(1).max(10_000).default(1),
  stock: z.number().int().min(0).max(1_000_000).optional(),
  /** Blank = inherit the category's default low-stock threshold (global 5 when the category has none). */
  lowStockThreshold: z.number().int().min(0).max(100_000).optional(),
});

const imageUrl = z.string().trim().max(600).refine((u) => u.startsWith("/") || /^https:\/\//.test(u), "Image must be an https URL or a local path");

export const productInputSchema = z
  .object({
    name: z.string().trim().min(3, "Product name is required").max(160),
    slug: z.string().trim().max(180).optional(),
    description: z.string().trim().max(8000).default(""),
    categoryId: z.string().uuid("Choose a category"),
    brandId: z.string().uuid().nullable().optional(),
    subBrandId: z.string().uuid().nullable().optional(),
    qualityGrade: z.string().trim().max(60).nullable().optional(),
    warrantyMonths: z.number().int().min(0).max(120).default(0),
    warrantyInfo: z.string().trim().max(1000).nullable().optional(),
    status: z.enum(["DRAFT", "ACTIVE", "ARCHIVED"]).default("DRAFT"),
    isFeatured: z.boolean().default(false),
    isUniversal: z.boolean().default(false),
    specs: z.record(z.string().trim().min(1).max(60), z.string().trim().max(300)).default({}),
    images: z.array(z.object({ url: imageUrl, alt: z.string().trim().max(200).nullable().optional(), publicId: z.string().max(300).nullable().optional() })).max(12).default([]),
    deviceIds: z.array(z.union([z.string().uuid(), z.object({ deviceModelId: z.string().uuid(), confidence: z.enum(["VERIFIED", "MANUFACTURER", "SELLER", "AI_SUGGESTED", "UNCONFIRMED"]).default("UNCONFIRMED"), note: z.string().trim().max(300).nullable().optional() })])).max(500).default([]),
    variants: z.array(variantInputSchema).min(1, "Add at least one variant").max(30),
  })
  .superRefine((v, ctx) => {
    // Blank SKUs are auto-generated per variant, so only supplied SKUs must differ.
    const skus = v.variants.map((x) => x.sku.toUpperCase()).filter(Boolean);
    if (new Set(skus).size !== skus.length) ctx.addIssue({ code: "custom", message: "Each variant needs a different SKU", path: ["variants"] });
    const barcodes = v.variants.map((x) => x.barcode?.trim().toLowerCase()).filter((code): code is string => !!code);
    if (new Set(barcodes).size !== barcodes.length) ctx.addIssue({ code: "custom", message: "Each barcode must be unique within the product", path: ["variants"] });
    v.variants.forEach((x, i) => {
      if (x.wholesalePrice && x.wholesalePrice > x.retailPrice) ctx.addIssue({ code: "custom", message: "Wholesale price cannot be higher than the retail price", path: ["variants", i, "wholesalePrice"] });
      if (x.compareAtPrice && x.compareAtPrice <= x.retailPrice) ctx.addIssue({ code: "custom", message: "The 'was' price must be higher than the selling price", path: ["variants", i, "compareAtPrice"] });
    });
  });
export type ProductInput = z.input<typeof productInputSchema>;

async function uniqueSlug(base: string, excludeId?: string): Promise<string> {
  const root = slugify(base) || "product";
  for (let i = 0; i < 50; i++) {
    const candidate = i === 0 ? root : `${root}-${i + 1}`;
    const [hit] = await db.select({ id: products.id }).from(products).where(and(eq(products.slug, candidate), excludeId ? ne(products.id, excludeId) : undefined));
    if (!hit) return candidate;
  }
  return `${root}-${Date.now().toString(36)}`;
}

function translateUnique(e: unknown): never {
  const cause = (e as { cause?: { code?: string; constraint?: string } }).cause;
  if (cause?.code === "23505") {
    if (cause.constraint?.includes("sku")) throw new AppError("That SKU is already used by another product.", "DUPLICATE_SKU", 409);
    if (cause.constraint?.includes("barcode")) throw new AppError("That barcode is already assigned to another variant.", "DUPLICATE_BARCODE", 409);
    if (cause.constraint?.includes("sub_brand")) throw new AppError("That sub-brand already exists under this brand.", "DUPLICATE_SUBBRAND", 409);
    throw new AppError("A record with the same name or code already exists.", "DUPLICATE", 409);
  }
  throw e;
}

/**
 * Validates that a product's brand is allowed in its category.
 * A category with assigned brands only accepts those brands (or none);
 * a category with no assignments accepts any brand so existing
 * catalogues keep working until an admin assigns brands.
 */
export async function assertBrandAllowedInCategory(categoryId: string, brandId: string | null | undefined): Promise<void> {
  if (!brandId) return;
  const assigned = await db.select({ brandId: categoryBrands.brandId }).from(categoryBrands).where(eq(categoryBrands.categoryId, categoryId));
  if (assigned.length === 0) return;
  if (!assigned.some((a) => a.brandId === brandId)) {
    const [brand] = await db.select({ name: brands.name }).from(brands).where(eq(brands.id, brandId));
    const [category] = await db.select({ name: categories.name }).from(categories).where(eq(categories.id, categoryId));
    throw new AppError(
      `Brand "${brand?.name ?? brandId}" is not assigned to category "${category?.name ?? categoryId}". Assign the brand to this category first, or choose a brand that sells in it.`,
      "BRAND_NOT_IN_CATEGORY",
      400,
    );
  }
}

/** A sub-brand must belong to the product's main brand (dependent taxonomy). */
export async function assertSubBrandAllowed(subBrandId: string | null | undefined, brandId: string | null | undefined): Promise<void> {
  if (!subBrandId) return;
  const [sub] = await db.select({ brandId: subBrands.brandId, name: subBrands.name }).from(subBrands).where(eq(subBrands.id, subBrandId));
  if (!sub) throw new AppError("Choose a valid sub-brand.", "INVALID_SUBBRAND", 400);
  if (!brandId || sub.brandId !== brandId) {
    throw new AppError(`Sub-brand "${sub.name}" belongs to a different brand. Choose the matching brand first.`, "SUBBRAND_REQUIRES_BRAND", 400);
  }
}

/** Creates or updates a product with its variants, images, compatibility and opening stock in one transaction. */
export async function saveProduct(raw: ProductInput, actorId: string | null, productId?: string): Promise<{ id: string; slug: string }> {
  const input = productInputSchema.parse(raw);
  const slug = await uniqueSlug(input.slug || input.name, productId);
  await assertBrandAllowedInCategory(input.categoryId, input.brandId ?? null);
  await assertSubBrandAllowed(input.subBrandId ?? null, input.brandId ?? null);
  try {
    const result = await db.transaction(async (tx) => {
      const [category] = await tx.select().from(categories).where(eq(categories.id, input.categoryId));
      if (!category) throw new AppError("Choose a valid category.", "INVALID_CATEGORY", 400);
      await reserveProductName(tx, input.name, input.categoryId, input.brandId ?? null, input.subBrandId ?? null, productId);
      if (input.brandId) {
        const [brand] = await tx.select({ id: brands.id }).from(brands).where(eq(brands.id, input.brandId));
        if (!brand) throw new AppError("Choose a valid brand.", "INVALID_BRAND", 400);
      }
      const skuPrefix = deriveSkuPrefix(category);
      const base = {
        name: input.name, slug, description: input.description, categoryId: input.categoryId, brandId: input.brandId ?? null, subBrandId: input.subBrandId ?? null,
        qualityGrade: input.qualityGrade || null, warrantyMonths: input.warrantyMonths, warrantyInfo: input.warrantyInfo || null,
        status: input.status, isFeatured: input.isFeatured, isUniversal: input.isUniversal, specs: input.specs,
      };
      let id = productId;
      if (id) {
        const [row] = await tx.update(products).set(base).where(and(eq(products.id, id), isNull(products.deletedAt))).returning({ id: products.id });
        if (!row) throw new NotFoundError("Product not found.");
      } else {
        const [row] = await tx.insert(products).values(base).returning({ id: products.id });
        id = row!.id;
      }

      await tx.delete(productImages).where(eq(productImages.productId, id));
      if (input.images.length) await tx.insert(productImages).values(input.images.map((im, i) => ({ productId: id!, url: im.url, alt: im.alt || input.name, publicId: im.publicId ?? null, sortOrder: i })));

      await tx.delete(productCompatibility).where(eq(productCompatibility.productId, id));
      const compatEntries = input.isUniversal ? [] : input.deviceIds.map((d) => typeof d === "string" ? { deviceModelId: d, confidence: "UNCONFIRMED" as const, note: null as string | null } : { deviceModelId: d.deviceModelId, confidence: d.confidence, note: d.note ?? null });
      const seen = new Set<string>();
      const deduped = compatEntries.filter((e) => { if (seen.has(e.deviceModelId)) return false; seen.add(e.deviceModelId); return true; });
      if (deduped.length) await tx.insert(productCompatibility).values(deduped.map((d) => ({ productId: id!, deviceModelId: d.deviceModelId, confidence: d.confidence, note: d.note, source: d.confidence === "AI_SUGGESTED" ? "ai" : "admin" })));

      const existing = await tx.select().from(productVariants).where(and(eq(productVariants.productId, id), isNull(productVariants.deletedAt)));
      const keep = new Set<string>();
      for (const [i, v] of input.variants.entries()) {
        const prev = v.id ? existing.find((e) => e.id === v.id) : undefined;
        // SKU rules: existing variants keep their SKU unless an admin explicitly
        // edits it; new variants without a SKU get one from the category sequence.
        let sku: string;
        if (prev && !v.sku.trim()) sku = prev.sku;
        else if (v.sku.trim()) sku = assertValidSku(v.sku);
        else sku = await allocateSku(tx, skuPrefix);
        const values = { sku, barcode: v.barcode?.trim() || null, name: v.name, attributes: v.attributes ?? {}, retailPrice: v.retailPrice, compareAtPrice: v.compareAtPrice ?? null, wholesalePrice: v.wholesalePrice ?? null, costPrice: v.costPrice ?? null, minWholesaleQty: v.minWholesaleQty, isDefault: i === 0, isActive: true };
        let variantId: string;
        if (prev) {
          await tx.update(productVariants).set(values).where(eq(productVariants.id, prev.id));
          variantId = prev.id;
          if (prev.retailPrice !== values.retailPrice || prev.wholesalePrice !== values.wholesalePrice) {
            await tx.insert(priceHistory).values({ variantId, retailPrice: values.retailPrice, wholesalePrice: values.wholesalePrice, changedBy: actorId });
          }
          if (v.lowStockThreshold !== undefined) await tx.update(inventory).set({ lowStockThreshold: v.lowStockThreshold }).where(eq(inventory.variantId, variantId));
        } else {
          const [created] = await tx.insert(productVariants).values({ ...values, productId: id }).returning({ id: productVariants.id });
          variantId = created!.id;
          const opening = v.stock ?? 0;
          await tx.insert(inventory).values({ variantId, onHand: opening, lowStockThreshold: v.lowStockThreshold ?? category.lowStockThreshold ?? 5 });
          if (opening > 0) await seedOpeningMovementTx(tx, { variantId, quantity: opening, actorId, source: "PRODUCT_EDITOR" });
          await tx.insert(priceHistory).values({ variantId, retailPrice: values.retailPrice, wholesalePrice: values.wholesalePrice, changedBy: actorId });
        }
        keep.add(variantId);
      }
      // Variants removed from the form are soft-deleted so past orders keep their references.
      const removed = existing.filter((e) => !keep.has(e.id)).map((e) => e.id);
      if (removed.length) await tx.update(productVariants).set({ deletedAt: new Date(), isActive: false, isDefault: false, sku: sql`${productVariants.sku} || '-DEL-' || substr(${productVariants.id}::text, 1, 8)` }).where(inArray(productVariants.id, removed));

      await audit({ actorId, action: productId ? "product.update" : "product.create", entityType: "product", entityId: id, metadata: { name: input.name, status: input.status, variants: input.variants.length } }, tx);
      return { id, slug };
    });
    clearCatalogCache();
    return result;
  } catch (e) {
    translateUnique(e);
  }
}

export async function setProductStatus(productId: string, status: "DRAFT" | "ACTIVE" | "ARCHIVED", actorId: string | null): Promise<void> {
  const [row] = await db.update(products).set({ status }).where(and(eq(products.id, productId), isNull(products.deletedAt))).returning({ id: products.id });
  if (!row) throw new NotFoundError("Product not found.");
  await audit({ actorId, action: `product.${status.toLowerCase()}`, entityType: "product", entityId: productId });
  clearCatalogCache();
}

/**
 * One-shot retail price for a slice of the catalog: every variant of every
 * live (non-deleted) product in the chosen category and/or brand gets the
 * same price, and nothing outside that scope is touched. At least one of
 * category/brand must be chosen so a price can never land on the whole
 * catalog by accident. Variants already at the price are left alone (no
 * price-history noise). With publishDrafts, draft products in the scope
 * also flip to Active (e.g. pricing up the import backlog in one run).
 * Returns how many products were in scope, how many variants actually
 * changed price, and how many drafts were published.
 */
export async function bulkSetRetailPriceByScope(input: {
  categoryId?: string | null;
  brandId?: string | null;
  /** Integer minor units (kobo). */
  retailPrice: number;
  /** Also flip draft products in the scope to Active (e.g. pricing up the ₦1-placeholder import backlog). */
  publishDrafts?: boolean;
  /** With publishDrafts: only flip drafts that are complete (priced + photographed + described). */
  publishCompleteOnly?: boolean;
  actorId: string;
}): Promise<{ products: number; variants: number; published: number }> {
  if (!input.categoryId && !input.brandId) {
    throw new AppError("Choose a category and/or a brand to limit the price change to.", "BULK_PRICE_SCOPE_REQUIRED", 400);
  }
  if (!Number.isInteger(input.retailPrice) || input.retailPrice <= 0) {
    throw new AppError("Enter a retail price above ₦0.", "INVALID_PRICE", 400);
  }
  const scope = and(
    isNull(products.deletedAt),
    input.categoryId ? eq(products.categoryId, input.categoryId) : undefined,
    input.brandId ? eq(products.brandId, input.brandId) : undefined,
  );
  const inScope = await db.select({ id: products.id }).from(products).where(scope);
  if (!inScope.length) return { products: 0, variants: 0, published: 0 };
  const result = await db.transaction(async (tx) => {
    const variants = await tx
      .select({ id: productVariants.id, wholesalePrice: productVariants.wholesalePrice })
      .from(productVariants)
      .innerJoin(products, eq(products.id, productVariants.productId))
      .where(and(scope, isNull(productVariants.deletedAt), ne(productVariants.retailPrice, input.retailPrice)));
    if (variants.length) {
      const ids = variants.map((v) => v.id);
      await tx.update(productVariants).set({ retailPrice: input.retailPrice }).where(inArray(productVariants.id, ids));
      await tx.insert(priceHistory).values(variants.map((v) => ({ variantId: v.id, retailPrice: input.retailPrice, wholesalePrice: v.wholesalePrice, changedBy: input.actorId })));
    }
    let published = 0;
    if (input.publishDrafts) {
      const completeCond = sql`exists (select 1 from ${productVariants} v where v.product_id = ${products.id} and v.deleted_at is null and v.retail_price > 100) and exists (select 1 from ${productImages} i where i.product_id = ${products.id}) and btrim(${products.description}) <> ''`;
      const updated = await tx.update(products).set({ status: "ACTIVE" }).where(and(scope, eq(products.status, "DRAFT"), input.publishCompleteOnly ? completeCond : undefined)).returning({ id: products.id });
      published = updated.length;
    }
    await audit(
      { actorId: input.actorId, action: "product.bulk_set_price", entityType: "product", entityId: null, metadata: { categoryId: input.categoryId ?? null, brandId: input.brandId ?? null, retailPrice: input.retailPrice, products: inScope.length, variants: variants.length, publishDrafts: Boolean(input.publishDrafts), publishCompleteOnly: Boolean(input.publishCompleteOnly), published } },
      tx,
    );
    return { products: inScope.length, variants: variants.length, published };
  });
  clearCatalogCache();
  return result;
}

/** Soft delete: the product disappears from the store and admin lists but order history is preserved. */
export async function deleteProduct(productId: string, actorId: string | null): Promise<void> {
  await db.transaction(async (tx) => {
    const [row] = await tx.update(products).set({ deletedAt: new Date(), status: "ARCHIVED", slug: sql`${products.slug} || '-deleted-' || substr(${products.id}::text, 1, 8)` }).where(and(eq(products.id, productId), isNull(products.deletedAt))).returning({ id: products.id });
    if (!row) throw new NotFoundError("Product not found.");
    await tx.update(productVariants).set({ isActive: false }).where(eq(productVariants.productId, productId));
    await audit({ actorId, action: "product.delete", entityType: "product", entityId: productId }, tx);
  });
  clearCatalogCache();
}

/**
 * Sets one variant's retail price outright (the products table's inline
 * price editor, used when staff spot an incorrect price while sorting).
 * A price-history row is recorded only when the price actually changes.
 * Returns the variant's product and the price now in effect.
 */
export async function setVariantRetailPrice(variantId: string, retailPrice: number, actorId: string): Promise<{ productId: string; retailPrice: number }> {
  if (!Number.isInteger(retailPrice) || retailPrice <= 0) {
    throw new AppError("Enter a retail price above ₦0.", "INVALID_PRICE", 400);
  }
  const result = await db.transaction(async (tx) => {
    const [variant] = await tx
      .select({ id: productVariants.id, productId: productVariants.productId, retailPrice: productVariants.retailPrice, wholesalePrice: productVariants.wholesalePrice })
      .from(productVariants)
      .where(and(eq(productVariants.id, variantId), isNull(productVariants.deletedAt)))
      .limit(1);
    if (!variant) throw new NotFoundError("Variant not found.");
    if (variant.retailPrice !== retailPrice) {
      await tx.update(productVariants).set({ retailPrice }).where(eq(productVariants.id, variantId));
      await tx.insert(priceHistory).values({ variantId, retailPrice, wholesalePrice: variant.wholesalePrice, changedBy: actorId });
    }
    await audit({ actorId, action: "product.set_price", entityType: "product", entityId: variant.productId, metadata: { variantId, retailPrice } }, tx);
    return { productId: variant.productId, retailPrice };
  });
  clearCatalogCache();
  return result;
}

/**
 * How many ₦1-placeholder drafts sit under each brand (the import
 * backlog with blank prices) — the worklist grouping behind the
 * products table's "needs a price" filter. Optionally scoped to a
 * category. Brandless drafts are returned with a null brand.
 */
export async function placeholderPriceBrandCounts(categoryId?: string) {
  return db
    .select({ brandId: products.brandId, brand: brands.name, count: sql<number>`count(*)::int` })
    .from(products)
    .leftJoin(brands, eq(brands.id, products.brandId))
    .where(and(
      isNull(products.deletedAt),
      eq(products.status, "DRAFT"),
      categoryId ? eq(products.categoryId, categoryId) : undefined,
      sql`exists (select 1 from ${productVariants} v where v.product_id = ${products.id} and v.deleted_at is null and v.retail_price <= 100)`,
    ))
    .groupBy(products.brandId, brands.name)
    .orderBy(desc(sql`count(*)`));
}

/**
 * Per-category catalogue completeness for the health scorecard: totals,
 * how many are Active, priced above the ₦1 placeholder, photographed,
 * and all three at once ("complete").
 */
export async function listCategoryHealth() {
  return db
    .select({
      id: categories.id,
      name: categories.name,
      total: sql<number>`count(${products.id})::int`,
      active: sql<number>`count(${products.id}) filter (where ${products.status} = 'ACTIVE')::int`,
      priced: sql<number>`count(${products.id}) filter (where exists (select 1 from ${productVariants} v where v.product_id = ${products.id} and v.deleted_at is null and v.retail_price > 100))::int`,
      withImage: sql<number>`count(${products.id}) filter (where exists (select 1 from ${productImages} i where i.product_id = ${products.id}))::int`,
      complete: sql<number>`count(${products.id}) filter (where ${products.status} = 'ACTIVE' and exists (select 1 from ${productVariants} v where v.product_id = ${products.id} and v.deleted_at is null and v.retail_price > 100) and exists (select 1 from ${productImages} i where i.product_id = ${products.id}))::int`,
    })
    .from(categories)
    .leftJoin(products, and(eq(products.categoryId, categories.id), isNull(products.deletedAt)))
    .groupBy(categories.id, categories.name)
    .orderBy(desc(sql`count(${products.id})`), asc(categories.name));
}

/**
 * Variants at or below their reorder threshold, lowest availability
 * first — the supplier reorder report. Suggested order quantity is the
 * variant's configured reorder quantity.
 */
export async function listReorderReport() {
  const rows = await db
    .select({
      productId: products.id,
      productName: products.name,
      category: categories.name,
      brand: brands.name,
      variantId: productVariants.id,
      sku: productVariants.sku,
      variantName: productVariants.name,
      onHand: inventory.onHand,
      reserved: inventory.reserved,
      lowStockThreshold: inventory.lowStockThreshold,
      reorderQuantity: inventory.reorderQuantity,
    })
    .from(inventory)
    .innerJoin(productVariants, eq(productVariants.id, inventory.variantId))
    .innerJoin(products, eq(products.id, productVariants.productId))
    .innerJoin(categories, eq(categories.id, products.categoryId))
    .leftJoin(brands, eq(brands.id, products.brandId))
    .where(and(isNull(products.deletedAt), isNull(productVariants.deletedAt), sql`greatest(${inventory.onHand} - ${inventory.reserved}, 0) <= ${inventory.lowStockThreshold}`))
    .orderBy(asc(sql`greatest(${inventory.onHand} - ${inventory.reserved}, 0)`), asc(products.name), asc(productVariants.sku));
  return rows.map((r) => ({ ...r, available: Math.max(r.onHand - r.reserved, 0) }));
}

export type BulkProductOp = "ACTIVE" | "ARCHIVED" | "DRAFT" | "SET_PRICE" | "SET_CATEGORY";

/**
 * Applies one operation to the products ticked in the admin table:
 * publish/archive/draft, set one retail price on every variant (with
 * price history), or move to a category. Capped at 500 products per
 * run; unknown/deleted ids are ignored. Returns how many live products
 * the operation covered.
 */
export async function bulkUpdateProducts(input: { ids: string[]; op: BulkProductOp; retailPrice?: number; categoryId?: string; actorId: string }): Promise<{ updated: number }> {
  const ids = [...new Set(input.ids)].slice(0, 500);
  if (!ids.length) return { updated: 0 };
  if (input.op === "SET_PRICE" && (!input.retailPrice || !Number.isInteger(input.retailPrice) || input.retailPrice <= 0)) {
    throw new AppError("Enter a retail price above ₦0.", "INVALID_PRICE", 400);
  }
  if (input.op === "SET_CATEGORY") {
    if (!input.categoryId) throw new AppError("Choose a category.", "CATEGORY_REQUIRED", 400);
    const [cat] = await db.select({ id: categories.id }).from(categories).where(eq(categories.id, input.categoryId)).limit(1);
    if (!cat) throw new AppError("That category no longer exists.", "CATEGORY_NOT_FOUND", 404);
  }
  const found = await db.select({ id: products.id }).from(products).where(and(inArray(products.id, ids), isNull(products.deletedAt)));
  const liveIds = found.map((f) => f.id);
  if (!liveIds.length) return { updated: 0 };
  const result = await db.transaction(async (tx) => {
    if (input.op === "SET_PRICE") {
      const price = input.retailPrice!;
      const variants = await tx
        .select({ id: productVariants.id, wholesalePrice: productVariants.wholesalePrice })
        .from(productVariants)
        .where(and(inArray(productVariants.productId, liveIds), isNull(productVariants.deletedAt), ne(productVariants.retailPrice, price)));
      if (variants.length) {
        await tx.update(productVariants).set({ retailPrice: price }).where(inArray(productVariants.id, variants.map((v) => v.id)));
        await tx.insert(priceHistory).values(variants.map((v) => ({ variantId: v.id, retailPrice: price, wholesalePrice: v.wholesalePrice, changedBy: input.actorId })));
      }
    } else if (input.op === "SET_CATEGORY") {
      await tx.update(products).set({ categoryId: input.categoryId! }).where(inArray(products.id, liveIds));
    } else {
      await tx.update(products).set({ status: input.op }).where(inArray(products.id, liveIds));
    }
    await audit(
      { actorId: input.actorId, action: "product.bulk_update", entityType: "product", entityId: null, metadata: { op: input.op, count: liveIds.length, retailPrice: input.retailPrice ?? null, categoryId: input.categoryId ?? null } },
      tx,
    );
    return { updated: liveIds.length };
  });
  clearCatalogCache();
  return result;
}

/**
 * Wholesale price gaps: set each in-scope variant's wholesale price to its
 * cost price plus a markup percentage. With onlyMissing (the default) only
 * variants that have a cost but no wholesale price are touched, so existing
 * hand-set wholesale prices survive. Variants whose computed wholesale
 * would meet or exceed the retail price are skipped and counted — a
 * wholesale price at/above retail would break the wholesale tier.
 */
export async function bulkSetWholesaleByScope(input: {
  categoryId?: string | null;
  brandId?: string | null;
  /** e.g. 25 means wholesale = cost + 25%. */
  markupPercent: number;
  onlyMissing?: boolean;
  actorId: string;
}): Promise<{ products: number; variants: number; skippedNoCost: number; skippedAboveRetail: number }> {
  if (!input.categoryId && !input.brandId) {
    throw new AppError("Choose a category and/or a brand to limit the wholesale change to.", "BULK_PRICE_SCOPE_REQUIRED", 400);
  }
  if (!Number.isFinite(input.markupPercent) || input.markupPercent < 0 || input.markupPercent > 1000) {
    throw new AppError("Enter a markup percentage between 0 and 1000.", "INVALID_MARKUP", 400);
  }
  const onlyMissing = input.onlyMissing ?? true;
  const scope = and(
    isNull(products.deletedAt),
    input.categoryId ? eq(products.categoryId, input.categoryId) : undefined,
    input.brandId ? eq(products.brandId, input.brandId) : undefined,
  );
  const inScope = await db.select({ id: products.id }).from(products).where(scope);
  if (!inScope.length) return { products: 0, variants: 0, skippedNoCost: 0, skippedAboveRetail: 0 };
  const factor = 1 + input.markupPercent / 100;
  const result = await db.transaction(async (tx) => {
    const variants = await tx
      .select({ id: productVariants.id, retailPrice: productVariants.retailPrice, wholesalePrice: productVariants.wholesalePrice, costPrice: productVariants.costPrice })
      .from(productVariants)
      .innerJoin(products, eq(products.id, productVariants.productId))
      .where(and(scope, isNull(productVariants.deletedAt), sql`${productVariants.retailPrice} > 100`));
    let skippedNoCost = 0;
    let skippedAboveRetail = 0;
    const updates: { id: string; retailPrice: number; wholesalePrice: number }[] = [];
    for (const v of variants) {
      if (onlyMissing && v.wholesalePrice != null && v.wholesalePrice > 0) continue;
      if (v.costPrice == null || v.costPrice <= 0) { skippedNoCost += 1; continue; }
      const wholesale = Math.round(v.costPrice * factor);
      if (wholesale <= 0 || wholesale >= v.retailPrice) { skippedAboveRetail += 1; continue; }
      if (wholesale !== v.wholesalePrice) updates.push({ id: v.id, retailPrice: v.retailPrice, wholesalePrice: wholesale });
    }
    if (updates.length > 10_000) {
      throw new AppError("That scope covers over 10,000 variants — narrow it by category or brand and run again.", "BULK_SCOPE_TOO_LARGE", 400);
    }
    for (const u of updates) {
      await tx.update(productVariants).set({ wholesalePrice: u.wholesalePrice }).where(eq(productVariants.id, u.id));
    }
    if (updates.length) {
      await tx.insert(priceHistory).values(updates.map((u) => ({ variantId: u.id, retailPrice: u.retailPrice, wholesalePrice: u.wholesalePrice, changedBy: input.actorId })));
    }
    await audit(
      { actorId: input.actorId, action: "product.bulk_set_wholesale", entityType: "product", entityId: null, metadata: { categoryId: input.categoryId ?? null, brandId: input.brandId ?? null, markupPercent: input.markupPercent, onlyMissing, products: inScope.length, variants: updates.length, skippedNoCost, skippedAboveRetail } },
      tx,
    );
    return { products: inScope.length, variants: updates.length, skippedNoCost, skippedAboveRetail };
  });
  clearCatalogCache();
  return result;
}

/**
 * Average margin per category over variants that carry a cost price:
 * the mean of (retail − cost) / retail across those variants. Categories
 * with no costed variants report zeros so the health scorecard can show
 * "no cost data" instead of a misleading 0%.
 */
export async function listCategoryMargins() {
  const rows = await db
    .select({
      id: categories.id,
      name: categories.name,
      products: sql<number>`count(distinct ${products.id})::int`,
      variants: sql<number>`count(${productVariants.id}) filter (where ${productVariants.id} is not null and ${productVariants.deletedAt} is null)::int`,
      withCost: sql<number>`count(${productVariants.id}) filter (where ${productVariants.deletedAt} is null and ${productVariants.costPrice} is not null)::int`,
      avgRetail: sql<number>`coalesce(avg(${productVariants.retailPrice}) filter (where ${productVariants.deletedAt} is null and ${productVariants.costPrice} is not null), 0)`,
      avgCost: sql<number>`coalesce(avg(${productVariants.costPrice}) filter (where ${productVariants.deletedAt} is null and ${productVariants.costPrice} is not null), 0)`,
      avgMargin: sql<number>`coalesce(avg((${productVariants.retailPrice} - ${productVariants.costPrice})::float / nullif(${productVariants.retailPrice}, 0)) filter (where ${productVariants.deletedAt} is null and ${productVariants.costPrice} is not null and ${productVariants.retailPrice} > 100), 0)`,
    })
    .from(categories)
    .leftJoin(products, and(eq(products.categoryId, categories.id), isNull(products.deletedAt)))
    .leftJoin(productVariants, and(eq(productVariants.productId, products.id), isNull(productVariants.deletedAt)))
    .groupBy(categories.id, categories.name)
    .orderBy(asc(categories.name));
  return rows.map((r) => ({
    ...r,
    avgRetail: Math.round(Number(r.avgRetail)),
    avgCost: Math.round(Number(r.avgCost)),
    avgMarginPct: Math.round(Number(r.avgMargin) * 1000) / 10,
  }));
}

/**
 * Writes a description for every targeted product whose description is
 * still blank, using the same AI writer as the product editor (with its
 * template fallback when no provider is configured, so this always
 * produces usable copy from the product's own facts). Targets are either
 * explicit ids (the ticked rows) or a scope (status/category/brand),
 * capped at 100 products per run to keep provider calls bounded.
 * Products that already have a description are never overwritten.
 */
export async function bulkGenerateProductDescriptions(input: {
  ids?: string[];
  status?: "DRAFT" | "ACTIVE" | "ARCHIVED";
  categoryId?: string | null;
  brandId?: string | null;
  actorId: string;
}): Promise<{ updated: number; skipped: number; ai: number; fromTemplate: number }> {
  const LIMIT = 100;
  let targetIds: string[];
  if (input.ids?.length) {
    targetIds = [...new Set(input.ids)].slice(0, LIMIT);
  } else {
    const rows = await db
      .select({ id: products.id })
      .from(products)
      .where(and(
        isNull(products.deletedAt),
        sql`btrim(${products.description}) = ''`,
        input.status ? eq(products.status, input.status) : undefined,
        input.categoryId ? eq(products.categoryId, input.categoryId) : undefined,
        input.brandId ? eq(products.brandId, input.brandId) : undefined,
      ))
      .orderBy(asc(products.name))
      .limit(LIMIT);
    targetIds = rows.map((r) => r.id);
  }
  if (!targetIds.length) return { updated: 0, skipped: 0, ai: 0, fromTemplate: 0 };
  const targets = await db
    .select({
      id: products.id, name: products.name, description: products.description, qualityGrade: products.qualityGrade,
      warrantyMonths: products.warrantyMonths, warrantyInfo: products.warrantyInfo, isUniversal: products.isUniversal, specs: products.specs,
      category: categories.name, brand: brands.name, subBrand: subBrands.name,
    })
    .from(products)
    .innerJoin(categories, eq(categories.id, products.categoryId))
    .leftJoin(brands, eq(brands.id, products.brandId))
    .leftJoin(subBrands, eq(subBrands.id, products.subBrandId))
    .where(and(inArray(products.id, targetIds), isNull(products.deletedAt)));
  const variantNames = await db
    .select({ productId: productVariants.productId, name: productVariants.name })
    .from(productVariants)
    .where(and(inArray(productVariants.productId, targetIds), isNull(productVariants.deletedAt)));
  const compatRows = await db
    .select({ productId: productCompatibility.productId, device: deviceModels.name, brand: brands.name })
    .from(productCompatibility)
    .innerJoin(deviceModels, eq(deviceModels.id, productCompatibility.deviceModelId))
    .leftJoin(brands, eq(brands.id, deviceModels.brandId))
    .where(inArray(productCompatibility.productId, targetIds));
  const variantsByProduct = new Map<string, string[]>();
  for (const v of variantNames) variantsByProduct.set(v.productId, [...(variantsByProduct.get(v.productId) ?? []), v.name]);
  const devicesByProduct = new Map<string, string[]>();
  for (const c of compatRows) devicesByProduct.set(c.productId, [...(devicesByProduct.get(c.productId) ?? []), c.brand ? `${c.brand} ${c.device}` : c.device]);

  let updated = 0, skipped = 0, ai = 0, fromTemplate = 0;
  for (const p of targets) {
    if (p.description?.trim()) { skipped += 1; continue; }
    const res = await generateProductDescription({
      name: p.name, brand: p.brand, subBrand: p.subBrand, category: p.category,
      qualityGrade: p.qualityGrade, warrantyMonths: p.warrantyMonths, warrantyInfo: p.warrantyInfo,
      universal: p.isUniversal, compatibleDevices: devicesByProduct.get(p.id) ?? [],
      variantNames: variantsByProduct.get(p.id) ?? [],
      specs: Object.entries(p.specs ?? {}).map(([key, value]) => ({ key, value: String(value) })),
      currentDescription: p.description,
    });
    const [row] = await db.update(products).set({ description: res.description }).where(and(eq(products.id, p.id), sql`btrim(${products.description}) = ''`)).returning({ id: products.id });
    if (row) { updated += 1; if (res.source === "ai") ai += 1; else fromTemplate += 1; }
    else skipped += 1;
  }
  await audit({ actorId: input.actorId, action: "product.bulk_generate_descriptions", entityType: "product", entityId: null, metadata: { updated, skipped, ai, fromTemplate, scoped: !input.ids?.length } });
  clearCatalogCache();
  return { updated, skipped, ai, fromTemplate };
}

/**
 * Attaches a photo URL to every SKU in the pasted list whose product has
 * no image yet — the bulk way to fill the "without an image" queue from a
 * spreadsheet of SKU → image URL. Products that already have a photo are
 * left alone (their existing image wins), unknown SKUs and invalid URLs
 * are reported back by SKU instead of failing the whole run.
 */
export async function attachImagesBySku(input: { pairs: { sku: string; url: string }[]; actorId: string }): Promise<{ attached: number; alreadyHasImage: string[]; notFound: string[]; invalid: { sku: string; url: string }[] }> {
  const bySku = new Map<string, string>();
  for (const p of input.pairs) {
    const sku = p.sku.trim().toUpperCase();
    if (sku && !bySku.has(sku)) bySku.set(sku, p.url.trim());
  }
  const skus = [...bySku.keys()].slice(0, 1000);
  const invalid: { sku: string; url: string }[] = [];
  const usable = new Map<string, string>();
  for (const sku of skus) {
    const url = bySku.get(sku)!;
    if (url.startsWith("/") || /^https:\/\//i.test(url)) usable.set(sku, url);
    else invalid.push({ sku, url });
  }
  if (!usable.size) return { attached: 0, alreadyHasImage: [], notFound: [], invalid };
  const variants = await db
    .select({ sku: productVariants.sku, productId: productVariants.productId, productName: products.name })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(and(isNull(productVariants.deletedAt), isNull(products.deletedAt), inArray(sql<string>`upper(${productVariants.sku})`, [...usable.keys()])));
  const foundSkus = new Set(variants.map((v) => v.sku.trim().toUpperCase()));
  const notFound = [...usable.keys()].filter((s) => !foundSkus.has(s));
  const productIds = [...new Set(variants.map((v) => v.productId))];
  const withImages = productIds.length
    ? await db.select({ productId: productImages.productId }).from(productImages).where(inArray(productImages.productId, productIds))
    : [];
  const hasImageSet = new Set(withImages.map((i) => i.productId));
  const alreadyHasImage: string[] = [];
  const inserts: { productId: string; url: string; alt: string; sortOrder: number }[] = [];
  const seenProducts = new Set<string>();
  for (const v of variants) {
    const sku = v.sku.trim().toUpperCase();
    if (seenProducts.has(v.productId)) continue;
    seenProducts.add(v.productId);
    if (hasImageSet.has(v.productId)) { alreadyHasImage.push(sku); continue; }
    inserts.push({ productId: v.productId, url: usable.get(sku)!, alt: v.productName, sortOrder: 0 });
  }
  if (inserts.length) await db.insert(productImages).values(inserts);
  await audit({ actorId: input.actorId, action: "product.attach_images_by_sku", entityType: "product", entityId: null, metadata: { attached: inserts.length, alreadyHasImage: alreadyHasImage.length, notFound: notFound.length, invalid: invalid.length } });
  clearCatalogCache();
  return { attached: inserts.length, alreadyHasImage, notFound, invalid };
}

/**
 * Sets on-hand stock for the main variant of every ticked product (the
 * "live but unbuyable" restock): quantity is the new on-hand count, each
 * change is a COUNT movement. A product whose reserved quantity exceeds
 * the target is reported failed with the reason named.
 */
export async function bulkRestockProducts(input: { ids: string[]; quantity: number; actorId: string }): Promise<{ updated: number; failed: { productId: string; reason: string }[] }> {
  const ids = [...new Set(input.ids)].slice(0, 500);
  if (!ids.length) return { updated: 0, failed: [] };
  if (!Number.isInteger(input.quantity) || input.quantity < 0) {
    throw new AppError("Enter a whole restock quantity of 0 or more.", "INVALID_QUANTITY", 400);
  }
  const variants = await db
    .select({ productId: productVariants.productId, variantId: productVariants.id, isDefault: productVariants.isDefault, createdAt: productVariants.createdAt })
    .from(productVariants)
    .where(and(inArray(productVariants.productId, ids), isNull(productVariants.deletedAt)))
    .orderBy(desc(productVariants.isDefault), asc(productVariants.createdAt));
  const mainByProduct = new Map<string, string>();
  for (const v of variants) if (!mainByProduct.has(v.productId)) mainByProduct.set(v.productId, v.variantId);
  let updated = 0;
  const failed: { productId: string; reason: string }[] = [];
  for (const productId of ids) {
    const variantId = mainByProduct.get(productId);
    if (!variantId) { failed.push({ productId, reason: "no live variant" }); continue; }
    try {
      await db.transaction(async (tx) => {
        await tx.insert(inventory).values({ variantId }).onConflictDoNothing();
        const [cur] = await tx.select({ onHand: inventory.onHand, reserved: inventory.reserved }).from(inventory).where(eq(inventory.variantId, variantId)).for("update").limit(1);
        if (!cur) throw new AppError("Variant not found.", "NOT_FOUND", 404);
        if (input.quantity < cur.reserved) throw new AppError(`${cur.reserved} unit(s) are reserved by unpaid orders; stock cannot go below that.`, "BELOW_RESERVED", 409);
        const delta = input.quantity - cur.onHand;
        if (delta !== 0) {
          await applyNetworkMovementTx(tx, {
            variantId, type: "COUNT", quantity: delta, physicalQuantity: delta,
            note: "Bulk restock from the products table", actorId: input.actorId,
            referenceType: "STOCK_ADJUSTMENT", transactionRef: `STOCK:${variantId}`,
            idempotencyKey: movementIdempotencyKey("bulk-restock", variantId, Date.now(), productId),
          });
        }
      });
      updated += 1;
    } catch (e) {
      failed.push({ productId, reason: e instanceof Error ? e.message : "could not update stock" });
    }
  }
  if (updated) await audit({ actorId: input.actorId, action: "product.bulk_restock", entityType: "product", entityId: null, metadata: { updated, failed: failed.length, quantity: input.quantity } });
  clearCatalogCache();
  return { updated, failed };
}

/**
 * Live backlog counts behind the admin home "Needs attention" cards.
 * Each count matches exactly what its filtered products-table link shows
 * (the quality queues are ACTIVE-scoped, matching the page the link opens).
 */
export async function getAttentionCounts() {
  const stockExpr = sql<number>`coalesce((select sum(greatest(inv.on_hand - inv.reserved, 0))::int from ${productVariants} v join ${inventory} inv on inv.variant_id = v.id where v.product_id = ${products.id} and v.deleted_at is null), 0)`;
  const countProducts = async (cond?: ReturnType<typeof and>) => {
    const [row] = await db.select({ count: sql<number>`count(*)::int` }).from(products).where(and(isNull(products.deletedAt), cond));
    return Number(row?.count ?? 0);
  };
  const [placeholderDrafts, withoutImage, deadStock, liveUnbuyable, noDescriptionLive, missingCompat, noWholesaleLive, stalePrices, lowStock, pendingRequests] = await Promise.all([
    countProducts(and(eq(products.status, "DRAFT"), sql`exists (select 1 from ${productVariants} v where v.product_id = ${products.id} and v.deleted_at is null and v.retail_price <= 100)`)),
    countProducts(sql`not exists (select 1 from ${productImages} i where i.product_id = ${products.id})`),
    countProducts(and(eq(products.soldCount, 0), sql`${stockExpr} > 0`)),
    countProducts(and(eq(products.status, "ACTIVE"), sql`${stockExpr} <= 0`)),
    countProducts(and(eq(products.status, "ACTIVE"), sql`btrim(${products.description}) = ''`)),
    countProducts(and(eq(products.status, "ACTIVE"), eq(products.isUniversal, false), sql`not exists (select 1 from ${productCompatibility} c where c.product_id = ${products.id})`)),
    countProducts(and(eq(products.status, "ACTIVE"), sql`exists (select 1 from ${productVariants} v where v.product_id = ${products.id} and v.deleted_at is null and v.retail_price > 100 and coalesce(v.wholesale_price, 0) <= 0)`)),
    countProducts(and(eq(products.status, "ACTIVE"), sql`exists (select 1 from ${productVariants} v where v.product_id = ${products.id} and v.deleted_at is null and v.retail_price > 100 and v.updated_at < now() - interval '90 days')`)),
    countProducts(and(eq(products.status, "ACTIVE"), sql`exists (select 1 from ${productVariants} v join ${inventory} inv on inv.variant_id = v.id where v.product_id = ${products.id} and v.deleted_at is null and greatest(inv.on_hand - inv.reserved, 0) <= inv.low_stock_threshold)`)),
    db.select({ count: sql<number>`count(*)::int` }).from(productRequests).where(eq(productRequests.status, "REQUESTED")).then((r) => Number(r[0]?.count ?? 0)),
  ]);
  return { placeholderDrafts, withoutImage, deadStock, liveUnbuyable, noDescriptionLive, missingCompat, noWholesaleLive, stalePrices, lowStock, pendingRequests };
}

/**
 * Percentage retail adjustment for a category/brand scope (e.g. +10%
 * after a supplier price rise, −15% for a seasonal sale). Only variants
 * priced above the ₦1 placeholder move; wholesale prices scale along
 * when asked and are capped just below the new retail. A price-history
 * row is written per changed variant.
 */
export async function bulkAdjustRetailByScope(input: {
  categoryId?: string | null;
  brandId?: string | null;
  /** e.g. 10 = +10%, -15 = −15%. */
  percent: number;
  adjustWholesale?: boolean;
  actorId: string;
}): Promise<{ products: number; variants: number; skippedPlaceholder: number }> {
  if (!input.categoryId && !input.brandId) {
    throw new AppError("Choose a category and/or a brand to limit the price adjustment to.", "BULK_PRICE_SCOPE_REQUIRED", 400);
  }
  if (!Number.isFinite(input.percent) || input.percent <= -100 || input.percent > 1000) {
    throw new AppError("Enter a percentage between −99 and +1000 (e.g. 10 for +10%, -5 for −5%).", "INVALID_PERCENT", 400);
  }
  const factor = 1 + input.percent / 100;
  const scope = and(
    isNull(products.deletedAt),
    input.categoryId ? eq(products.categoryId, input.categoryId) : undefined,
    input.brandId ? eq(products.brandId, input.brandId) : undefined,
  );
  const inScope = await db.select({ id: products.id }).from(products).where(scope);
  if (!inScope.length) return { products: 0, variants: 0, skippedPlaceholder: 0 };
  const result = await db.transaction(async (tx) => {
    const variants = await tx
      .select({ id: productVariants.id, retailPrice: productVariants.retailPrice, wholesalePrice: productVariants.wholesalePrice })
      .from(productVariants)
      .innerJoin(products, eq(products.id, productVariants.productId))
      .where(and(scope, isNull(productVariants.deletedAt)));
    let skippedPlaceholder = 0;
    const updates: { id: string; retailPrice: number; wholesalePrice: number | null }[] = [];
    for (const v of variants) {
      if (v.retailPrice <= 100) { skippedPlaceholder += 1; continue; }
      const nextRetail = Math.round(v.retailPrice * factor);
      if (nextRetail <= 0 || nextRetail === v.retailPrice) continue;
      let nextWholesale = v.wholesalePrice;
      if (input.adjustWholesale && v.wholesalePrice != null) {
        nextWholesale = Math.min(Math.round(v.wholesalePrice * factor), nextRetail - 1);
        if (nextWholesale <= 0) nextWholesale = null;
      }
      updates.push({ id: v.id, retailPrice: nextRetail, wholesalePrice: nextWholesale });
    }
    if (updates.length > 10_000) {
      throw new AppError("That scope covers over 10,000 variants — narrow it by category or brand and run again.", "BULK_SCOPE_TOO_LARGE", 400);
    }
    for (const u of updates) {
      await tx.update(productVariants).set({ retailPrice: u.retailPrice, wholesalePrice: u.wholesalePrice }).where(eq(productVariants.id, u.id));
    }
    if (updates.length) {
      await tx.insert(priceHistory).values(updates.map((u) => ({ variantId: u.id, retailPrice: u.retailPrice, wholesalePrice: u.wholesalePrice, changedBy: input.actorId })));
    }
    await audit(
      { actorId: input.actorId, action: "product.bulk_adjust_price", entityType: "product", entityId: null, metadata: { categoryId: input.categoryId ?? null, brandId: input.brandId ?? null, percent: input.percent, adjustWholesale: Boolean(input.adjustWholesale), products: inScope.length, variants: updates.length, skippedPlaceholder } },
      tx,
    );
    return { products: inScope.length, variants: updates.length, skippedPlaceholder };
  });
  clearCatalogCache();
  return result;
}

/**
 * Publishes only the drafts in scope that are complete — priced above
 * the ₦1 placeholder, photographed, and described — so import stock
 * cannot go on sale half-finished. Returns how many drafts were in
 * scope and how many flipped live.
 */
export async function publishCompleteDraftsByScope(input: {
  categoryId?: string | null;
  brandId?: string | null;
  actorId: string;
}): Promise<{ published: number; drafts: number }> {
  if (!input.categoryId && !input.brandId) {
    throw new AppError("Choose a category and/or a brand to limit publishing to.", "BULK_PRICE_SCOPE_REQUIRED", 400);
  }
  const scope = and(
    isNull(products.deletedAt),
    input.categoryId ? eq(products.categoryId, input.categoryId) : undefined,
    input.brandId ? eq(products.brandId, input.brandId) : undefined,
  );
  const drafts = await db.select({ id: products.id }).from(products).where(and(scope, eq(products.status, "DRAFT")));
  if (!drafts.length) return { published: 0, drafts: 0 };
  const completeCond = sql`exists (select 1 from ${productVariants} v where v.product_id = ${products.id} and v.deleted_at is null and v.retail_price > 100) and exists (select 1 from ${productImages} i where i.product_id = ${products.id}) and btrim(${products.description}) <> ''`;
  const published = await db.transaction(async (tx) => {
    const updated = await tx.update(products).set({ status: "ACTIVE" }).where(and(scope, eq(products.status, "DRAFT"), completeCond)).returning({ id: products.id });
    await audit(
      { actorId: input.actorId, action: "product.publish_complete", entityType: "product", entityId: null, metadata: { categoryId: input.categoryId ?? null, brandId: input.brandId ?? null, drafts: drafts.length, published: updated.length } },
      tx,
    );
    return updated.length;
  });
  clearCatalogCache();
  return { published, drafts: drafts.length };
}

/**
 * Sets (or clears) a category's default low-stock threshold for new
 * variants. Optionally rewrites the threshold on every existing variant
 * in the category too — used when a category's alert level itself was
 * wrong, not just its default for future stock.
 */
export async function setCategoryLowStockThreshold(input: {
  categoryId: string;
  threshold: number | null;
  applyToExisting?: boolean;
  actorId: string;
}): Promise<{ variantsUpdated: number }> {
  if (input.threshold !== null && (!Number.isInteger(input.threshold) || input.threshold < 0 || input.threshold > 100_000)) {
    throw new AppError("Enter a whole threshold of 0 or more, or clear it to use the global default of 5.", "INVALID_THRESHOLD", 400);
  }
  const result = await db.transaction(async (tx) => {
    const [cat] = await tx.update(categories).set({ lowStockThreshold: input.threshold }).where(eq(categories.id, input.categoryId)).returning({ id: categories.id });
    if (!cat) throw new AppError("That category no longer exists.", "CATEGORY_NOT_FOUND", 404);
    let variantsUpdated = 0;
    if (input.applyToExisting && input.threshold !== null) {
      const updated = await tx
        .update(inventory)
        .set({ lowStockThreshold: input.threshold })
        .from(productVariants)
        .innerJoin(products, eq(products.id, productVariants.productId))
        .where(and(eq(products.categoryId, input.categoryId), eq(inventory.variantId, productVariants.id)))
        .returning({ variantId: inventory.variantId });
      variantsUpdated = updated.length;
    }
    await audit({ actorId: input.actorId, action: "category.low_stock_threshold", entityType: "category", entityId: input.categoryId, metadata: { threshold: input.threshold, applyToExisting: Boolean(input.applyToExisting), variantsUpdated } }, tx);
    return { variantsUpdated };
  });
  return result;
}

/* ───────────── Spreadsheet price list (upload → preview → apply) ───────────── */

export type PriceListRowInput = { sku: string; retail?: number; wholesale?: number | null; cost?: number | null };
export type PriceListPreviewRow = {
  sku: string;
  productName: string;
  variantId: string | null;
  current: { retail: number; wholesale: number | null; cost: number | null };
  next: { retail: number; wholesale: number | null; cost: number | null } | null;
  errors: string[];
  status: "ready" | "unchanged" | "unknown" | "invalid";
};
export type PriceListPreview = {
  rows: PriceListPreviewRow[];
  totals: { rows: number; ready: number; unchanged: number; unknown: number; invalid: number };
};

const priceListMoney = (raw: string): number | null | undefined => {
  const cleaned = raw.trim().replace(/[₦,\s]/g, "");
  if (cleaned === "" || cleaned === "-" || cleaned.toLowerCase() === "null") return undefined;
  const n = Number(cleaned);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.round(n * 100);
};

/**
 * Parses a supplier price-list sheet (CSV or tab-separated paste).
 * Columns are found by header name: sku (required), retail/retail_price,
 * wholesale/wholesale_price, cost/cost_price. Amounts are in Naira;
 * blank cells leave that price unchanged, 0 clears wholesale/cost.
 */
export function parsePriceListSheet(text: string): { rows: PriceListRowInput[]; invalid: { sku: string; raw: string }[] } {
  const grid = parseCsv(text);
  if (!grid.length) throw new AppError("That file is empty — upload the price-list sheet (CSV).", "PRICE_LIST_EMPTY", 400);
  const header = grid[0]!.map((h) => h.trim().toLowerCase());
  const skuIdx = header.findIndex((h) => h.includes("sku"));
  const retailIdx = header.findIndex((h) => h.includes("retail"));
  const wholesaleIdx = header.findIndex((h) => h.includes("wholesale"));
  const costIdx = header.findIndex((h) => h.includes("cost"));
  if (skuIdx < 0) throw new AppError("No SKU column found in that sheet — the first row must be headers including “SKU”.", "PRICE_LIST_NO_SKU", 400);
  if (retailIdx < 0 && wholesaleIdx < 0 && costIdx < 0) throw new AppError("No price columns found — include retail_price, wholesale_price and/or cost_price columns.", "PRICE_LIST_NO_PRICES", 400);
  const rows: PriceListRowInput[] = [];
  const invalid: { sku: string; raw: string }[] = [];
  for (const cells of grid.slice(1)) {
    const sku = (cells[skuIdx] ?? "").trim().toUpperCase();
    if (!sku) continue;
    const read = (idx: number) => (idx < 0 ? undefined : priceListMoney(cells[idx] ?? ""));
    const retail = read(retailIdx);
    const wholesale = read(wholesaleIdx);
    const cost = read(costIdx);
    const bad = [retail, wholesale, cost].find((v) => v === null);
    if (bad === null || retail === 0) { invalid.push({ sku, raw: [cells[retailIdx] ?? "", cells[wholesaleIdx] ?? "", cells[costIdx] ?? ""].join(" / ") }); continue; }
    rows.push({
      sku,
      ...(retail != null ? { retail } : {}),
      ...(wholesale != null ? { wholesale: wholesale === 0 ? null : wholesale } : {}),
      ...(cost != null ? { cost: cost === 0 ? null : cost } : {}),
    });
  }
  if (rows.length > 5000) throw new AppError("That sheet has over 5,000 rows — split it by category/brand and run again.", "PRICE_LIST_TOO_LARGE", 400);
  return { rows, invalid };
}

/** Matches a price list to variants by SKU and validates the merged prices. */
export async function previewPriceList(input: PriceListRowInput[]): Promise<PriceListPreview> {
  const bySku = new Map<string, PriceListRowInput>();
  for (const r of input) {
    const sku = r.sku.trim().toUpperCase();
    if (sku && !bySku.has(sku)) bySku.set(sku, r);
  }
  const skus = [...bySku.keys()];
  const variants = skus.length
    ? await db
        .select({ sku: productVariants.sku, variantId: productVariants.id, productName: products.name, retail: productVariants.retailPrice, wholesale: productVariants.wholesalePrice, cost: productVariants.costPrice })
        .from(productVariants)
        .innerJoin(products, eq(products.id, productVariants.productId))
        .where(and(isNull(productVariants.deletedAt), isNull(products.deletedAt), inArray(sql<string>`upper(${productVariants.sku})`, skus)))
    : [];
  const found = new Map(variants.map((v) => [v.sku.trim().toUpperCase(), v]));
  let ready = 0, unchanged = 0, unknown = 0, invalid = 0;
  const rows: PriceListPreviewRow[] = skus.map((sku) => {
    const r = bySku.get(sku)!;
    const hit = found.get(sku);
    const empty = { retail: 0, wholesale: null, cost: null };
    if (!hit) {
      unknown += 1;
      return { sku, productName: "", variantId: null, current: empty, next: null, errors: [], status: "unknown" as const };
    }
    const current = { retail: hit.retail, wholesale: hit.wholesale, cost: hit.cost };
    const next = {
      retail: r.retail ?? current.retail,
      wholesale: r.wholesale !== undefined ? r.wholesale : current.wholesale,
      cost: r.cost !== undefined ? r.cost : current.cost,
    };
    const errors: string[] = [];
    if (next.retail <= 0) errors.push("Retail must be above ₦0");
    if (next.wholesale != null && next.wholesale <= 0) errors.push("Wholesale must be above ₦0 (or blank to clear)");
    if (next.wholesale != null && next.retail > 0 && next.wholesale >= next.retail) errors.push("Wholesale must be below retail");
    if (errors.length) invalid += 1;
    else if (next.retail === current.retail && next.wholesale === current.wholesale && next.cost === current.cost) unchanged += 1;
    else ready += 1;
    return {
      sku: hit.sku, productName: hit.productName, variantId: hit.variantId, current, next, errors,
      status: errors.length ? ("invalid" as const) : next.retail === current.retail && next.wholesale === current.wholesale && next.cost === current.cost ? ("unchanged" as const) : ("ready" as const),
    };
  });
  return { rows, totals: { rows: skus.length, ready, unchanged, unknown, invalid } };
}

/** Applies a previewed price list: updates each variant and records price history where retail/wholesale moved. */
export async function applyPriceList(input: { rows: { variantId: string; retail?: number; wholesale?: number | null; cost?: number | null }[]; actorId: string }): Promise<{ updated: number; unchanged: number }> {
  const byVariant = new Map<string, (typeof input.rows)[number]>();
  for (const r of input.rows) if (!byVariant.has(r.variantId)) byVariant.set(r.variantId, r);
  const rows = [...byVariant.values()].slice(0, 5000);
  if (!rows.length) return { updated: 0, unchanged: 0 };
  const result = await db.transaction(async (tx) => {
    let updated = 0, unchanged = 0;
    const history: { variantId: string; retailPrice: number; wholesalePrice: number | null }[] = [];
    for (const r of rows) {
      const [cur] = await tx.select({ retail: productVariants.retailPrice, wholesale: productVariants.wholesalePrice, cost: productVariants.costPrice }).from(productVariants).where(eq(productVariants.id, r.variantId)).limit(1);
      if (!cur) continue;
      const next = {
        retailPrice: r.retail ?? cur.retail,
        wholesalePrice: r.wholesale !== undefined ? r.wholesale : cur.wholesale,
        costPrice: r.cost !== undefined ? r.cost : cur.cost,
      };
      if (next.retailPrice === cur.retail && next.wholesalePrice === cur.wholesale && next.costPrice === cur.cost) { unchanged += 1; continue; }
      if (next.retailPrice <= 0) throw new AppError("A price-list row would set a retail price of ₦0 — preview the sheet again.", "INVALID_PRICE", 400);
      if (next.wholesalePrice != null && next.wholesalePrice >= next.retailPrice) throw new AppError("A price-list row sets wholesale at or above retail — preview the sheet again.", "INVALID_PRICE", 400);
      await tx.update(productVariants).set(next).where(eq(productVariants.id, r.variantId));
      updated += 1;
      if (next.retailPrice !== cur.retail || next.wholesalePrice !== cur.wholesale) {
        history.push({ variantId: r.variantId, retailPrice: next.retailPrice, wholesalePrice: next.wholesalePrice });
      }
    }
    if (history.length) await tx.insert(priceHistory).values(history.map((h) => ({ ...h, changedBy: input.actorId })));
    await audit({ actorId: input.actorId, action: "product.bulk_price_list", entityType: "product", entityId: null, metadata: { updated, unchanged } }, tx);
    return { updated, unchanged };
  });
  clearCatalogCache();
  return result;
}

/* ───────────── Shared saved views (products table bookmarks) ───────────── */

export async function listSavedViews(userId: string) {
  return db.select({ id: savedViews.id, name: savedViews.name, params: savedViews.params }).from(savedViews).where(eq(savedViews.userId, userId)).orderBy(asc(sql`lower(${savedViews.name})`));
}

/** Saves (or overwrites, by case-insensitive name) one staff member's filter bookmark. Max 24 per person. */
export async function saveSavedView(input: { userId: string; name: string; params: string }) {
  const name = input.name.trim().slice(0, 60);
  if (!name) throw new AppError("Give the view a name first.", "SAVED_VIEW_NAME_REQUIRED", 400);
  const params = input.params.replace(/^\?/, "").slice(0, 2000);
  const [existing] = await db.select({ id: savedViews.id }).from(savedViews).where(and(eq(savedViews.userId, input.userId), sql`lower(${savedViews.name}) = ${name.toLowerCase()}`)).limit(1);
  if (!existing) {
    const [count] = await db.select({ c: sql<number>`count(*)::int` }).from(savedViews).where(eq(savedViews.userId, input.userId));
    if (Number(count?.c ?? 0) >= 24) throw new AppError("You already have 24 saved views — delete one before saving another.", "SAVED_VIEWS_LIMIT", 400);
    const [row] = await db.insert(savedViews).values({ userId: input.userId, name, params }).returning({ id: savedViews.id, name: savedViews.name, params: savedViews.params });
    return row!;
  }
  const [row] = await db.update(savedViews).set({ params }).where(eq(savedViews.id, existing.id)).returning({ id: savedViews.id, name: savedViews.name, params: savedViews.params });
  return row!;
}

export async function deleteSavedView(input: { userId: string; id: string }) {
  const [row] = await db.delete(savedViews).where(and(eq(savedViews.id, input.id), eq(savedViews.userId, input.userId))).returning({ id: savedViews.id });
  return { deleted: row != null };
}

/**
 * Emails the live needs-attention counts to every staff member who can
 * manage products, plus the configured low-stock ops inbox and the
 * requesting admin. One digest per recipient per day (dedupe key), so
 * the button is safe to press more than once.
 */
export async function sendAttentionDigest(input: { actorId: string; actorEmail: string }) {
  const counts = await getAttentionCounts();
  const cards: { label: string; value: number; path: string }[] = [
    { label: "₦1 placeholder drafts", value: counts.placeholderDrafts, path: "/admin/products?needsPrice=1" },
    { label: "Products without an image", value: counts.withoutImage, path: "/admin/products?noImage=1" },
    { label: "Dead stock", value: counts.deadStock, path: "/admin/products?deadStock=1" },
    { label: "Live but unbuyable (0 available)", value: counts.liveUnbuyable, path: "/admin/products?status=ACTIVE&outOfStock=1&sort=stock&dir=asc" },
    { label: "Live products without a description", value: counts.noDescriptionLive, path: "/admin/products?status=ACTIVE&noDescription=1" },
    { label: "Live parts with no device compatibility", value: counts.missingCompat, path: "/admin/products?status=ACTIVE&noCompat=1" },
    { label: "Live products missing a wholesale price", value: counts.noWholesaleLive, path: "/admin/products?status=ACTIVE&noWholesale=1" },
    { label: "Stale prices (90+ days)", value: counts.stalePrices, path: "/admin/products?status=ACTIVE&stalePrice=1" },
    { label: "Low stock (live)", value: counts.lowStock, path: "/admin/products?status=ACTIVE&sort=stock&dir=asc" },
    { label: "Pending product requests", value: counts.pendingRequests, path: "/admin/product-requests?status=REQUESTED" },
  ];
  const active = cards.filter((c) => c.value > 0);
  const [roleRows, settings] = await Promise.all([
    db
      .select({ email: users.email })
      .from(users)
      .innerJoin(roles, eq(roles.id, users.roleId))
      .innerJoin(rolePermissions, eq(rolePermissions.roleId, roles.id))
      .innerJoin(permissions, eq(permissions.id, rolePermissions.permissionId))
      .where(and(eq(permissions.key, "products.manage"), isNull(users.deletedAt))),
    getSetting("notifications"),
  ]);
  const recipients = new Set<string>();
  for (const r of roleRows) if (r.email) recipients.add(r.email.trim().toLowerCase());
  const opsEmail = typeof settings?.lowStockEmail === "string" ? settings.lowStockEmail.trim().toLowerCase() : "";
  if (opsEmail.includes("@")) recipients.add(opsEmail);
  if (input.actorEmail) recipients.add(input.actorEmail.trim().toLowerCase());
  const day = new Date().toISOString().slice(0, 10);
  const message = active.length
    ? `The catalogue needs attention on ${active.length} queue${active.length === 1 ? "" : "s"}:\n${active.map((c) => `• ${c.label}: ${c.value} — ${env.appUrl}${c.path}`).join("\n")}\n\nWork through them from the admin home “Needs attention” cards.`
    : "Every catalogue backlog count is clear — no placeholder drafts, missing photos, dead stock or stale prices. Nothing needs attention today.";
  for (const email of recipients) {
    await queueNotification({
      template: "crm_message",
      recipient: email,
      payload: { subject: `Catalogue needs attention — ${day}`, message, url: `${env.appUrl}/admin`, ctaLabel: "Open admin overview" },
      dedupeKey: `attention-digest:${email}:${day}`,
    });
  }
  await audit({ actorId: input.actorId, action: "catalogue.attention_digest", entityType: "product", entityId: null, metadata: { recipients: recipients.size, queues: active.length, day } });
  return { sent: recipients.size, queues: active.length };
}

/** Current prices per variant for the price-list template download (edit the sheet, upload it back). */
export async function listPriceListSheet(categoryId?: string | null) {
  return db
    .select({
      sku: productVariants.sku,
      productName: products.name,
      variantName: productVariants.name,
      category: categories.name,
      retail: productVariants.retailPrice,
      wholesale: productVariants.wholesalePrice,
      cost: productVariants.costPrice,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .innerJoin(categories, eq(categories.id, products.categoryId))
    .where(and(isNull(productVariants.deletedAt), isNull(products.deletedAt), categoryId ? eq(products.categoryId, categoryId) : undefined))
    .orderBy(asc(categories.name), asc(products.name), asc(productVariants.sku));
}

/** Columns the admin products table can be sorted by. */
export type AdminProductSort = "name" | "status" | "price" | "stock" | "sales" | "newest";

export async function listProductsAdmin(filter: { q?: string; status?: "DRAFT" | "ACTIVE" | "ARCHIVED"; categoryId?: string; brandId?: string; subBrandId?: string; noImage?: boolean; needsPrice?: boolean; deadStock?: boolean; noDescription?: boolean; outOfStock?: boolean; noCompat?: boolean; noWholesale?: boolean; stalePrice?: boolean; sort?: AdminProductSort; dir?: "asc" | "desc"; page?: number; pageSize?: number }) {
  const pageSize = Math.min(filter.pageSize ?? 25, 100);
  const page = Math.max(1, filter.page ?? 1);
  const q = filter.q?.trim();
  const priceExpr = sql<number | null>`(select min(v.retail_price)::int from ${productVariants} v where v.product_id = ${products.id} and v.deleted_at is null)`;
  const stockExpr = sql<number>`coalesce((select sum(greatest(inv.on_hand - inv.reserved, 0))::int from ${productVariants} v join ${inventory} inv on inv.variant_id = v.id where v.product_id = ${products.id} and v.deleted_at is null), 0)`;
  const where = and(
    isNull(products.deletedAt),
    filter.status ? eq(products.status, filter.status) : undefined,
    filter.categoryId ? eq(products.categoryId, filter.categoryId) : undefined,
    filter.brandId ? eq(products.brandId, filter.brandId) : undefined,
    filter.subBrandId ? eq(products.subBrandId, filter.subBrandId) : undefined,
    filter.noImage ? sql`not exists (select 1 from ${productImages} i where i.product_id = ${products.id})` : undefined,
    // ₦1-placeholder rows: the import's blank-price stand-in (a live variant priced at ₦1 or less).
    filter.needsPrice ? sql`exists (select 1 from ${productVariants} v where v.product_id = ${products.id} and v.deleted_at is null and v.retail_price <= 100)` : undefined,
    filter.deadStock ? and(eq(products.soldCount, 0), sql`${stockExpr} > 0`) : undefined,
    // Data-quality queues (all normally viewed with status ACTIVE from the page):
    // live products customers can see but cannot buy, blank descriptions,
    // parts with no device fit and no universal flag, priced variants missing
    // a wholesale price, and prices nobody has touched for 90+ days.
    filter.noDescription ? sql`btrim(${products.description}) = ''` : undefined,
    filter.outOfStock ? sql`${stockExpr} <= 0` : undefined,
    filter.noCompat ? and(eq(products.isUniversal, false), sql`not exists (select 1 from ${productCompatibility} c where c.product_id = ${products.id})`) : undefined,
    filter.noWholesale ? sql`exists (select 1 from ${productVariants} v where v.product_id = ${products.id} and v.deleted_at is null and v.retail_price > 100 and coalesce(v.wholesale_price, 0) <= 0)` : undefined,
    filter.stalePrice ? sql`exists (select 1 from ${productVariants} v where v.product_id = ${products.id} and v.deleted_at is null and v.retail_price > 100 and v.updated_at < now() - interval '90 days')` : undefined,
    q ? or(ilike(products.name, `%${escapeLike(q)}%`), sql`exists (select 1 from ${productVariants} v where v.product_id = ${products.id} and v.sku ilike ${`%${escapeLike(q)}%`})`) : undefined,
  );
  const [{ count } = { count: 0 }] = await db.select({ count: sql<number>`count(*)::int` }).from(products).where(where);
  const dirFn = (c: Parameters<typeof asc>[0]) => (filter.dir === "asc" ? asc(c) : desc(c));
  const primarySort =
    filter.sort === "name" ? dirFn(sql`lower(${products.name})`)
    : filter.sort === "status" ? dirFn(sql`${products.status}::text`)
    : filter.sort === "sales" ? dirFn(products.soldCount)
    : filter.sort === "price" ? dirFn(sql`coalesce(${priceExpr}, 0)`)
    : filter.sort === "stock" ? dirFn(stockExpr)
    : filter.sort === "newest" ? dirFn(products.createdAt)
    : null;
  // Name then id tiebreaks keep pagination stable when the sort key ties.
  const orderBy = primarySort
    ? [primarySort, ...(filter.sort === "name" ? [] : [asc(sql`lower(${products.name})`)]), asc(products.id)]
    : [desc(products.updatedAt)];
  const rows = await db
    .select({
      id: products.id, categoryId: products.categoryId, name: products.name, slug: products.slug, status: products.status, isFeatured: products.isFeatured, isDemo: products.isDemo, soldCount: products.soldCount, updatedAt: products.updatedAt,
      description: products.description, specs: products.specs, isUniversal: products.isUniversal,
      hasCompat: sql<boolean>`exists (select 1 from ${productCompatibility} c where c.product_id = ${products.id})`,
      category: categories.name,
      brand: brands.name,
      subBrand: subBrands.name,
      image: sql<string | null>`(select url from ${productImages} i where i.product_id = ${products.id} order by i.sort_order limit 1)`,
      sku: sql<string | null>`(select string_agg(v.sku, ', ' order by v.is_default desc) from ${productVariants} v where v.product_id = ${products.id} and v.deleted_at is null)`,
      minPrice: priceExpr,
      minWholesale: sql<number | null>`(select min(v.wholesale_price)::int from ${productVariants} v where v.product_id = ${products.id} and v.deleted_at is null)`,
      available: stockExpr,
    })
    .from(products)
    .innerJoin(categories, eq(categories.id, products.categoryId))
    .leftJoin(brands, eq(brands.id, products.brandId))
    .leftJoin(subBrands, eq(subBrands.id, products.subBrandId))
    .where(where)
    .orderBy(...orderBy)
    .limit(pageSize)
    .offset((page - 1) * pageSize);
  // Inline quantity/price editing + low-stock flag for the visible page,
  // batched: quantity edits target the main (default) variant, price edits
  // only apply to single-variant products (where the displayed "from"
  // price is that variant's price); availability at or below the combined
  // reorder thresholds reads as low stock.
  const productIds = rows.map((r) => r.id);
  const variantRows = productIds.length
    ? await db
        .select({ productId: productVariants.productId, id: productVariants.id, sku: productVariants.sku, name: productVariants.name, isDefault: productVariants.isDefault, isActive: productVariants.isActive, retailPrice: productVariants.retailPrice, wholesalePrice: productVariants.wholesalePrice, costPrice: productVariants.costPrice, updatedAt: productVariants.updatedAt, onHand: inventory.onHand, reserved: inventory.reserved, lowStockThreshold: inventory.lowStockThreshold })
        .from(productVariants)
        .leftJoin(inventory, eq(inventory.variantId, productVariants.id))
        .where(and(inArray(productVariants.productId, productIds), isNull(productVariants.deletedAt)))
    : [];
  type VariantListEntry = { variantId: string; sku: string; name: string; isDefault: boolean; isActive: boolean; retailPrice: number; wholesalePrice: number | null; onHand: number; reserved: number };
  type VariantInfo = { count: number; threshold: number; belowCost: boolean; missingWholesale: boolean; staleSince: Date | null; firstId: string; firstOnHand: number; firstRetailPrice: number; defaultId?: string; defaultOnHand?: number; defaultRetailPrice?: number; variantsList: VariantListEntry[] };
  const staleCutoff = new Date(Date.now() - 90 * 24 * 3600_000);
  const infoByProduct = new Map<string, VariantInfo>();
  for (const v of variantRows) {
    const info = infoByProduct.get(v.productId) ?? { count: 0, threshold: 0, belowCost: false, missingWholesale: false, staleSince: null, firstId: v.id, firstOnHand: v.onHand ?? 0, firstRetailPrice: v.retailPrice, variantsList: [] };
    info.count += 1;
    info.threshold += v.lowStockThreshold ?? 5;
    info.variantsList.push({ variantId: v.id, sku: v.sku, name: v.name, isDefault: v.isDefault, isActive: v.isActive, retailPrice: v.retailPrice, wholesalePrice: v.wholesalePrice, onHand: v.onHand ?? 0, reserved: v.reserved ?? 0 });
    if (v.costPrice != null && v.retailPrice < v.costPrice) info.belowCost = true;
    if (v.retailPrice > 100 && (v.wholesalePrice == null || v.wholesalePrice <= 0)) info.missingWholesale = true;
    if (v.retailPrice > 100 && v.updatedAt && v.updatedAt < staleCutoff && (!info.staleSince || v.updatedAt < info.staleSince)) info.staleSince = v.updatedAt;
    if (v.isDefault) { info.defaultId = v.id; info.defaultOnHand = v.onHand ?? 0; info.defaultRetailPrice = v.retailPrice; }
    infoByProduct.set(v.productId, info);
  }
  for (const info of infoByProduct.values()) info.variantsList.sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.sku.localeCompare(b.sku));
  // Category-typical prices (medians over live variants, categories with at
  // least three priced variants) for the price-sanity flags below.
  const rowCategoryIds = [...new Set(rows.map((r) => r.categoryId))];
  const medianByCategory = new Map<string, number>();
  if (rowCategoryIds.length) {
    const medianRows = await db
      .select({ categoryId: products.categoryId, median: sql<number | null>`percentile_cont(0.5) within group (order by ${productVariants.retailPrice})`, n: sql<number>`count(*)::int` })
      .from(productVariants)
      .innerJoin(products, eq(products.id, productVariants.productId))
      .where(and(isNull(productVariants.deletedAt), isNull(products.deletedAt), inArray(products.categoryId, rowCategoryIds)))
      .groupBy(products.categoryId);
    for (const m of medianRows) {
      const median = m.median == null ? null : Number(m.median);
      if (median != null && median > 0 && m.n >= 3) medianByCategory.set(m.categoryId, median);
    }
  }
  const enriched = rows.map((r) => {
    const info = infoByProduct.get(r.id);
    const mainVariantId = info ? (info.defaultId ?? info.firstId) : null;
    const median = medianByCategory.get(r.categoryId);
    const priceFlags: string[] = [];
    if (info?.belowCost) priceFlags.push("Below cost");
    if (median && r.minPrice != null) {
      if (r.minPrice > median * 3) priceFlags.push("Well above category price");
      else if (r.minPrice < median / 3) priceFlags.push("Well below category price");
    }
    return {
      ...r,
      hasImage: r.image != null,
      isLowStock: Boolean(info) && r.available <= info!.threshold,
      descriptionBlank: !r.description?.trim(),
      hasSpecs: Boolean(r.specs && Object.keys(r.specs).length),
      missingWholesale: info?.missingWholesale ?? false,
      staleSince: info?.staleSince ?? null,
      variantsList: info && info.count > 1 ? info.variantsList : [],
      priceFlags,
      quantityEdit: info && mainVariantId ? { variantId: mainVariantId, quantity: info.defaultId ? (info.defaultOnHand ?? 0) : info.firstOnHand, multi: info.count > 1 } : null,
      priceEdit: info && info.count === 1 ? { variantId: info.defaultId ?? info.firstId, retailPrice: info.defaultId ? (info.defaultRetailPrice ?? 0) : info.firstRetailPrice } : null,
    };
  });
  return { rows: enriched, total: Number(count), page, pageSize, pageCount: Math.max(1, Math.ceil(Number(count) / pageSize)) };
}

export async function getProductForEdit(productId: string) {
  const row = await db.query.products.findFirst({
    where: and(eq(products.id, productId), isNull(products.deletedAt)),
    with: {
      images: { orderBy: (i, { asc: a }) => [a(i.sortOrder)] },
      variants: { where: isNull(productVariants.deletedAt), with: { inventory: true }, orderBy: (v, { desc: d, asc: a }) => [d(v.isDefault), a(v.createdAt)] },
      compatibility: true,
    },
  });
  return row ?? null;
}

/* ───────────── Taxonomy: categories, brands, device models ───────────── */

const csv = (s: string | undefined | null) => (s ?? "").split(",").map((x) => x.trim()).filter(Boolean);

export const categorySchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().max(500).optional(),
  keywords: z.string().max(500).optional(),
  parentId: z.string().uuid().nullable().optional(),
  imageUrl: z.string().trim().max(600).optional(),
  skuPrefix: z.string().trim().max(5).optional(),
  /** Default low-stock alert for new variants in this category; null/absent = global default (5). */
  lowStockThreshold: z.number().int().min(0).max(100_000).nullable().optional(),
  sortOrder: z.coerce.number().int().min(0).max(999).default(0),
  isActive: z.boolean().default(true),
});
export async function saveCategory(raw: z.input<typeof categorySchema>, actorId: string | null, id?: string) {
  const v = categorySchema.parse(raw);
  if (v.imageUrl && !/^(https:\/\/|\/)/.test(v.imageUrl)) throw new AppError("Category image must be an https URL or a local path.", "INVALID_IMAGE", 400);
  if (v.skuPrefix && !normalizeSkuPrefix(v.skuPrefix)) throw new AppError("SKU prefix must be 2–5 letters or numbers (e.g. SCR).", "INVALID_SKU_PREFIX", 400);
  if (v.parentId) {
    if (id && v.parentId === id) throw new AppError("A category cannot be its own parent.", "INVALID_PARENT", 400);
    const [parent] = await db.select({ id: categories.id }).from(categories).where(eq(categories.id, v.parentId));
    if (!parent) throw new AppError("Choose a valid parent category.", "INVALID_PARENT", 400);
    if (id) {
      // Prevent cycles: the parent must not be a descendant of this category.
      let cursor: string | null = v.parentId;
      const seen = new Set<string>();
      while (cursor && !seen.has(cursor)) {
        if (cursor === id) throw new AppError("That would make the category a child of itself.", "INVALID_PARENT", 400);
        seen.add(cursor);
        const [row] = await db.select({ parentId: categories.parentId }).from(categories).where(eq(categories.id, cursor));
        cursor = row?.parentId ?? null;
      }
    }
  }
  const values = {
    name: v.name, description: v.description || null, keywords: csv(v.keywords).map((k) => k.toLowerCase()),
    parentId: v.parentId ?? null, imageUrl: v.imageUrl || null, skuPrefix: normalizeSkuPrefix(v.skuPrefix),
    lowStockThreshold: v.lowStockThreshold ?? null,
    sortOrder: v.sortOrder, isActive: v.isActive,
  };
  try {
    if (id) await db.update(categories).set(values).where(eq(categories.id, id));
    else await db.insert(categories).values({ ...values, slug: await uniqueCategorySlug(v.name) });
  } catch (e) { translateUnique(e); }
  await audit({ actorId, action: id ? "category.update" : "category.create", entityType: "category", entityId: id ?? null, metadata: { name: v.name } });
  clearCatalogCache();
}

async function uniqueCategorySlug(name: string): Promise<string> {
  const root = slugify(name) || "category";
  for (let i = 0; i < 50; i++) {
    const candidate = i === 0 ? root : `${root}-${i + 1}`;
    const [hit] = await db.select({ id: categories.id }).from(categories).where(eq(categories.slug, candidate));
    if (!hit) return candidate;
  }
  return `${root}-${Date.now().toString(36)}`;
}

/**
 * Deletes a category. Refuses when products are assigned (unless a
 * replacement category is given to move them to) or when subcategories
 * exist (they must be moved or deleted first). Product records and
 * order history are always preserved.
 */
export async function deleteCategory(categoryId: string, actorId: string | null, reassignToId?: string | null) {
  await db.transaction(async (tx) => {
    const [category] = await tx.select().from(categories).where(eq(categories.id, categoryId));
    if (!category) throw new NotFoundError("Category not found.");
    const [children] = await tx.select({ c: sql<number>`count(*)::int` }).from(categories).where(eq(categories.parentId, categoryId));
    if ((children?.c ?? 0) > 0) {
      throw new AppError(
        `This category has ${children!.c} subcategory(ies). Move or delete them before deleting "${category.name}".`,
        "CATEGORY_HAS_SUBCATEGORIES",
        409,
      );
    }
    const [inUse] = await tx.select({ c: sql<number>`count(*)::int` }).from(products).where(and(eq(products.categoryId, categoryId), isNull(products.deletedAt)));
    if ((inUse?.c ?? 0) > 0) {
      if (!reassignToId || reassignToId === categoryId) {
        throw new AppError(
          `"${category.name}" has ${inUse!.c} product(s). Choose a replacement category to move them to before deleting.`,
          "CATEGORY_IN_USE",
          409,
        );
      }
      const [target] = await tx.select({ id: categories.id }).from(categories).where(eq(categories.id, reassignToId));
      if (!target) throw new AppError("Choose a valid replacement category.", "INVALID_CATEGORY", 400);
      await tx.update(products).set({ categoryId: reassignToId }).where(eq(products.categoryId, categoryId));
    }
    await tx.delete(categories).where(eq(categories.id, categoryId));
    await audit({ actorId, action: "category.delete", entityType: "category", entityId: categoryId, metadata: { name: category.name, movedProducts: inUse?.c ?? 0, reassignToId: reassignToId ?? null } }, tx);
  });
  clearCatalogCache();
}

export const brandSchema = z.object({
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(500).optional(),
  logoUrl: z.string().trim().max(600).optional(),
  categoryIds: z.array(z.string().uuid()).max(200).optional(),
  isActive: z.boolean().default(true),
});
export async function saveBrand(raw: z.input<typeof brandSchema>, actorId: string | null, id?: string): Promise<{ id: string }> {
  const v = brandSchema.parse(raw);
  if (v.logoUrl && !/^(https:\/\/|\/)/.test(v.logoUrl)) throw new AppError("Brand logo must be an https URL or a local path.", "INVALID_IMAGE", 400);
  const values = { name: v.name, description: v.description || null, logoUrl: v.logoUrl || null, isActive: v.isActive };
  let brandId = id;
  try {
    if (id) await db.update(brands).set(values).where(eq(brands.id, id));
    else {
      const [created] = await db.insert(brands).values({ ...values, slug: await uniqueBrandSlug(v.name) }).returning({ id: brands.id });
      brandId = created!.id;
    }
  } catch (e) { translateUnique(e); }
  if (v.categoryIds !== undefined) {
    const unique = [...new Set(v.categoryIds)];
    if (unique.length) {
      const valid = await db.select({ id: categories.id }).from(categories).where(inArray(categories.id, unique));
      if (valid.length !== unique.length) throw new AppError("One or more selected categories do not exist.", "INVALID_CATEGORY", 400);
    }
    await db.transaction(async (tx) => {
      await tx.delete(categoryBrands).where(eq(categoryBrands.brandId, brandId!));
      if (unique.length) await tx.insert(categoryBrands).values(unique.map((categoryId) => ({ categoryId, brandId: brandId! })));
    });
  }
  await audit({ actorId, action: id ? "brand.update" : "brand.create", entityType: "brand", entityId: brandId ?? null, metadata: { name: v.name, categories: v.categoryIds?.length ?? null } });
  clearCatalogCache();
  return { id: brandId! };
}

async function uniqueBrandSlug(name: string): Promise<string> {
  const root = slugify(name) || "brand";
  for (let i = 0; i < 50; i++) {
    const candidate = i === 0 ? root : `${root}-${i + 1}`;
    const [hit] = await db.select({ id: brands.id }).from(brands).where(eq(brands.slug, candidate));
    if (!hit) return candidate;
  }
  return `${root}-${Date.now().toString(36)}`;
}

/**
 * Deletes a brand. Refuses while products use it (unless a replacement
 * brand is given). Historical orders keep their product references.
 */
/**
 * Archives a brand (isActive=false) — brands are never hard-deleted (spec §2
 * archive-not-delete): products keep their brand, historical orders keep their
 * snapshots, and archived brands disappear from dependent filters while
 * remaining visible with includeArchived. Kept async for call-site compatibility;
 * `reassignToId` is accepted but ignored — nothing needs moving on an archive.
 */
export async function deleteBrand(brandId: string, actorId: string | null, _reassignToId?: string | null) {
  const [brand] = await db.select().from(brands).where(eq(brands.id, brandId));
  if (!brand) throw new NotFoundError("Brand not found.");
  if (brand.isActive) {
    await db.update(brands).set({ isActive: false }).where(eq(brands.id, brandId));
    await audit({ actorId, action: "brand.archive", entityType: "brand", entityId: brandId, metadata: { name: brand.name } });
  }
  clearCatalogCache();
}

/* ───────────── Sub-brands (children of a main brand) ─────────────
 * DD/GX-style variants live as configurable records under a main brand —
 * never hardcoded. Names are unique per brand; archive (isActive=false)
 * instead of deleting, so history and filters stay stable.
 */

export const subBrandSchema = z.object({
  brandId: z.string().uuid("Choose a brand"),
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(500).optional(),
  isActive: z.boolean().default(true),
});
export async function saveSubBrand(raw: z.input<typeof subBrandSchema>, actorId: string | null, id?: string): Promise<{ id: string }> {
  const v = subBrandSchema.parse(raw);
  const [brand] = await db.select().from(brands).where(eq(brands.id, v.brandId));
  if (!brand) throw new AppError("Choose a brand.", "INVALID_BRAND", 400);
  const values = {
    brandId: v.brandId, name: v.name, description: v.description || null, isActive: v.isActive,
    // Normalized duplicate key + per-brand slug (unique indexes sub_brands_brand_name_key_uq / _slug_uq).
    nameKey: v.name.normalize("NFC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("en-US"),
    slug: await uniqueSubBrandSlug(v.brandId, v.name),
  };
  let subBrandId = id;
  try {
    if (id) await db.update(subBrands).set({ ...values, slug: values.slug }).where(eq(subBrands.id, id));
    else {
      const [created] = await db.insert(subBrands).values(values).returning({ id: subBrands.id });
      subBrandId = created!.id;
    }
  } catch (e) { translateUnique(e); }
  await audit({ actorId, action: id ? "subBrand.update" : "subBrand.create", entityType: "sub_brand", entityId: subBrandId ?? null, metadata: { name: v.name, brandId: v.brandId, isActive: v.isActive } });
  clearCatalogCache();
  return { id: subBrandId! };
}

async function uniqueSubBrandSlug(brandId: string, name: string): Promise<string> {
  const root = slugify(name) || "sub-brand";
  for (let i = 0; i < 50; i++) {
    const candidate = i === 0 ? root : `${root}-${i + 1}`;
    const [hit] = await db.select({ id: subBrands.id }).from(subBrands).where(and(eq(subBrands.brandId, brandId), eq(subBrands.slug, candidate)));
    if (!hit) return candidate;
  }
  return `${root}-${Date.now().toString(36)}`;
}

/**
 * Deletes a sub-brand. Refuses while products use it — archive it
 * (isActive=false) instead so catalogue history and filters keep working.
 */
export async function deleteSubBrand(subBrandId: string, actorId: string | null) {
  const [subBrand] = await db.select().from(subBrands).where(eq(subBrands.id, subBrandId));
  if (!subBrand) throw new NotFoundError("Sub-brand not found.");
  const [inUse] = await db.select({ c: sql<number>`count(*)::int` }).from(products).where(and(eq(products.subBrandId, subBrandId), isNull(products.deletedAt)));
  if ((inUse?.c ?? 0) > 0) {
    throw new AppError(`"${subBrand.name}" is used by ${inUse!.c} product(s). Archive it instead of deleting.`, "SUBBRAND_IN_USE", 409);
  }
  await db.delete(subBrands).where(eq(subBrands.id, subBrandId));
  await audit({ actorId, action: "subBrand.delete", entityType: "sub_brand", entityId: subBrandId, metadata: { name: subBrand.name, brandId: subBrand.brandId } });
  clearCatalogCache();
}

export async function listSubBrands(filter?: { brandId?: string; q?: string; includeArchived?: boolean }) {
  const conditions = [
    filter?.brandId ? eq(subBrands.brandId, filter.brandId) : undefined,
    filter?.q ? ilike(subBrands.name, `%${escapeLike(filter.q)}%`) : undefined,
    filter?.includeArchived ? undefined : eq(subBrands.isActive, true),
  ];
  const rows = await db
    .select({ id: subBrands.id, brandId: subBrands.brandId, brand: brands.name, name: subBrands.name, description: subBrands.description, isActive: subBrands.isActive })
    .from(subBrands)
    .innerJoin(brands, eq(brands.id, subBrands.brandId))
    .where(and(...conditions))
    .orderBy(asc(brands.name), asc(subBrands.name));
  const counts = await db.select({ subBrandId: products.subBrandId, c: sql<number>`count(*)::int` }).from(products).where(and(isNull(products.deletedAt), sql`${products.subBrandId} is not null`)).groupBy(products.subBrandId);
  const countBy = new Map(counts.map((r) => [r.subBrandId, r.c]));
  return rows.map((r) => ({ ...r, productCount: countBy.get(r.id) ?? 0 }));
}

/** Sub-brands valid for a brand — the dependent Category→Brand→Sub-brand step. */
export async function listSubBrandsForBrand(brandId: string | null | undefined, opts?: { includeArchived?: boolean }) {
  if (!brandId) return { subBrands: [] as Array<{ id: string; name: string; isActive: boolean }>, restricted: false as const };
  const rows = await db
    .select({ id: subBrands.id, name: subBrands.name, isActive: subBrands.isActive })
    .from(subBrands)
    .where(and(eq(subBrands.brandId, brandId), opts?.includeArchived ? undefined : eq(subBrands.isActive, true)))
    .orderBy(asc(subBrands.name));
  return { subBrands: rows, restricted: true as const };
}

export const deviceSchema = z.object({ brandId: z.string().uuid("Choose a brand"), name: z.string().trim().min(2).max(80), modelNumbers: z.string().max(300).optional(), aliases: z.string().max(300).optional(), isActive: z.boolean().default(true) });
export async function saveDevice(raw: z.input<typeof deviceSchema>, actorId: string | null, id?: string) {
  const v = deviceSchema.parse(raw);
  const [brand] = await db.select().from(brands).where(eq(brands.id, v.brandId));
  if (!brand) throw new AppError("Choose a brand.", "INVALID", 400);
  const values = { brandId: v.brandId, name: v.name, modelNumbers: csv(v.modelNumbers).map((m) => m.toUpperCase()), aliases: csv(v.aliases), isActive: v.isActive };
  try {
    if (id) await db.update(deviceModels).set(values).where(eq(deviceModels.id, id));
    else await db.insert(deviceModels).values({ ...values, slug: slugify(`${brand.name} ${v.name}`) });
  } catch (e) { translateUnique(e); }
  await audit({ actorId, action: id ? "device.update" : "device.create", entityType: "device_model", entityId: id ?? null, metadata: { name: v.name } });
  clearCatalogCache();
}

export async function listTaxonomy() {
  const [cats, brs, subs, devs, groups, links, productCounts, childCounts, subBrandCounts] = await Promise.all([
    db.select().from(categories).orderBy(asc(categories.sortOrder), asc(categories.name)),
    db.select().from(brands).orderBy(asc(brands.name)),
    db.select({ id: subBrands.id, brandId: subBrands.brandId, brand: brands.name, name: subBrands.name, description: subBrands.description, isActive: subBrands.isActive }).from(subBrands).innerJoin(brands, eq(brands.id, subBrands.brandId)).orderBy(asc(brands.name), asc(subBrands.name)),
    db.select({ id: deviceModels.id, name: deviceModels.name, brandId: deviceModels.brandId, brand: brands.name, modelNumbers: deviceModels.modelNumbers, aliases: deviceModels.aliases, isActive: deviceModels.isActive }).from(deviceModels).innerJoin(brands, eq(brands.id, deviceModels.brandId)).orderBy(asc(brands.name), asc(deviceModels.name)),
    db.select().from(customerGroups).orderBy(asc(customerGroups.name)),
    db.select().from(categoryBrands),
    db.select({ categoryId: products.categoryId, c: sql<number>`count(*)::int` }).from(products).where(isNull(products.deletedAt)).groupBy(products.categoryId),
    db.select({ parentId: categories.parentId, c: sql<number>`count(*)::int` }).from(categories).where(sql`${categories.parentId} is not null`).groupBy(categories.parentId),
    db.select({ subBrandId: products.subBrandId, c: sql<number>`count(*)::int` }).from(products).where(and(isNull(products.deletedAt), sql`${products.subBrandId} is not null`)).groupBy(products.subBrandId),
  ]);
  const brandIdsByCategory = new Map<string, string[]>();
  const categoryIdsByBrand = new Map<string, string[]>();
  for (const l of links) {
    brandIdsByCategory.set(l.categoryId, [...(brandIdsByCategory.get(l.categoryId) ?? []), l.brandId]);
    categoryIdsByBrand.set(l.brandId, [...(categoryIdsByBrand.get(l.brandId) ?? []), l.categoryId]);
  }
  const productCountByCategory = new Map(productCounts.map((r) => [r.categoryId, r.c]));
  const childCountByParent = new Map(childCounts.map((r) => [r.parentId!, r.c]));
  return {
    categories: cats.map((c) => ({ ...c, brandIds: brandIdsByCategory.get(c.id) ?? [], productCount: productCountByCategory.get(c.id) ?? 0, childCount: childCountByParent.get(c.id) ?? 0 })),
    brands: brs.map((b) => ({ ...b, categoryIds: categoryIdsByBrand.get(b.id) ?? [] })),
    subBrands: subs.map((sb) => ({ ...sb, productCount: subBrandCounts.find((r) => r.subBrandId === sb.id)?.c ?? 0 })),
    devices: devs,
    groups,
    categoryBrands: links,
  };
}

/**
 * Brands valid for a category: the assigned brands when the category has
 * assignments, otherwise every active brand (backwards compatible).
 */
export async function listBrandsForCategory(categoryId: string) {
  const assigned = await db
    .select({ id: brands.id, name: brands.name, slug: brands.slug, isActive: brands.isActive })
    .from(categoryBrands)
    .innerJoin(brands, eq(brands.id, categoryBrands.brandId))
    .where(eq(categoryBrands.categoryId, categoryId))
    .orderBy(asc(brands.name));
  if (assigned.length > 0) return { brands: assigned, restricted: true as const };
  const all = await db.select({ id: brands.id, name: brands.name, slug: brands.slug, isActive: brands.isActive }).from(brands).where(eq(brands.isActive, true)).orderBy(asc(brands.name));
  return { brands: all, restricted: false as const };
}

/* ───────────────────────────── Coupons ───────────────────────────── */

export const couponSchema = z
  .object({
    code: z.string().trim().toUpperCase().min(3).max(30).regex(/^[A-Z0-9_-]+$/, "Use letters, numbers, dashes or underscores"),
    description: z.string().trim().max(200).optional(),
    type: z.enum(["PERCENT", "FIXED", "FREE_SHIPPING"]),
    value: z.number().int().min(0).max(2_000_000_000).default(0),
    minSubtotal: z.number().int().min(0).default(0),
    maxDiscount: z.number().int().positive().nullable().optional(),
    usageLimit: z.number().int().positive().nullable().optional(),
    perCustomerLimit: z.number().int().positive().nullable().optional(),
    startsAt: z.date().nullable().optional(),
    endsAt: z.date().nullable().optional(),
    appliesToWholesale: z.boolean().default(false),
    isActive: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    if (v.type === "PERCENT" && (v.value < 1 || v.value > 100)) ctx.addIssue({ code: "custom", message: "Percentage must be between 1 and 100", path: ["value"] });
    if (v.type === "FIXED" && v.value < 1) ctx.addIssue({ code: "custom", message: "Enter the discount amount", path: ["value"] });
    if (v.startsAt && v.endsAt && v.endsAt <= v.startsAt) ctx.addIssue({ code: "custom", message: "End date must be after the start date", path: ["endsAt"] });
  });
export async function saveCoupon(raw: z.input<typeof couponSchema>, actorId: string | null, id?: string) {
  const v = couponSchema.parse(raw);
  const values = { ...v, description: v.description || null, maxDiscount: v.maxDiscount ?? null, usageLimit: v.usageLimit ?? null, perCustomerLimit: v.perCustomerLimit ?? null, startsAt: v.startsAt ?? null, endsAt: v.endsAt ?? null };
  try {
    if (id) await db.update(coupons).set(values).where(eq(coupons.id, id));
    else await db.insert(coupons).values(values);
  } catch (e) { translateUnique(e); }
  await audit({ actorId, action: id ? "coupon.update" : "coupon.create", entityType: "coupon", entityId: id ?? null, metadata: { code: v.code } });
}
export const listCoupons = () => db.select().from(coupons).orderBy(desc(coupons.createdAt));

/* ───────────────────────────── Shipping ───────────────────────────── */

const countryCodeSchema = z.string().trim().regex(/^(?:[A-Za-z]{2}|\*)$/, "Use a two-letter ISO country code or *").transform((v) => v.toUpperCase());
export const zoneSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    countries: z.array(countryCodeSchema).min(1, "Select at least one country").default(["NG"]),
    states: z.array(z.string().trim().min(1).max(120)).min(1, "Select at least one state or region"),
    isActive: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    // Nigerian state names are strict; international regions are free-form because formats differ.
    if (v.countries.length === 1 && v.countries[0] === "NG") {
      const invalid = v.states.find((s) => s !== "*" && !(NIGERIAN_STATES as readonly string[]).includes(s));
      if (invalid) ctx.addIssue({ code: "custom", path: ["states"], message: `Unknown Nigerian state: ${invalid}` });
    }
  });
export async function saveZone(raw: z.input<typeof zoneSchema>, actorId: string | null, id?: string) {
  const v = zoneSchema.parse(raw);
  try {
    if (id) await db.update(shippingZones).set(v).where(eq(shippingZones.id, id));
    else await db.insert(shippingZones).values(v);
  } catch (e) { translateUnique(e); }
  await audit({ actorId, action: id ? "shipping_zone.update" : "shipping_zone.create", entityType: "shipping_zone", entityId: id ?? null, metadata: { name: v.name, countries: v.countries } });
}
export const methodSchema = z
  .object({
    zoneId: z.string().uuid(),
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().max(200).optional(),
    baseFee: z.number().int().min(0).max(100_000_000),
    perItemFee: z.number().int().min(0).max(10_000_000).default(0),
    freeAbove: z.number().int().positive().nullable().optional(),
    etaMinDays: z.number().int().min(0).max(60),
    etaMaxDays: z.number().int().min(0).max(90),
    fulfilmentType: z.enum(["HOME_DELIVERY", "PICKUP", "BRANCH_DISPATCH"]).default("HOME_DELIVERY"),
    branchId: z.string().uuid().nullable().optional(),
    pickupInstructions: z.string().trim().max(500).optional(),
    minSubtotal: z.number().int().min(0).nullable().optional(),
    maxSubtotal: z.number().int().min(0).nullable().optional(),
    isActive: z.boolean().default(true),
  })
  .refine((v) => v.etaMaxDays >= v.etaMinDays, { message: "Maximum days must not be less than minimum days", path: ["etaMaxDays"] })
  .refine((v) => v.minSubtotal == null || v.maxSubtotal == null || v.maxSubtotal >= v.minSubtotal, { message: "Maximum subtotal must not be below the minimum", path: ["maxSubtotal"] });
export async function saveMethod(raw: z.input<typeof methodSchema>, actorId: string | null, id?: string) {
  const v = methodSchema.parse(raw);
  const values = { ...v, description: v.description || null, freeAbove: v.freeAbove ?? null, branchId: v.branchId || null, pickupInstructions: v.pickupInstructions || null, minSubtotal: v.minSubtotal ?? null, maxSubtotal: v.maxSubtotal ?? null };
  if (id) await db.update(shippingMethods).set(values).where(eq(shippingMethods.id, id));
  else await db.insert(shippingMethods).values(values);
  await audit({ actorId, action: id ? "shipping_method.update" : "shipping_method.create", entityType: "shipping_method", entityId: id ?? null, metadata: { name: v.name, baseFee: v.baseFee } });
}
export async function listShipping() {
  return db.query.shippingZones.findMany({ with: { methods: { orderBy: (m, { asc: a }) => [a(m.baseFee)] } }, orderBy: (z2, { asc: a }) => [a(z2.createdAt)] });
}

/* ─────────────────────── Wholesale price rules ─────────────────────── */

export const ruleSchema = z
  .object({ name: z.string().trim().min(2).max(100), productId: z.string().uuid().nullable().optional(), categoryId: z.string().uuid().nullable().optional(), groupId: z.string().uuid().nullable().optional(), minQuantity: z.number().int().min(1).max(100_000), priceType: z.enum(["FIXED", "PERCENT_OFF"]), value: z.number().int().positive(), isActive: z.boolean().default(true) })
  .superRefine((v, ctx) => {
    if (v.priceType === "PERCENT_OFF" && v.value > 90) ctx.addIssue({ code: "custom", message: "Percentage off must be 90 or less", path: ["value"] });
    if (v.priceType === "FIXED" && !v.productId) ctx.addIssue({ code: "custom", message: "A fixed unit price needs a specific product", path: ["productId"] });
  });
export async function saveRule(raw: z.input<typeof ruleSchema>, actorId: string | null, id?: string) {
  const v = ruleSchema.parse(raw);
  const values = { ...v, productId: v.productId ?? null, categoryId: v.categoryId ?? null, groupId: v.groupId ?? null };
  if (id) await db.update(wholesalePriceRules).set(values).where(eq(wholesalePriceRules.id, id));
  else await db.insert(wholesalePriceRules).values(values);
  await audit({ actorId, action: id ? "price_rule.update" : "price_rule.create", entityType: "wholesale_price_rule", entityId: id ?? null, metadata: { name: v.name } });
  clearCatalogCache();
}
export async function deleteRule(id: string, actorId: string | null) {
  await db.delete(wholesalePriceRules).where(eq(wholesalePriceRules.id, id));
  await audit({ actorId, action: "price_rule.delete", entityType: "wholesale_price_rule", entityId: id });
  clearCatalogCache();
}
export async function listRules() {
  return db
    .select({ rule: wholesalePriceRules, product: products.name, category: categories.name, group: customerGroups.name })
    .from(wholesalePriceRules)
    .leftJoin(products, eq(products.id, wholesalePriceRules.productId))
    .leftJoin(categories, eq(categories.id, wholesalePriceRules.categoryId))
    .leftJoin(customerGroups, eq(customerGroups.id, wholesalePriceRules.groupId))
    .orderBy(desc(wholesalePriceRules.createdAt));
}
export async function saveGroup(name: string, description: string | null, actorId: string | null) {
  const n = z.string().trim().min(2).max(60).parse(name);
  try { await db.insert(customerGroups).values({ name: n, description }); } catch (e) { translateUnique(e); }
  await audit({ actorId, action: "customer_group.create", entityType: "customer_group", metadata: { name: n } });
}

/* ───────────────────────── Knowledge base ───────────────────────── */

export const knowledgeSchema = z.object({ title: z.string().trim().min(3).max(160), type: z.enum(["FAQ", "POLICY", "BUSINESS", "WHOLESALE"]), content: z.string().trim().min(10, "Add the content").max(20_000), isPublished: z.boolean().default(true), sortOrder: z.coerce.number().int().min(0).max(999).default(0) });
export async function saveKnowledge(raw: z.input<typeof knowledgeSchema>, actorId: string | null, id?: string) {
  const v = knowledgeSchema.parse(raw);
  if (id) await db.update(knowledgeDocuments).set({ ...v, updatedBy: actorId }).where(eq(knowledgeDocuments.id, id));
  else {
    let slug = `${v.type === "FAQ" ? "faq-" : ""}${slugify(v.title)}`.slice(0, 80);
    const [hit] = await db.select({ id: knowledgeDocuments.id }).from(knowledgeDocuments).where(eq(knowledgeDocuments.slug, slug));
    if (hit) slug = `${slug}-${Date.now().toString(36)}`;
    await db.insert(knowledgeDocuments).values({ ...v, slug, updatedBy: actorId });
  }
  await audit({ actorId, action: id ? "knowledge.update" : "knowledge.create", entityType: "knowledge_document", entityId: id ?? null, metadata: { title: v.title } });
}
/** Core policy pages (about, shipping, returns…) are linked from the site, so they can be unpublished but not deleted. */
export const PROTECTED_KNOWLEDGE = ["about", "shipping", "returns", "warranty", "privacy", "terms", "wholesale-policy"];
export async function deleteKnowledge(id: string, actorId: string | null) {
  const [doc] = await db.select().from(knowledgeDocuments).where(eq(knowledgeDocuments.id, id));
  if (!doc) return;
  if (PROTECTED_KNOWLEDGE.includes(doc.slug)) throw new AppError("This page is linked from the website and cannot be deleted. Edit or unpublish it instead.", "PROTECTED", 400);
  await db.delete(knowledgeDocuments).where(eq(knowledgeDocuments.id, id));
  await audit({ actorId, action: "knowledge.delete", entityType: "knowledge_document", entityId: id, metadata: { title: doc.title } });
}
export const listKnowledgeAdmin = () => db.select().from(knowledgeDocuments).orderBy(asc(knowledgeDocuments.type), asc(knowledgeDocuments.sortOrder), asc(knowledgeDocuments.title));
