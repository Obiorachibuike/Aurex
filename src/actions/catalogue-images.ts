"use server";

import { revalidatePath } from "next/cache";
import { bool, optStr, runAction, str, uuidOrNull, type ActionState } from "@/lib/action";
import { requirePermission } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { enforceRateLimit } from "@/lib/rate-limit";
import { clearCatalogCache } from "@/services/catalog";
import { addImageToProductByLookup, decideCatalogueImage, matchCatalogueImageToProduct, regenerateCatalogueImage } from "@/services/catalogue-images";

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
