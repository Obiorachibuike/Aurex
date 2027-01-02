import { and, asc, desc, eq, ilike, inArray, isNull, max } from "drizzle-orm";
import { db, type DbOrTx } from "@/db";
import { slugify } from "@/lib/utils";
import { brands, catalogueImageReviews, categories, inventory, productImages, productVariants, products } from "@/db/schema";
import { readPicks, readProgress, readSourcePhoto, renderPhoto, type ProgressRow } from "@/lib/catalogue-image/research";
import { formatTitle, parseSpecLine } from "@/lib/catalogue-image/spec-line";
import { cloudinaryConfigured, sniffImageType, uploadProductImage } from "@/lib/cloudinary";
import { AppError } from "@/lib/errors";
import { audit } from "./audit";
import { normalizeProductName, reserveProductName } from "./product-name";
import { seedOpeningMovementTx } from "./inventory-ledger";

export const REVIEW_VIEWS = ["confirmed", "unconfirmed", "no_photo", "approved", "rejected", "failed", "existing"] as const;
export type ReviewView = (typeof REVIEW_VIEWS)[number];

type Decision = typeof catalogueImageReviews.$inferSelect;
export type ReviewItem = Pick<ProgressRow, "reference" | "sku" | "name" | "sourceUrl" | "notes" | "title" | "specs"> & {
  view: ReviewView;
  imageUrl: string | null;
  hasSource: boolean;
  staffNote: string | null;
  product: { id: string; name: string; images: number } | null;
  /** True once the approved image is on the product. */
  onProduct: boolean;
  /** Staff-matched product override, when set (see matchCatalogueImageToProduct). */
  matchedProductId: string | null;
  /** True when the effective product comes from a manual match rather than the SKU. */
  manuallyMatched: boolean;
  /** True when the effective product was found by unique name + category (no SKU/manual match). */
  nameMatched: boolean;
  /** Category named by the catalogue row (e.g. "Power Flex Cables"). */
  category: string;
  /** Category the resolved shop product actually sits in — shown so staff can verify the fetch before approving. */
  productCategoryName: string | null;
  /** Name as written on the catalogue row, before any staff edit. */
  catalogueName: string;
  /** True when staff renamed the item to match the shop product's name. */
  nameEdited: boolean;
  /** "Did you mean…?" name-similarity suggestions, only when no product resolved yet. */
  suggestions: { id: string; name: string; skus: string[]; categoryName: string | null; imageCount: number }[];
};

/**
 * Scores candidate products against an unmatched catalogue item by
 * token overlap between the item's name/title and each product name
 * (plus a substring bonus and a same-category nudge). Pure and
 * exported for tests; the caller decides the candidate pool.
 */
export function scoreCatalogueSuggestions(
  pool: { id: string; name: string; categoryId: string }[],
  wantedName: string,
  wantedTitle: string,
  wantedCategoryId: string | null,
): { id: string; name: string; categoryId: string; score: number }[] {
  const tokenize = (s: string) => [...new Set(normalizeProductName(s).split(/[^a-z0-9]+/).filter((t) => t.length >= 3))];
  const wanted = new Set([...tokenize(wantedName), ...tokenize(wantedTitle)]);
  if (!wanted.size) return [];
  const wantedNorm = normalizeProductName(wantedName);
  return pool
    .map((p) => {
      const shared = tokenize(p.name).filter((t) => wanted.has(t)).length;
      const pNorm = normalizeProductName(p.name);
      const bonus = wantedNorm && (pNorm.includes(wantedNorm) || wantedNorm.includes(pNorm)) ? 2 : 0;
      return { id: p.id, name: p.name, categoryId: p.categoryId, score: shared + bonus + (wantedCategoryId && p.categoryId === wantedCategoryId ? 0.5 : 0), shared, bonus };
    })
    .filter((s) => s.shared >= 2 || s.bonus > 0)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))
    .slice(0, 3)
    .map(({ id, name, categoryId, score }) => ({ id, name, categoryId, score }));
}

const PAGE_SIZE = 24;
const bundledUrl = (row: ProgressRow) => (row.generation === "generated" ? row.outputFile : null);

/** A decision about the bundled image stops counting when that image is later replaced by a different one. */
const isCurrent = (row: ProgressRow, d: Decision) => Boolean(d.imageUrl) || d.fingerprint === row.fingerprint;

function viewOf(row: ProgressRow, d: Decision | undefined): ReviewView {
  if (row.generation === "existing") return "existing";
  if (d && isCurrent(row, d)) {
    if (d.status === "APPROVED") return "approved";
    if (d.status === "REJECTED") return "rejected";
    if (d.imageUrl) return "unconfirmed";
  }
  if (row.generation === "generated") return row.verification === "verified" ? "confirmed" : "unconfirmed";
  return row.generation === "failed" ? "failed" : "no_photo";
}

