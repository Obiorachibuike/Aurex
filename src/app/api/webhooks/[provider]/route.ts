import { NextResponse } from "next/server";
import { env } from "@/lib/env";
import { AppError, EnvConfigurationError, NotFoundError } from "@/lib/errors";
import { getRequestReferenceId, jsonError } from "@/lib/http";
import { reportError } from "@/lib/monitoring";
import { dispatchQueuedNotifications } from "@/services/notifications";
import { handleWebhook } from "@/services/payments";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

const PROVIDERS = { paystack: "PAYSTACK", flutterwave: "FLUTTERWAVE" } as const;

/**
 * Payment gateway webhooks. The raw body is verified against the provider signature, stored
 * once (idempotent), and the payment is then re-verified server-to-server before any order
 * changes. A 5xx tells the gateway to retry; duplicates are acknowledged with 200.
 */
export async function POST(req: Request, { params }: { params: Promise<{ provider: string }> }) {
  const referenceId = getRequestReferenceId(req);
  try {
    const rawProvider = (await params).provider?.toLowerCase();
    const provider = PROVIDERS[rawProvider as keyof typeof PROVIDERS];
    if (!provider) {
      throw new NotFoundError(`Unsupported payment webhook provider "${rawProvider ?? ""}".`, "PAYMENT_PROVIDER_UNKNOWN", {
        description: "Only /api/webhooks/paystack and /api/webhooks/flutterwave are supported.",
        action: "Check the webhook URL configured in your payment provider dashboard.",
        referenceId,
      });
    }

    if (provider === "PAYSTACK" && !env.paystack.secretKey) {
      throw new EnvConfigurationError(
        "Paystack webhook secret is not configured.",
        "ENV_PAYSTACK_SECRET_KEY_MISSING",
        503,
        {
          retryable: true,
          description: "PAYSTACK_SECRET_KEY is missing on the server, so Paystack webhook signatures cannot be verified.",
          action: "Set PAYSTACK_SECRET_KEY in your deployment environment variables.",
          referenceId,
        },
      );
    }
    if (provider === "FLUTTERWAVE" && !env.flutterwave.webhookHash) {
      throw new EnvConfigurationError(
        "Flutterwave webhook hash is not configured.",
        "ENV_FLUTTERWAVE_WEBHOOK_HASH_MISSING",
        503,
        {
          retryable: true,
          description: "FLUTTERWAVE_WEBHOOK_HASH is missing on the server, so Flutterwave webhook deliveries cannot be verified.",
          action: "Set FLUTTERWAVE_WEBHOOK_HASH in your deployment environment variables.",
          referenceId,
        },
      );
    }

    const raw = await req.text();
    if (raw.length > 200_000) {
      throw new AppError("Webhook payload exceeds maximum allowed size (200 KB).", "WEBHOOK_PAYLOAD_TOO_LARGE", 413, undefined, {
        category: "PAYMENT",
        retryable: false,
        referenceId,
      });
    }

    const result = await handleWebhook(provider, raw, req.headers);
    if (result.status === "invalid_signature") {
      throw new AppError(
        "Webhook signature or payload validation failed.",
        "WEBHOOK_SIGNATURE_INVALID",
        401,
        undefined,
        {
          category: "PAYMENT",
          retryable: false,
          description: "The request signature did not match the configured webhook secret or the JSON payload was malformed.",
          action: "Verify the webhook secret/hash matches your payment provider dashboard.",
          referenceId,
        },
      );
    }

    if (result.status === "processed") {
      await dispatchQueuedNotifications(10).catch((e) => reportError(e, { where: "webhook.notify", referenceId }));
    }

    return NextResponse.json(
      { success: true, received: true, status: result.status, outcome: result.outcome ?? null, referenceId },
      { headers: { "X-Reference-Id": referenceId, "Cache-Control": "no-store" } },
    );
  } catch (e) {
    return jsonError(e, "api.webhook", { req });
  }
}
