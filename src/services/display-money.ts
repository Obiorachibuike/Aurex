import { getBaseCurrency, convertMoney, getCurrency } from "./currency";
import { getRegionalContext } from "./regional";
import type { MoneyDisplay } from "@/lib/money";

/**
 * Resolves storefront display pricing. It never changes stored prices or order totals; it only
 * decides which currency public price labels may use and which rate to show them at.
 */
export async function getStorefrontMoney(): Promise<MoneyDisplay> {
  const [regional, base] = await Promise.all([getRegionalContext(), getBaseCurrency()]);
  const requested = regional.currency.toUpperCase();
  if (requested === base.code) {
    return {
      baseCurrency: base.code,
      requestedCurrency: requested,
      currency: base.code,
      locale: regional.locale,
      ratePpm: 1_000_000,
      baseMinorUnit: base.minorUnit,
      minorUnit: base.minorUnit,
      rateAt: null,
      converted: false,
      unavailable: false,
    };
  }
  try {
    const [quote, target] = await Promise.all([convertMoney(100, base.code, requested), getCurrency(requested)]);
    if (!target) throw new Error("Currency is not configured");
    return {
      baseCurrency: base.code,
      requestedCurrency: requested,
      currency: target.code,
      locale: regional.locale,
      ratePpm: quote.ratePpm,
      baseMinorUnit: base.minorUnit,
      minorUnit: target.minorUnit,
      rateAt: quote.rateAt.toISOString(),
      converted: true,
      unavailable: false,
    };
  } catch {
    return {
      baseCurrency: base.code,
      requestedCurrency: requested,
      currency: base.code,
      locale: regional.locale,
      ratePpm: 1_000_000,
      baseMinorUnit: base.minorUnit,
      minorUnit: base.minorUnit,
      rateAt: null,
      converted: false,
      unavailable: true,
    };
  }
}
