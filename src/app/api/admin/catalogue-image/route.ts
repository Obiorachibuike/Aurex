import { requirePermission } from "@/lib/auth/session";
import { createCatalogueImage } from "@/lib/catalogue-image/compose";
import { parseSpecLine } from "@/lib/catalogue-image/spec-line";
import { sniffImageType } from "@/lib/cloudinary";
import { AppError, ForbiddenError } from "@/lib/errors";
import { getRequestReferenceId, isSameOrigin, jsonError } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";

export const maxDuration = 60;

const MAX_BYTES = 5 * 1024 * 1024;

/** Staff-only: turns one product photo into a finished AVALON catalogue image. Returns the image for review; nothing is stored. */
export async function POST(req: Request) {
  const referenceId = getRequestReferenceId(req);
  try {
    if (!isSameOrigin(req)) throw new ForbiddenError("Cross-site requests are not allowed.", "CSRF_REJECTED", { referenceId });
    const actor = await requirePermission("products.manage");
    await enforceRateLimit(`catalogue-image:${actor.id}`, 60, 600);
    const form = await req.formData();
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) throw new AppError("Choose a product photo.", "UPLOAD_FILE_MISSING", 400);
    if (file.size > MAX_BYTES) throw new AppError("Photos must be 5 MB or smaller.", "FILE_TOO_LARGE", 400);
    const photo = Buffer.from(await file.arrayBuffer());
    if (!sniffImageType(photo)) throw new AppError("Use a JPEG, PNG or WebP photo.", "INVALID_FILE", 400);
    const image = await createCatalogueImage({ photo, title: String(form.get("title") ?? ""), specs: parseSpecLine(String(form.get("specs") ?? "")), format: "webp" });
    return new Response(new Uint8Array(image), { headers: { "Content-Type": "image/webp", "Cache-Control": "no-store", "X-Reference-Id": referenceId } });
  } catch (e) {
    return jsonError(e, "admin.catalogue-image", { req, audience: "admin" });
  }
}
