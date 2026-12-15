import { NextResponse } from "next/server";
import { verifyWhatsAppWebhookToken, processWhatsAppWebhook, processOpenWAWebhook } from "@/services/whatsapp/service";
import { reportError } from "@/lib/monitoring";
import { redactSensitiveText } from "@/lib/errors";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Meta webhook verification handshake. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge");
  if (await verifyWhatsAppWebhookToken(mode, token)) {
    return new NextResponse(challenge ?? "", { status: 200, headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" } });
  }
  return NextResponse.json({ success: false, error: { code: "WHATSAPP_WEBHOOK_VERIFY_FAILED", message: "Webhook verification failed." } }, { status: 403 });
}

/** Verified, idempotent inbound WhatsApp messages and delivery receipts. */
export async function POST(req: Request) {
  try {
    const raw = await req.text();
    if (raw.length > 1_000_000) return NextResponse.json({ success: false, error: { code: "PAYLOAD_TOO_LARGE", message: "Webhook payload too large." } }, { status: 413 });
    const openwaSignature = req.headers.get("x-openwa-signature");
    let openwa = Boolean(openwaSignature);
    if (!openwa) {
      try {
        const probe = JSON.parse(raw) as { event?: string; sessionId?: string };
        openwa = typeof probe.event === "string" && typeof probe.sessionId === "string";
      } catch {
        openwa = false;
      }
    }
    const result = openwa ? await processOpenWAWebhook(raw, openwaSignature) : await processWhatsAppWebhook(raw, req.headers.get("x-hub-signature-256"));
    if (result.error === "Invalid signature") {
      return NextResponse.json({ success: false, error: { code: "WHATSAPP_SIGNATURE_INVALID", message: "Webhook signature verification failed." } }, { status: 401 });
    }
    return NextResponse.json({ success: true, received: result.received, ignored: result.ignored ?? false, eventId: result.eventKey ?? null }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    reportError(e, { scope: "api.whatsapp.webhook" });
    return NextResponse.json({ success: false, error: { code: "WHATSAPP_WEBHOOK_ERROR", message: redactSensitiveText(e instanceof Error ? e.message : "Webhook failed").slice(0, 300) } }, { status: 500 });
  }
}
