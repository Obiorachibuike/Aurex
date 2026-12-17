import { NextResponse } from "next/server";
import { requirePermission } from "@/lib/auth/session";
import { cloudinaryConfigured, uploadProductImage } from "@/lib/cloudinary";
import { AppError, EnvConfigurationError, ForbiddenError } from "@/lib/errors";
import { getRequestReferenceId, isSameOrigin, jsonError } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { audit } from "@/services/audit";

export const maxDuration = 60;

/** Staff-only product image upload. Type and size are validated server-side before Cloudinary sees the file. */
export async function POST(req: Request) {
  const referenceId = getRequestReferenceId(req);
  try {
    if (!isSameOrigin(req)) {
      throw new ForbiddenError("Cross-site upload requests are not allowed.", "CSRF_REJECTED", { referenceId });
    }
    const actor = await requirePermission("products.manage");
    const brandingUpload = new URL(req.url).searchParams.get("purpose") === "branding";
    if (brandingUpload && actor.roleKey !== "super_admin") throw new ForbiddenError("Only the Super Administrator can upload the global AVALON logo.", "BRANDING_FORBIDDEN", { referenceId });
    await enforceRateLimit(`upload:${actor.id}`, 60, 600);
    if (!cloudinaryConfigured()) {
      throw new EnvConfigurationError(
        "Direct image uploads are not configured on this server.",
        "ENV_CLOUDINARY_UNCONFIGURED",
        503,
        {
          description: "CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET are required for file uploads.",
          action: "Configure Cloudinary credentials in environment variables, or paste an https:// image URL directly.",
          referenceId,
        },
      );
    }
    const file = (await req.formData()).get("file");
    if (!(file instanceof File)) {
      throw new AppError("Choose a JPEG, PNG, or WebP image file to upload.", "UPLOAD_FILE_MISSING", 400, undefined, {
        category: "STORAGE",
        referenceId,
      });
    }
    const result = await uploadProductImage(file, brandingUpload ? "aurex/branding" : "aurex/products");
    await audit({ actorId: actor.id, action: brandingUpload ? "branding.logo.upload" : "image.upload", entityType: brandingUpload ? "brand_asset" : "product_image", entityId: result.publicId });
    return NextResponse.json({ success: true, referenceId, ...result }, { headers: { "X-Reference-Id": referenceId } });
  } catch (e) {
    return jsonError(e, "admin.upload", { req, audience: "admin" });
  }
}
