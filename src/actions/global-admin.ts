"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { runAction, str, bool, type ActionState } from "@/lib/action";
import { requirePermission } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import {
  internationalSettingsSchema,
  manualRateSchema,
  recordManualRate,
  setBaseCurrency,
  setCurrencyActive,
} from "@/services/currency";
import { updateSetting, type Settings } from "@/services/settings";
import { refreshRates } from "@/services/currency-providers";
import { audit } from "@/services/audit";
import { db } from "@/db";
import { countries } from "@/db/schema";
import { eq } from "drizzle-orm";

export async function saveInternationalSettingsAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("settings.manage");
    const enabled = fd.getAll("enabledCurrencies").map(String).filter(Boolean);
    if (!enabled.length) throw new AppError("Select at least one enabled currency.", "CURRENCY_REQUIRED", 400);
    const parsed = internationalSettingsSchema.parse({
      baseCurrency: str(fd, "baseCurrency") || undefined,
      enabledCurrencies: enabled.length ? enabled : undefined,
      rateProvider: str(fd, "rateProvider") || undefined,
      autoDetectCountry: bool(fd, "autoDetectCountry"),
      autoDetectLanguage: bool(fd, "autoDetectLanguage"),
      fallbackLocale: str(fd, "fallbackLocale") || undefined,
      defaultCountry: str(fd, "defaultCountry") || undefined,
      internationalCheckoutEnabled: bool(fd, "internationalCheckoutEnabled"),
    });
    if (parsed.baseCurrency) await setBaseCurrency(parsed.baseCurrency, actor.id);
    const patch = Object.fromEntries(Object.entries(parsed).filter(([, value]) => value !== undefined)) as Partial<Settings["international"]>;
    await updateSetting("international", patch, actor.id);
    await audit({ actorId: actor.id, action: "international.settings_updated", entityType: "settings", entityId: "international", metadata: { enabledCount: enabled.length, provider: parsed.rateProvider, checkout: parsed.internationalCheckoutEnabled } });
    revalidatePath("/admin/global");
    revalidatePath("/", "layout");
    return { message: "International settings saved. Historical transactions keep their original rates." };
  });
}

export async function setCurrencyActiveAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("settings.manage");
    await setCurrencyActive(str(fd, "code"), bool(fd, "active"), actor.id);
    revalidatePath("/admin/global");
    revalidatePath("/", "layout");
    return { message: "Currency availability updated." };
  });
}

export async function addManualRateAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("finance.manage");
    const rate = Number(str(fd, "rate"));
    if (!Number.isFinite(rate) || rate <= 0) throw new AppError("Enter a positive exchange rate.", "FX_RATE_INVALID", 400);
    const parsed = manualRateSchema.parse({
      baseCurrency: str(fd, "baseCurrency"),
      quoteCurrency: str(fd, "quoteCurrency"),
      rate,
      expiresAt: str(fd, "expiresAt") ? new Date(str(fd, "expiresAt")).toISOString() : undefined,
      note: str(fd, "note") || undefined,
    });
    await recordManualRate(parsed, actor.id);
    revalidatePath("/admin/global");
    return { message: "Manual exchange-rate override saved. Existing orders are unchanged." };
  });
}

export async function refreshRatesAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("finance.manage");
    const result = await refreshRates(actor.id, str(fd, "provider") || undefined);
    revalidatePath("/admin/global");
    return { message: `Fetched ${result.saved} rate(s) from ${result.provider}; ${result.skipped} skipped.` };
  });
}

export async function saveCountryAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("settings.manage");
    const code = z.string().trim().length(2).parse(str(fd, "code").toUpperCase());
    const patch = {
      name: str(fd, "name") || undefined,
      defaultCurrency: str(fd, "defaultCurrency") || undefined,
      defaultLocale: str(fd, "defaultLocale") || undefined,
      timezone: str(fd, "timezone") || undefined,
      taxLabel: str(fd, "taxLabel") || undefined,
      taxBps: str(fd, "taxBps") ? Number(str(fd, "taxBps")) : undefined,
      isActive: bool(fd, "isActive"),
      delivery: { international: bool(fd, "international"), customsRequired: bool(fd, "customsRequired"), etaDays: [Number(str(fd, "etaMin") || 3), Number(str(fd, "etaMax") || 7)] as [number, number] },
    };
    const [row] = await db.update(countries).set(patch).where(eq(countries.code, code)).returning();
    if (!row) throw new AppError("Country not found.", "COUNTRY_NOT_FOUND", 404);
    await audit({ actorId: actor.id, action: "country.settings_updated", entityType: "country", entityId: code, metadata: { taxBps: patch.taxBps, active: patch.isActive } });
    revalidatePath("/admin/global");
    revalidatePath("/checkout");
    return { message: `${row.name} configuration saved.` };
  });
}
