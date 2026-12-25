"use server";

import { revalidatePath } from "next/cache";
import { bool, optStr, runAction, str, type ActionState } from "@/lib/action";
import { requirePermission } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { enforceRateLimit } from "@/lib/rate-limit";
import { clearCatalogCache } from "@/services/catalog";
import { decideCatalogueImage, regenerateCatalogueImage } from "@/services/catalogue-images";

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
