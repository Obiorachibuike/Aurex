import { and, desc, eq, inArray, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/db";
import { currencies, exchangeRates } from "@/db/schema";
import { AppError } from "@/lib/errors";
import { audit } from "./audit";
import { getSetting, updateSetting } from "./settings";

export type CurrencyCode = "NGN" | "USD" | "GBP" | "EUR" | "CAD" | "GHS" | "KES" | "ZAR";
export type CurrencyRow = typeof currencies.$inferSelect;
export type ExchangeRateRow = typeof exchangeRates.$inferSelect;

const codeSchema = z.string().trim().length(3).transform((v) => v.toUpperCase());
export const manualRateSchema = z.object({
  baseCurrency: codeSchema.default("NGN"),
  quoteCurrency: codeSchema,
  rate: z.number().positive().max(1_000_000_000),
  effectiveAt: z.string().datetime().optional(),
  expiresAt: z.string().datetime().optional(),
  note: z.string().trim().max(300).optional(),
});

export function toRatePpm(rate: number): number {
  if (!Number.isFinite(rate) || rate <= 0) throw new AppError("Enter a valid positive exchange rate.", "FX_RATE_INVALID");
  const ppm = Math.round(rate * 1_000_000);
  if (!Number.isSafeInteger(ppm) || ppm <= 0) throw new AppError("That exchange rate is outside the supported range.", "FX_RATE_INVALID");
  return ppm;
}

export const fromRatePpm = (ratePpm: number): number => ratePpm / 1_000_000;

/** Converts integer minor units without floating-point money arithmetic. */
export function convertMinor(amountMinor: number, ratePpm: number, fromMinorUnit = 2, toMinorUnit = 2): number {
  if (!Number.isInteger(amountMinor) || !Number.isSafeInteger(amountMinor)) throw new AppError("Amount must be an integer minor-unit value.", "MONEY_INVALID");
  if (!Number.isSafeInteger(ratePpm) || ratePpm <= 0) throw new AppError("A valid exchange rate is required.", "FX_RATE_INVALID");
  const numerator = BigInt(amountMinor) * BigInt(ratePpm) * 10n ** BigInt(toMinorUnit);
  const denominator = 1_000_000n * 10n ** BigInt(fromMinorUnit);
  return Number((numerator * 2n + denominator) / (denominator * 2n));
}

export function formatLocalizedMoney(amountMinor: number, currency: string, locale?: string | null): string {
  try {
    return new Intl.NumberFormat(locale || undefined, {
      style: "currency",
      currency,
      currencyDisplay: "narrowSymbol",
      minimumFractionDigits: amountMinor % 100 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    }).format(amountMinor / 100);
  } catch {
    return `${currency} ${(amountMinor / 100).toFixed(2)}`;
  }
}

export async function listCurrencies(activeOnly = true, conn: DbOrTx = db): Promise<CurrencyRow[]> {
  return conn.select().from(currencies).where(activeOnly ? eq(currencies.isActive, true) : undefined).orderBy(currencies.code);
}

export async function getCurrency(code: string, conn: DbOrTx = db): Promise<CurrencyRow | null> {
  const [row] = await conn.select().from(currencies).where(eq(currencies.code, code.toUpperCase())).limit(1);
  return row ?? null;
}

export async function getBaseCurrency(conn: DbOrTx = db): Promise<CurrencyRow> {
  const settings = await getSetting("international", conn);
  const row = await getCurrency(settings.baseCurrency || "NGN", conn);
  if (!row) throw new AppError(`The base currency ${settings.baseCurrency} is not configured.`, "CURRENCY_NOT_CONFIGURED", 500);
  return row;
}

export async function getLatestRate(baseCurrency: string, quoteCurrency: string, at: Date = new Date(), conn: DbOrTx = db): Promise<ExchangeRateRow | null> {
  const base = baseCurrency.toUpperCase();
  const quote = quoteCurrency.toUpperCase();
  if (base === quote) {
    return { id: "identity", baseCurrency: base, quoteCurrency: quote, ratePpm: 1_000_000, provider: "identity", source: "SEED", isOverride: false, effectiveAt: at, expiresAt: null, createdBy: null, note: "Same currency", createdAt: at };
  }
  const [row] = await conn
    .select()
    .from(exchangeRates)
    .where(
      and(
        eq(exchangeRates.baseCurrency, base),
        eq(exchangeRates.quoteCurrency, quote),
        lte(exchangeRates.effectiveAt, at),
        sql`(${exchangeRates.expiresAt} is null or ${exchangeRates.expiresAt} > ${at})`,
        sql`(${exchangeRates.isOverride} = true or not exists (
          select 1 from ${exchangeRates} newer
          where newer.base_currency = ${base} and newer.quote_currency = ${quote}
            and newer.effective_at <= ${at} and newer.is_override = true
            and (newer.expires_at is null or newer.expires_at > ${at})
        ))`,
      ),
    )
    .orderBy(desc(exchangeRates.isOverride), desc(exchangeRates.effectiveAt))
    .limit(1);
  return row ?? null;
}

export type ConversionQuote = {
  amount: number;
  baseAmount: number;
  from: string;
  to: string;
  ratePpm: number;
  rate: number;
  rateAt: Date;
  provider: string;
  isOverride: boolean;
  viaInverse: boolean;
};

/** Resolves a direct or inverse rate and returns an immutable conversion snapshot. */
export async function convertMoney(amountMinor: number, from: string, to: string, at: Date = new Date(), conn: DbOrTx = db): Promise<ConversionQuote> {
  const source = from.toUpperCase();
  const target = to.toUpperCase();
  const [fromCurrency, toCurrency] = await Promise.all([getCurrency(source, conn), getCurrency(target, conn)]);
  if (!fromCurrency || !toCurrency) throw new AppError("One of the selected currencies is not supported.", "CURRENCY_UNSUPPORTED");
  const direct = await getLatestRate(source, target, at, conn);
  if (direct) {
    return { amount: convertMinor(amountMinor, direct.ratePpm, fromCurrency.minorUnit, toCurrency.minorUnit), baseAmount: amountMinor, from: source, to: target, ratePpm: direct.ratePpm, rate: fromRatePpm(direct.ratePpm), rateAt: direct.effectiveAt, provider: direct.provider, isOverride: direct.isOverride, viaInverse: false };
  }
  const inverse = await getLatestRate(target, source, at, conn);
  if (inverse) {
    const ratePpm = Math.max(1, Math.floor(1_000_000_000_000 / inverse.ratePpm));
    return { amount: convertMinor(amountMinor, ratePpm, fromCurrency.minorUnit, toCurrency.minorUnit), baseAmount: amountMinor, from: source, to: target, ratePpm, rate: fromRatePpm(ratePpm), rateAt: inverse.effectiveAt, provider: `${inverse.provider}:inverse`, isOverride: inverse.isOverride, viaInverse: true };
  }
  throw new AppError(`No ${source}→${target} exchange rate is configured. Add a manual rate or enable a rate provider before charging in this currency.`, "FX_RATE_MISSING", 409);
}

export async function convertFromBase(amountMinor: number, currency: string, conn: DbOrTx = db): Promise<ConversionQuote> {
  const base = await getBaseCurrency(conn);
  return convertMoney(amountMinor, base.code, currency, new Date(), conn);
}

export async function recordManualRate(raw: unknown, actorId: string | null): Promise<ExchangeRateRow> {
  const v = manualRateSchema.parse(raw);
  if (v.baseCurrency === v.quoteCurrency) throw new AppError("Choose two different currencies.", "FX_PAIR_INVALID");
  const [base, quote] = await Promise.all([getCurrency(v.baseCurrency), getCurrency(v.quoteCurrency)]);
  if (!base || !quote) throw new AppError("One of those currencies is not configured.", "CURRENCY_UNSUPPORTED");
  const effectiveAt = v.effectiveAt ? new Date(v.effectiveAt) : new Date();
  const ratePpm = toRatePpm(v.rate);
  const [row] = await db
    .insert(exchangeRates)
    .values({ baseCurrency: v.baseCurrency, quoteCurrency: v.quoteCurrency, ratePpm, provider: "manual", source: "MANUAL", isOverride: true, effectiveAt, expiresAt: v.expiresAt ? new Date(v.expiresAt) : null, createdBy: actorId, note: v.note || null })
    .onConflictDoUpdate({
      target: [exchangeRates.baseCurrency, exchangeRates.quoteCurrency, exchangeRates.effectiveAt, exchangeRates.source],
      set: { ratePpm, isOverride: true, provider: "manual", expiresAt: v.expiresAt ? new Date(v.expiresAt) : null, note: v.note || null, createdBy: actorId },
    })
    .returning();
  await audit({ actorId, action: "fx.rate_override", entityType: "exchange_rate", entityId: row!.id, metadata: { base: v.baseCurrency, quote: v.quoteCurrency, ratePpm, effectiveAt: effectiveAt.toISOString() } });
  return row!;
}

export async function setBaseCurrency(code: string, actorId: string | null): Promise<void> {
  const currency = await getCurrency(code);
  if (!currency || !currency.isActive) throw new AppError("That currency is not active.", "CURRENCY_UNSUPPORTED");
  const settings = await getSetting("international");
  if (settings.baseCurrency === currency.code) return;
  await updateSetting("international", { baseCurrency: currency.code }, actorId);
  await audit({ actorId, action: "fx.base_currency_changed", entityType: "currency", entityId: currency.code, metadata: { from: settings.baseCurrency, to: currency.code, historicalSnapshotsPreserved: true } });
}

export async function setCurrencyActive(code: string, active: boolean, actorId: string | null): Promise<void> {
  const currency = await getCurrency(code);
  if (!currency) throw new AppError("Currency not found.", "CURRENCY_NOT_FOUND", 404);
  if (currency.code === "NGN" && !active) throw new AppError("NGN is the installation fallback and cannot be disabled.", "CURRENCY_REQUIRED", 409);
  if (!active) {
    const settings = await getSetting("international");
    if (settings.baseCurrency === currency.code) throw new AppError("The active base currency cannot be disabled. Choose another base currency first.", "CURRENCY_BASE_REQUIRED", 409);
  }
  await db.update(currencies).set({ isActive: active }).where(eq(currencies.code, currency.code));
  await audit({ actorId, action: active ? "currency.activate" : "currency.deactivate", entityType: "currency", entityId: currency.code });
}

export async function gatewaySupportsCurrency(provider: "PAYSTACK" | "FLUTTERWAVE", currency: string): Promise<boolean> {
  const row = await getCurrency(currency);
  if (!row || !row.isActive) return false;
  return provider === "PAYSTACK" ? row.paystackSupported : row.flutterwaveSupported;
}

export async function listAvailablePaymentCurrencies(provider: "PAYSTACK" | "FLUTTERWAVE"): Promise<string[]> {
  const settings = await getSetting("international");
  const rows = await listCurrencies(true);
  return rows.filter((c) => settings.enabledCurrencies.includes(c.code)).filter((c) => (provider === "PAYSTACK" ? c.paystackSupported : c.flutterwaveSupported)).map((c) => c.code);
}

export async function getRateHistory(base: string, quote: string, limit = 100) {
  return db.select().from(exchangeRates).where(and(eq(exchangeRates.baseCurrency, base.toUpperCase()), eq(exchangeRates.quoteCurrency, quote.toUpperCase()))).orderBy(desc(exchangeRates.effectiveAt)).limit(Math.min(Math.max(limit, 1), 500));
}

export async function listEnabledCurrencies(): Promise<CurrencyRow[]> {
  const settings = await getSetting("international");
  const allowed = new Set(settings.enabledCurrencies);
  return (await listCurrencies(true)).filter((c) => allowed.has(c.code));
}

export async function ensureCurrencySelectable(code: string): Promise<CurrencyRow> {
  const settings = await getSetting("international");
  const currency = await getCurrency(code);
  if (!currency || !currency.isActive || !settings.enabledCurrencies.includes(currency.code)) throw new AppError("That currency is not available.", "CURRENCY_UNAVAILABLE", 400);
  return currency;
}

export async function currencySummary() {
  const [settings, rows] = await Promise.all([getSetting("international"), listCurrencies(false)]);
  const base = rows.find((r) => r.code === settings.baseCurrency) ?? null;
  const latest = await db.select({ baseCurrency: exchangeRates.baseCurrency, quoteCurrency: exchangeRates.quoteCurrency, ratePpm: exchangeRates.ratePpm, effectiveAt: exchangeRates.effectiveAt, provider: exchangeRates.provider, source: exchangeRates.source }).from(exchangeRates).where(inArray(exchangeRates.baseCurrency, rows.map((r) => r.code))).orderBy(desc(exchangeRates.effectiveAt)).limit(20);
  return { settings, base, currencies: rows, latestRates: latest };
}

export const currencyRateQuerySchema = z.object({ base: codeSchema.default("NGN"), quote: codeSchema });
export const currencySetSchema = z.object({ code: codeSchema, active: z.boolean() });
export const baseCurrencySchema = z.object({ code: codeSchema });
export const internationalSettingsSchema = z.object({
  baseCurrency: codeSchema.optional(),
  enabledCurrencies: z.array(codeSchema).min(1).optional(),
  rateProvider: z.enum(["manual", "openexchangerates", "exchangerate_host"]).optional(),
  autoDetectCountry: z.boolean().optional(),
  autoDetectLanguage: z.boolean().optional(),
  fallbackLocale: z.string().trim().min(2).max(10).optional(),
  defaultCountry: z.string().trim().length(2).optional(),
  internationalCheckoutEnabled: z.boolean().optional(),
});
export const rateRefreshSchema = z.object({ provider: z.enum(["manual", "openexchangerates", "exchangerate_host"]).optional() });