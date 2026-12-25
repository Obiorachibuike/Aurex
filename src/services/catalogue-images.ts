import { and, eq, inArray, isNull, max } from "drizzle-orm";
import { db } from "@/db";
import { catalogueImageReviews, productImages, productVariants, products } from "@/db/schema";
import { readPicks, readProgress, readSourcePhoto, renderPhoto, type ProgressRow } from "@/lib/catalogue-image/research";
import { formatTitle, parseSpecLine } from "@/lib/catalogue-image/spec-line";
import { cloudinaryConfigured, sniffImageType, uploadProductImage } from "@/lib/cloudinary";
import { AppError } from "@/lib/errors";
import { audit } from "./audit";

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
};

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

export async function listCatalogueImages(opts: { view: ReviewView; q?: string; page?: number }) {
  const rows = readProgress();
  const decisions = new Map((await db.select().from(catalogueImageReviews)).map((d) => [d.sku, d]));
  const counts = Object.fromEntries(REVIEW_VIEWS.map((v) => [v, 0])) as Record<ReviewView, number>;
  const q = opts.q?.trim().toLowerCase();
  const matching: ProgressRow[] = [];
  for (const row of rows) {
    const view = viewOf(row, decisions.get(row.sku));
    counts[view]++;
    if (view === opts.view && (!q || `${row.name} ${row.sku} ${row.title}`.toLowerCase().includes(q))) matching.push(row);
  }
  const pageCount = Math.max(1, Math.ceil(matching.length / PAGE_SIZE));
  const page = Math.min(Math.max(1, Math.trunc(opts.page || 1)), pageCount);
  const shown = matching.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const owners = await productsBySku(shown.map((r) => r.sku));
  const images = owners.size ? await db.select({ productId: productImages.productId, url: productImages.url }).from(productImages).where(inArray(productImages.productId, [...owners.values()].map((p) => p.id))) : [];
  const items = shown.map((row): ReviewItem => {
    const d = decisions.get(row.sku);
    const owner = owners.get(row.sku);
    const own = images.filter((i) => i.productId === owner?.id);
    const imageUrl = d?.imageUrl ?? (row.generation === "existing" ? row.outputFile : bundledUrl(row));
    return {
      reference: row.reference, sku: row.sku, name: row.name, sourceUrl: row.sourceUrl, notes: row.notes,
      title: d?.title ?? (row.title || row.name), specs: d?.specs ?? row.specs,
      view: opts.view, imageUrl, hasSource: Boolean(row.sourceFile), staffNote: d?.note ?? null,
      product: owner ? { ...owner, images: own.length } : null,
      onProduct: own.some((i) => i.url === imageUrl),
    };
  });
  return { items, counts, total: rows.length, page, pageCount };
}

async function productsBySku(skus: string[]) {
  if (!skus.length) return new Map<string, { id: string; name: string }>();
  const found = await db.select({ sku: productVariants.sku, id: products.id, name: products.name }).from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(and(inArray(productVariants.sku, skus), isNull(productVariants.deletedAt)));
  return new Map(found.map((p) => [p.sku, { id: p.id, name: p.name }]));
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
    const [owner] = await tx.select({ id: products.id, name: products.name }).from(productVariants).innerJoin(products, eq(products.id, productVariants.productId)).where(and(eq(productVariants.sku, sku), isNull(productVariants.deletedAt))).limit(1);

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
    await audit({ actorId, action: `catalogue_image.${status === "APPROVED" ? "approve" : "reject"}`, entityType: "product_image", entityId: owner?.id ?? null, metadata: { sku, url }, reason: note ?? null }, tx);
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
