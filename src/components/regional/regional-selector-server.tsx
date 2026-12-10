import { REGIONAL_COOKIE_NAMES, SUPPORTED_LOCALES } from "@/lib/i18n";
import { listCurrencies, listEnabledCurrencies } from "@/services/currency";
import { getRegionalContext, listCountries } from "@/services/regional";
import { RegionalSelector, type RegionalOption } from "./regional-selector";

/** Server wrapper keeps detection and DB-backed options out of the client bundle. */
export async function RegionalSelectorServer({ compact = false }: { compact?: boolean }) {
  const [region, currencies, countries] = await Promise.all([getRegionalContext(), listEnabledCurrencies(), listCountries(true)]);
  const localeOptions: RegionalOption[] = SUPPORTED_LOCALES.map((code) => ({
    code,
    name: code.toUpperCase(),
    nativeName: new Intl.DisplayNames([code], { type: "language" }).of(code) ?? code,
    supported: true,
  }));
  const countryOptions = countries.map((c) => ({ code: c.code, name: c.name, currency: c.defaultCurrency, locale: c.defaultLocale, phoneCode: c.phoneCode }));
  const currencyOptions = currencies.map((c) => ({ code: c.code, name: c.name, symbol: c.symbol }));
  return (
    <RegionalSelector
      locale={region.locale}
      country={region.country}
      currency={region.currency}
      locales={localeOptions}
      countries={countryOptions}
      currencies={currencyOptions}
      compact={compact}
    />
  );
}

export { REGIONAL_COOKIE_NAMES, listCurrencies };
