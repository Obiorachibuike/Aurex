import { eq } from "drizzle-orm";
import { db } from "@/db";
import { whatsappAccounts } from "@/db/schema";
import { decryptField, encryptField } from "@/lib/crypto";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";

export type ResolvedWhatsAppAccount = {
  id: string | null;
  name: string;
  provider: "META" | "OPENWA";
  phoneNumberId: string;
  wabaId: string | null;
  displayPhone: string | null;
  apiVersion: string;
  accessToken: string;
  appSecret: string;
  verifyToken: string;
  /** OpenWA self-hosted gateway (base URL ends in /api). */
  baseUrl: string | null;
  sessionId: string | null;
  apiKey: string;
  webhookSecret: string;
  source: "environment" | "database";
};

export function whatsappConfigured(): boolean {
  return !!(
    (env.whatsapp.accessToken && env.whatsapp.phoneNumberId) ||
    (env.openwa.baseUrl && env.openwa.apiKey && env.openwa.sessionId)
  );
}

/** Environment credentials are deployment secrets; DB tokens are encrypted with AUTH_SECRET. */
export async function resolveWhatsAppAccount(accountId?: string | null): Promise<ResolvedWhatsAppAccount | null> {
  if (accountId) {
    const [row] = await db.select().from(whatsappAccounts).where(eq(whatsappAccounts.id, accountId)).limit(1);
    if (!row || !row.isActive) return null;
    return {
      id: row.id,
      name: row.name,
      provider: row.provider,
      phoneNumberId: row.phoneNumberId,
      wabaId: row.wabaId,
      displayPhone: row.displayPhone,
      apiVersion: row.apiVersion,
      accessToken: decryptField(row.accessTokenEncrypted, env.authSecret) ?? "",
      appSecret: decryptField(row.appSecretEncrypted, env.authSecret) ?? "",
      verifyToken: row.webhookVerifyToken,
      baseUrl: row.baseUrl,
      sessionId: row.sessionId,
      apiKey: decryptField(row.apiKeyEncrypted, env.authSecret) ?? "",
      webhookSecret: decryptField(row.webhookSecretEncrypted, env.authSecret) ?? "",
      source: "database",
    };
  }
  if (env.openwa.baseUrl && env.openwa.apiKey && env.openwa.sessionId) {
    return {
      id: null,
      name: "Environment OpenWA",
      provider: "OPENWA",
      phoneNumberId: env.openwa.sessionId,
      wabaId: null,
      displayPhone: null,
      apiVersion: "openwa",
      accessToken: "",
      appSecret: "",
      verifyToken: "",
      baseUrl: env.openwa.baseUrl,
      sessionId: env.openwa.sessionId,
      apiKey: env.openwa.apiKey,
      webhookSecret: env.openwa.webhookSecret,
      source: "environment",
    };
  }
  if (whatsappConfigured() && env.whatsapp.accessToken && env.whatsapp.phoneNumberId) {
    return {
      id: null,
      name: "Environment WhatsApp",
      provider: "META",
      phoneNumberId: env.whatsapp.phoneNumberId,
      wabaId: env.whatsapp.businessAccountId || null,
      displayPhone: null,
      apiVersion: env.whatsapp.apiVersion,
      accessToken: env.whatsapp.accessToken,
      appSecret: env.whatsapp.appSecret,
      verifyToken: process.env.WHATSAPP_VERIFY_TOKEN?.trim() ?? "",
      baseUrl: null,
      sessionId: null,
      apiKey: "",
      webhookSecret: "",
      source: "environment",
    };
  }
  const [row] = await db.select().from(whatsappAccounts).where(eq(whatsappAccounts.isActive, true)).limit(1);
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    provider: row.provider,
    phoneNumberId: row.phoneNumberId,
    wabaId: row.wabaId,
    displayPhone: row.displayPhone,
    apiVersion: row.apiVersion,
    accessToken: decryptField(row.accessTokenEncrypted, env.authSecret) ?? "",
    appSecret: decryptField(row.appSecretEncrypted, env.authSecret) ?? "",
    verifyToken: row.webhookVerifyToken,
    baseUrl: row.baseUrl,
    sessionId: row.sessionId,
    apiKey: decryptField(row.apiKeyEncrypted, env.authSecret) ?? "",
    webhookSecret: decryptField(row.webhookSecretEncrypted, env.authSecret) ?? "",
    source: "database",
  };
}

export async function requireWhatsAppAccount(accountId?: string | null): Promise<ResolvedWhatsAppAccount> {
  const account = await resolveWhatsAppAccount(accountId);
  if (!account) {
    throw new AppError("WhatsApp is not configured. Connect Meta Cloud API or an OpenWA gateway in WhatsApp settings.", "WHATSAPP_NOT_CONFIGURED", 503);
  }
  if (account.provider === "OPENWA") {
    if (!account.baseUrl || !account.sessionId || !account.apiKey) {
      throw new AppError("OpenWA is not fully configured. Add its base URL, session ID and API key.", "WHATSAPP_NOT_CONFIGURED", 503);
    }
    return account;
  }
  if (!account.accessToken || !account.phoneNumberId) {
    throw new AppError("WhatsApp Cloud API is not configured. Add WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID or connect an account.", "WHATSAPP_NOT_CONFIGURED", 503);
  }
  return account;
}

export function encryptWhatsAppSecret(value: string): string {
  return encryptField(value, env.authSecret);
}
