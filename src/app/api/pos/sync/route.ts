import { z } from "zod";
import { parseJsonBody } from "@/lib/auth/route-handler";
import { getCurrentSession } from "@/lib/auth/session";
import { AppError, ForbiddenError, UnauthorizedError } from "@/lib/errors";
import { isSameOrigin, jsonError } from "@/lib/http";
import { rateLimit } from "@/lib/rate-limit";
import { hasPermission } from "@/services/auth";
import { offlineSyncBatchSchema, syncOfflineTransactions } from "@/services/pos-offline";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Offline POS synchronisation endpoint.
 *
 * Requires an active staff session with `pos.checkout`. An expired session returns 401 with
 * `AUTH_SESSION_EXPIRED` so the device keeps its queue and retries after the cashier signs in
 * again — a queued sale is never dropped.
 */
export async function POST(req: Request) {
  try {
    if (!isSameOrigin(req)) throw new ForbiddenError("Cross-site POS sync requests are not allowed.", "CSRF_REJECTED");
    const session = await getCurrentSession();
    if (session.status === "expired") {
      throw new UnauthorizedError("Your POS session has expired. Sign in again and the queued sales will synchronize.", "AUTH_SESSION_EXPIRED");
    }
    if (session.status !== "active") throw new UnauthorizedError();
    if (!hasPermission(session.user, "pos.checkout")) {
      throw new ForbiddenError(`Your role (${session.user.roleName}) cannot complete POS sales.`, "POS_FORBIDDEN");
    }

    const body = await parseJsonBody(req);
    const parsed = offlineSyncBatchSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError(`Sync payload rejected: ${parsed.error.issues[0]?.message ?? "invalid format"}`, "OFFLINE_SYNC_PAYLOAD_INVALID", 400);
    }

    const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
    const limit = await rateLimit(`pos-sync:${session.user.id}`, 60, 60);
    if (!limit.allowed) throw new AppError("Too many sync requests. The queue will retry automatically.", "RATE_LIMITED", 429, undefined, { retryable: true, category: "RATE_LIMIT" });
    void ip;

    const outcome = await syncOfflineTransactions(parsed.data, {
      id: session.user.id,
      name: session.user.name,
      canDiscount: hasPermission(session.user, "orders.manage") || hasPermission(session.user, "marketing.manage"),
    });

    return Response.json(
      {
        success: true,
        accepted: outcome.accepted,
        duplicates: outcome.duplicates,
        failed: outcome.failed,
        conflicts: outcome.conflicts,
        results: outcome.results,
        pending: outcome.pending,
      },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return jsonError(e, "pos.sync", { req, audience: "admin" });
  }
}

export const bodySchema = z.object({});
