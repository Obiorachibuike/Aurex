import { NextResponse } from "next/server";
import { unsubscribeByToken } from "@/services/crm";
import { AppError } from "@/lib/errors";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const token = new URL(req.url).searchParams.get("token") ?? "";
  try {
    const result = await unsubscribeByToken(token);
    return new NextResponse(`<!doctype html><html><head><meta name="viewport" content="width=device-width"><title>Unsubscribed</title></head><body style="font-family:Arial;background:#0b0b0b;color:#eee;padding:40px"><h1>Preferences updated</h1><p>You have been unsubscribed from AVALON ${result.channel === "WHATSAPP" ? "WhatsApp marketing" : "marketing email"}. Transactional order updates may still be sent where permitted.</p><p><a style="color:#d4af37" href="/">Return to AVALON</a></p></body></html>`, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  } catch (e) {
    const error = e instanceof AppError ? e.message : "This unsubscribe link is invalid.";
    return new NextResponse(`<!doctype html><html><body style="font-family:Arial;padding:40px"><h1>Could not update preferences</h1><p>${error.replace(/[<>&]/g, "")}</p></body></html>`, { status: 400, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  }
}
