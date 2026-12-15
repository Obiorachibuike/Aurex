import { and, eq, isNull } from "drizzle-orm";
import { db } from "@/db";
import { whatsappTemplates } from "@/db/schema";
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

function openwaBase(account: ResolvedWhatsAppAccount): string {
  const raw = (account.baseUrl ?? "").trim().replace(/\/+$/, "");
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new AppError("OpenWA base URL is invalid.", "OPENWA_URL_INVALID", 503);
  }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new AppError("OpenWA base URL must be an HTTP(S) URL without embedded credentials.", "OPENWA_URL_INVALID", 503);
  }
  return raw;
}

async function openwaRequest<T>(account: ResolvedWhatsAppAccount, path: string, init?: RequestInit): Promise<T> {
  if (!account.apiKey) throw new AppError("OpenWA API key is not configured.", "OPENWA_NOT_CONFIGURED", 503);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 20_000);
  try {
    const res = await fetch(`${openwaBase(account)}${path}`, {
      ...init,
      headers: { "X-API-Key": account.apiKey, "Content-Type": "application/json", ...(init?.headers ?? {}) },
      cache: "no-store",
      signal: controller.signal,
    });
    const text = await res.text();
    let body: unknown = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = null; }
    if (!res.ok) {
      const message = (body as { message?: string; error?: string } | null)?.message ?? (body as { error?: string } | null)?.error ?? `OpenWA responded ${res.status}`;
      throw new WhatsAppApiError(String(message).slice(0, 300), res.status, res.status === 429 || res.status >= 500);
    }
    return body as T;
  } catch (e) {
    if (e instanceof WhatsAppApiError || e instanceof AppError) throw e;
    if (e instanceof Error && e.name === "AbortError") throw new WhatsAppApiError("OpenWA timed out.", 504, true);
    throw new WhatsAppApiError("Could not reach the OpenWA gateway.", 502, true);
  } finally {
    clearTimeout(timeout);
  }
}

function openwaChatId(to: string): string {
  const digits = normalizeWhatsAppPhone(to);
  return `${digits}@c.us`;
}

async function openwaSendText(account: ResolvedWhatsAppAccount, to: string, body: string): Promise<WhatsAppSendResult> {
  const chatId = openwaChatId(to);
  const text = body.slice(0, 4096);
  try {
    const result = await openwaRequest<{ messageId?: string; id?: string; timestamp?: number }>(account, `/sessions/${encodeURIComponent(account.sessionId ?? "")}/messages/send-text`, {
      method: "POST",
      body: JSON.stringify({ chatId, text }),
    });
    return { messageId: result.messageId ?? result.id ?? null, response: result as Record<string, unknown> };
  } catch (e) {
    // Compatibility with the earlier OpenWA Easy API (`/api/messages/sendText`) when a
    // self-hosted deployment uses that gateway generation. Only fallback on a missing route.
    if (!(e instanceof WhatsAppApiError) || ![404, 405].includes(e.status)) throw e;
    const result = await openwaRequest<{ success?: boolean; data?: string; messageId?: string }>(account, `/messages/sendText`, {
      method: "POST",
      body: JSON.stringify({ to: chatId, content: text }),
    });
    return { messageId: result.messageId ?? (typeof result.data === "string" ? result.data : null), response: result as Record<string, unknown> };
  }
}

async function openwaTemplateText(account: ResolvedWhatsAppAccount, input: { name: string; language: string; bodyParameters?: string[] }): Promise<string> {
  const [template] = await db
    .select({ body: whatsappTemplates.body, components: whatsappTemplates.components })
    .from(whatsappTemplates)
    .where(
      and(
        account.id ? eq(whatsappTemplates.accountId, account.id) : isNull(whatsappTemplates.accountId),
        eq(whatsappTemplates.name, input.name),
        eq(whatsappTemplates.language, input.language),
        eq(whatsappTemplates.status, "APPROVED"),
      ),
    )
    .limit(1);
  if (!template) throw new AppError("The OpenWA template is not approved in AVALON.", "WHATSAPP_TEMPLATE_NOT_APPROVED", 409);
  let body = template.body;
  if (!body) {
    const textComponent = (template.components as { type?: string; text?: string }[]).find((component) => component.type === "BODY" || component.type === "body");
    body = textComponent?.text ?? "";
  }
  if (!body) throw new AppError("The OpenWA template has no message body.", "WHATSAPP_TEMPLATE_EMPTY", 409);
  for (const [index, parameter] of (input.bodyParameters ?? []).entries()) body = body.replace(new RegExp(`\\{\\{${index + 1}\\}\\}`, "g"), parameter);
  return body;
}

export async function sendTextMessage(account: ResolvedWhatsAppAccount, to: string, body: string): Promise<WhatsAppSendResult> {
  if (account.provider === "OPENWA") return openwaSendText(account, to, body);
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
  if (account.provider === "OPENWA") {
    const body = await openwaTemplateText(account, { name: input.name, language: input.language, bodyParameters: input.bodyParameters });
    return openwaSendText(account, input.to, body);
  }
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
  if (account.provider === "OPENWA") {
    const result = await openwaRequest<{ id?: string; status?: string; state?: string; ready?: boolean; name?: string }>(account, `/sessions/${encodeURIComponent(account.sessionId ?? "")}`);
    const state = String(result.status ?? result.state ?? "unknown").toLowerCase();
    return { connected: result.ready === true || state === "ready", provider: "OPENWA", id: result.id ?? account.sessionId, status: state, checkedAt: new Date().toISOString() };
  }
  const result = await graph<{ id?: string; display_phone_number?: string; verified_name?: string; quality_rating?: string }>(account, `${account.phoneNumberId}?fields=id,display_phone_number,verified_name,quality_rating`);
  return { connected: true, id: result.id ?? account.phoneNumberId, displayPhoneNumber: result.display_phone_number ?? null, verifiedName: result.verified_name ?? null, qualityRating: result.quality_rating ?? null, checkedAt: new Date().toISOString() };
}

export type RemoteTemplate = { id?: string; name: string; language: string; status: string; category?: string; components?: unknown[]; rejected_reason?: string };

export async function fetchRemoteTemplates(account: ResolvedWhatsAppAccount): Promise<RemoteTemplate[]> {
  if (account.provider === "OPENWA") {
    const rows = await db
      .select({ name: whatsappTemplates.name, language: whatsappTemplates.language, status: whatsappTemplates.status, category: whatsappTemplates.category, components: whatsappTemplates.components })
      .from(whatsappTemplates)
      .where(account.id ? eq(whatsappTemplates.accountId, account.id) : isNull(whatsappTemplates.accountId))
      .limit(500);
    return rows.map((row) => ({ name: row.name, language: row.language, status: row.status, category: row.category, components: row.components as unknown[] }));
  }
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
