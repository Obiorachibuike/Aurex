import { requirePermission } from "@/lib/auth/session";
import { readProgress, readSourcePhoto } from "@/lib/catalogue-image/research";
import { sniffImageType } from "@/lib/cloudinary";
import { AppError } from "@/lib/errors";
import { jsonError } from "@/lib/http";

/** Staff-only: the original photo behind a catalogue image, for comparison during review. */
export async function GET(req: Request) {
  try {
    await requirePermission("products.manage");
    const sku = new URL(req.url).searchParams.get("sku");
    const photo = readSourcePhoto(readProgress().find((r) => r.sku === sku)?.sourceFile ?? "");
    const type = photo && sniffImageType(photo);
    if (!photo || !type) throw new AppError("There is no saved photo for this product.", "NOT_FOUND", 404);
    return new Response(new Uint8Array(photo), { headers: { "Content-Type": type, "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" } });
  } catch (e) {
    return jsonError(e, "admin.catalogue-image.source", { req, audience: "admin" });
  }
}
