/**
 * Client-safe money presentation helpers. Amounts remain integer minor units; conversion is only
 * for display. The server always re-quotes authoritative totals at checkout.
 */
export type MoneyDisplay = {
  /** Currency prices are stored in. */
  baseCurrency: string;
  /** Currency the shopper asked to see. */
  requestedCurrency: string;
  /** Currency actually shown (falls back to base when no FX rate exists). */
  currency: string;
  locale: string;
  /** base → display rate, parts-per-million. */
  ratePpm: number;
  baseMinorUnit: number;
  minorUnit: number;
  rateAt: string | null;
  /** True when display currency differs from the stored price currency. */
  converted: boolean;
  /** True when the requested currency could not be priced and base is shown instead. */
  unavailable: boolean;
};

/** Integer-safe conversion using the same rounding rule as the server FX service. */
export function convertDisplayMinor(amountMinor: number, display: MoneyDisplay): number {
  if (!Number.isSafeInteger(amountMinor)) return amountMinor;
  if (!display.converted || display.currency === display.baseCurrency || display.ratePpm === 1_000_000) return amountMinor;
  if (!Number.isSafeInteger(display.ratePpm) || display.ratePpm <= 0) return amountMinor;
  const numerator = BigInt(amountMinor) * BigInt(display.ratePpm) * 10n ** BigInt(display.minorUnit);
  const denominator = 1_000_000n * 10n ** BigInt(display.baseMinorUnit);
  return Number((numerator * 2n + denominator) / (denominator * 2n));
}

/** Converts an amount entered in the display currency back to base minor units for filtering. */
export function convertDisplayToBaseMinor(amountMinor: number, display: MoneyDisplay): number {
  if (!display.converted || display.currency === display.baseCurrency || display.ratePpm <= 0) return amountMinor;
  if (!Number.isSafeInteger(amountMinor)) return amountMinor;
  const numerator = BigInt(amountMinor) * 1_000_000n * 10n ** BigInt(display.baseMinorUnit);
  const denominator = BigInt(display.ratePpm) * 10n ** BigInt(display.minorUnit);
  return Number((numerator * 2n + denominator) / (denominator * 2n));
}

/** Formats an amount that is already expressed in the display currency's minor units. */
export function formatDisplayAmount(amountMinor: number, display: MoneyDisplay): string {
  const value = amountMinor;
  const divisor = 10 ** display.minorUnit;
  const hasFraction = value % divisor !== 0;
  try {
    return new Intl.NumberFormat(display.locale || undefined, {
      style: "currency",
      currency: display.currency,
      currencyDisplay: "narrowSymbol",
      minimumFractionDigits: hasFraction ? display.minorUnit : 0,
      maximumFractionDigits: display.minorUnit,
    }).format(value / divisor);
  } catch {
    return `${display.currency} ${(value / divisor).toFixed(display.minorUnit)}`;
  }
}

export function formatDisplayMoney(amountMinor: number, display: MoneyDisplay): string {
  return formatDisplayAmount(convertDisplayMinor(amountMinor, display), display);
}

export function displayRateNote(display: MoneyDisplay): string | null {
  if (display.unavailable) return `${display.requestedCurrency} pricing is temporarily unavailable, so prices are shown in ${display.baseCurrency}. Checkout will confirm the charge currency.`;
  if (!display.converted) return null;
  const date = display.rateAt ? new Date(display.rateAt) : null;
  if (date && Number.isFinite(date.getTime())) {
    return `Prices shown in ${display.currency} using the ${date.toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Lagos" })} exchange rate. You can review the charge currency at checkout.`;
  }
  return `Prices shown in ${display.currency} at the current rate. Checkout will confirm the charge currency.`;
}
