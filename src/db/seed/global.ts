import { sql } from "drizzle-orm";
import type { Db } from "@/db";
import { countries, currencies, exchangeRates, locales } from "@/db/schema";

export const SUPPORTED_CURRENCIES = [
  { code: "NGN", name: "Nigerian naira", symbol: "₦", defaultLocale: "en-NG", paystackSupported: true, flutterwaveSupported: true },
  { code: "USD", name: "US dollar", symbol: "$", defaultLocale: "en-US", paystackSupported: true, flutterwaveSupported: true },
  { code: "GBP", name: "British pound", symbol: "£", defaultLocale: "en-GB", paystackSupported: false, flutterwaveSupported: true },
  { code: "EUR", name: "Euro", symbol: "€", defaultLocale: "en-IE", paystackSupported: false, flutterwaveSupported: true },
  { code: "CAD", name: "Canadian dollar", symbol: "CA$", defaultLocale: "en-CA", paystackSupported: false, flutterwaveSupported: true },
  { code: "GHS", name: "Ghanaian cedi", symbol: "GH₵", defaultLocale: "en-GH", paystackSupported: true, flutterwaveSupported: true },
  { code: "KES", name: "Kenyan shilling", symbol: "KSh", defaultLocale: "en-KE", paystackSupported: true, flutterwaveSupported: true },
  { code: "ZAR", name: "South African rand", symbol: "R", defaultLocale: "en-ZA", paystackSupported: true, flutterwaveSupported: true },
] as const;

export const LOCALE_ARCHITECTURE = [
  { code: "en", languageName: "English", nativeName: "English", direction: "ltr", fallbackCode: null, isActive: true, isReviewed: true, completionBps: 10000 },
  { code: "fr", languageName: "French", nativeName: "Français", direction: "ltr", fallbackCode: "en", isActive: true, isReviewed: true, completionBps: 10000 },
  { code: "pt", languageName: "Portuguese", nativeName: "Português", direction: "ltr", fallbackCode: "en", isActive: true, isReviewed: true, completionBps: 10000 },
  { code: "es", languageName: "Spanish", nativeName: "Español", direction: "ltr", fallbackCode: "en", isActive: true, isReviewed: true, completionBps: 10000 },
  { code: "ar", languageName: "Arabic", nativeName: "العربية", direction: "rtl", fallbackCode: "en", isActive: true, isReviewed: true, completionBps: 10000 },
  // Architected but deliberately not exposed until a complete reviewed dictionary is registered.
  { code: "de", languageName: "German", nativeName: "Deutsch", direction: "ltr", fallbackCode: "en", isActive: false, isReviewed: false, completionBps: 0 },
  { code: "zh", languageName: "Chinese", nativeName: "中文", direction: "ltr", fallbackCode: "en", isActive: false, isReviewed: false, completionBps: 0 },
  { code: "ha", languageName: "Hausa", nativeName: "Hausa", direction: "ltr", fallbackCode: "en", isActive: false, isReviewed: false, completionBps: 0 },
  { code: "yo", languageName: "Yoruba", nativeName: "Yorùbá", direction: "ltr", fallbackCode: "en", isActive: false, isReviewed: false, completionBps: 0 },
  { code: "ig", languageName: "Igbo", nativeName: "Igbo", direction: "ltr", fallbackCode: "en", isActive: false, isReviewed: false, completionBps: 0 },
] as const;

