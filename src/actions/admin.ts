"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { bool, int, kobo, optDate, optInt, optStr, runAction, str, uuidOrNull, type ActionState } from "@/lib/action";
import { requirePermission } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { formatMoney } from "@/lib/utils";
import { moderateReview } from "@/services/account";
import { decideWholesale, resolveUnresolved, updateCustomer, updateTicket } from "@/services/admin";
import { deleteBrand, deleteCategory, deleteKnowledge, deleteProduct, deleteRule, deleteSubBrand, saveBrand, saveCategory, saveCoupon, saveDevice, saveGroup, saveKnowledge, saveMethod, saveProduct, saveRule, saveSubBrand, saveZone, attachImagesBySku, bulkAdjustRetailByScope, bulkGenerateProductDescriptions, bulkRestockProducts, bulkSetRetailPriceByScope, bulkSetWholesaleByScope, bulkUpdateProducts, deleteSavedView, publishCompleteDraftsByScope, saveSavedView, sendAttentionDigest, setCategoryLowStockThreshold, setVariantRetailPrice, setProductStatus, type ProductInput } from "@/services/admin-catalog";
import { postAgentMessage } from "@/services/ai/agent";
import { generateProductDescription } from "@/services/ai/product-description";
import { audit } from "@/services/audit";
import { clearCatalogCache } from "@/services/catalog";
import { adjustStock } from "@/services/inventory";
import { createSupplier, createWarehouse } from "@/services/procurement";
import { dispatchQueuedNotifications } from "@/services/notifications";
import type { OrderStatus } from "@/services/order-shared";
import { cancelOrder, decideRefund, recordStaffRefund, updateFulfilmentStatus } from "@/services/orders";
import { reconcilePayments, verifyPayment } from "@/services/payments";
import { getSetting, updateSetting } from "@/services/settings";
import { enforceRateLimit } from "@/lib/rate-limit";

const uuid = z.string().uuid();
type S = ActionState;

/* ───────────────────────────── Products ───────────────────────────── */

/** `payload` is the JSON-encoded product form. Prices arrive in naira and are converted to kobo here. */
export async function saveProductAction(_p: S, fd: FormData): Promise<S> {
  let createdId = "";
  const id = optStr(fd, "id");
  const res = await runAction(async () => {
    const actor = await requirePermission("products.manage");
    let raw: Record<string, unknown>;
    try {
      raw = JSON.parse(str(fd, "payload")) as Record<string, unknown>;
    } catch {
      throw new AppError("The form could not be read. Please reload the page and try again.");
    }
    const toKobo = (v: unknown) => (v === "" || v === null || v === undefined ? null : Math.round(Number(String(v).replace(/[,₦\s]/g, "")) * 100));
    const variants = (Array.isArray(raw.variants) ? raw.variants : []).map((v: Record<string, unknown>) => ({
      id: typeof v.id === "string" && v.id ? v.id : undefined,
      sku: String(v.sku ?? ""),
      barcode: String(v.barcode ?? "").trim() || null,
      name: String(v.name ?? "") || "Standard",
      attributes: (v.attributes && typeof v.attributes === "object" ? Object.fromEntries(Object.entries(v.attributes as Record<string, unknown>).map(([k, val]) => [String(k).trim(), String(val ?? "").trim()]).filter(([k, val]) => k && val)) : {}),
      retailPrice: toKobo(v.retailPrice) ?? 0,
      compareAtPrice: toKobo(v.compareAtPrice),
      wholesalePrice: toKobo(v.wholesalePrice),
      costPrice: toKobo(v.costPrice),
      minWholesaleQty: Number(v.minWholesaleQty) || 1,
      stock: v.stock === "" || v.stock === undefined ? 0 : Number(v.stock),
      lowStockThreshold: v.lowStockThreshold === "" || v.lowStockThreshold === undefined ? undefined : Number(v.lowStockThreshold),
    }));
    const saved = await saveProduct({ ...(raw as object), variants } as ProductInput, actor.id, id);
    if (!id) createdId = saved.id;
    revalidatePath("/", "layout");
    return { message: "Product saved" };
  });
  if (res.ok && createdId) redirect(`/admin/products/${createdId}?created=1`);
  return res;
}

export async function productStatusAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    const status = z.enum(["DRAFT", "ACTIVE", "ARCHIVED", "DELETE"]).parse(str(fd, "status"));
    const id = uuid.parse(str(fd, "id"));
    if (status === "DELETE") await deleteProduct(id, actor.id);
    else await setProductStatus(id, status, actor.id);
    revalidatePath("/", "layout");
    return { message: status === "DELETE" ? "Product deleted" : status === "ARCHIVED" ? "Product archived" : status === "ACTIVE" ? "Product published" : "Product moved to drafts" };
  });
}

