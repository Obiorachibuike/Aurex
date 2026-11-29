import { NextResponse } from "next/server";
import { getCurrentUser } from "@/lib/auth/session";
import { getRequestReferenceId } from "@/lib/http";
import { hasPermission } from "@/services/auth";
import { getSystemHealth } from "@/services/health";

export const dynamic = "force-dynamic";

/**
 * Operational health & readiness endpoint (`GET /api/health`).
 * - `?mode=live` checks process liveness only.
 * - Default (`?mode=ready`) checks PostgreSQL connectivity, query execution, schema tables,
 *   migrations, RBAC roles, auth secret validity, and external integration configuration.
 * - Authenticated staff with `settings.manage` receive extended admin diagnostics (never secret values).
 */
export async function GET(req: Request) {
  const referenceId = getRequestReferenceId(req);
  const url = new URL(req.url);
  const mode = url.searchParams.get("mode") === "live" ? "live" : "ready";

  let includeAdminDetails = false;
  if (mode === "ready") {
    try {
      const user = await getCurrentUser();
      includeAdminDetails = hasPermission(user, "settings.manage");
    } catch {
      includeAdminDetails = false;
    }
  }

  const report = await getSystemHealth({ mode, includeAdminDetails, referenceId });
  const httpStatus = report.status === "unhealthy" ? 503 : 200;

  return NextResponse.json(report, {
    status: httpStatus,
    headers: {
      "X-Reference-Id": report.referenceId,
      "Cache-Control": "no-store",
    },
  });
}
