"use server";

import { revalidatePath } from "next/cache";
import { bool, kobo, optInt, optStr, runAction, str, uuidOrNull, type ActionState } from "@/lib/action";
import { requirePermission } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { enforceRateLimit } from "@/lib/rate-limit";
import { clearCatalogCache } from "@/services/catalog";
import {
  addImageToProductByLookup,
  bulkCreateMissingProducts,
  createProductForCatalogueImage,
  decideCatalogueImage,
  matchCatalogueImageToProduct,
  regenerateCatalogueImage,
  setCatalogueImageName,
} from "@/services/catalogue-images";

const refresh = () => {
  clearCatalogCache();
  revalidatePath("/", "layout");
};

/** One or several SKUs: the ticked boxes of the page, or a card's own button. */
export async function decideCatalogueImageAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    const skus = [...new Set(fd.getAll("sku").map(String))].slice(0, 50);
    if (!skus.length) throw new AppError("Tick at least one image first.", "NOTHING_SELECTED", 400);
    const status = str(fd, "decision") === "REJECTED" ? "REJECTED" : "APPROVED";
    let added = 0;
    try {
      for (const sku of skus) if ((await decideCatalogueImage(sku, status, actor.id, optStr(fd, "note"))).onProduct) added++;
    } finally {
      refresh();
    }
    if (status === "REJECTED") return { message: "Image rejected" };
    const waiting = skus.length - added;
    return { message: `${skus.length === 1 ? "Image" : `${skus.length} images`} approved${waiting ? `. ${waiting === skus.length ? "Not" : `${waiting} not`} shown yet: import the product, then choose Add to product.` : ""}` };
  }, { scope: "admin.catalogue-images", audience: "admin" });
}

export async function regenerateCatalogueImageAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await enforceRateLimit(`catalogue-image:${actor.id}`, 60, 600);
    const photo = fd.get("photo");
    await regenerateCatalogueImage({ sku: str(fd, "sku"), title: str(fd, "title"), specs: str(fd, "specs"), lightPart: bool(fd, "lightPart"), photo: photo instanceof File && photo.size ? photo : null, actorId: actor.id });
    refresh();
    return { message: "New version made. Check it under Not confirmed, then approve it." };
  }, { scope: "admin.catalogue-images", audience: "admin" });
}

/** Attaches an uploaded photo to a product found by name/SKU lookup on the Image Review page. */
export async function addProductImageByLookupAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await enforceRateLimit(`catalogue-image-add:${actor.id}`, 60, 600);
    const productId = uuidOrNull(fd, "productId");
    if (!productId) throw new AppError("Missing product.", "PRODUCT_ID_MISSING", 400);
    const photo = fd.get("photo");
    if (!(photo instanceof File) || !photo.size) throw new AppError("Choose a photo to add.", "UPLOAD_FILE_MISSING", 400);
    await addImageToProductByLookup({ productId, photo, alt: optStr(fd, "alt"), actorId: actor.id });
    refresh();
    return { message: "Image added to the product." };
  }, { scope: "admin.catalogue-images", audience: "admin" });
}

/** Matches a review item to a product in the shop by hand (empty productId unmatches). */
export async function matchCatalogueImageAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await enforceRateLimit(`catalogue-image-match:${actor.id}`, 60, 600);
    const sku = str(fd, "sku");
    if (!sku) throw new AppError("Missing item.", "CATALOGUE_SKU_MISSING", 400);
    const rawProductId = str(fd, "productId");
    const productId = rawProductId ? uuidOrNull(fd, "productId") : null;
    if (rawProductId && !productId) throw new AppError("Missing product.", "PRODUCT_ID_MISSING", 400);
    const result = await matchCatalogueImageToProduct({ sku, productId, actorId: actor.id });
    refresh();
    return {
      message: productId
        ? `Matched to “${result.productName ?? "product"}”. Approve the image to add it there.`
        : "Match removed — this item is back to its SKU product (if any).",
    };
  }, { scope: "admin.catalogue-images", audience: "admin" });
}

/** Sets (or clears) the staff-edited name so the card can find its shop product by name + category. */
export async function editCatalogueImageNameAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await enforceRateLimit(`catalogue-image-rename:${actor.id}`, 60, 600);
    const sku = str(fd, "sku");
    if (!sku) throw new AppError("Missing item.", "CATALOGUE_SKU_MISSING", 400);
    const result = await setCatalogueImageName({ sku, name: str(fd, "name"), actorId: actor.id });
    refresh();
    return {
      message: result.matchedProductName
        ? `Name saved — now matches “${result.matchedProductName}” in the shop.`
        : "Name saved. Still no product with this name + category — check the spelling or create the product below.",
    };
  }, { scope: "admin.catalogue-images", audience: "admin" });
}