/** Set one retail price on every product in the chosen category and/or brand — and nothing outside that scope. */
export async function bulkSetRetailPriceAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await enforceRateLimit(`bulk-price:${actor.id}`, 30, 600);
    const categoryId = uuidOrNull(fd, "categoryId");
    const brandId = uuidOrNull(fd, "brandId");
    if (!categoryId && !brandId) throw new AppError("Choose a category and/or a brand so the price only applies there.", "BULK_PRICE_SCOPE_REQUIRED", 400);
    const price = kobo(fd, "retailPrice");
    if (price === null || Number.isNaN(price) || price <= 0) throw new AppError("Enter a retail price in Naira above ₦0.", "INVALID_PRICE", 400);
    const publishDrafts = fd.get("publishDrafts") === "on";
    const publishCompleteOnly = publishDrafts && fd.get("publishCompleteOnly") === "on";
    const { products, variants, published } = await bulkSetRetailPriceByScope({ categoryId, brandId, retailPrice: price, publishDrafts, publishCompleteOnly, actorId: actor.id });
    revalidatePath("/", "layout");
    const base = variants
      ? `Set ${formatMoney(price)} on ${variants} variant${variants === 1 ? "" : "s"} across ${products} product${products === 1 ? "" : "s"} in the chosen category/brand.`
      : "No products in that category/brand needed a price change.";
    const publishNote = publishDrafts ? (published ? ` Published ${published} draft${published === 1 ? "" : "s"}.` : " No drafts in that scope to publish.") : "";
    return { message: `${base}${publishNote}` };
  });
}

/**
 * Inline quantity from the products table: sets a single-variant product's
 * on-hand stock outright (recorded as a stock movement via adjustStock).
 * Multi-variant products keep using the product page's per-variant editor.
 */
export async function setProductQuantityAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await enforceRateLimit(`product-quantity:${actor.id}`, 60, 600);
    const variantId = uuid.parse(str(fd, "variantId"));
    const quantity = int(fd, "quantity");
    if (!Number.isFinite(quantity) || quantity < 0) throw new AppError("Enter a whole quantity of 0 or more.");
    const row = await adjustStock({ variantId, mode: "SET", value: quantity, note: "Updated from the products table", actorId: actor.id });
    await audit({ actorId: actor.id, action: "inventory.adjust", entityType: "variant", entityId: variantId, metadata: { mode: "SET", value: quantity, onHand: row.onHand, source: "PRODUCTS_TABLE" } });
    clearCatalogCache();
    revalidatePath("/", "layout");
    return { message: `Quantity set to ${row.onHand}.` };
  });
}

/**
 * Inline price correction from the products table: sets a single-variant
 * product's retail price (with price history) when staff spot an incorrect
 * price while sorting the table.
 */
export async function setProductPriceAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await enforceRateLimit(`product-price:${actor.id}`, 60, 600);
    const variantId = uuid.parse(str(fd, "variantId"));
    const price = kobo(fd, "retailPrice");
    if (price === null || Number.isNaN(price) || price <= 0) throw new AppError("Enter a retail price in Naira above ₦0.");
    const row = await setVariantRetailPrice(variantId, price, actor.id);
    revalidatePath("/", "layout");
    return { message: `Price set to ${formatMoney(row.retailPrice)}.` };
  });
}

/** Set wholesale prices from cost + a markup % for a category/brand scope (the wholesale-gap closer). */
export async function bulkSetWholesaleAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await enforceRateLimit(`bulk-wholesale:${actor.id}`, 30, 600);
    const categoryId = uuidOrNull(fd, "categoryId");
    const brandId = uuidOrNull(fd, "brandId");
    if (!categoryId && !brandId) throw new AppError("Choose a category and/or a brand so the wholesale prices only apply there.", "BULK_PRICE_SCOPE_REQUIRED", 400);
    const markup = Number(str(fd, "markupPercent").replace(/[% ]/g, ""));
    if (!Number.isFinite(markup) || markup < 0 || markup > 1000) throw new AppError("Enter a markup percentage between 0 and 1000 (e.g. 25 for cost + 25%).", "INVALID_MARKUP", 400);
    const onlyMissing = fd.get("onlyMissingWholesale") === "on";
    const res = await bulkSetWholesaleByScope({ categoryId, brandId, markupPercent: markup, onlyMissing, actorId: actor.id });
    revalidatePath("/", "layout");
    const notes = [
      res.skippedNoCost ? `${res.skippedNoCost} variant${res.skippedNoCost === 1 ? "" : "s"} skipped (no cost price)` : null,
      res.skippedAboveRetail ? `${res.skippedAboveRetail} skipped (cost + markup would meet/exceed retail)` : null,
    ].filter(Boolean).join("; ");
    return { message: res.variants ? `Set wholesale (cost + ${markup}%) on ${res.variants} variant${res.variants === 1 ? "" : "s"} across ${res.products} product${res.products === 1 ? "" : "s"}.${notes ? ` ${notes}.` : ""}` : `No wholesale prices needed changing in that scope.${notes ? ` ${notes}.` : ""}` };
  });
}

/** Percentage price adjustment (±%) for a category/brand scope — e.g. +10% after a supplier price rise. */
export async function bulkAdjustPricesAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await enforceRateLimit(`bulk-adjust:${actor.id}`, 30, 600);
    const categoryId = uuidOrNull(fd, "categoryId");
    const brandId = uuidOrNull(fd, "brandId");
    if (!categoryId && !brandId) throw new AppError("Choose a category and/or a brand so the adjustment only applies there.", "BULK_PRICE_SCOPE_REQUIRED", 400);
    const percent = Number(str(fd, "percentAdjustment").replace(/[+% ]/g, ""));
    if (!Number.isFinite(percent) || percent <= -100 || percent > 1000) throw new AppError("Enter a percentage between −99 and +1000 (e.g. 10 for +10%, -5 for −5%).", "INVALID_PERCENT", 400);
    const adjustWholesale = fd.get("adjustWholesale") === "on";
    const res = await bulkAdjustRetailByScope({ categoryId, brandId, percent, adjustWholesale, actorId: actor.id });
    revalidatePath("/", "layout");
    const label = percent > 0 ? `+${percent}%` : `${percent}%`;
    return { message: res.variants ? `Adjusted ${res.variants} variant${res.variants === 1 ? "" : "s"} across ${res.products} product${res.products === 1 ? "" : "s"} by ${label}${adjustWholesale ? " (wholesale adjusted too)" : ""}.${res.skippedPlaceholder ? ` ${res.skippedPlaceholder} ₦1-placeholder variant${res.skippedPlaceholder === 1 ? "" : "s"} skipped.` : ""}` : `No priced variants needed adjusting in that scope.${res.skippedPlaceholder ? ` ${res.skippedPlaceholder} ₦1-placeholder variant${res.skippedPlaceholder === 1 ? "" : "s"} skipped.` : ""}` };
  });
}

