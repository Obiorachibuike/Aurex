import { getCurrentSession } from "@/lib/auth/session";
import { ForbiddenError, UnauthorizedError } from "@/lib/errors";
import { jsonError } from "@/lib/http";
import { hasPermission } from "@/services/auth";
import { getOfflineCatalog } from "@/services/pos-offline";

export const dynamic = "force-dynamic";

/** Product data a POS device caches so search, barcode scanning and cart maths work offline. */
export async function GET(req: Request) {
  try {
    const session = await getCurrentSession();
    if (session.status !== "active") throw new UnauthorizedError();
    if (!hasPermission(session.user, "pos.access")) throw new ForbiddenError("Your role cannot access the POS.", "POS_FORBIDDEN");

    const url = new URL(req.url);
    const limitRaw = Number(url.searchParams.get("limit") ?? "2000");
    const branchId = url.searchParams.get("branchId");
    const catalog = await getOfflineCatalog({
      branchId: branchId && /^[0-9a-f-]{36}$/i.test(branchId) ? branchId : null,
      limit: Number.isFinite(limitRaw) ? limitRaw : 2000,
    });
    return Response.json(catalog, {
      headers: { "Cache-Control": "no-store", ETag: `"${catalog.revision}"` },
    });
  } catch (e) {
    return jsonError(e, "pos.catalog", { req, audience: "admin" });
  }
}
