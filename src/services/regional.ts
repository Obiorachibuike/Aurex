import { and, eq } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { cache } from "react";
import { db } from "@/db";
import { countries, users } from "@/db/schema";
import { baseLocale, directionFor, isSupportedLocale, preferredLocales, REGIONAL_COOKIE_NAMES } from "@/lib/i18n";
import type { CurrencyCode } from "./currency";
import { listEnabledCurrencies } from "./currency";
import { getSetting } from "./settings";

export type RegionalInput = {
  explicitLocale?: string | null;
  explicitCountry?: string | null;
  explicitCurrency?: string | null;
  userLocale?: string | null;
  userCountry?: string | null;
  userCurrency?: string | null;
  cookieLocale?: string | null;
  cookieCountry?: string | null;
  cookieCurrency?: string | null;
  acceptLanguage?: string | null;
  detectedCountry?: string | null;
  autoDetectCountry: boolean;
  autoDetectLanguage: boolean;
  defaultCountry: string;
  fallbackLocale: string;
  enabledCurrencies: string[];
  countryDefaults?: Record<string, { currency: string; locale: string }>;
};

function validCountry(code: string | null | undefined): string | null {
  const value = code?.trim().toUpperCase();
  return value && /^[A-Z]{2}$/.test(value) ? value : null;
}

export type ResolvedRegional = {
  locale: string;
  localeBase: string;
  direction: "ltr" | "rtl";
  country: string;
  currency: string;
  sources: { locale: string; country: string; currency: string };
};

/**
 * Precedence is explicit request/selection → account → persistent browser choice →
 * language/geo hints → configured defaults. A country hint never overwrites an explicit currency.
 */
export function resolveRegionalPreferences(input: RegionalInput): ResolvedRegional {
  const countryDefaults = input.countryDefaults ?? {};
  const acceptLanguage = preferredLocales(input.acceptLanguage);
  const languageFromHeader = acceptLanguage.find((l) => isSupportedLocale(l));
  const regionFromLanguage = acceptLanguage
    .map((l) => l.match(/[-_]([A-Za-z]{2})$/)?.[1]?.toUpperCase())
    .find((c): c is string => !!c);

  let country = validCountry(input.explicitCountry) ?? validCountry(input.userCountry) ?? validCountry(input.cookieCountry);
  let countrySource = validCountry(input.explicitCountry) ? "explicit" : validCountry(input.userCountry) ? "account" : validCountry(input.cookieCountry) ? "saved" : "detected";
  if (!country) country = validCountry(input.detectedCountry);
  if (!country) country = validCountry(regionFromLanguage);
  if (!country) country = validCountry(input.defaultCountry) ?? "NG";
  if (!input.autoDetectCountry && countrySource === "detected") {
    country = validCountry(input.defaultCountry) ?? "NG";
    countrySource = "default";
  }
  const countryDefault = countryDefaults[country];

  let localeBase = input.explicitLocale && isSupportedLocale(input.explicitLocale)
    ? baseLocale(input.explicitLocale)
    : input.userLocale && isSupportedLocale(input.userLocale)
      ? baseLocale(input.userLocale)
      : input.cookieLocale && isSupportedLocale(input.cookieLocale)
        ? baseLocale(input.cookieLocale)
        : null;
  const localeSource = input.explicitLocale && isSupportedLocale(input.explicitLocale)
    ? "explicit"
    : input.userLocale && isSupportedLocale(input.userLocale)
      ? "account"
      : input.cookieLocale && isSupportedLocale(input.cookieLocale)
        ? "saved"
        : "detected";
  if (!localeBase && input.autoDetectLanguage) localeBase = languageFromHeader ? baseLocale(languageFromHeader) : null;
  if (!localeBase) localeBase = baseLocale(countryDefault?.locale ?? input.fallbackLocale);
  if (!isSupportedLocale(localeBase)) localeBase = "en";

  // Currency is independent of language and country. It only falls back to the selected
  // country's default when the customer has not made any explicit currency choice.
  let currency = (input.explicitCurrency ?? input.userCurrency ?? input.cookieCurrency)?.toUpperCase() ?? null;
  let currencySource = input.explicitCurrency ? "explicit" : input.userCurrency ? "account" : input.cookieCurrency ? "saved" : "country";
  const enabled = new Set(input.enabledCurrencies);
  if (!currency || !enabled.has(currency)) {
    currency = countryDefault?.currency ?? "NGN";
    if (!enabled.has(currency)) currency = "NGN";
    currencySource = input.explicitCurrency || input.userCurrency || input.cookieCurrency ? "fallback" : "country";
  }
  return {
    locale: localeBase,
    localeBase,
    direction: directionFor(localeBase),
    country,
    currency,
    sources: { locale: localeSource, country: countrySource, currency: currencySource },
  };
}

async function countryDefaults(): Promise<Record<string, { currency: string; locale: string }>> {
  const rows = await db.select({ code: countries.code, currency: countries.defaultCurrency, locale: countries.defaultLocale }).from(countries).where(eq(countries.isActive, true));
  return Object.fromEntries(rows.map((r) => [r.code, { currency: r.currency, locale: r.locale }]));
}