/** Publish only complete drafts (priced + photographed + described) in a category/brand scope. */
export async function publishCompleteDraftsAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await enforceRateLimit(`publish-complete:${actor.id}`, 30, 600);
    const categoryId = uuidOrNull(fd, "categoryId");
    const brandId = uuidOrNull(fd, "brandId");
    if (!categoryId && !brandId) throw new AppError("Choose a category and/or a brand so publishing only applies there.", "BULK_PRICE_SCOPE_REQUIRED", 400);
    const res = await publishCompleteDraftsByScope({ categoryId, brandId, actorId: actor.id });
    revalidatePath("/", "layout");
    if (!res.drafts) return { message: "No drafts in that scope to publish." };
    return { message: res.published ? `Published ${res.published} complete draft${res.published === 1 ? "" : "s"} (${res.drafts - res.published} still incomplete — needs a price, photo or description).` : `None of the ${res.drafts} draft${res.drafts === 1 ? "" : "s"} in that scope is complete yet (each needs a price above ₦1, a photo and a description).` };
  });
}

/** Sets a category's default low-stock alert threshold, optionally rewriting existing variants too. */
export async function setCategoryThresholdAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await enforceRateLimit(`category-threshold:${actor.id}`, 30, 600);
    const categoryId = uuid.parse(str(fd, "categoryId"));
    const raw = str(fd, "threshold");
    const threshold = raw === "" ? null : optInt(fd, "threshold");
    if (raw !== "" && (threshold === null || threshold < 0)) throw new AppError("Enter a whole threshold of 0 or more, or leave it blank to clear to the global default of 5.", "INVALID_THRESHOLD", 400);
    const res = await setCategoryLowStockThreshold({ categoryId, threshold, applyToExisting: fd.get("applyToExisting") === "on", actorId: actor.id });
    revalidatePath("/", "layout");
    return { message: threshold === null ? "Category threshold cleared — new variants will use the global default of 5." : `New variants in this category will alert at ${threshold}.${res.variantsUpdated ? ` Updated ${res.variantsUpdated} existing variant${res.variantsUpdated === 1 ? "" : "s"} too.` : ""}` };
  });
}

/** Emails the live needs-attention counts to product-managing staff (once per recipient per day). */
export async function sendAttentionDigestAction(_p: S, _fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await enforceRateLimit(`attention-digest:${actor.id}`, 6, 600);
    const res = await sendAttentionDigest({ actorId: actor.id, actorEmail: actor.email });
    revalidatePath("/admin");
    return { message: res.sent ? `Digest queued for ${res.sent} recipient${res.sent === 1 ? "" : "s"} across ${res.queues} queue${res.queues === 1 ? "" : "s"} (sent once per person per day).` : "No recipients configured for the digest." };
  });
}

/** Saves a named products-table filter bookmark for the signed-in staff member. */
export async function saveSavedViewAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    const view = await saveSavedView({ userId: actor.id, name: str(fd, "name"), params: str(fd, "params") });
    revalidatePath("/admin/products");
    return { message: `Saved view “${view.name}”.` };
  });
}

/** Deletes one of the signed-in staff member's saved views. */
export async function deleteSavedViewAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    const res = await deleteSavedView({ userId: actor.id, id: uuid.parse(str(fd, "id")) });
    revalidatePath("/admin/products");
    return { message: res.deleted ? "Saved view deleted." : "That saved view no longer exists." };
  });
}

/**
 * Row-selection bulk actions from the products table toolbar: publish,
 * draft, archive, set one price on every variant of the ticked products,
 * move them to a category, restock their main variant to a quantity, or
 * generate descriptions — whichever button was pressed (op). Generate
 * descriptions with nothing ticked falls back to the current table
 * scope (status/category/brand), filling blank descriptions only.
 */