/** Creates the shop product for an item that matches nothing yet, linked so approval publishes onto it. */
export async function createProductForCatalogueImageAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await enforceRateLimit(`catalogue-image-create:${actor.id}`, 60, 600);
    const sku = str(fd, "sku");
    if (!sku) throw new AppError("Missing item.", "CATALOGUE_SKU_MISSING", 400);
    const name = str(fd, "name");
    if (!name) throw new AppError("Enter a product name.", "PRODUCT_NAME_REQUIRED", 400);
    const categoryId = uuidOrNull(fd, "categoryId");
    if (!categoryId) throw new AppError("Choose the category this product belongs to.", "CATEGORY_REQUIRED", 400);
    const price = kobo(fd, "retailPrice");
    if (price === null || Number.isNaN(price) || price <= 0) throw new AppError("Enter a retail price in Naira above ₦0.", "INVALID_PRICE", 400);
    const compareAtPrice = kobo(fd, "compareAtPrice");
    if (compareAtPrice !== null && (Number.isNaN(compareAtPrice) || compareAtPrice <= 0)) throw new AppError("Enter the price before in Naira above ₦0, or leave it blank.", "INVALID_PRICE", 400);
    const quantity = optInt(fd, "quantity");
    if (quantity !== null && quantity < 0) throw new AppError("Quantity cannot be negative.", "INVALID_QUANTITY", 400);
    const result = await createProductForCatalogueImage({ sku, name, categoryId, brandId: uuidOrNull(fd, "brandId"), status: str(fd, "status") === "DRAFT" ? "DRAFT" : "ACTIVE", compareAtPriceMinor: compareAtPrice, quantity: quantity ?? 0, variantSku: str(fd, "variantSku") || sku, retailPriceMinor: price, actorId: actor.id });
    refresh();
    return { message: result.status === "ACTIVE" ? `“${result.name}” created in ${result.categoryName} and is live. Approve the image to add it.` : `“${result.name}” created in ${result.categoryName} as a draft. Approve the image to add it.` };
  }, { scope: "admin.catalogue-images", audience: "admin" });
}

/**
 * Bulk create: one price + category (and optional brand) for every card in
 * the current queue scope (category filter / search, passed as hidden
 * fields) that still has no shop product. Products are live unless staff
 * chose the draft status. The result names the skips and why.
 */
export async function bulkCreateProductsAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await enforceRateLimit(`catalogue-image-bulk-create:${actor.id}`, 10, 600);
    const categoryId = uuidOrNull(fd, "categoryId");
    if (!categoryId) throw new AppError("Choose the category the new products belong to.", "CATEGORY_REQUIRED", 400);
    const price = kobo(fd, "retailPrice");
    if (price === null || Number.isNaN(price) || price <= 0) throw new AppError("Enter a retail price in Naira above ₦0.", "INVALID_PRICE", 400);
    const compareAtPrice = kobo(fd, "compareAtPrice");
    if (compareAtPrice !== null && (Number.isNaN(compareAtPrice) || compareAtPrice <= 0)) throw new AppError("Enter the price before in Naira above ₦0, or leave it blank.", "INVALID_PRICE", 400);
    const quantity = optInt(fd, "quantity");
    if (quantity !== null && quantity < 0) throw new AppError("Quantity cannot be negative.", "INVALID_QUANTITY", 400);
    const status = str(fd, "status") === "DRAFT" ? "DRAFT" : "ACTIVE";
    const { created, skipped } = await bulkCreateMissingProducts({
      retailPriceMinor: price,
      categoryId,
      brandId: uuidOrNull(fd, "brandId"),
      compareAtPriceMinor: compareAtPrice,
      quantity: quantity ?? 0,
      status,
      catalogueCategory: optStr(fd, "queueCategory"),
      q: optStr(fd, "queueQ"),
      actorId: actor.id,
    });
    refresh();
    const skipNote = skipped.length
      ? ` Skipped ${skipped.length}: ${skipped.slice(0, 5).map((s) => `${s.sku} — ${s.reason}`).join("; ")}${skipped.length > 5 ? `; and ${skipped.length - 5} more` : ""}.`
      : "";
    return { message: `Created ${created.length} product${created.length === 1 ? "" : "s"}${status === "DRAFT" ? " as drafts" : " (live)"}.${skipNote}` };
  }, { scope: "admin.catalogue-images", audience: "admin" });
}
