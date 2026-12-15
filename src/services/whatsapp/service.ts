import { and, desc, eq, isNull, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/db";
import { whatsappAccounts, whatsappConsents, whatsappConversations, whatsappMessages, whatsappTemplates, whatsappWebhookEvents } from "@/db/schema";
import { createHmac } from "node:crypto";
import { randomToken, safeEqual } from "@/lib/crypto";
import { AppError } from "@/lib/errors";
import { redactSensitiveText } from "@/lib/errors";
import { reportError } from "@/lib/monitoring";
import { audit } from "../audit";
import { getSetting } from "../settings";
import { encryptWhatsAppSecret, requireWhatsAppAccount, resolveWhatsAppAccount } from "./config";
import { fetchRemoteTemplates, getWhatsAppHealth, normalizeWhatsAppPhone, sendTemplateMessage, sendTextMessage } from "./client";

export const whatsappAccountSchema = z
  .object({
    name: z.string().trim().min(2).max(120),
    provider: z.enum(["META", "OPENWA"]).default("META"),
    phoneNumberId: z.string().trim().max(80).optional().or(z.literal("")),
    wabaId: z.string().trim().max(80).optional().or(z.literal("")),
    displayPhone: z.string().trim().max(40).optional().or(z.literal("")),
    apiVersion: z.string().trim().max(20).default("v23.0"),
    webhookVerifyToken: z.string().trim().max(200).optional().or(z.literal("")),
    accessToken: z.string().trim().max(1000).optional().or(z.literal("")),
    appSecret: z.string().trim().max(500).optional().or(z.literal("")),
    /** OpenWA gateway base URL ending in /api; no username, password or API key belongs in this URL. */
    baseUrl: z.string().trim().url().max(500).optional().or(z.literal("")),
    sessionId: z.string().trim().max(120).optional().or(z.literal("")),
    apiKey: z.string().trim().max(1000).optional().or(z.literal("")),
    webhookSecret: z.string().trim().max(500).optional().or(z.literal("")),
    autoReply: z.boolean().optional(),
    aiAssistant: z.boolean().optional(),
    welcomeMessage: z.string().trim().max(1000).optional(),
    businessHours: z.string().trim().max(200).optional(),
  })
  .superRefine((value, ctx) => {
    if (value.provider === "META") {
      if (!value.phoneNumberId?.trim()) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["phoneNumberId"], message: "Meta Cloud API requires a phone number ID." });
      if (!value.webhookVerifyToken || value.webhookVerifyToken.trim().length < 8) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["webhookVerifyToken"], message: "Meta Cloud API requires a webhook verify token of at least 8 characters." });
    }
    if (value.provider === "OPENWA") {
      if (!value.baseUrl?.trim()) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["baseUrl"], message: "OpenWA base URL is required." });
      if (!value.sessionId?.trim()) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["sessionId"], message: "OpenWA session ID is required." });
    }
  });

export type WebhookProcessResult = { received: boolean; ignored?: boolean; eventKey?: string; error?: string };

function phoneForStorage(raw: string): string {
  const digits = normalizeWhatsAppPhone(raw);
  return digits ? `+${digits}` : raw.trim();
}

function hashPhone(raw: string): string {
  return phoneForStorage(raw).replace(/[^\d]/g, "");
}

export async function createWhatsAppAccount(raw: unknown, actorId: string | null) {
  const v = whatsappAccountSchema.parse(raw);
  const openwa = v.provider === "OPENWA";
  const phoneNumberId = openwa ? `openwa:${v.sessionId!.trim()}` : v.phoneNumberId!.trim();
  if (openwa && v.baseUrl) {
    let parsed: URL;
    try { parsed = new URL(v.baseUrl); } catch { throw new AppError("OpenWA base URL is invalid.", "OPENWA_URL_INVALID", 400); }
    if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password) throw new AppError("OpenWA base URL must be an HTTP(S) URL without embedded credentials.", "OPENWA_URL_INVALID", 400);
  }
  const [row] = await db
    .insert(whatsappAccounts)
    .values({
      name: v.name,
      provider: v.provider,
      phoneNumberId,
      wabaId: v.wabaId || null,
      displayPhone: v.displayPhone || null,
      apiVersion: v.apiVersion,
      webhookVerifyToken: openwa ? (v.webhookVerifyToken || `openwa-${randomToken(16)}`) : v.webhookVerifyToken!,
      baseUrl: v.baseUrl || null,
      sessionId: v.sessionId || null,
      apiKeyEncrypted: openwa && v.apiKey ? encryptWhatsAppSecret(v.apiKey) : null,
      webhookSecretEncrypted: openwa && v.webhookSecret ? encryptWhatsAppSecret(v.webhookSecret) : null,
      accessTokenEncrypted: !openwa && v.accessToken ? encryptWhatsAppSecret(v.accessToken) : null,
      appSecretEncrypted: !openwa && v.appSecret ? encryptWhatsAppSecret(v.appSecret) : null,
      settings: { autoReply: v.autoReply ?? true, aiAssistant: v.aiAssistant ?? false, welcomeMessage: v.welcomeMessage, businessHours: v.businessHours },
      createdBy: actorId,
    })
    .onConflictDoUpdate({
      target: whatsappAccounts.phoneNumberId,
      set: {
        name: v.name,
        provider: v.provider,
        wabaId: v.wabaId || null,
        displayPhone: v.displayPhone || null,
        apiVersion: v.apiVersion,
        webhookVerifyToken: openwa ? (v.webhookVerifyToken || `openwa-${randomToken(16)}`) : v.webhookVerifyToken!,
        baseUrl: v.baseUrl || null,
        sessionId: v.sessionId || null,
        ...(openwa && v.apiKey ? { apiKeyEncrypted: encryptWhatsAppSecret(v.apiKey) } : {}),
        ...(openwa && v.webhookSecret ? { webhookSecretEncrypted: encryptWhatsAppSecret(v.webhookSecret) } : {}),
        ...(!openwa && v.accessToken ? { accessTokenEncrypted: encryptWhatsAppSecret(v.accessToken) } : {}),
        ...(!openwa && v.appSecret ? { appSecretEncrypted: encryptWhatsAppSecret(v.appSecret) } : {}),
        settings: { autoReply: v.autoReply ?? true, aiAssistant: v.aiAssistant ?? false, welcomeMessage: v.welcomeMessage, businessHours: v.businessHours },
      },
    })
    .returning();
  await audit({ actorId, action: "whatsapp.account_saved", entityType: "whatsapp_account", entityId: row!.id, metadata: { provider: v.provider, phoneNumberId, hasToken: Boolean(v.accessToken), hasApiKey: Boolean(v.apiKey), hasWebhookSecret: Boolean(v.webhookSecret) } });
  return { id: row!.id, name: row!.name, phoneNumberId: row!.phoneNumberId, status: row!.status };
}