export async function listCatalogueImages(opts: { view: ReviewView; q?: string; page?: number; category?: string }) {
  const allRows = readProgress();
  // Category choices for the filter dropdown (counts across the whole
  // queue, unaffected by the active filter so the list stays stable).
  const categoryCounts = new Map<string, number>();
  for (const r of allRows) {
    if (!r.category.trim()) continue;
    categoryCounts.set(r.category, (categoryCounts.get(r.category) ?? 0) + 1);
  }
  const categoryOptions = [...categoryCounts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const wantedCategory = opts.category ? normalizeProductName(opts.category) : "";
  const rows = wantedCategory ? allRows.filter((r) => normalizeProductName(r.category) === wantedCategory) : allRows;
  const decisions = new Map((await db.select().from(catalogueImageReviews)).map((d) => [d.sku, d]));
  const counts = Object.fromEntries(REVIEW_VIEWS.map((v) => [v, 0])) as Record<ReviewView, number>;
  const q = opts.q?.trim().toLowerCase();
  const matching: ProgressRow[] = [];
  for (const row of rows) {
    const view = viewOf(row, decisions.get(row.sku));
    counts[view]++;
    const effectiveName = decisions.get(row.sku)?.nameOverride || row.name;
    if (view === opts.view && (!q || `${effectiveName} ${row.sku} ${row.title}`.toLowerCase().includes(q))) matching.push(row);
  }
  const pageCount = Math.max(1, Math.ceil(matching.length / PAGE_SIZE));
  const page = Math.min(Math.max(1, Math.trunc(opts.page || 1)), pageCount);
  const shown = matching.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const owners = await productsBySku(shown.map((r) => r.sku));
  const matchedIds = [...new Set(shown.map((r) => decisions.get(r.sku)?.matchedProductId).filter((id): id is string => Boolean(id)))];
  const matchedOwners = matchedIds.length
    ? await db.select({ id: products.id, name: products.name, categoryId: products.categoryId }).from(products).where(and(inArray(products.id, matchedIds), isNull(products.deletedAt)))
    : [];
  const matchedById = new Map(matchedOwners.map((p) => [p.id, p]));
  const allCats = shown.length ? await db.select({ id: categories.id, name: categories.name, slug: categories.slug }).from(categories) : [];
  const catNameById = new Map(allCats.map((c) => [c.id, c.name]));
  // Fallback for items with no manual/SKU owner: a unique product with
  // the same normalised name in the catalogue row's category already
  // exists in the shop (name + category check).
  const unresolved = shown.filter((r) => {
    const d = decisions.get(r.sku);
    return !(d?.matchedProductId && matchedById.has(d.matchedProductId)) && !owners.has(r.sku);
  });
  const nameMatchedById = new Map<string, { id: string; name: string; categoryId: string }>();
  let suggestionPool: { id: string; name: string; categoryId: string }[] = [];
  if (unresolved.length) {
    const cats = allCats;
    const catIdByHint = new Map<string, string>();
    for (const c of cats) {
      const byName = normalizeProductName(c.name);
      for (const key of [byName, c.slug, byName.replace(/\s+/g, "-")]) {
        if (!catIdByHint.has(key)) catIdByHint.set(key, c.id);
      }
    }
    const neededCatIds = [...new Set(unresolved.map((r) => catIdByHint.get(normalizeProductName(r.category))).filter((id): id is string => Boolean(id)))];
    const pool = await db
      .select({ id: products.id, name: products.name, categoryId: products.categoryId })
      .from(products)
      .where(and(neededCatIds.length ? inArray(products.categoryId, neededCatIds) : undefined, isNull(products.deletedAt)))
      .limit(5000);
    suggestionPool = pool;
    if (neededCatIds.length) {
      const groups = new Map<string, { id: string; name: string; categoryId: string }[]>();
      for (const p of pool) {
        const key = `${p.categoryId}|${normalizeProductName(p.name)}`;
        const arr = groups.get(key) ?? [];
        arr.push(p);
        groups.set(key, arr);
      }
      for (const r of unresolved) {
        const catId = catIdByHint.get(normalizeProductName(r.category));
        if (!catId) continue;
        const hits = groups.get(`${catId}|${normalizeProductName(decisions.get(r.sku)?.nameOverride || r.name)}`) ?? [];
        if (hits.length === 1) nameMatchedById.set(r.sku, hits[0]!);
      }
    }
  }
  // "Did you mean…?" suggestions for items still unresolved after the
  // exact name+category check: token-overlap scoring over the pool
  // (hinted categories when known, else the whole catalogue).
  const suggestionsBySku = new Map<string, { id: string; name: string; categoryId: string; score: number }[]>();
  if (unresolved.length && suggestionPool.length) {
    const hint = new Map<string, string>();
    for (const c of allCats) {
      const byName = normalizeProductName(c.name);
      for (const key of [byName, c.slug, byName.replace(/\s+/g, "-")]) if (!hint.has(key)) hint.set(key, c.id);
    }
    for (const r of unresolved) {
      const scored = scoreCatalogueSuggestions(
        suggestionPool,
        decisions.get(r.sku)?.nameOverride || r.name,
        r.title ?? "",
        hint.get(normalizeProductName(r.category)) ?? null,
      );
      if (scored.length) suggestionsBySku.set(r.sku, scored);
    }
  }
  const suggestionIds = [...new Set([...suggestionsBySku.values()].flat().map((s) => s.id))];
  const suggestionSkus = suggestionIds.length
    ? await db.select({ productId: productVariants.productId, sku: productVariants.sku }).from(productVariants).where(and(inArray(productVariants.productId, suggestionIds), isNull(productVariants.deletedAt)))
    : [];
  const skusByProduct = new Map<string, string[]>();
  for (const v of suggestionSkus) skusByProduct.set(v.productId, [...(skusByProduct.get(v.productId) ?? []), v.sku]);
  const ownerIds = [...new Set([...owners.values(), ...matchedOwners, ...nameMatchedById.values(), ...suggestionIds.map((id) => ({ id }))].map((p) => p.id))];
  const images = ownerIds.length ? await db.select({ productId: productImages.productId, url: productImages.url }).from(productImages).where(inArray(productImages.productId, ownerIds)) : [];
  const items = shown.map((row): ReviewItem => {
    const d = decisions.get(row.sku);
    const skuOwner = owners.get(row.sku);
    const matched = d?.matchedProductId ? matchedById.get(d.matchedProductId) ?? null : null;
    const nameOwner = nameMatchedById.get(row.sku) ?? null;
    const owner = matched ?? skuOwner ?? nameOwner;
    const own = images.filter((i) => i.productId === owner?.id);
    const imageUrl = d?.imageUrl ?? (row.generation === "existing" ? row.outputFile : bundledUrl(row));
    const effectiveName = d?.nameOverride || row.name;
    return {
      reference: row.reference, sku: row.sku, name: effectiveName, sourceUrl: row.sourceUrl, notes: row.notes,
      catalogueName: row.name, nameEdited: Boolean(d?.nameOverride),
      title: d?.title ?? (row.title || effectiveName), specs: d?.specs ?? row.specs, category: row.category,
      view: opts.view, imageUrl, hasSource: Boolean(row.sourceFile), staffNote: d?.note ?? null,
      product: owner ? { id: owner.id, name: owner.name, images: own.length } : null,
      onProduct: own.some((i) => i.url === imageUrl),
      matchedProductId: d?.matchedProductId ?? null,
      manuallyMatched: Boolean(matched && matched.id !== skuOwner?.id),
      nameMatched: Boolean(!matched && !skuOwner && nameOwner),
      productCategoryName: owner ? catNameById.get(owner.categoryId) ?? null : null,
      suggestions: (suggestionsBySku.get(row.sku) ?? []).map((s) => ({
        id: s.id,
        name: s.name,
        skus: skusByProduct.get(s.id) ?? [],
        categoryName: catNameById.get(s.categoryId) ?? null,
        imageCount: images.filter((i) => i.productId === s.id).length,
      })),
    };
  });
  return { items, counts, total: rows.length, page, pageCount, categories: categoryOptions };
}

async function productsBySku(skus: string[]) {
  if (!skus.length) return new Map<string, { id: string; name: string; categoryId: string }>();
  const found = await db.select({ sku: productVariants.sku, id: products.id, name: products.name, categoryId: products.categoryId }).from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(and(inArray(productVariants.sku, skus), isNull(productVariants.deletedAt)));
  return new Map(found.map((p) => [p.sku, { id: p.id, name: p.name, categoryId: p.categoryId }]));
}

type CatalogueOwner = { id: string; name: string };
type CatalogueOwnerSource = "manual" | "sku" | "name-category" | null;

/**
 * Fallback owner check by name + category: the product in the shop whose
 * normalised name equals the catalogue row's name, in the category the
 * row names. Only a unique match counts — duplicates stay unresolved
 * ("Not in the shop yet") for staff to match by hand.
 */
async function ownerByNameAndCategory(executor: DbOrTx, name: string, categoryHint: string): Promise<CatalogueOwner | null> {
  if (!name.trim() || !categoryHint.trim()) return null;
  const wantedCategory = normalizeProductName(categoryHint);
  const cats = await executor.select({ id: categories.id, name: categories.name, slug: categories.slug }).from(categories);
  const category = cats.find(
    (c) => normalizeProductName(c.name) === wantedCategory || c.slug === wantedCategory || c.slug === wantedCategory.replace(/\s+/g, "-"),
  );
  if (!category) return null;
  const wantedName = normalizeProductName(name);
  const pool = await executor
    .select({ id: products.id, name: products.name })
    .from(products)
    .where(and(eq(products.categoryId, category.id), isNull(products.deletedAt)));
  const hits = pool.filter((p) => normalizeProductName(p.name) === wantedName);
  return hits.length === 1 ? hits[0]! : null;
}

/** Effective product for a review item: manual match, then SKU variant, then unique name + category. */
async function resolveCatalogueOwner(
  executor: DbOrTx,
  input: { sku: string; name: string; category: string; matchedProductId: string | null },
): Promise<{ owner: CatalogueOwner | null; source: CatalogueOwnerSource }> {
  if (input.matchedProductId) {
    const [matched] = await executor
      .select({ id: products.id, name: products.name })
      .from(products)
      .where(and(eq(products.id, input.matchedProductId), isNull(products.deletedAt)))
      .limit(1);
    if (matched) return { owner: matched, source: "manual" };
  }
  const [skuOwner] = await executor
    .select({ id: products.id, name: products.name })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(and(eq(productVariants.sku, input.sku), isNull(productVariants.deletedAt)))
    .limit(1);
  if (skuOwner) return { owner: skuOwner, source: "sku" };
  const byName = await ownerByNameAndCategory(executor, input.name, input.category);
  return { owner: byName, source: byName ? "name-category" : null };
}

function reviewable(sku: string): ProgressRow {
  const row = readProgress().find((r) => r.sku === sku);
  if (!row) throw new AppError(`${sku} is not in the image list.`, "CATALOGUE_SKU_UNKNOWN", 404);
  if (row.generation === "existing") throw new AppError("This product already had images. Change them on the product page.", "CATALOGUE_IMAGE_EXISTING", 409);
  return row;
}

/**
 * Records the decision. Approving adds the image after any the product already has;
 * rejecting takes back only the image this workflow added.
 */
export async function decideCatalogueImage(sku: string, status: "APPROVED" | "REJECTED", actorId: string, note?: string | null): Promise<{ onProduct: boolean }> {
  const row = reviewable(sku);
  return db.transaction(async (tx) => {
    await tx.insert(catalogueImageReviews).values({ sku }).onConflictDoNothing();
    const [d] = await tx.select().from(catalogueImageReviews).where(eq(catalogueImageReviews.sku, sku)).for("update");
    const url = d!.imageUrl ?? bundledUrl(row);
    if (status === "APPROVED" && !url) throw new AppError(`There is no image to approve for ${sku} yet.`, "CATALOGUE_IMAGE_MISSING", 409);
    // Effective product: manual match, else SKU owner, else unique name + category.
    const { owner, source: ownerSource } = await resolveCatalogueOwner(tx, { sku, name: d!.nameOverride || row.name, category: row.category, matchedProductId: d!.matchedProductId });

    let publishedUrl = d!.publishedUrl;
    if (owner && publishedUrl && (status === "REJECTED" || publishedUrl !== url)) {
      await tx.delete(productImages).where(and(eq(productImages.productId, owner.id), eq(productImages.url, publishedUrl)));
      publishedUrl = null;
    }
    if (owner && status === "APPROVED") {
      const present = await tx.select({ id: productImages.id }).from(productImages).where(and(eq(productImages.productId, owner.id), eq(productImages.url, url!))).limit(1);
      if (!present.length) {
        const [last] = await tx.select({ at: max(productImages.sortOrder) }).from(productImages).where(eq(productImages.productId, owner.id));
        await tx.insert(productImages).values({ productId: owner.id, url: url!, alt: owner.name, publicId: d!.imageUrl ? d!.publicId : null, sortOrder: (last?.at ?? -1) + 1 });
      }
      publishedUrl = url;
    }
    await tx.update(catalogueImageReviews).set({ status, publishedUrl, fingerprint: row.fingerprint, note: note ?? d!.note, reviewedBy: actorId, reviewedAt: new Date() }).where(eq(catalogueImageReviews.id, d!.id));
    await audit({ actorId, action: `catalogue_image.${status === "APPROVED" ? "approve" : "reject"}`, entityType: "product_image", entityId: owner?.id ?? null, metadata: { sku, url, matchedProductId: d!.matchedProductId, ownerSource }, reason: note ?? null }, tx);
    return { onProduct: status === "APPROVED" && Boolean(owner) };
  });
}

/**
 * Makes a new version from a new photo, or from the saved one with corrected text.
 * It waits for approval; an image already on the product stays until then.
 */
export async function regenerateCatalogueImage(input: { sku: string; title: string; specs: string; lightPart: boolean; photo: File | null; actorId: string }) {
  const row = reviewable(input.sku);
  let photo: Buffer | null;
  let regions = "";
  if (input.photo) {
    if (input.photo.size > 5 * 1024 * 1024) throw new AppError("Photos must be 5 MB or smaller.", "FILE_TOO_LARGE", 400);
    photo = Buffer.from(await input.photo.arrayBuffer());
    if (!sniffImageType(photo)) throw new AppError("Use a JPEG, PNG or WebP photo.", "INVALID_FILE", 400);
  } else {
    photo = readSourcePhoto(row.sourceFile);
    if (!photo) throw new AppError("Choose a photo of this part first.", "UPLOAD_FILE_MISSING", 400);
    regions = readPicks().find((p) => p.sku === input.sku)?.regions ?? "";
  }
  if (!cloudinaryConfigured()) throw new AppError("New versions need image uploads. Add the Cloudinary keys to this server first.", "UPLOADS_NOT_CONFIGURED", 503);
  const image = await renderPhoto(photo, { title: input.title, specs: input.specs, regions: input.lightPart ? `${regions};light` : regions });
  const stored = await uploadProductImage(new File([new Uint8Array(image)], "catalogue.webp", { type: "image/webp" }), "aurex/catalogue");
  const next = { status: "PENDING" as const, imageUrl: stored.url, publicId: stored.publicId, title: formatTitle(input.title), specs: parseSpecLine(input.specs).join(" • "), reviewedBy: null, reviewedAt: null };
  await db.insert(catalogueImageReviews).values({ sku: input.sku, ...next }).onConflictDoUpdate({ target: catalogueImageReviews.sku, set: next });
  await audit({ actorId: input.actorId, action: "catalogue_image.regenerate", entityType: "product_image", metadata: { sku: input.sku, url: stored.url, newPhoto: Boolean(input.photo) } });
  return stored.url;
}

export type ImageLookupProduct = {
  id: string;
  name: string;
  status: string;
  /** Category the product actually sits in — shown before matching/adding so images are not misplaced across categories. */
  categoryName: string;
  skus: string[];
  imageCount: number;
  imageUrls: string[];
};

/**
 * Finds live products by name or SKU for the "add an image" lookup on the
 * Image Review page — for products that are not part of the sourced-photo
 * review queue at all. Case-insensitive partial match on both fields,
 * capped at 12 results (truncated flags that more matched).
 */
export async function searchProductsForImageLookup(queryRaw: string): Promise<{ products: ImageLookupProduct[]; truncated: boolean }> {
  const query = queryRaw.trim();
  if (!query) return { products: [], truncated: false };
  const pattern = `%${query}%`;
  const [byName, bySku] = await Promise.all([
    db
      .select({ id: products.id, name: products.name, status: products.status, categoryName: categories.name })
      .from(products)
      .innerJoin(categories, eq(categories.id, products.categoryId))
      .where(and(isNull(products.deletedAt), ilike(products.name, pattern)))
      .orderBy(asc(products.name))
      .limit(13),
    db
      .select({ id: products.id, name: products.name, status: products.status, categoryName: categories.name })
      .from(products)
      .innerJoin(categories, eq(categories.id, products.categoryId))
      .innerJoin(productVariants, and(eq(productVariants.productId, products.id), isNull(productVariants.deletedAt)))
      .where(and(isNull(products.deletedAt), ilike(productVariants.sku, pattern)))
      .orderBy(asc(products.name))
      .limit(13),
  ]);
  const merged = new Map<string, (typeof byName)[number]>();
  for (const p of [...byName, ...bySku]) if (!merged.has(p.id)) merged.set(p.id, p);
  const sorted = [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
  const truncated = sorted.length > 12;
  const page = sorted.slice(0, 12);
  if (!page.length) return { products: [], truncated: false };
  const ids = page.map((p) => p.id);
  const [variantRows, imageRows] = await Promise.all([
    db
      .select({ productId: productVariants.productId, sku: productVariants.sku })
      .from(productVariants)
      .where(and(inArray(productVariants.productId, ids), isNull(productVariants.deletedAt)))
      .orderBy(asc(productVariants.productId), desc(productVariants.isDefault), asc(productVariants.createdAt)),
    db
      .select({ productId: productImages.productId, url: productImages.url })
      .from(productImages)
      .where(inArray(productImages.productId, ids))
      .orderBy(asc(productImages.productId), asc(productImages.sortOrder)),
  ]);
  const skusByProduct = new Map<string, string[]>();
  for (const v of variantRows) {
    const arr = skusByProduct.get(v.productId) ?? [];
    if (arr.length < 3) arr.push(v.sku);
    skusByProduct.set(v.productId, arr);
  }
  const imagesByProduct = new Map<string, string[]>();
  for (const im of imageRows) {
    const arr = imagesByProduct.get(im.productId) ?? [];
    arr.push(im.url);
    imagesByProduct.set(im.productId, arr);
  }
  return {
    truncated,
    products: page.map((p) => ({
      id: p.id,
      name: p.name,
      status: p.status,
      categoryName: p.categoryName,
      skus: skusByProduct.get(p.id) ?? [],
      imageCount: imagesByProduct.get(p.id)?.length ?? 0,
      imageUrls: (imagesByProduct.get(p.id) ?? []).slice(0, 3),
    })),
  };
}

/**
 * Attaches an uploaded photo directly to a product found via the lookup
 * above (name/SKU search), appended after its existing images. Unlike
 * the review queue this publishes immediately — staff using the lookup
 * have already identified the product themselves.
 */
export async function addImageToProductByLookup(input: { productId: string; photo: File; alt?: string; actorId: string }) {
  const [product] = await db
    .select({ id: products.id, name: products.name })
    .from(products)
    .where(and(eq(products.id, input.productId), isNull(products.deletedAt)))
    .limit(1);
  if (!product) throw new AppError("That product no longer exists.", "PRODUCT_NOT_FOUND", 404);
  const stored = await uploadProductImage(input.photo);
  await db.transaction(async (tx) => {
    const [last] = await tx.select({ at: max(productImages.sortOrder) }).from(productImages).where(eq(productImages.productId, product.id));
    await tx.insert(productImages).values({
      productId: product.id,
      url: stored.url,
      alt: input.alt?.trim() || product.name,
      publicId: stored.publicId,
      sortOrder: (last?.at ?? -1) + 1,
    });
    await audit(
      { actorId: input.actorId, action: "product_image.add_by_lookup", entityType: "product_image", entityId: product.id, metadata: { url: stored.url, publicId: stored.publicId } },
      tx,
    );
  });
  return stored;
}

/**
 * Manually matches a review item to a product in the shop (or clears the
 * match). Many sourced-photo SKUs do not resolve to any product variant —
 * the card then says "Not in the shop yet" — and some resolve to the
 * wrong product. The match overrides SKU resolution everywhere this
 * workflow publishes. If the image was already published on the previous
 * product, re-matching (or unmatching) takes it back off that product
 * first, exactly like a rejection would.
 */
export async function matchCatalogueImageToProduct(input: { sku: string; productId: string | null; actorId: string }) {
  const row = reviewable(input.sku);
  return db.transaction(async (tx) => {
    let productName: string | null = null;
    let productCategoryName: string | null = null;
    if (input.productId) {
      const [p] = await tx
        .select({ id: products.id, name: products.name, categoryName: categories.name })
        .from(products)
        .innerJoin(categories, eq(categories.id, products.categoryId))
        .where(and(eq(products.id, input.productId), isNull(products.deletedAt)))
        .limit(1);
      if (!p) throw new AppError("That product no longer exists.", "PRODUCT_NOT_FOUND", 404);
      productName = p.name;
      productCategoryName = p.categoryName;
    }
    await tx.insert(catalogueImageReviews).values({ sku: input.sku }).onConflictDoNothing();
    const [d] = await tx.select().from(catalogueImageReviews).where(eq(catalogueImageReviews.sku, input.sku)).for("update");
    const effectiveName = d!.nameOverride || row.name;
    const previousOwnerId =
      (await resolveCatalogueOwner(tx, { sku: input.sku, name: effectiveName, category: row.category, matchedProductId: d!.matchedProductId })).owner?.id ?? null;
    const nextOwnerId =
      (await resolveCatalogueOwner(tx, { sku: input.sku, name: effectiveName, category: row.category, matchedProductId: input.productId })).owner?.id ?? null;
    let publishedUrl = d!.publishedUrl;
    if (publishedUrl && previousOwnerId && previousOwnerId !== nextOwnerId) {
      await tx.delete(productImages).where(and(eq(productImages.productId, previousOwnerId), eq(productImages.url, publishedUrl)));
      publishedUrl = null;
    }
    await tx.update(catalogueImageReviews).set({ matchedProductId: input.productId, publishedUrl }).where(eq(catalogueImageReviews.id, d!.id));
    await audit(
      {
        actorId: input.actorId,
        action: input.productId ? "catalogue_image.match" : "catalogue_image.unmatch",
        entityType: "catalogue_image_review",
        entityId: d!.id,
        metadata: { sku: input.sku, productId: input.productId, productCategoryName, previousProductId: previousOwnerId },
      },
      tx,
    );
    return { productId: input.productId, productName };
  });
}

/** Categories in the shop, for the create-product form's category picker. */
export async function listShopCategories() {
  return db.select({ id: categories.id, name: categories.name }).from(categories).orderBy(asc(categories.name));
}

/** Brands in the shop, for the create-product forms' brand picker. */
export async function listShopBrands() {
  return db.select({ id: brands.id, name: brands.name }).from(brands).where(eq(brands.isActive, true)).orderBy(asc(brands.name));
}

/**
 * Staff-edited name for a review item. The catalogue name often differs
 * slightly from the shop product's name, which defeats the name +
 * category check; setting the shop's exact name makes the card resolve
 * automatically. Blank clears the edit back to the catalogue name.
 * Returns the effective name and the product it now resolves to (if any).
 */
export async function setCatalogueImageName(input: { sku: string; name: string; actorId: string }) {
  const row = reviewable(input.sku);
  const trimmed = input.name.trim();
  if (trimmed.length > 200) throw new AppError("Product names can be at most 200 characters.", "PRODUCT_NAME_TOO_LONG", 400);
  const nameOverride = trimmed || null;
  await db.transaction(async (tx) => {
    await tx.insert(catalogueImageReviews).values({ sku: input.sku }).onConflictDoNothing();
    await tx.update(catalogueImageReviews).set({ nameOverride }).where(eq(catalogueImageReviews.sku, input.sku));
    await audit(
      { actorId: input.actorId, action: "catalogue_image.rename", entityType: "catalogue_image_review", entityId: null, metadata: { sku: input.sku, nameOverride, catalogueName: row.name } },
      tx,
    );
  });
  const effectiveName = nameOverride ?? row.name;
  const [d] = await db
    .select({ matchedProductId: catalogueImageReviews.matchedProductId })
    .from(catalogueImageReviews)
    .where(eq(catalogueImageReviews.sku, input.sku));
  const { owner } = await resolveCatalogueOwner(db, { sku: input.sku, name: effectiveName, category: row.category, matchedProductId: d?.matchedProductId ?? null });
  return { name: effectiveName, matchedProductName: owner?.name ?? null };
}

/**
 * Creates the shop product for a review item that matches nothing yet —
 * a live product by default (staff can choose draft instead) in the
 * chosen category/brand, with one default variant (the item's SKU
 * unless changed, at the given retail price), an optional price
 * before, and the chosen starting quantity (zero by default), linked
 * to the item so approval publishes onto it. Duplicate name in the chosen
 * category/brand is rejected by the shop's name guard; a taken variant
 * SKU is reported with a pointer to manual matching instead.
 */
export async function createProductForCatalogueImage(input: {
  sku: string;
  name: string;
  categoryId: string;
  brandId?: string | null;
  variantSku: string;
  retailPriceMinor: number;
  /** Optional "price before" shown struck through next to the retail price. */
  compareAtPriceMinor?: number | null;
  /** Starting stock for the new variant. Defaults to 0. */
  quantity?: number;
  /** Live on the shop by default so a created product can take its photo and sell immediately. */
  status?: "ACTIVE" | "DRAFT";
  actorId: string;
}) {
  reviewable(input.sku);
  const name = input.name.trim();
  if (!name) throw new AppError("Enter a product name.", "PRODUCT_NAME_REQUIRED", 400);
  if (name.length > 200) throw new AppError("Product names can be at most 200 characters.", "PRODUCT_NAME_TOO_LONG", 400);
  const variantSku = input.variantSku.trim().toUpperCase();
  if (!variantSku) throw new AppError("Enter a variant SKU.", "VARIANT_SKU_REQUIRED", 400);
  if (!Number.isInteger(input.retailPriceMinor) || input.retailPriceMinor <= 0) {
    throw new AppError("Enter a retail price above ₦0.", "INVALID_PRICE", 400);
  }
  const compareAtPriceMinor = input.compareAtPriceMinor ?? null;
  if (compareAtPriceMinor !== null && (!Number.isInteger(compareAtPriceMinor) || compareAtPriceMinor <= 0)) {
    throw new AppError("Enter a price before above ₦0, or leave it blank.", "INVALID_PRICE", 400);
  }
  const quantity = input.quantity ?? 0;
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 1_000_000) {
    throw new AppError("Quantity must be a whole number between 0 and 1,000,000.", "INVALID_QUANTITY", 400);
  }
  const [category] = await db.select({ id: categories.id, name: categories.name, lowStockThreshold: categories.lowStockThreshold }).from(categories).where(eq(categories.id, input.categoryId)).limit(1);
  if (!category) throw new AppError("That category no longer exists.", "CATEGORY_NOT_FOUND", 404);
  const [skuTaken] = await db
    .select({ id: productVariants.id })
    .from(productVariants)
    .where(and(eq(productVariants.sku, variantSku), isNull(productVariants.deletedAt)))
    .limit(1);
  if (skuTaken) {
    throw new AppError(`SKU ${variantSku} is already used by another variant — match this image to that product instead.`, "CATALOGUE_SKU_EXISTS", 409);
  }

  return db.transaction(async (tx) => {
    await reserveProductName(tx, name, category.id, input.brandId ?? null, null);
    const base = slugify(name) || "product";
    let slug = base;
    for (let n = 2; n < 500; n++) {
      const [found] = await tx.select({ id: products.id }).from(products).where(eq(products.slug, slug)).limit(1);
      if (!found) break;
      slug = `${base}-${n}`;
    }
    const [product] = await tx.insert(products).values({ name, slug, categoryId: category.id, brandId: input.brandId ?? null, status: input.status ?? "ACTIVE" }).returning({ id: products.id });
    const [variant] = await tx
      .insert(productVariants)
      .values({ productId: product!.id, sku: variantSku, retailPrice: input.retailPriceMinor, compareAtPrice: compareAtPriceMinor, isDefault: true })
      .returning({ id: productVariants.id });
    await tx.insert(inventory).values({ variantId: variant!.id, onHand: quantity, lowStockThreshold: category.lowStockThreshold ?? 5 });
    if (quantity > 0) await seedOpeningMovementTx(tx, { variantId: variant!.id, quantity, actorId: input.actorId, source: "CATALOGUE_IMAGE_CREATE" });
    await tx
      .insert(catalogueImageReviews)
      .values({ sku: input.sku, matchedProductId: product!.id })
      .onConflictDoUpdate({ target: catalogueImageReviews.sku, set: { matchedProductId: product!.id } });
    await audit(
      { actorId: input.actorId, action: "catalogue_image.create_product", entityType: "product", entityId: product!.id, metadata: { sku: input.sku, name, category: category.name, brandId: input.brandId ?? null, status: input.status ?? "ACTIVE", variantSku, priceKobo: input.retailPriceMinor, compareAtPriceKobo: compareAtPriceMinor, quantity } },
      tx,
    );
    return { productId: product!.id, name, categoryName: category.name, status: input.status ?? "ACTIVE" };
  });
}

/**
 * One-shot bulk create: every still-unmatched catalogue item in scope
 * (the queue's category/search filters, when given) gets its shop
 * product at the single price entered — catalogue items in this shop
 * share a price per category, so staff should not have to open each
 * card. Cards that already have a product are left alone; an item that
 * cannot be created (name already in use in the chosen category/brand,
 * SKU taken) is reported with the reason named instead of failing the
 * whole run. Created products are live (active) unless staff chose
 * drafts, each with its catalogue SKU as the variant SKU, the shared
 * price-before (when given) and the shared starting quantity.
 */
export async function bulkCreateMissingProducts(input: {
  retailPriceMinor: number;
  categoryId: string;
  brandId?: string | null;
  /** Shared "price before" for every created variant, when given. */
  compareAtPriceMinor?: number | null;
  /** Shared starting stock for every created variant. Defaults to 0. */
  quantity?: number;
  status?: "ACTIVE" | "DRAFT";
  /** Queue category filter (catalogue category name), when staff narrowed the queue. */
  catalogueCategory?: string;
  /** Queue search text, when staff narrowed the queue by search. */
  q?: string;
  actorId: string;
}): Promise<{ created: Array<{ sku: string; name: string }>; skipped: Array<{ sku: string; name: string; reason: string }> }> {
  if (!Number.isInteger(input.retailPriceMinor) || input.retailPriceMinor <= 0) {
    throw new AppError("Enter a retail price above ₦0.", "INVALID_PRICE", 400);
  }
  const compareAtPriceMinor = input.compareAtPriceMinor ?? null;
  if (compareAtPriceMinor !== null && (!Number.isInteger(compareAtPriceMinor) || compareAtPriceMinor <= 0)) {
    throw new AppError("Enter a price before above ₦0, or leave it blank.", "INVALID_PRICE", 400);
  }
  const quantity = input.quantity ?? 0;
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 1_000_000) {
    throw new AppError("Quantity must be a whole number between 0 and 1,000,000.", "INVALID_QUANTITY", 400);
  }
  const created: Array<{ sku: string; name: string }> = [];
  const skipped: Array<{ sku: string; name: string; reason: string }> = [];
  const seen = new Set<string>();
  for (const view of REVIEW_VIEWS) {
    // Rows that already had images are not reviewable and never need a product created here.
    if (view === "existing") continue;
    let page = 1;
    for (;;) {
      const res = await listCatalogueImages({ view, page, category: input.catalogueCategory, q: input.q });
      for (const item of res.items) {
        if (item.product || seen.has(item.sku)) continue;
        seen.add(item.sku);
        try {
          await createProductForCatalogueImage({
            sku: item.sku,
            name: item.name,
            categoryId: input.categoryId,
            brandId: input.brandId ?? null,
            variantSku: item.sku,
            retailPriceMinor: input.retailPriceMinor,
            compareAtPriceMinor,
            quantity,
            status: input.status,
            actorId: input.actorId,
          });
          created.push({ sku: item.sku, name: item.name });
        } catch (e) {
          skipped.push({ sku: item.sku, name: item.name, reason: e instanceof Error ? e.message : "Could not create this product." });
        }
      }
      if (page >= res.pageCount) break;
      page++;
    }
  }
  await audit({
    actorId: input.actorId,
    action: "catalogue_image.bulk_create_products",
    entityType: "catalogue_image_review",
    entityId: null,
    metadata: { created: created.length, skipped: skipped.length, priceKobo: input.retailPriceMinor, compareAtPriceKobo: compareAtPriceMinor, quantity, categoryId: input.categoryId, brandId: input.brandId ?? null, status: input.status ?? "ACTIVE", catalogueCategory: input.catalogueCategory ?? null },
  });
  return { created, skipped };
}