export async function bulkProductsAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await enforceRateLimit(`bulk-products:${actor.id}`, 30, 600);
    const op = z.enum(["ACTIVE", "ARCHIVED", "DRAFT", "SET_PRICE", "SET_CATEGORY", "RESTOCK", "GENERATE_DESCRIPTIONS"]).parse(str(fd, "op"));
    const ids = [...new Set(fd.getAll("productId").map(String))].map((id) => uuid.parse(id));
    if (op === "GENERATE_DESCRIPTIONS") {
      const scopeStatus = ["DRAFT", "ACTIVE", "ARCHIVED"].find((s) => s === str(fd, "scopeStatus"));
      const res = await bulkGenerateProductDescriptions({
        ids: ids.length ? ids : undefined,
        status: (scopeStatus as "DRAFT" | "ACTIVE" | "ARCHIVED" | undefined) ?? (ids.length ? undefined : "ACTIVE"),
        categoryId: uuidOrNull(fd, "scopeCategoryId"),
        brandId: uuidOrNull(fd, "scopeBrandId"),
        actorId: actor.id,
      });
      revalidatePath("/", "layout");
      if (!res.updated) return { message: res.skipped ? `No blank descriptions were filled (${res.skipped} product${res.skipped === 1 ? "" : "s"} already had one).` : "No products without a description in that scope." };
      const sources = [res.ai ? `${res.ai} by AI` : null, res.fromTemplate ? `${res.fromTemplate} from template facts` : null].filter(Boolean).join(", ");
      return { message: `Wrote descriptions for ${res.updated} product${res.updated === 1 ? "" : "s"}${sources ? ` (${sources})` : ""}${res.skipped ? `; ${res.skipped} skipped (already had one)` : ""}. Review them in the table.` };
    }
    if (!ids.length) throw new AppError("Tick at least one product first, then choose an action.", "NOTHING_SELECTED", 400);
    if (op === "RESTOCK") {
      const quantity = int(fd, "restockQuantity");
      if (!Number.isFinite(quantity) || quantity < 0) throw new AppError("Enter a whole restock quantity of 0 or more.", "INVALID_QUANTITY", 400);
      const res = await bulkRestockProducts({ ids, quantity, actorId: actor.id });
      revalidatePath("/", "layout");
      return { message: `${res.updated} product${res.updated === 1 ? "" : "s"} restocked to ${quantity} on their main variant.${res.failed.length ? ` ${res.failed.length} could not be updated (e.g. stock below reserved orders).` : ""}` };
    }
    const price = op === "SET_PRICE" ? kobo(fd, "retailPrice") : null;
    if (op === "SET_PRICE" && (price === null || Number.isNaN(price) || price <= 0)) throw new AppError("Enter a retail price in Naira above ₦0.", "INVALID_PRICE", 400);
    const categoryId = op === "SET_CATEGORY" ? uuidOrNull(fd, "categoryId") : null;
    const { updated } = await bulkUpdateProducts({ ids, op, retailPrice: price ?? undefined, categoryId: categoryId ?? undefined, actorId: actor.id });
    revalidatePath("/", "layout");
    const label = { ACTIVE: "published", ARCHIVED: "archived", DRAFT: "moved to drafts", SET_PRICE: "had their price updated", SET_CATEGORY: "moved to the chosen category" }[op];
    return { message: `${updated} product${updated === 1 ? "" : "s"} ${label}.` };
  });
}

/**
 * Bulk photo attach from a pasted SKU → image URL list (one per line,
 * comma/tab/space separated): fills products that have no image yet and
 * reports unknown SKUs and invalid URLs instead of failing the run.
 */
export async function attachImagesBySkuAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await enforceRateLimit(`attach-images-sku:${actor.id}`, 10, 600);
    const pairs: { sku: string; url: string }[] = [];
    for (const line of str(fd, "pairs").split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const parts = trimmed.split(/[,\t]+|\s+/).map((x) => x.trim()).filter(Boolean);
      if (parts.length < 2) continue;
      const [sku, url] = parts as [string, string];
      if (sku.toUpperCase() === "SKU") continue; // pasted header row
      pairs.push({ sku, url });
    }
    if (!pairs.length) throw new AppError("Paste at least one “SKU, image URL” line.", "NO_IMAGE_PAIRS", 400);
    const res = await attachImagesBySku({ pairs, actorId: actor.id });
    revalidatePath("/", "layout");
    const bits: string[] = [`Attached photos to ${res.attached} product${res.attached === 1 ? "" : "s"}.`];
    if (res.alreadyHasImage.length) bits.push(`${res.alreadyHasImage.length} already had a photo (left unchanged).`);
    if (res.notFound.length) bits.push(`Unknown SKU${res.notFound.length === 1 ? "" : "s"}: ${res.notFound.slice(0, 10).join(", ")}${res.notFound.length > 10 ? "…" : ""}.`);
    if (res.invalid.length) bits.push(`${res.invalid.length} invalid URL${res.invalid.length === 1 ? "" : "s"} (must start with https://): ${res.invalid.slice(0, 10).map((i) => i.sku).join(", ")}${res.invalid.length > 10 ? "…" : ""}.`);
    return { message: bits.join(" ") };
  });
}

export async function adjustStockAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("inventory.manage");
    const mode = z.enum(["SET", "DELTA"]).parse(str(fd, "mode"));
    const value = int(fd, "value");
    if (!Number.isFinite(value)) throw new AppError("Enter a whole number.");
    const threshold = optInt(fd, "threshold");
    const row = await adjustStock({ variantId: uuid.parse(str(fd, "variantId")), mode, value, note: optStr(fd, "note"), actorId: actor.id, lowStockThreshold: threshold ?? undefined });
    await audit({ actorId: actor.id, action: "inventory.adjust", entityType: "variant", entityId: row.variantId, metadata: { mode, value, onHand: row.onHand } });
    clearCatalogCache();
    revalidatePath("/", "layout");
    return { message: `Stock updated — ${row.onHand} on hand` };
  });
}

/* ───────────────────────────── Taxonomy ───────────────────────────── */