const COUNTRY_SEED = [
  { code: "NG", name: "Nigeria", defaultCurrency: "NGN", defaultLocale: "en-NG", phoneCode: "+234", phoneExample: "0803 123 4567", timezone: "Africa/Lagos", postalCodeLabel: "Postal code", taxLabel: "VAT", taxBps: 750, paymentMethods: ["GATEWAY", "BANK_TRANSFER"] },
  { code: "US", name: "United States", defaultCurrency: "USD", defaultLocale: "en-US", phoneCode: "+1", phoneExample: "+1 202 555 0123", timezone: "America/New_York", postalCodeLabel: "ZIP code", postalCodeRequired: true, taxLabel: "Sales tax", taxBps: 0 },
  { code: "GB", name: "United Kingdom", defaultCurrency: "GBP", defaultLocale: "en-GB", phoneCode: "+44", phoneExample: "+44 7700 900123", timezone: "Europe/London", postalCodeLabel: "Postcode", postalCodeRequired: true, taxLabel: "VAT", taxBps: 2000 },
  { code: "IE", name: "Ireland", defaultCurrency: "EUR", defaultLocale: "en-IE", phoneCode: "+353", phoneExample: "+353 85 123 4567", timezone: "Europe/Dublin", postalCodeLabel: "Eircode", taxLabel: "VAT", taxBps: 2300 },
  { code: "CA", name: "Canada", defaultCurrency: "CAD", defaultLocale: "en-CA", phoneCode: "+1", phoneExample: "+1 416 555 0123", timezone: "America/Toronto", postalCodeLabel: "Postal code", postalCodeRequired: true, taxLabel: "Tax", taxBps: 0 },
  { code: "GH", name: "Ghana", defaultCurrency: "GHS", defaultLocale: "en-GH", phoneCode: "+233", phoneExample: "+233 24 123 4567", timezone: "Africa/Accra", postalCodeLabel: "Digital address", taxLabel: "VAT", taxBps: 1500 },
  { code: "KE", name: "Kenya", defaultCurrency: "KES", defaultLocale: "en-KE", phoneCode: "+254", phoneExample: "+254 712 345678", timezone: "Africa/Nairobi", postalCodeLabel: "Postal code", taxLabel: "VAT", taxBps: 1600 },
  { code: "ZA", name: "South Africa", defaultCurrency: "ZAR", defaultLocale: "en-ZA", phoneCode: "+27", phoneExample: "+27 82 123 4567", timezone: "Africa/Johannesburg", postalCodeLabel: "Postal code", postalCodeRequired: true, taxLabel: "VAT", taxBps: 1500 },
  { code: "FR", name: "France", defaultCurrency: "EUR", defaultLocale: "fr-FR", phoneCode: "+33", phoneExample: "+33 6 12 34 56 78", timezone: "Europe/Paris", postalCodeLabel: "Code postal", postalCodeRequired: true, taxLabel: "TVA", taxBps: 2000 },
  { code: "ES", name: "Spain", defaultCurrency: "EUR", defaultLocale: "es-ES", phoneCode: "+34", phoneExample: "+34 612 345 678", timezone: "Europe/Madrid", postalCodeLabel: "Código postal", postalCodeRequired: true, taxLabel: "IVA", taxBps: 2100 },
  { code: "PT", name: "Portugal", defaultCurrency: "EUR", defaultLocale: "pt-PT", phoneCode: "+351", phoneExample: "+351 912 345 678", timezone: "Europe/Lisbon", postalCodeLabel: "Código postal", postalCodeRequired: true, taxLabel: "IVA", taxBps: 2300 },
  { code: "AE", name: "United Arab Emirates", defaultCurrency: "USD", defaultLocale: "ar-AE", phoneCode: "+971", phoneExample: "+971 50 123 4567", timezone: "Asia/Dubai", postalCodeLabel: "P.O. Box", taxLabel: "VAT", taxBps: 500 },
] as const;

/**
 * Idempotent reference seed. Rates labelled SEED are explicit reference values only; connect a
 * provider or enter a manual override before charging international customers.
 */
export async function seedGlobalReference(db: Db): Promise<void> {
  for (const c of SUPPORTED_CURRENCIES) {
    await db.insert(currencies).values(c).onConflictDoUpdate({
      target: currencies.code,
      set: { name: c.name, symbol: c.symbol, defaultLocale: c.defaultLocale, paystackSupported: c.paystackSupported, flutterwaveSupported: c.flutterwaveSupported },
    });
  }
  for (const l of LOCALE_ARCHITECTURE) {
    await db.insert(locales).values(l).onConflictDoUpdate({
      target: locales.code,
      set: { languageName: l.languageName, nativeName: l.nativeName, direction: l.direction, fallbackCode: l.fallbackCode, isActive: l.isActive, isReviewed: l.isReviewed, completionBps: l.completionBps },
    });
  }
  for (const c of COUNTRY_SEED) {
    await db.insert(countries).values({ ...c, paymentMethods: "paymentMethods" in c ? [...c.paymentMethods] : ["GATEWAY"] }).onConflictDoUpdate({
      target: countries.code,
      set: { name: c.name, defaultCurrency: c.defaultCurrency, defaultLocale: c.defaultLocale, phoneCode: c.phoneCode, timezone: c.timezone, taxLabel: c.taxLabel, taxBps: c.taxBps },
    });
  }

  // NGN → currency reference rates. One NGN equals (ratePpm / 1,000,000) units of the quote currency.
  // Values are intentionally marked SEED so admin UIs can disclose that they are not live rates.
  const seedRates: Record<string, number> = { USD: 667, GBP: 526, EUR: 606, CAD: 909, GHS: 10_000, KES: 86_000, ZAR: 12_000 };
  const effectiveAt = new Date("2026-01-01T00:00:00.000Z");
  for (const [quote, ratePpm] of Object.entries(seedRates)) {
    await db.insert(exchangeRates).values({ baseCurrency: "NGN", quoteCurrency: quote, ratePpm, provider: "seed", source: "SEED", effectiveAt, note: "Reference seed rate — review before enabling international checkout." }).onConflictDoNothing();
    const inverse = Math.max(1, Math.round(1_000_000_000_000 / ratePpm));
    await db.insert(exchangeRates).values({ baseCurrency: quote, quoteCurrency: "NGN", ratePpm: inverse, provider: "seed", source: "SEED", effectiveAt, note: "Reference seed rate — review before enabling international checkout." }).onConflictDoNothing();
  }
  await db.execute(sql`update currencies set updated_at = now() where code = 'NGN'`);
}