export async function listWhatsAppAccounts() {
  const rows = await db.select().from(whatsappAccounts).orderBy(desc(whatsappAccounts.createdAt));
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    provider: r.provider,
    phoneNumberId: r.phoneNumberId,
    wabaId: r.wabaId,
    displayPhone: r.displayPhone,
    apiVersion: r.apiVersion,
    baseUrl: r.baseUrl,
    sessionId: r.sessionId,
    isActive: r.isActive,
    status: r.status,
    lastCheckedAt: r.lastCheckedAt,
    lastHealth: r.lastHealth,
    settings: r.settings,
    hasAccessToken: !!r.accessTokenEncrypted,
    hasAppSecret: !!r.appSecretEncrypted,
    hasApiKey: !!r.apiKeyEncrypted,
    hasWebhookSecret: !!r.webhookSecretEncrypted,
  }));
}

export async function testWhatsAppConnection(accountId: string | null, actorId: string | null) {
  const account = await requireWhatsAppAccount(accountId);
  const health = await getWhatsAppHealth(account);
  if (account.id) {
    await db.update(whatsappAccounts).set({ status: "CONNECTED", lastCheckedAt: new Date(), lastHealth: health }).where(eq(whatsappAccounts.id, account.id));
  }
  await audit({ actorId, action: "whatsapp.connection_tested", entityType: "whatsapp_account", entityId: account.id, metadata: { phoneNumberId: account.phoneNumberId, connected: true } });
  return health;
}

export async function verifyWhatsAppWebhookToken(mode: string | null, token: string | null): Promise<boolean> {
  if (mode !== "subscribe" || !token) return false;
  if (process.env.WHATSAPP_VERIFY_TOKEN && safeEqual(token, process.env.WHATSAPP_VERIFY_TOKEN)) return true;
  const [row] = await db.select({ token: whatsappAccounts.webhookVerifyToken }).from(whatsappAccounts).where(eq(whatsappAccounts.webhookVerifyToken, token)).limit(1);
  return !!row;
}

export function verifyWhatsAppSignature(rawBody: string, signatureHeader: string | null, appSecret: string): boolean {
  if (!signatureHeader || !appSecret) return false;
  const given = signatureHeader.replace(/^sha256=/, "");
  const expected = createHmac("sha256", appSecret).update(rawBody).digest("hex");
  return safeEqual(given, expected);
}

export async function setWhatsAppOptOut(phone: string, optOut: boolean, source: "INBOUND" | "ADMIN" | "UNSUBSCRIBE" | "ACCOUNT" = "INBOUND", marketingOnly = false) {
  const normalized = phoneForStorage(phone);
  if (marketingOnly && optOut) {
    await db
      .insert(whatsappConsents)
      .values({ phone: normalized, status: "OPTED_IN", marketingOptIn: false, source })
      .onConflictDoUpdate({ target: whatsappConsents.phone, set: { marketingOptIn: false, source, updatedAt: new Date() } });
    return;
  }
  await db
    .insert(whatsappConsents)
    .values({
      phone: normalized,
      status: optOut ? "OPTED_OUT" : "OPTED_IN",
      marketingOptIn: optOut ? false : undefined,
      source,
      optedInAt: optOut ? null : new Date(),
      optedOutAt: optOut ? new Date() : null,
    })
    .onConflictDoUpdate({
      target: whatsappConsents.phone,
      set: {
        status: optOut ? "OPTED_OUT" : "OPTED_IN",
        ...(optOut ? { marketingOptIn: false, optedOutAt: new Date() } : { optedInAt: new Date(), optedOutAt: null }),
        source,
        updatedAt: new Date(),
      },
    });
}

export async function setWhatsAppMarketingConsent(phone: string, optIn: boolean, source: "CHECKOUT" | "ACCOUNT" | "ADMIN" | "IMPORT" = "ACCOUNT") {
  const normalized = phoneForStorage(phone);
  if (!optIn) {
    // Marketing revocation must not undo a separate STOP/opt-out from service messages.
    await db
      .insert(whatsappConsents)
      .values({ phone: normalized, status: "OPTED_IN", marketingOptIn: false, source })
      .onConflictDoUpdate({ target: whatsappConsents.phone, set: { marketingOptIn: false, source, updatedAt: new Date() } });
    return;
  }
  await db
    .insert(whatsappConsents)
    .values({ phone: normalized, status: "OPTED_IN", marketingOptIn: true, source, optedInAt: new Date() })
    .onConflictDoUpdate({ target: whatsappConsents.phone, set: { status: "OPTED_IN", marketingOptIn: true, source, optedInAt: new Date(), optedOutAt: null, updatedAt: new Date() } });
}

