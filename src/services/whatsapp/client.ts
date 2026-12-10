import { AppError } from "@/lib/errors";
import type { ResolvedWhatsAppAccount } from "./config";

export type WhatsAppSendResult = { messageId: string | null; response: Record<string, unknown> };

export class WhatsAppApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public retryable: boolean,
    public code?: string,
  ) {
    super(message);
    this.name = "WhatsAppApiError";
  }
}

async function graph<T>(account: ResolvedWhatsAppAccount, path: string, init?: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  try {
    const res = await fetch(`https://graph.facebook.com/${account.apiVersion}/${path.replace(/^\//, "")}`, {
      ...init,
      headers: { Authorization: `Bearer ${account.accessToken}`, "Content-Type": "application/json", ...(init?.headers ?? {}) },
      cache: "no-store",
      signal: controller.signal,
    });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (!res.ok) {
      const error = (body as { error?: { message?: string; code?: number; error_subcode?: number; error_user_msg?: string } } | null)?.error;
      const retryable = res.status === 429 || res.status >= 500 || error?.code === 130429 || error?.code === 131048;
      throw new WhatsAppApiError(
        (error?.error_user_msg || error?.message || `WhatsApp API responded ${res.status}`).slice(0, 300),
        res.status,
        retryable,
        error?.code ? String(error.code) : undefined,
      );
    }
    return body as T;
  } catch (e) {
    if (e instanceof WhatsAppApiError) throw e;
    if (e instanceof Error && e.name === "AbortError") throw new WhatsAppApiError("WhatsApp API timed out.", 504, true);
    throw new WhatsAppApiError("Could not reach the WhatsApp API.", 502, true);
  } finally {
    clearTimeout(timeout);
  }
}

export function normalizeWhatsAppPhone(to: string): string {
  let digits = to.replace(/\D/g, "");
  // Meta expects an international E.164-like number without '+'.
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("0")) digits = `234${digits.slice(1)}`;
  return digits;
}

export async function sendTextMessage(account: ResolvedWhatsAppAccount, to: string, body: string): Promise<WhatsAppSendResult> {
  const result = await graph<{ messages?: { id?: string }[] }>(account, `${account.phoneNumberId}/messages`, {
    method: "POST",
    body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to, type: "text", text: { preview_url: false, body: body.slice(0, 4096) } }),
  });
  return { messageId: result.messages?.[0]?.id ?? null, response: result as Record<string, unknown> };
}

export async function sendTemplateMessage(
  account: ResolvedWhatsAppAccount,
  input: { to: string; name: string; language: string; bodyParameters?: string[]; headerParameters?: string[]; buttonParameters?: string[] },
): Promise<WhatsAppSendResult> {
  const components: Record<string, unknown>[] = [];
  if (input.headerParameters?.length) components.push({ type: "header", parameters: input.headerParameters.map((text) => ({ type: "text", text })) });
  if (input.bodyParameters?.length) components.push({ type: "body", parameters: input.bodyParameters.map((text) => ({ type: "text", text })) });
  for (const [index, text] of (input.buttonParameters ?? []).entries()) {
    components.push({ type: "button", sub_type: "url", index: String(index), parameters: [{ type: "text", text }] });
  }
  const result = await graph<{ messages?: { id?: string }[] }>(account, `${account.phoneNumberId}/messages`, {
    method: "POST",
    body: JSON.stringify({ messaging_product: "whatsapp", to: input.to, type: "template", template: { name: input.name, language: { code: input.language }, components } }),
  });
  return { messageId: result.messages?.[0]?.id ?? null, response: result as Record<string, unknown> };
}

export async function getWhatsAppHealth(account: ResolvedWhatsAppAccount): Promise<Record<string, unknown>> {
  const result = await graph<{ id?: string; display_phone_number?: string; verified_name?: string; quality_rating?: string }>(account, `${account.phoneNumberId}?fields=id,display_phone_number,verified_name,quality_rating`);
  return { connected: true, id: result.id ?? account.phoneNumberId, displayPhoneNumber: result.display_phone_number ?? null, verifiedName: result.verified_name ?? null, qualityRating: result.quality_rating ?? null, checkedAt: new Date().toISOString() };
}

export type RemoteTemplate = { id?: string; name: string; language: string; status: string; category?: string; components?: unknown[]; rejected_reason?: string };

export async function fetchRemoteTemplates(account: ResolvedWhatsAppAccount): Promise<RemoteTemplate[]> {
  if (!account.wabaId) throw new AppError("WHATSAPP_BUSINESS_ACCOUNT_ID is required to sync message templates.", "WHATSAPP_WABA_REQUIRED", 400);
  const out: RemoteTemplate[] = [];
  let after: string | null = null;
  for (let page = 0; page < 10; page++) {
    const query: string = `fields=id,name,language,status,category,components,rejected_reason&limit=100${after ? `&after=${encodeURIComponent(after)}` : ""}`;
    const data: { data?: RemoteTemplate[]; paging?: { cursors?: { after?: string } } } = await graph(account, `${account.wabaId}/message_templates?${query}`);
    out.push(...(data.data ?? []));
    after = data.paging?.cursors?.after ?? null;
    if (!after) break;
  }
  return out;
}