export async function saveCategoryAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await saveCategory({
      name: str(fd, "name"),
      description: optStr(fd, "description"),
      keywords: optStr(fd, "keywords"),
      parentId: optStr(fd, "parentId") ?? null,
      imageUrl: optStr(fd, "imageUrl"),
      skuPrefix: optStr(fd, "skuPrefix"),
      lowStockThreshold: optInt(fd, "lowStockThreshold"),
      sortOrder: str(fd, "sortOrder") || 0,
      isActive: bool(fd, "isActive"),
    }, actor.id, optStr(fd, "id"));
    revalidatePath("/", "layout");
    return { message: "Category saved" };
  });
}
export async function deleteCategoryAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await deleteCategory(uuid.parse(str(fd, "id")), actor.id, optStr(fd, "reassignToId") ?? null);
    revalidatePath("/", "layout");
    return { message: "Category deleted — its products were moved to the replacement category" };
  });
}
export async function saveBrandAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await saveBrand({
      name: str(fd, "name"),
      description: optStr(fd, "description"),
      logoUrl: optStr(fd, "logoUrl"),
      categoryIds: fd.has("categoryIds") ? fd.getAll("categoryIds").map(String) : undefined,
      isActive: bool(fd, "isActive"),
    }, actor.id, optStr(fd, "id"));
    revalidatePath("/", "layout");
    return { message: "Brand saved" };
  });
}
/** Creates a brand (optionally assigned to a category) without leaving the product form. Returns the new brand. */
export async function createBrandQuickAction(name: string, categoryId?: string): Promise<{ ok: boolean; id?: string; name?: string; error?: string }> {
  try {
    const actor = await requirePermission("products.manage");
    const clean = z.string().trim().min(2, "Enter a brand name").max(60).parse(name);
    const { id } = await saveBrand({ name: clean, categoryIds: categoryId ? [categoryId] : [], isActive: true }, actor.id);
    revalidatePath("/", "layout");
    return { ok: true, id, name: clean };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not create the brand." };
  }
}
/** Drafts a product description from the form's current facts (AI when a
 *  provider is configured, otherwise a template). Returns text only — the
 *  admin reviews it in the form and saves the product as usual. */
export async function generateProductDescriptionAction(input: unknown): Promise<{
  ok: boolean;
  description?: string;
  source?: "ai" | "template";
  model?: string;
  error?: string;
}> {
  try {
    const actor = await requirePermission("products.manage");
    await enforceRateLimit(`ai-description:${actor.id}`, 30, 600);
    const facts = z
      .object({
        name: z.string().trim().min(1, "Enter a product name first").max(160),
        brand: z.string().trim().max(80).optional().nullable(),
        subBrand: z.string().trim().max(80).optional().nullable(),
        category: z.string().trim().max(80).optional().nullable(),
        qualityGrade: z.string().trim().max(80).optional().nullable(),
        warrantyMonths: z.number().int().min(0).max(120).optional().nullable(),
        warrantyInfo: z.string().trim().max(500).optional().nullable(),
        universal: z.boolean().optional(),
        compatibleDevices: z.array(z.string().trim().min(1).max(80)).max(50).optional(),
        variantNames: z.array(z.string().trim().min(1).max(80)).max(20).optional(),
        specs: z
          .array(z.object({ key: z.string().trim().min(1).max(60), value: z.string().trim().min(1).max(200) }))
          .max(30)
          .optional(),
        currentDescription: z.string().trim().max(8000).optional().nullable(),
      })
      .parse(input);
    const result = await generateProductDescription(facts);
    return { ok: true, description: result.description, source: result.source, model: result.model };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Could not write the description." };
  }
}

export async function deleteBrandAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await deleteBrand(uuid.parse(str(fd, "id")), actor.id, optStr(fd, "reassignToId") ?? null);
    revalidatePath("/", "layout");
    return { message: "Brand deleted — its products were moved to the replacement brand" };
  });
}
export async function saveSubBrandAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await saveSubBrand({
      brandId: str(fd, "brandId"),
      name: str(fd, "name"),
      description: optStr(fd, "description"),
      isActive: bool(fd, "isActive"),
    }, actor.id, optStr(fd, "id"));
    revalidatePath("/", "layout");
    return { message: "Sub-brand saved" };
  });
}
export async function deleteSubBrandAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await deleteSubBrand(uuid.parse(str(fd, "id")), actor.id);
    revalidatePath("/", "layout");
    return { message: "Sub-brand deleted" };
  });
}
export async function saveDeviceAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await saveDevice({ brandId: str(fd, "brandId"), name: str(fd, "name"), modelNumbers: optStr(fd, "modelNumbers"), aliases: optStr(fd, "aliases"), isActive: bool(fd, "isActive") }, actor.id, optStr(fd, "id"));
    revalidatePath("/", "layout");
    return { message: "Device model saved" };
  });
}

/* ───────────────────────────── Orders ───────────────────────────── */

export async function orderStatusAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("orders.manage");
    const orderId = uuid.parse(str(fd, "orderId"));
    const to = str(fd, "to") as OrderStatus;
    if (to === "CANCELLED") await cancelOrder(orderId, { user: actor }, str(fd, "note") || "Cancelled by staff");
    else await updateFulfilmentStatus(orderId, to, actor, { note: optStr(fd, "note"), carrier: optStr(fd, "carrier"), trackingNumber: optStr(fd, "trackingNumber"), trackingUrl: optStr(fd, "trackingUrl") });
    revalidatePath("/admin", "layout");
    return { message: "Order updated" };
  });
}

export async function refundDecisionAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("payments.manage");
      const approve = str(fd, "decision") === "approve";
      await decideRefund(uuid.parse(str(fd, "refundId")), actor, { approve, note: optStr(fd, "note"), restock: bool(fd, "restock") });
      clearCatalogCache();
      revalidatePath("/admin", "layout");
      return { message: approve ? "Refund processed" : "Refund request declined" };
    },
    { scope: "admin.refund.decide", audience: "admin" },
  );
}