async function consentFor(phone: string) {
  const [row] = await db.select().from(whatsappConsents).where(eq(whatsappConsents.phone, phoneForStorage(phone))).limit(1);
  return row ?? null;
}

export async function canSendWhatsApp(phone: string, kind: "SERVICE" | "MARKETING"): Promise<{ allowed: boolean; reason?: string }> {
  const consent = await consentFor(phone);
  if (consent?.status === "OPTED_OUT") return { allowed: false, reason: "This customer opted out of WhatsApp messages." };
  if (kind === "MARKETING") {
    const settings = await getSetting("whatsappCommerce");
    if (settings.marketingRequiresOptIn && !consent?.marketingOptIn) return { allowed: false, reason: "Marketing consent has not been recorded." };
  }
  return { allowed: true };
}

async function accountForPhone(phoneNumberId: string | null) {
  if (!phoneNumberId) return resolveWhatsAppAccount();
  const [row] = await db.select().from(whatsappAccounts).where(eq(whatsappAccounts.phoneNumberId, phoneNumberId)).limit(1);
  return resolveWhatsAppAccount(row?.id ?? null);
}

async function ensureConversation(input: { accountId: string | null; phone: string; contactName?: string | null; customerId?: string | null }, conn: DbOrTx = db) {
  const phone = phoneForStorage(input.phone);
  const [existing] = await conn
    .select()
    .from(whatsappConversations)
    .where(and(input.accountId ? eq(whatsappConversations.accountId, input.accountId) : isNull(whatsappConversations.accountId), eq(whatsappConversations.phone, phone)))
    .limit(1);
  if (existing) {
    const [updated] = await conn
      .update(whatsappConversations)
      .set({
        ...(input.contactName ? { contactName: input.contactName } : {}),
        ...(input.customerId ? { customerId: input.customerId } : {}),
        status: existing.status === "ARCHIVED" ? "OPEN" : existing.status,
      })
      .where(eq(whatsappConversations.id, existing.id))
      .returning();
    return updated!;
  }
  const [created] = await conn
    .insert(whatsappConversations)
    .values({ accountId: input.accountId, phone, contactName: input.contactName ?? null, customerId: input.customerId ?? null, aiEnabled: true })
    .returning();
  return created!;
}

export function verifyOpenWAWebhookSignature(rawBody: string, signatureHeader: string | null, secret: string): boolean {
  if (!signatureHeader || !secret) return false;
  const given = signatureHeader.replace(/^sha256=/, "");
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  return safeEqual(given, expected);
}

type OpenWAWebhookPayload = {
  event?: string;
  type?: string;
  sessionId?: string;
  idempotencyKey?: string;
  timestamp?: string | number;
  data?: Record<string, unknown>;
};

/**
 * OpenWA signed webhook adapter. Delivery is at-least-once, so idempotencyKey (or the provider
 * message id) is the deduplication key. Session ids map back to the configured gateway account.
 */
export async function processOpenWAWebhook(rawBody: string, signature: string | null): Promise<WebhookProcessResult> {
  let payload: OpenWAWebhookPayload;
  try {
    payload = JSON.parse(rawBody) as OpenWAWebhookPayload;
  } catch {
    return { received: false, error: "Invalid JSON" };
  }
  const data = (payload.data ?? {}) as Record<string, unknown>;
  const sessionId = String(payload.sessionId ?? data.sessionId ?? "").trim();
  if (!sessionId) return { received: false, ignored: true, error: "OpenWA session id is missing" };
  const [row] = await db.select({ id: whatsappAccounts.id }).from(whatsappAccounts).where(and(eq(whatsappAccounts.provider, "OPENWA"), eq(whatsappAccounts.sessionId, sessionId), eq(whatsappAccounts.isActive, true))).limit(1);
  if (!row) return { received: false, ignored: true, error: "No matching OpenWA account" };
  const account = await resolveWhatsAppAccount(row.id);
  if (!account) return { received: false, ignored: true, error: "OpenWA account is inactive or incomplete" };
  if (!account.webhookSecret) return { received: false, error: "OpenWA webhook secret is not configured" };
  if (!verifyOpenWAWebhookSignature(rawBody, signature, account.webhookSecret)) return { received: false, error: "Invalid signature" };

  const event = String(payload.event ?? payload.type ?? "").toLowerCase();
  const text = String(data.body ?? (data.text as { body?: string } | undefined)?.body ?? data.text ?? data.message ?? "");
  const rawFrom = String(data.from ?? data.chatId ?? data.sender ?? data.author ?? "");
  const messageId = String((data.id as { id?: string } | undefined)?.id ?? data.id ?? data.messageId ?? payload.idempotencyKey ?? "");
  const timestampRaw = data.timestamp ?? payload.timestamp;
  const timestamp = typeof timestampRaw === "number" ? new Date(timestampRaw < 10_000_000_000 ? timestampRaw * 1000 : timestampRaw) : timestampRaw ? new Date(String(timestampRaw)) : new Date();
  const idempotency = String(payload.idempotencyKey ?? data.idempotencyKey ?? "");

  if (event.includes("message") && (event.includes("received") || event === "message" || event === "messages.received")) {
    if (!messageId || !rawFrom) return { received: false, error: "OpenWA message payload is incomplete" };
    if (rawFrom.includes("@g.us")) return { received: true, ignored: true };
    const key = idempotency ? `openwa:delivery:${idempotency}` : `openwa:message:${messageId}`;
    const inserted = await db.insert(whatsappWebhookEvents).values({ eventKey: key, kind: "openwa_message", phoneNumberId: account.phoneNumberId, payload: payload as unknown as Record<string, unknown> }).onConflictDoNothing().returning({ id: whatsappWebhookEvents.id });
    if (!inserted.length) return { received: true, eventKey: key };
    try {
      await handleInboundMessage(account, {
        id: messageId,
        from: rawFrom.split("@")[0]!,
        contactName: (data.senderName ?? data.pushName ?? data.notifyName ?? data.contactName ?? null) as string | null,
        timestamp: Number.isNaN(timestamp.getTime()) ? new Date() : timestamp,
        type: String(data.type ?? "text"),
        text,
        raw: data,
      });
      await db.update(whatsappWebhookEvents).set({ processedAt: new Date(), outcome: "processed" }).where(eq(whatsappWebhookEvents.eventKey, key));
      return { received: true, eventKey: key };
    } catch (e) {
      const message = redactSensitiveText(e instanceof Error ? e.message : "Webhook processing failed").slice(0, 500);
      await db.update(whatsappWebhookEvents).set({ error: message }).where(eq(whatsappWebhookEvents.eventKey, key));
      reportError(e, { scope: "whatsapp.openwa.webhook.message", messageId });
      return { received: true, eventKey: key, error: message };
    }
  }

  if (event.includes("ack") || event.includes("receipt") || event.includes("status")) {
    const ackId = String(data.messageId ?? data.id ?? "");
    if (!ackId) return { received: true, ignored: true };
    const key = idempotency ? `openwa:ack:${idempotency}` : `openwa:ack:${ackId}:${String(data.status ?? data.ack ?? "")}`;
    const inserted = await db.insert(whatsappWebhookEvents).values({ eventKey: key, kind: "openwa_status", phoneNumberId: account.phoneNumberId, payload: payload as unknown as Record<string, unknown> }).onConflictDoNothing().returning({ id: whatsappWebhookEvents.id });
    if (!inserted.length) return { received: true, eventKey: key };
    const state = String(data.status ?? data.ack ?? "").toLowerCase();
    const status = state.includes("read") || state === "3" ? "READ" : state.includes("deliver") || state === "2" ? "DELIVERED" : state.includes("sent") || state === "1" ? "SENT" : null;
    if (status) {
      const at = Number.isNaN(timestamp.getTime()) ? new Date() : timestamp;
      await db.update(whatsappMessages).set({ status, ...(status === "READ" ? { readAt: at } : {}), ...(status === "DELIVERED" ? { deliveredAt: at } : {}), ...(status === "SENT" ? { sentAt: at } : {}) }).where(eq(whatsappMessages.waMessageId, ackId));
    }
    await db.update(whatsappWebhookEvents).set({ processedAt: new Date(), outcome: state || "acknowledged" }).where(eq(whatsappWebhookEvents.eventKey, key));
    return { received: true, eventKey: key };
  }

  return { received: true, ignored: true };
}

