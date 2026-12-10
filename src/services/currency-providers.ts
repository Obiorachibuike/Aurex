import { and, desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { exchangeRates } from "@/db/schema";
import { AppError } from "@/lib/errors";
import { audit } from "./audit";
import { fromRatePpm, getLatestRate, toRatePpm } from "./currency";
import { getSetting } from "./settings";

export interface RateProvider {
  key: string;
  isConfigured(): boolean;
  fetchRates(base: string, quotes: string[]): Promise<Record<string, number>>;
}

const manualProvider: RateProvider = {
  key: "manual",
  isConfigured: () => true,
  async fetchRates(base, quotes) {
    const out: Record<string, number> = {};
    for (const quote of quotes) {
      const rate = await getLatestRate(base, quote);
      if (rate) out[quote] = fromRatePpm(rate.ratePpm);
    }
    return out;
  },
};

const openExchangeRatesProvider: RateProvider = {
  key: "openexchangerates",
  isConfigured: () => !!process.env.OPENEXCHANGERATES_APP_ID,
  async fetchRates(base, quotes) {
    const appId = process.env.OPENEXCHANGERATES_APP_ID;
    if (!appId) throw new AppError("Open Exchange Rates is not configured. Set OPENEXCHANGERATES_APP_ID.", "FX_PROVIDER_NOT_CONFIGURED", 503);
    const url = `https://openexchangerates.org/api/latest.json?app_id=${encodeURIComponent(appId)}&base=${encodeURIComponent(base)}&symbols=${encodeURIComponent(quotes.join(","))}`;
    const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new AppError(`Exchange-rate provider returned HTTP ${res.status}.`, "FX_PROVIDER_UNAVAILABLE", 502);
    const data = (await res.json()) as { rates?: Record<string, number> };
    if (!data.rates) throw new AppError("Exchange-rate provider returned an invalid response.", "FX_PROVIDER_INVALID", 502);
    return data.rates;
  },
};

const exchangeRateHostProvider: RateProvider = {
  key: "exchangerate_host",
  isConfigured: () => true,
  async fetchRates(base, quotes) {
    const url = `https://api.exchangerate.host/latest?base=${encodeURIComponent(base)}&symbols=${encodeURIComponent(quotes.join(","))}`;
    const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new AppError(`Exchange-rate provider returned HTTP ${res.status}.`, "FX_PROVIDER_UNAVAILABLE", 502);
    const data = (await res.json()) as { rates?: Record<string, number> };
    if (!data.rates) throw new AppError("Exchange-rate provider returned an invalid response.", "FX_PROVIDER_INVALID", 502);
    return data.rates;
  },
};

const providers = new Map<string, RateProvider>([
  [manualProvider.key, manualProvider],
  [openExchangeRatesProvider.key, openExchangeRatesProvider],
  [exchangeRateHostProvider.key, exchangeRateHostProvider],
]);

export function registerRateProvider(provider: RateProvider): void {
  providers.set(provider.key, provider);
}

/**
 * Cron entry point: refreshes at most once every six hours, matching the admin UI, and
 * leaves manual installations alone. External failures stay isolated in the cron result.
 */
export async function refreshConfiguredRates(actorId: string | null, minIntervalMinutes = 360): Promise<{ provider: string; saved: number; skipped: number; cached?: boolean }> {
  const settings = await getSetting("international");
  const providerKey = settings.rateProvider;
  if (providerKey === "manual") return { provider: providerKey, saved: 0, skipped: 0, cached: true };
  const [latest] = await db
    .select({ effectiveAt: exchangeRates.effectiveAt })
    .from(exchangeRates)
    .where(and(eq(exchangeRates.provider, providerKey), eq(exchangeRates.source, "PROVIDER")))
    .orderBy(desc(exchangeRates.effectiveAt))
    .limit(1);
  if (latest && Date.now() - latest.effectiveAt.getTime() < minIntervalMinutes * 60_000) {
    return { provider: providerKey, saved: 0, skipped: 0, cached: true };
  }
  return refreshRates(actorId, providerKey);
}

/** Fetches configured quote rates and appends them to history. Never mutates past rates. */
export async function refreshRates(actorId: string | null, providerKey?: string): Promise<{ provider: string; saved: number; skipped: number }> {
  const settings = await getSetting("international");
  const key = providerKey ?? settings.rateProvider;
  const provider = providers.get(key);
  if (!provider) throw new AppError(`Unknown exchange-rate provider "${key}".`, "FX_PROVIDER_UNKNOWN", 400);
  if (!provider.isConfigured()) throw new AppError(`The ${key} exchange-rate provider is not configured.`, "FX_PROVIDER_NOT_CONFIGURED", 503);
  const base = settings.baseCurrency || "NGN";
  const quotes = settings.enabledCurrencies.filter((c) => c !== base);
  const rates = await provider.fetchRates(base, quotes);
  const effectiveAt = new Date();
  let saved = 0;
  let skipped = 0;
  for (const [quote, rate] of Object.entries(rates)) {
    if (!quotes.includes(quote) || !Number.isFinite(rate) || rate <= 0) {
      skipped++;
      continue;
    }
    await db.insert(exchangeRates).values({ baseCurrency: base, quoteCurrency: quote, ratePpm: toRatePpm(rate), provider: key, source: "PROVIDER", isOverride: false, effectiveAt }).onConflictDoNothing();
    saved++;
  }
  await audit({ actorId, action: "fx.rates_refreshed", entityType: "currency", entityId: base, metadata: { provider: key, saved, skipped } });
  return { provider: key, saved, skipped };
}