export async function staffRefundAction(_p: S, fd: FormData): Promise<S> {
  return runAction(
    async () => {
      const actor = await requirePermission("payments.manage");
      const orderId = uuid.parse(str(fd, "orderId"));
      const amount = kobo(fd, "amount");
      if (amount !== null && (!Number.isFinite(amount) || amount <= 0)) {
        throw new AppError("Enter a valid refund amount in naira, or leave blank for a full refund.", "INVALID_REFUND_AMOUNT", 400);
      }
      await recordStaffRefund(orderId, actor, {
        amount,
        reason: str(fd, "reason"),
        note: optStr(fd, "note"),
        restock: bool(fd, "restock"),
      });
      clearCatalogCache();
      revalidatePath("/admin", "layout");
      return { message: "Return / refund processed." };
    },
    { scope: "admin.refund.staff", audience: "admin" },
  );
}

/** Re-checks a payment with the gateway. Staff cannot mark an order paid by hand. */
export async function verifyPaymentAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("payments.manage");
    const reference = z.string().min(6).max(80).parse(str(fd, "reference"));
    const { outcome } = await verifyPayment(reference, `staff:${actor.id}`);
    await audit({ actorId: actor.id, action: "payment.verify", entityType: "payment", entityId: reference, metadata: { outcome } });
    revalidatePath("/admin", "layout");
    return { message: `Gateway result: ${outcome.replace(/_/g, " ").toLowerCase()}` };
  });
}

export async function runMaintenanceAction(): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("payments.manage");
    const r = await reconcilePayments();
    const sent = await dispatchQueuedNotifications(50);
    await audit({ actorId: actor.id, action: "maintenance.run", entityType: "system", metadata: { ...r, notifications: sent } });
    revalidatePath("/admin", "layout");
    return { message: `Checked ${r.checked} payment(s): ${r.paid} confirmed, ${r.expired} expired, ${r.cancelledOrders} order(s) released.` };
  });
}

/* ───────────────────────────── Customers ───────────────────────────── */

export async function wholesaleDecisionAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("customers.manage");
    const approve = str(fd, "decision") === "approve";
    await decideWholesale(uuid.parse(str(fd, "applicationId")), actor, { approve, note: optStr(fd, "note"), groupId: approve ? uuidOrNull(fd, "groupId") : undefined });
    revalidatePath("/admin", "layout");
    return { message: approve ? "Wholesale account approved" : "Application declined" };
  });
}

export async function updateCustomerAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("customers.manage");
    const patch: Record<string, unknown> = {};
    if (fd.has("wholesaleStatus")) patch.wholesaleStatus = str(fd, "wholesaleStatus");
    if (fd.has("groupId")) patch.groupId = uuidOrNull(fd, "groupId");
    if (fd.has("suspend")) patch.isSuspended = str(fd, "suspend") === "true";
    if (fd.has("role")) patch.role = str(fd, "role");
    await updateCustomer(uuid.parse(str(fd, "userId")), actor, patch);
    revalidatePath("/admin", "layout");
    return { message: "Customer updated" };
  });
}

export async function saveGroupAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("customers.manage");
    await saveGroup(str(fd, "name"), optStr(fd, "description") ?? null, actor.id);
    revalidatePath("/admin", "layout");
    return { message: "Customer group created" };
  });
}

export async function saveRuleAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("customers.manage");
    const priceType = z.enum(["FIXED", "PERCENT_OFF"]).parse(str(fd, "priceType"));
    const value = priceType === "FIXED" ? kobo(fd, "value") : optInt(fd, "value");
    if (value === null || !Number.isFinite(value)) throw new AppError(priceType === "FIXED" ? "Enter the unit price in naira." : "Enter the percentage off.");
    await saveRule({ name: str(fd, "name"), productId: uuidOrNull(fd, "productId"), categoryId: uuidOrNull(fd, "categoryId"), groupId: uuidOrNull(fd, "groupId"), minQuantity: int(fd, "minQuantity", 1), priceType, value, isActive: true }, actor.id);
    revalidatePath("/", "layout");
    return { message: "Price rule saved" };
  });
}
export async function deleteRuleAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("customers.manage");
    await deleteRule(uuid.parse(str(fd, "id")), actor.id);
    revalidatePath("/", "layout");
    return { message: "Price rule removed" };
  });
}

/* ───────────────────────────── Marketing ───────────────────────────── */

export async function saveCouponAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("marketing.manage");
    const type = z.enum(["PERCENT", "FIXED", "FREE_SHIPPING"]).parse(str(fd, "type"));
    const value = type === "FIXED" ? kobo(fd, "value") : type === "PERCENT" ? optInt(fd, "value") : 0;
    if (value === null || !Number.isFinite(value)) throw new AppError("Enter the discount value.");
    const money = (k: string) => {
      const v = kobo(fd, k);
      if (v !== null && !Number.isFinite(v)) throw new AppError("Enter amounts as numbers, e.g. 5000.");
      return v;
    };
    await saveCoupon({ code: str(fd, "code"), description: optStr(fd, "description"), type, value, minSubtotal: money("minSubtotal") ?? 0, maxDiscount: money("maxDiscount"), usageLimit: optInt(fd, "usageLimit"), perCustomerLimit: optInt(fd, "perCustomerLimit"), startsAt: optDate(fd, "startsAt"), endsAt: optDate(fd, "endsAt"), appliesToWholesale: bool(fd, "appliesToWholesale"), isActive: bool(fd, "isActive") }, actor.id, optStr(fd, "id"));
    revalidatePath("/admin/marketing");
    return { message: "Coupon saved" };
  });
}

