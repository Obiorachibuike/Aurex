import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { safeEqual } from "@/lib/crypto";
import { env } from "@/lib/env";
import { EnvConfigurationError, UnauthorizedError } from "@/lib/errors";
import { getRequestReferenceId, jsonError } from "@/lib/http";
import { dispatchQueuedNotifications } from "@/services/notifications";
import { reconcilePayments } from "@/services/payments";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Background worker, triggered by Vercel Cron (see vercel.json) or any scheduler:
 *   GET /api/cron   with   Authorization: Bearer $CRON_SECRET
 * – reconciles pending payments with the gateways and releases expired stock reservations
 * – delivers queued emails / WhatsApp messages
 * – prunes expired sessions, tokens and rate-limit counters
 */
export async function GET(req: Request) {
  const referenceId = getRequestReferenceId(req);
  try {
    const secret = env.cronSecret;
    if (!secret) {
      throw new EnvConfigurationError(
        "Scheduled job secret is not configured.",
        "ENV_CRON_SECRET_MISSING",
        503,
        {
          description: "CRON_SECRET is not set in the server environment.",
          action: "Configure CRON_SECRET in your deployment environment variables.",
          referenceId,
        },
      );
    }
    const given = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
    if (!given || !safeEqual(given, secret)) {
      throw new UnauthorizedError("Invalid or missing cron authorization bearer token.", "CRON_UNAUTHORIZED", {
        description: "The Authorization header did not match the server's CRON_SECRET.",
        action: "Supply 'Authorization: Bearer <CRON_SECRET>' when invoking /api/cron.",
        referenceId,
      });
    }

    const payments = await reconcilePayments();
    const notifications = await dispatchQueuedNotifications(50);
    await db.execute(sql`delete from user_sessions where expires_at < now()`);
    await db.execute(sql`delete from auth_tokens where expires_at < now() - interval '7 days'`);
    await db.execute(sql`delete from rate_limits where reset_at < now() - interval '1 hour'`);

    return NextResponse.json(
      { success: true, ok: true, referenceId, payments, notifications },
      { headers: { "X-Reference-Id": referenceId, "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return jsonError(e, "api.cron", { req, audience: "admin" });
  }
}