export async function processWhatsAppWebhook(rawBody: string, signature: string | null): Promise<WebhookProcessResult> {
  const payload = JSON.parse(rawBody) as {
    object?: string;
    entry?: { id?: string; changes?: { field?: string; value?: Record<string, unknown> }[] }[];
  };
  const phoneNumberId = (payload.entry?.[0]?.changes?.[0]?.value as { metadata?: { phone_number_id?: string } } | undefined)?.metadata?.phone_number_id ?? null;
  const account = await accountForPhone(phoneNumberId);
  if (!account) return { received: false, ignored: true, error: "No matching WhatsApp account" };
  if (!verifyWhatsAppSignature(rawBody, signature, account.appSecret)) return { received: false, error: "Invalid signature" };

  let lastKey: string | undefined;
  for (const entry of payload.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const value = change.value as {
        metadata?: { phone_number_id?: string };
        contacts?: { wa_id?: string; profile?: { name?: string } }[];
        messages?: Record<string, unknown>[];
        statuses?: Record<string, unknown>[];
      };
      const contactName = value.contacts?.[0]?.profile?.name ?? null;
      for (const raw of value.messages ?? []) {
        const msg = raw as {
          id: string; from: string; timestamp?: string; type?: string; text?: { body?: string }; button?: { text?: string }; interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } };
          image?: { caption?: string }; document?: { caption?: string; filename?: string };
        };
        const key = `message:${msg.id}`;
        lastKey = key;
        const inserted = await db.insert(whatsappWebhookEvents).values({ eventKey: key, kind: "message", phoneNumberId: value.metadata?.phone_number_id ?? null, payload: raw }).onConflictDoNothing().returning({ id: whatsappWebhookEvents.id });
        if (!inserted.length) continue;
        try {
          await handleInboundMessage(account, {
            id: msg.id,
            from: msg.from,
            contactName,
            timestamp: msg.timestamp ? new Date(Number(msg.timestamp) * 1000) : new Date(),
            type: msg.type ?? "text",
            text: msg.text?.body ?? msg.button?.text ?? msg.interactive?.button_reply?.title ?? msg.interactive?.list_reply?.title ?? msg.image?.caption ?? msg.document?.caption ?? (msg.document?.filename ? `Document: ${msg.document.filename}` : ""),
            raw,
          });
          await db.update(whatsappWebhookEvents).set({ processedAt: new Date(), outcome: "processed" }).where(eq(whatsappWebhookEvents.eventKey, key));
        } catch (e) {
          const message = redactSensitiveText(e instanceof Error ? e.message : "Webhook processing failed").slice(0, 500);
          await db.update(whatsappWebhookEvents).set({ error: message }).where(eq(whatsappWebhookEvents.eventKey, key));
          reportError(e, { scope: "whatsapp.webhook.message", messageId: msg.id });
        }
      }
      for (const raw of value.statuses ?? []) {
        const status = raw as { id: string; status: string; timestamp?: string; recipient_id?: string; errors?: { title?: string; message?: string }[] };
        const key = `status:${status.id}:${status.status}:${status.timestamp ?? ""}`;
        lastKey = key;
        const inserted = await db.insert(whatsappWebhookEvents).values({ eventKey: key, kind: "status", phoneNumberId: value.metadata?.phone_number_id ?? null, payload: raw }).onConflictDoNothing().returning({ id: whatsappWebhookEvents.id });
        if (!inserted.length) continue;
        const at = status.timestamp ? new Date(Number(status.timestamp) * 1000) : new Date();
        const error = status.errors?.[0]?.message ?? status.errors?.[0]?.title ?? null;
        const deliveryStatus = status.status === "read" ? "READ" : status.status === "delivered" ? "DELIVERED" : status.status === "sent" ? "SENT" : status.status === "failed" ? "FAILED" : null;
        await db
          .update(whatsappMessages)
          .set({
            ...(deliveryStatus ? { status: deliveryStatus } : {}),
            ...(status.status === "delivered" ? { deliveredAt: at } : {}),
            ...(status.status === "read" ? { readAt: at } : {}),
            ...(status.status === "sent" ? { sentAt: at } : {}),
            ...(error ? { error: redactSensitiveText(error).slice(0, 500) } : {}),
          })
          .where(eq(whatsappMessages.waMessageId, status.id));
        await db.update(whatsappWebhookEvents).set({ processedAt: new Date(), outcome: status.status }).where(eq(whatsappWebhookEvents.eventKey, key));
      }
    }
  }
  return { received: true, eventKey: lastKey };
}

