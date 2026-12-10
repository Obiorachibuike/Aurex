import { eq } from "drizzle-orm";
import { db } from "@/db";
import { whatsappAccounts } from "@/db/schema";
import { decryptField, encryptField } from "@/lib/crypto";
import { env } from "@/lib/env";
import { AppError } from "@/lib/errors";

export type ResolvedWhatsAppAccount = {
  id: string | null;
  name: string;
  phoneNumberId: string;
  wabaId: string | null;
  displayPhone: string | null;
  apiVersion: string;
  accessToken: string;
  appSecret: string;
  verifyToken: string;
  source: "environment" | "database";
};

export function whatsappConfigured(): boolean {
  return !!(env.whatsapp.accessToken && env.whatsapp.phoneNumberId);
}

/** Environment credentials are deployment secrets; DB tokens are encrypted with AUTH_SECRET. */
export async function resolveWhatsAppAccount(accountId?: string | null): Promise<ResolvedWhatsAppAccount | null> {
  if (accountId) {
    const [row] = await db.select().from(whatsappAccounts).where(eq(whatsappAccounts.id, accountId)).limit(1);
    if (!row || !row.isActive) return null;
    return {
      id: row.id,
      name: row.name,
      phoneNumberId: row.phoneNumberId,
      wabaId: row.wabaId,
      displayPhone: row.displayPhone,
      apiVersion: row.apiVersion,
      accessToken: decryptField(row.accessTokenEncrypted, env.authSecret) ?? env.whatsapp.accessToken,
      appSecret: decryptField(row.appSecretEncrypted, env.authSecret) ?? env.whatsapp.appSecret,
      verifyToken: row.webhookVerifyToken,
      source: "database",
    };
  }
  if (whatsappConfigured()) {
    return {
      id: null,
      name: "Environment WhatsApp",
      phoneNumberId: env.whatsapp.phoneNumberId,
      wabaId: env.whatsapp.businessAccountId || null,
      displayPhone: null,
      apiVersion: env.whatsapp.apiVersion,
      accessToken: env.whatsapp.accessToken,
      appSecret: env.whatsapp.appSecret,
      verifyToken: process.env.WHATSAPP_VERIFY_TOKEN?.trim() ?? "",
      source: "environment",
    };
  }
  const [row] = await db.select().from(whatsappAccounts).where(eq(whatsappAccounts.isActive, true)).limit(1);
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    phoneNumberId: row.phoneNumberId,
    wabaId: row.wabaId,
    displayPhone: row.displayPhone,
    apiVersion: row.apiVersion,
    accessToken: decryptField(row.accessTokenEncrypted, env.authSecret) ?? "",
    appSecret: decryptField(row.appSecretEncrypted, env.authSecret) ?? "",
    verifyToken: row.webhookVerifyToken,
    source: "database",
  };
}

export async function requireWhatsAppAccount(accountId?: string | null): Promise<ResolvedWhatsAppAccount> {
  const account = await resolveWhatsAppAccount(accountId);
  if (!account || !account.accessToken || !account.phoneNumberId) {
    throw new AppError("WhatsApp Cloud API is not configured. Add WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID or connect an account.", "WHATSAPP_NOT_CONFIGURED", 503);
  }
  return account;
}

export function encryptWhatsAppSecret(value: string): string {
  return encryptField(value, env.authSecret);
}