/** Request-scoped regional context for server components, actions and route handlers. */
export const getRegionalContext = cache(async (): Promise<ResolvedRegional & { detected: { country: string | null; language: string | null } }> => {
  const [jar, h, settings, enabled] = await Promise.all([cookies(), headers(), getSetting("international"), listEnabledCurrencies()]);
  let userId: string | null = null;
  let user: { locale: string | null; country: string | null; currency: string | null } | null = null;
  try {
    const { getCurrentUser } = await import("@/lib/auth/session");
    const current = await getCurrentUser();
    userId = current?.id ?? null;
    if (userId) {
      const [row] = await db.select({ locale: users.locale, country: users.country, currency: users.currency }).from(users).where(eq(users.id, userId)).limit(1);
      user = row ?? null;
    }
  } catch {
    user = null;
  }
  void userId;
  const defaults = await countryDefaults();
  const resolved = resolveRegionalPreferences({
    userLocale: user?.locale,
    userCountry: user?.country,
    userCurrency: user?.currency,
    cookieLocale: jar.get(REGIONAL_COOKIE_NAMES.locale)?.value ?? jar.get("aurex_locale")?.value,
    cookieCountry: jar.get(REGIONAL_COOKIE_NAMES.country)?.value ?? jar.get("aurex_country")?.value,
    cookieCurrency: jar.get(REGIONAL_COOKIE_NAMES.currency)?.value ?? jar.get("aurex_currency")?.value,
    acceptLanguage: h.get("accept-language"),
    detectedCountry: h.get("x-vercel-ip-country") ?? h.get("cf-ipcountry"),
    autoDetectCountry: settings.autoDetectCountry,
    autoDetectLanguage: settings.autoDetectLanguage,
    defaultCountry: settings.defaultCountry,
    fallbackLocale: settings.fallbackLocale,
    enabledCurrencies: enabled.map((c) => c.code),
    countryDefaults: defaults,
  });
  return {
    ...resolved,
    detected: {
      country: validCountry(h.get("x-vercel-ip-country") ?? h.get("cf-ipcountry")),
      language: preferredLocales(h.get("accept-language"))[0] ?? null,
    },
  };
});

export async function saveRegionalPreferences(userId: string | null, input: { locale?: string; country?: string; currency?: string }) {
  const enabled = await listEnabledCurrencies();
  const codes = new Set(enabled.map((c) => c.code));
  const patch: Partial<{ locale: string; country: string; currency: string }> = {};
  if (input.locale !== undefined) {
    if (!isSupportedLocale(input.locale)) throw new Error("This language is not available yet.");
    patch.locale = baseLocale(input.locale);
  }
  if (input.country !== undefined) {
    const [country] = await db.select({ code: countries.code }).from(countries).where(and(eq(countries.code, input.country.toUpperCase()), eq(countries.isActive, true))).limit(1);
    if (!country) throw new Error("That country is not supported.");
    patch.country = country.code;
  }
  if (input.currency !== undefined) {
    if (!codes.has(input.currency.toUpperCase())) throw new Error("That currency is not available.");
    patch.currency = input.currency.toUpperCase();
  }
  if (userId && Object.keys(patch).length) await db.update(users).set(patch).where(eq(users.id, userId));
  return patch;
}

export type LocalizedCountry = typeof countries.$inferSelect;
export async function listCountries(activeOnly = true): Promise<LocalizedCountry[]> {
  return db.select().from(countries).where(activeOnly ? eq(countries.isActive, true) : undefined).orderBy(countries.name);
}

export async function getCountry(code: string): Promise<LocalizedCountry | null> {
  const [row] = await db.select().from(countries).where(eq(countries.code, code.toUpperCase())).limit(1);
  return row ?? null;
}

/** Country-specific phone normalization retains the Nigerian legacy rule for Nigeria. */
export function normalizeInternationalPhone(phone: string, countryCode: string): string | null {
  const trimmed = phone.trim();
  if (countryCode === "NG") {
    const digits = trimmed.replace(/\D/g, "");
    if (/^0[789][01]\d{8}$/.test(digits)) return `+234${digits.slice(1)}`;
    if (/^234[789][01]\d{8}$/.test(digits)) return `+${digits}`;
    if (/^\+234[789][01]\d{8}$/.test(trimmed)) return trimmed;
    return null;
  }
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length < 8 || digits.length > 15) return null;
  return `+${digits}`;
}

export function validatePostalCode(postalCode: string | null | undefined, country: Pick<LocalizedCountry, "postalCodeRequired" | "postalCodePattern">): boolean {
  const value = postalCode?.trim() ?? "";
  if (!value) return !country.postalCodeRequired;
  if (!country.postalCodePattern) return value.length <= 20;
  try {
    return new RegExp(country.postalCodePattern, "i").test(value);
  } catch {
    return value.length <= 20;
  }
}

export function localizedAddress(country: LocalizedCountry, address: Record<string, string | null | undefined>): string {
  const labels: Record<string, string | undefined> = {
    state: country.addressFormat.stateLabel,
    city: country.addressFormat.cityLabel,
  };
  const parts = country.addressFormat.fields
    .map((field) => address[field]?.trim())
    .filter((value): value is string => !!value);
  if (country.addressFormat.fields.includes("postalCode") && address.postalCode) parts.push(address.postalCode.trim());
  return parts.join(labels.state ? ", " : ", ");
}

export type CurrencyPreference = CurrencyCode;