async function handleInboundMessage(
  account: Awaited<ReturnType<typeof resolveWhatsAppAccount>> & object,
  msg: { id: string; from: string; contactName: string | null; timestamp: Date; type: string; text: string; raw: Record<string, unknown> },
) {
  const phone = phoneForStorage(msg.from);
  const body = msg.text.trim();
  const command = body.toUpperCase();
  if (["STOP", "UNSUBSCRIBE", "OPT OUT", "CANCEL"].includes(command)) await setWhatsAppOptOut(phone, true, "INBOUND");
  if (["START", "UNSTOP", "OPT IN"].includes(command)) await setWhatsAppOptOut(phone, false, "INBOUND");

  const settings = await getSetting("whatsappCommerce");
  const windowHours = settings.serviceWindowHours || 24;
  const [existingConsent] = await db.select().from(whatsappConsents).where(eq(whatsappConsents.phone, phone)).limit(1);
  if (!existingConsent) {
    await db.insert(whatsappConsents).values({ phone, status: "OPTED_IN", marketingOptIn: false, source: "INBOUND", optedInAt: new Date(), lastMessageAt: msg.timestamp });
  } else if (existingConsent.status !== "OPTED_OUT") {
    await db.update(whatsappConsents).set({ lastMessageAt: msg.timestamp }).where(eq(whatsappConsents.id, existingConsent.id));
  }

  const result = await db.transaction(async (tx) => {
    const conversation = await ensureConversation({ accountId: account?.id ?? null, phone, contactName: msg.contactName }, tx);
    const [message] = await tx
      .insert(whatsappMessages)
      .values({
        conversationId: conversation.id,
        accountId: account?.id ?? null,
        direction: "INBOUND",
        waMessageId: msg.id,
        type: msg.type === "text" ? "TEXT" : msg.type === "image" ? "IMAGE" : msg.type === "document" ? "DOCUMENT" : "UNKNOWN",
        body,
        payload: msg.raw,
        status: "RECEIVED",
      })
      .onConflictDoNothing()
      .returning();
    await tx
      .update(whatsappConversations)
      .set({ lastMessageAt: msg.timestamp, lastInboundAt: msg.timestamp, serviceWindowExpiresAt: new Date(msg.timestamp.getTime() + windowHours * 3_600_000), unreadCount: sql`${whatsappConversations.unreadCount} + 1`, status: "OPEN" })
      .where(eq(whatsappConversations.id, conversation.id));
    return { conversation, message: message ?? null };
  });
  if (!result.message) return;

  if (["STOP", "UNSUBSCRIBE", "OPT OUT", "CANCEL"].includes(command)) {
    await sendConversationMessage({ conversationId: result.conversation.id, body: "You have been unsubscribed from AVALON WhatsApp messages. Reply START to opt back in.", kind: "SERVICE", allowOutsideWindow: true, bypassOptOut: true }).catch(() => undefined);
    return;
  }
  if (["START", "UNSTOP", "OPT IN"].includes(command)) {
    await sendConversationMessage({ conversationId: result.conversation.id, body: "You are opted in to AVALON WhatsApp updates.", kind: "SERVICE", allowOutsideWindow: true, bypassOptOut: true }).catch(() => undefined);
    return;
  }
  const settingsRow = account?.id ? await db.select({ settings: whatsappAccounts.settings }).from(whatsappAccounts).where(eq(whatsappAccounts.id, account.id)).limit(1) : [];
  const aiEnabled = settings.aiAssistantEnabled && (settingsRow[0]?.settings?.aiAssistant ?? true) && result.conversation.aiEnabled;
  if (aiEnabled && settings.autoReplyEnabled) {
    try {
      const { generateWhatsAppAssistantReply } = await import("./assistant");
      const reply = await generateWhatsAppAssistantReply({ conversationId: result.conversation.id, phone, text: body });
      if (reply.text) await sendConversationMessage({ conversationId: result.conversation.id, body: reply.text, kind: "SERVICE", aiGenerated: true, payload: { intent: reply.intent, evidence: reply.evidence } });
    } catch (e) {
      reportError(e, { scope: "whatsapp.assistant", conversationId: result.conversation.id });
    }
  }
}

