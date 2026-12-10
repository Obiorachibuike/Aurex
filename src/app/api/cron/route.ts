import { NextResponse } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { safeEqual } from "@/lib/crypto";
import { env } from "@/lib/env";
import { EnvConfigurationError, UnauthorizedError } from "@/lib/errors";
import { getRequestReferenceId, jsonError } from "@/lib/http";
import { refreshConfiguredRates } from "@/services/currency-providers";
import { dispatchQueuedNotifications } from "@/services/notifications";
import { reconcilePayments } from "@/services/payments";
import { dispatchWhatsAppQueue } from "@/services/whatsapp/service";
import { detectAbandonedCarts, dispatchDueCampaigns, runMarketingAutomation, sendCartRecoveryReminders } from "@/services/crm";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Background worker, triggered by Vercel Cron (see vercel.json) or any scheduler:
 *   GET /api/cron   with   Authorization: Bearer $CRON_SECRET
 * – reconciles pending payments with the gateways and releases expired stock reservations
 * – delivers queued emails / WhatsApp messages and retries failed sends
 * – queues due scheduled campaigns and runs marketing automation
 * – refreshes international exchange rates when an external provider is configured
 * – prunes expired sessions, tokens and rate-limit counters
 *
 * Vercel's Hobby plan only permits daily cron expressions, so vercel.json uses 03:00 UTC.
 * For tighter payment, messaging and campaign timing, point an external scheduler at this
 * endpoint every 15 minutes with the same bearer secret.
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

    // Optional growth/messaging modules must never break payment reconciliation. Each task
    // reports its own outcome and the next cron run retries any transient failure.
    const [whatsapp, campaigns, abandoned, recovery, automation, currencyRates] = await Promise.allSettled([
      dispatchWhatsAppQueue(50),
      dispatchDueCampaigns(),
      detectAbandonedCarts(),
      sendCartRecoveryReminders(),
      runMarketingAutomation(),
      refreshConfiguredRates(null),
    ]);
    const task = <T,>(r: PromiseSettledResult<T>) => (r.status === "fulfilled" ? r.value : { error: r.reason instanceof Error ? r.reason.message.slice(0, 200) : "failed" });

    await db.execute(sql`delete from user_sessions where expires_at < now()`);
    await db.execute(sql`delete from auth_tokens where expires_at < now() - interval '7 days'`);
    await db.execute(sql`delete from rate_limits where reset_at < now() - interval '1 hour'`);

    return NextResponse.json(
      { success: true, ok: true, referenceId, payments, notifications, whatsapp: task(whatsapp), campaigns: task(campaigns), abandoned: task(abandoned), recovery: task(recovery), automation: task(automation), currencyRates: task(currencyRates) },
      { headers: { "X-Reference-Id": referenceId, "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return jsonError(e, "api.cron", { req, audience: "admin" });
  }
}