export async function moderateReviewAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("marketing.manage");
    const status = z.enum(["APPROVED", "REJECTED"]).parse(str(fd, "status"));
    await moderateReview(uuid.parse(str(fd, "id")), status, actor.id);
    revalidatePath("/", "layout");
    return { message: status === "APPROVED" ? "Review published" : "Review rejected" };
  });
}

/* ───────────────────────────── Shipping ───────────────────────────── */

export async function saveZoneAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("settings.manage");
    const countries = (str(fd, "countries") || "NG")
      .split(",")
      .map((c) => c.trim().toUpperCase())
      .filter(Boolean);
    const internationalStates = str(fd, "internationalStates")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const states = bool(fd, "allOther") ? ["*"] : [...fd.getAll("states").map(String), ...internationalStates];
    await saveZone({ name: str(fd, "name"), countries: countries.length ? countries : ["NG"], states, isActive: bool(fd, "isActive") }, actor.id, optStr(fd, "id"));
    revalidatePath("/admin/shipping");
    return { message: "Delivery zone saved" };
  });
}
export async function saveMethodAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("settings.manage");
    const base = kobo(fd, "baseFee"), per = kobo(fd, "perItemFee"), free = kobo(fd, "freeAbove");
    if (base === null || [base, per ?? 0, free ?? 1].some((v) => !Number.isFinite(v))) throw new AppError("Enter fees as numbers, e.g. 2500.");
    const minSubtotal = kobo(fd, "minSubtotal");
    const maxSubtotal = kobo(fd, "maxSubtotal");
    await saveMethod({
      zoneId: str(fd, "zoneId"),
      name: str(fd, "name"),
      description: optStr(fd, "description"),
      baseFee: base,
      perItemFee: per ?? 0,
      freeAbove: free,
      etaMinDays: int(fd, "etaMinDays"),
      etaMaxDays: int(fd, "etaMaxDays"),
      fulfilmentType: (str(fd, "fulfilmentType") || "HOME_DELIVERY") as "HOME_DELIVERY" | "PICKUP" | "BRANCH_DISPATCH",
      branchId: optStr(fd, "branchId") || null,
      pickupInstructions: optStr(fd, "pickupInstructions"),
      minSubtotal,
      maxSubtotal,
      isActive: bool(fd, "isActive"),
    }, actor.id, optStr(fd, "id"));
    revalidatePath("/admin/shipping");
    return { message: "Delivery method saved" };
  });
}

/* ───────────────────────────── Support & AI ───────────────────────────── */

export async function updateTicketAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("support.manage");
    const status = z.enum(["OPEN", "IN_PROGRESS", "RESOLVED"]).optional().parse(optStr(fd, "status"));
    await updateTicket(uuid.parse(str(fd, "id")), actor, { status, internalNotes: fd.has("internalNotes") ? str(fd, "internalNotes") : undefined, assignToMe: bool(fd, "assignToMe") });
    revalidatePath("/admin", "layout");
    return { message: "Ticket updated" };
  });
}

/** A human agent replies inside the customer's chat conversation. */
export async function agentReplyAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("support.manage");
    const content = z.string().trim().min(1, "Type a reply").max(2000).parse(str(fd, "content"));
    await postAgentMessage(uuid.parse(str(fd, "conversationId")), actor, content);
    revalidatePath("/admin", "layout");
    return { message: "Reply sent to the customer's chat" };
  });
}

export async function dismissUnresolvedAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("ai.manage");
    await resolveUnresolved(uuid.parse(str(fd, "id")), actor.id);
    revalidatePath("/admin/ai", "layout");
    return { message: "Marked as handled" };
  });
}

export async function saveKnowledgeAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("ai.manage");
    await saveKnowledge({ title: str(fd, "title"), type: str(fd, "type") as never, content: str(fd, "content"), isPublished: bool(fd, "isPublished"), sortOrder: str(fd, "sortOrder") || 0 }, actor.id, optStr(fd, "id"));
    revalidatePath("/", "layout");
    return { message: "Knowledge base updated — the assistant uses it immediately" };
  });
}
export async function deleteKnowledgeAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("ai.manage");
    await deleteKnowledge(uuid.parse(str(fd, "id")), actor.id);
    revalidatePath("/", "layout");
    return { message: "Entry deleted" };
  });
}

const num = (fd: FormData, k: string, min: number, max: number, label: string) => {
  const v = Number(str(fd, k));
  if (!Number.isFinite(v) || v < min || v > max) throw new AppError(`${label} must be between ${min} and ${max}.`);
  return v;
};

export async function saveAiSettingsAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("ai.manage");
    const baseUrl = str(fd, "baseUrl");
    if (baseUrl && !/^https:\/\//.test(baseUrl)) throw new AppError("The custom API URL must start with https://");
    await updateSetting("ai", {
      enabled: bool(fd, "enabled"), orderingEnabled: bool(fd, "orderingEnabled"),
      provider: z.enum(["builtin", "agnes", "openai", "custom"]).parse(str(fd, "provider")),
      model: z.string().trim().min(1, "Enter a model name").max(80).parse(str(fd, "model")), baseUrl,
      temperature: num(fd, "temperature", 0, 1, "Temperature"), maxTokens: Math.round(num(fd, "maxTokens", 100, 4000, "Max tokens")),
      costPer1kPromptUsd: num(fd, "costPer1kPromptUsd", 0, 10, "Prompt cost"), costPer1kCompletionUsd: num(fd, "costPer1kCompletionUsd", 0, 10, "Completion cost"),
      extraInstructions: str(fd, "extraInstructions").slice(0, 2000),
    }, actor.id);
    await audit({ actorId: actor.id, action: "settings.ai", entityType: "settings", entityId: "ai", metadata: { provider: str(fd, "provider"), model: str(fd, "model"), enabled: bool(fd, "enabled"), orderingEnabled: bool(fd, "orderingEnabled") } });
    revalidatePath("/", "layout");
    return { message: "AI settings saved" };
  });
}