export type SendConversationInput = {
  conversationId: string;
  body?: string;
  kind: "SERVICE" | "MARKETING";
  /** Only for legally required STOP/START confirmations after the customer changed consent. */
  bypassOptOut?: boolean;
  template?: { name: string; language?: string; bodyParameters?: string[]; headerParameters?: string[]; buttonParameters?: string[]; category?: "MARKETING" | "UTILITY" | "AUTHENTICATION" };
  allowOutsideWindow?: boolean;
  aiGenerated?: boolean;
  campaignRecipientId?: string;
  payload?: Record<string, unknown>;
};

/**
 * Queues and immediately attempts an outbound WhatsApp message. Business-initiated sends outside
 * the service window must use an approved template; marketing also requires recorded opt-in.
 */
export async function sendConversationMessage(input: SendConversationInput): Promise<{ id: string; status: string; waMessageId: string | null }> {
  const [conversation] = await db.select().from(whatsappConversations).where(eq(whatsappConversations.id, input.conversationId)).limit(1);
  if (!conversation) throw new AppError("Conversation not found.", "WHATSAPP_CONVERSATION_NOT_FOUND", 404);
  await requireWhatsAppAccount(conversation.accountId);
  if (!input.bypassOptOut) {
    const allowed = await canSendWhatsApp(conversation.phone, input.kind);
    if (!allowed.allowed) throw new AppError(allowed.reason!, "WHATSAPP_SEND_BLOCKED", 409);
  }
  if (input.kind === "MARKETING" && !input.template) throw new AppError("Marketing messages require an approved template.", "WHATSAPP_TEMPLATE_REQUIRED", 400);
  if (input.template) {
    const [template] = await db
      .select()
      .from(whatsappTemplates)
      .where(and(input.template.name ? eq(whatsappTemplates.name, input.template.name) : undefined, eq(whatsappTemplates.language, input.template.language ?? "en"), eq(whatsappTemplates.status, "APPROVED")))
      .limit(1);
    if (!template) throw new AppError("That WhatsApp template is not approved or has not been synced.", "WHATSAPP_TEMPLATE_NOT_APPROVED", 409);
  }
  const inWindow = !!conversation.serviceWindowExpiresAt && conversation.serviceWindowExpiresAt > new Date();
  if (!inWindow && !input.template && !input.allowOutsideWindow) {
    throw new AppError("The 24-hour customer service window has closed. Use an approved template to reply.", "WHATSAPP_TEMPLATE_REQUIRED", 409);
  }
  if (!input.body && !input.template) throw new AppError("Enter a message or select a template.", "WHATSAPP_MESSAGE_EMPTY", 400);

  const [message] = await db
    .insert(whatsappMessages)
    .values({
      conversationId: conversation.id,
      accountId: conversation.accountId,
      direction: "OUTBOUND",
      type: input.template ? "TEMPLATE" : "TEXT",
      body: input.body ?? input.template?.bodyParameters?.join(" ") ?? "",
      templateName: input.template?.name ?? null,
      templateLanguage: input.template?.language ?? "en",
      payload: { ...(input.payload ?? {}), template: input.template ?? null },
      status: "QUEUED",
      aiGenerated: input.aiGenerated ?? false,
      campaignRecipientId: input.campaignRecipientId ?? null,
      nextRetryAt: new Date(),
    })
    .returning();
  await db.update(whatsappConversations).set({ lastMessageAt: new Date(), status: "PENDING" }).where(eq(whatsappConversations.id, conversation.id));
  const result = await attemptWhatsAppMessage(message!.id);
  return { id: message!.id, status: result.status, waMessageId: result.waMessageId };
}

async function attemptWhatsAppMessage(id: string): Promise<{ status: string; waMessageId: string | null }> {
  const [message] = await db.select().from(whatsappMessages).where(eq(whatsappMessages.id, id)).limit(1);
  if (!message) throw new AppError("Message not found.", "WHATSAPP_MESSAGE_NOT_FOUND", 404);
  if (message.direction !== "OUTBOUND" || message.status === "SENT" || message.status === "DELIVERED" || message.status === "READ") return { status: message.status, waMessageId: message.waMessageId };
  const [conversation] = await db.select().from(whatsappConversations).where(eq(whatsappConversations.id, message.conversationId)).limit(1);
  if (!conversation) return { status: "FAILED", waMessageId: null };
  const account = await requireWhatsAppAccount(message.accountId ?? conversation.accountId);
  const settings = await getSetting("whatsappCommerce");
  try {
    const to = normalizeWhatsAppPhone(conversation.phone);
    const templatePayload = (message.payload as { template?: { name: string; language?: string; bodyParameters?: string[]; headerParameters?: string[]; buttonParameters?: string[] } }).template;
    const sent = templatePayload
      ? await sendTemplateMessage(account, { to, name: templatePayload.name, language: templatePayload.language ?? "en", bodyParameters: templatePayload.bodyParameters, headerParameters: templatePayload.headerParameters, buttonParameters: templatePayload.buttonParameters })
      : await sendTextMessage(account, to, message.body);
    await db.update(whatsappMessages).set({ status: "SENT", waMessageId: sent.messageId, sentAt: new Date(), attempts: sql`${whatsappMessages.attempts} + 1`, error: null, nextRetryAt: null }).where(eq(whatsappMessages.id, id));
    return { status: "SENT", waMessageId: sent.messageId };
  } catch (e) {
    const attempts = message.attempts + 1;
    const max = settings.maxRetries || 5;
    const apiError = e as { retryable?: boolean; message?: string };
    const retryable = apiError.retryable !== false && attempts < max;
    const nextRetryAt = retryable ? new Date(Date.now() + Math.min(60 * 60_000, 2 ** attempts * 30_000)) : null;
    await db
      .update(whatsappMessages)
      .set({ status: retryable ? "QUEUED" : "FAILED", attempts, error: redactSensitiveText(apiError.message ?? "WhatsApp send failed").slice(0, 500), nextRetryAt })
      .where(eq(whatsappMessages.id, id));
    if (!retryable) reportError(e, { scope: "whatsapp.send", messageId: id });
    return { status: retryable ? "QUEUED" : "FAILED", waMessageId: null };
  }
}

/** Cron-safe retry worker. Claims rows with SKIP LOCKED so concurrent workers do not double-send. */
export async function dispatchWhatsAppQueue(limit = 25): Promise<{ sent: number; queued: number; failed: number }> {
  const settings = await getSetting("whatsappCommerce");
  const max = settings.maxRetries || 5;
  const claimed = await db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: whatsappMessages.id })
      .from(whatsappMessages)
      .where(and(eq(whatsappMessages.direction, "OUTBOUND"), eq(whatsappMessages.status, "QUEUED"), lte(whatsappMessages.nextRetryAt, new Date()), lte(whatsappMessages.attempts, max)))
      .orderBy(whatsappMessages.createdAt)
      .limit(limit)
      .for("update", { skipLocked: true });
    if (rows.length) await tx.update(whatsappMessages).set({ nextRetryAt: new Date(Date.now() + 5 * 60_000) }).where(or(...rows.map((r) => eq(whatsappMessages.id, r.id))));
    return rows;
  });
  let sent = 0;
  let failed = 0;
  for (const row of claimed) {
    const result = await attemptWhatsAppMessage(row.id);
    if (result.status === "SENT") sent++;
    else if (result.status === "FAILED") failed++;
  }
  return { sent, queued: claimed.length - sent - failed, failed };
}

export async function syncWhatsAppTemplates(accountId: string | null, actorId: string | null) {
  const account = await requireWhatsAppAccount(accountId);
  const remote = await fetchRemoteTemplates(account);
  for (const t of remote) {
    const status = (["APPROVED", "PENDING", "REJECTED", "PAUSED", "DISABLED"].includes(t.status.toUpperCase()) ? t.status.toUpperCase() : "PENDING") as "APPROVED" | "PENDING" | "REJECTED" | "PAUSED" | "DISABLED";
    await db
      .insert(whatsappTemplates)
      .values({
        accountId: account.id,
        name: t.name,
        language: t.language,
        category: (t.category?.toUpperCase() as "MARKETING" | "UTILITY" | "AUTHENTICATION") ?? "UTILITY",
        status,
        components: t.components ?? [],
        body: (t.components ?? []).map((c) => (typeof c === "object" && c && "text" in c ? String((c as { text?: string }).text ?? "") : "")).filter(Boolean).join("\n"),
        providerTemplateId: t.id ?? null,
        rejectionReason: t.rejected_reason ?? null,
        lastSyncedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [whatsappTemplates.accountId, whatsappTemplates.name, whatsappTemplates.language],
        set: { status, category: (t.category?.toUpperCase() as "MARKETING" | "UTILITY" | "AUTHENTICATION") ?? "UTILITY", components: t.components ?? [], providerTemplateId: t.id ?? null, rejectionReason: t.rejected_reason ?? null, lastSyncedAt: new Date() },
      });
  }
  await audit({ actorId, action: "whatsapp.templates_synced", entityType: "whatsapp_account", entityId: account.id, metadata: { count: remote.length } });
  return { count: remote.length };
}

export async function listWhatsAppConversations(filter: { status?: string; assignedTo?: string; limit?: number } = {}) {
  const conditions = [filter.status ? eq(whatsappConversations.status, filter.status as "OPEN" | "PENDING" | "RESOLVED" | "ARCHIVED") : undefined, filter.assignedTo ? eq(whatsappConversations.assignedTo, filter.assignedTo) : undefined];
  const conversationId = sql.raw('"whatsapp_conversations"."id"');
  const rows = await db
    .select({
      id: whatsappConversations.id,
      phone: whatsappConversations.phone,
      contactName: whatsappConversations.contactName,
      status: whatsappConversations.status,
      unreadCount: whatsappConversations.unreadCount,
      assignedTo: whatsappConversations.assignedTo,
      serviceWindowExpiresAt: whatsappConversations.serviceWindowExpiresAt,
      lastMessageAt: whatsappConversations.lastMessageAt,
      aiEnabled: whatsappConversations.aiEnabled,
      lastMessage: sql<string | null>`(select body from whatsapp_messages m where m.conversation_id = ${conversationId} order by m.created_at desc limit 1)`,
    })
    .from(whatsappConversations)
    .where(and(...conditions))
    .orderBy(desc(whatsappConversations.lastMessageAt))
    .limit(Math.min(filter.limit ?? 100, 300));
  return rows;
}

export async function getWhatsAppConversation(id: string) {
  const [conversation] = await db.select().from(whatsappConversations).where(eq(whatsappConversations.id, id)).limit(1);
  if (!conversation) throw new AppError("Conversation not found.", "WHATSAPP_CONVERSATION_NOT_FOUND", 404);
  const messages = await db.select().from(whatsappMessages).where(eq(whatsappMessages.conversationId, id)).orderBy(whatsappMessages.createdAt).limit(500);
  return { conversation, messages };
}

export async function updateWhatsAppConversation(id: string, patch: { status?: "OPEN" | "PENDING" | "RESOLVED" | "ARCHIVED"; assignedTo?: string | null; aiEnabled?: boolean; markRead?: boolean }, actorId: string | null) {
  const [row] = await db
    .update(whatsappConversations)
    .set({
      ...(patch.status ? { status: patch.status } : {}),
      ...(patch.assignedTo !== undefined ? { assignedTo: patch.assignedTo } : {}),
      ...(patch.aiEnabled !== undefined ? { aiEnabled: patch.aiEnabled } : {}),
      ...(patch.markRead ? { unreadCount: 0 } : {}),
    })
    .where(eq(whatsappConversations.id, id))
    .returning();
  if (!row) throw new AppError("Conversation not found.", "WHATSAPP_CONVERSATION_NOT_FOUND", 404);
  await audit({ actorId, action: "whatsapp.conversation_updated", entityType: "whatsapp_conversation", entityId: id, metadata: patch });
  return row;
}