/* ───────────────────────────── Business settings ───────────────────────────── */

export async function saveStoreSettingsAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("settings.manage");
    const t = (k: string, max = 200) => str(fd, k).slice(0, max);
    const currentStore = await getSetting("store");
    const logoUrl = actor.roleKey === "super_admin" ? t("logoUrl", 500) : currentStore.logoUrl;
    if (logoUrl && !/^(https:\/\/|\/)/.test(logoUrl)) throw new AppError("The logo must be an https URL.");
    await updateSetting("store", { name: z.string().min(2, "Enter the store name").parse(t("name", 60)), tagline: t("tagline", 120), legalName: t("legalName", 160), supportEmail: z.string().email("Enter a valid support email").parse(t("supportEmail")), supportPhone: t("supportPhone", 40), whatsapp: t("whatsapp", 40), address: t("address", 250), businessHours: t("businessHours", 160), logoUrl }, actor.id);
    await audit({ actorId: actor.id, action: logoUrl === currentStore.logoUrl ? "settings.store" : logoUrl ? "branding.logo.publish" : "branding.logo.remove", entityType: "settings", entityId: "store", metadata: { previousLogoUrl: currentStore.logoUrl || null, newLogoUrl: logoUrl || null } });
    revalidatePath("/", "layout");
    return { message: "Store information saved" };
  });
}

export async function savePaymentSettingsAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("settings.manage");
    const patch = { paystackEnabled: bool(fd, "paystackEnabled"), flutterwaveEnabled: bool(fd, "flutterwaveEnabled"), defaultProvider: z.enum(["PAYSTACK", "FLUTTERWAVE"]).parse(str(fd, "defaultProvider")), paymentWindowMinutes: Math.round(num(fd, "paymentWindowMinutes", 10, 1440, "Payment window")) };
    if (!patch.paystackEnabled && !patch.flutterwaveEnabled) throw new AppError("Keep at least one payment gateway enabled, otherwise customers cannot pay.");
    await updateSetting("payments", patch, actor.id);
    await updateSetting("tax", { ratePercent: num(fd, "ratePercent", 0, 50, "Tax rate"), pricesIncludeTax: bool(fd, "pricesIncludeTax"), label: str(fd, "taxLabel").slice(0, 20) || "VAT" }, actor.id);
    await audit({ actorId: actor.id, action: "settings.payments", entityType: "settings", entityId: "payments", metadata: patch });
    revalidatePath("/", "layout");
    return { message: "Payment and tax settings saved" };
  });
}

export async function saveNotificationSettingsAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("settings.manage");
    const email = (k: string) => {
      const v = str(fd, k);
      if (v && !z.string().email().safeParse(v).success) throw new AppError("Enter a valid email address for staff alerts.");
      return v;
    };
    const templates: Record<string, { subject?: string; intro?: string }> = {};
    for (const key of fd.getAll("templateKey").map(String)) {
      const subject = str(fd, `subject:${key}`).slice(0, 200), intro = str(fd, `intro:${key}`).slice(0, 1500);
      if (subject || intro) templates[key] = { ...(subject ? { subject } : {}), ...(intro ? { intro } : {}) };
    }
    await updateSetting("notifications", { lowStockEmail: email("lowStockEmail"), newOrderEmail: email("newOrderEmail"), emailEnabled: bool(fd, "emailEnabled"), whatsappEnabled: bool(fd, "whatsappEnabled"), templates }, actor.id);
    await audit({ actorId: actor.id, action: "settings.notifications", entityType: "settings", entityId: "notifications" });
    return { message: "Notification settings saved" };
  });
}

/* ───────────────────────────── Procurement ───────────────────────────── */

export async function createSupplierAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("inventory.manage");
    await createSupplier({
      name: str(fd, "name"),
      contactName: optStr(fd, "contactName"),
      email: optStr(fd, "email"),
      phone: optStr(fd, "phone"),
      address: optStr(fd, "address"),
      leadTimeDays: optInt(fd, "leadTimeDays") ?? undefined,
      paymentTerms: optStr(fd, "paymentTerms"),
      notes: optStr(fd, "notes"),
    }, actor.id);
    revalidatePath("/admin/suppliers");
    return { message: "Supplier created" };
  });
}

export async function createWarehouseAction(_p: S, fd: FormData): Promise<S> {
  return runAction(async () => {
    const actor = await requirePermission("inventory.manage");
    await createWarehouse({
      name: str(fd, "name"),
      code: str(fd, "code"),
      address: optStr(fd, "address"),
      city: optStr(fd, "city"),
      state: optStr(fd, "state"),
      isDefault: bool(fd, "isDefault"),
    }, actor.id);
    revalidatePath("/admin/suppliers");
    revalidatePath("/admin/inventory");
    return { message: "Warehouse created" };
  });
}