export const whatsappTemplateSchema = z.object({
  accountId: z.string().uuid(),
  name: z.string().trim().min(2).max(120).regex(/^[a-z0-9_]+$/, "Use lowercase letters, numbers and underscores."),
  language: z.string().trim().min(2).max(20).default("en"),
  category: z.enum(["MARKETING", "UTILITY", "AUTHENTICATION"]).default("UTILITY"),
  body: z.string().trim().min(3).max(4000),
});

/**
 * OpenWA templates are approved locally before they can be used for business-initiated sends.
 * Meta templates must come from Meta's template sync; local text is never presented as Meta-approved.
 */
export async function saveWhatsAppTemplate(raw: unknown, actorId: string | null) {
  const v = whatsappTemplateSchema.parse(raw);
  const [account] = await db.select().from(whatsappAccounts).where(eq(whatsappAccounts.id, v.accountId)).limit(1);
  if (!account) throw new AppError("WhatsApp account not found.", "WHATSAPP_ACCOUNT_NOT_FOUND", 404);
  if (account.provider !== "OPENWA") throw new AppError("Meta templates are managed in Meta Business Manager and loaded with template sync.", "WHATSAPP_TEMPLATE_PROVIDER_MANAGED", 409);
  const [row] = await db
    .insert(whatsappTemplates)
    .values({ accountId: account.id, name: v.name, language: v.language, category: v.category, body: v.body, components: [{ type: "BODY", text: v.body }], status: "APPROVED", lastSyncedAt: new Date() })
    .onConflictDoUpdate({
      target: [whatsappTemplates.accountId, whatsappTemplates.name, whatsappTemplates.language],
      set: { category: v.category, body: v.body, components: [{ type: "BODY", text: v.body }], status: "APPROVED", lastSyncedAt: new Date(), updatedAt: new Date() },
    })
    .returning();
  await audit({ actorId, action: "whatsapp.template_saved", entityType: "whatsapp_template", entityId: row!.id, metadata: { accountId: account.id, name: v.name, category: v.category } });
  return row!;
}

export async function listWhatsAppTemplates(accountId?: string | null) {
  return db.select().from(whatsappTemplates).where(accountId ? eq(whatsappTemplates.accountId, accountId) : undefined).orderBy(whatsappTemplates.name);
}

export async function listWhatsAppMessagesForRetry(limit = 100) {
  return db.select().from(whatsappMessages).where(and(eq(whatsappMessages.status, "FAILED"), eq(whatsappMessages.direction, "OUTBOUND"))).orderBy(desc(whatsappMessages.createdAt)).limit(limit);
}

export function getWhatsAppWebhookStatus() {
  return {
    verifyTokenConfigured: !!process.env.WHATSAPP_VERIFY_TOKEN,
    appSecretConfigured: !!process.env.WHATSAPP_APP_SECRET,
  };
}

/** Finds or creates the conversation used by transactional/notification channels. */
export async function ensureWhatsAppConversationForPhone(input: { accountId?: string | null; phone: string; contactName?: string | null; customerId?: string | null }) {
  return ensureConversation({ ...input, accountId: input.accountId ?? null });
}

export { hashPhone, phoneForStorage };

export async function listWhatsAppDeliveryLogs(filter: { status?: string; limit?: number } = {}) {
  return db
    .select({
      id: whatsappMessages.id,
      direction: whatsappMessages.direction,
      body: whatsappMessages.body,
      type: whatsappMessages.type,
      status: whatsappMessages.status,
      error: whatsappMessages.error,
      attempts: whatsappMessages.attempts,
      waMessageId: whatsappMessages.waMessageId,
      templateName: whatsappMessages.templateName,
      aiGenerated: whatsappMessages.aiGenerated,
      createdAt: whatsappMessages.createdAt,
      sentAt: whatsappMessages.sentAt,
      deliveredAt: whatsappMessages.deliveredAt,
      readAt: whatsappMessages.readAt,
      phone: whatsappConversations.phone,
      contactName: whatsappConversations.contactName,
    })
    .from(whatsappMessages)
    .innerJoin(whatsappConversations, eq(whatsappConversations.id, whatsappMessages.conversationId))
    .where(filter.status ? eq(whatsappMessages.status, filter.status as "QUEUED" | "SENT" | "DELIVERED" | "READ" | "FAILED" | "RECEIVED") : undefined)
    .orderBy(desc(whatsappMessages.createdAt))
    .limit(Math.min(filter.limit ?? 200, 500));
}

export async function listWhatsAppConsents(limit = 200) {
  return db.select().from(whatsappConsents).orderBy(desc(whatsappConsents.updatedAt)).limit(Math.min(limit, 500));
}

export async function getWhatsAppMetrics() {
  const [messages] = await db
    .select({
      conversations: sql<number>`(select count(*)::int from ${whatsappConversations})`,
      open: sql<number>`(select count(*)::int from ${whatsappConversations} where status = 'OPEN')`,
      queued: sql<number>`count(*) filter (where ${whatsappMessages.status} = 'QUEUED')::int`,
      failed: sql<number>`count(*) filter (where ${whatsappMessages.status} = 'FAILED')::int`,
      delivered: sql<number>`count(*) filter (where ${whatsappMessages.status} in ('DELIVERED','READ'))::int`,
      sent: sql<number>`count(*) filter (where ${whatsappMessages.direction} = 'OUTBOUND')::int`,
    })
    .from(whatsappMessages);
  return messages ?? { conversations: 0, open: 0, queued: 0, failed: 0, delivered: 0, sent: 0 };
}
