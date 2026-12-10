import { ar } from "./ar";
import { en, type Dictionary, type TranslationKey } from "./en";
import { es } from "./es";
import { fr } from "./fr";
import { pt } from "./pt";

export type { TranslationKey } from "./en";

/** Only dictionaries listed here are considered complete and reviewed. */
export const REVIEWED_DICTIONARIES: Record<string, Dictionary> = { en, fr, pt, es, ar };
export const SUPPORTED_LOCALES = ["en", "fr", "pt", "es", "ar"] as const;
export const ARCHITECTED_LOCALES = ["en", "fr", "pt", "es", "ar", "de", "zh", "ha", "yo", "ig"] as const;
export type LocaleCode = (typeof ARCHITECTED_LOCALES)[number];
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];

export const LOCALE_META: Record<string, { nativeName: string; direction: "ltr" | "rtl"; fallback: string }> = {
  en: { nativeName: "English", direction: "ltr", fallback: "en" },
  fr: { nativeName: "Français", direction: "ltr", fallback: "en" },
  pt: { nativeName: "Português", direction: "ltr", fallback: "en" },
  es: { nativeName: "Español", direction: "ltr", fallback: "en" },
  ar: { nativeName: "العربية", direction: "rtl", fallback: "en" },
  de: { nativeName: "Deutsch", direction: "ltr", fallback: "en" },
  zh: { nativeName: "中文", direction: "ltr", fallback: "en" },
  ha: { nativeName: "Hausa", direction: "ltr", fallback: "en" },
  yo: { nativeName: "Yorùbá", direction: "ltr", fallback: "en" },
  ig: { nativeName: "Igbo", direction: "ltr", fallback: "en" },
};

export function baseLocale(locale: string | null | undefined): string {
  return (locale ?? "en").trim().toLowerCase().split(/[-_]/)[0] || "en";
}

export function isSupportedLocale(locale: string | null | undefined): locale is SupportedLocale {
  return SUPPORTED_LOCALES.includes(baseLocale(locale) as SupportedLocale);
}

export function resolveLocale(locale: string | null | undefined, fallback = "en"): SupportedLocale {
  const base = baseLocale(locale);
  if (isSupportedLocale(base)) return base;
  const fallbackBase = baseLocale(fallback);
  return isSupportedLocale(fallbackBase) ? fallbackBase : "en";
}

export function directionFor(locale: string | null | undefined): "ltr" | "rtl" {
  return LOCALE_META[baseLocale(locale)]?.direction ?? "ltr";
}

export function translate(locale: string | null | undefined, key: TranslationKey, params: Record<string, string | number> = {}, fallback = "en"): string {
  const code = resolveLocale(locale, fallback);
  const dictionary = REVIEWED_DICTIONARIES[code] ?? REVIEWED_DICTIONARIES[resolveLocale(fallback)] ?? en;
  let text = dictionary[key] ?? en[key] ?? key;
  for (const [name, value] of Object.entries(params)) text = text.replaceAll(`{${name}}`, String(value));
  return text;
}

export function plural(locale: string | null | undefined, count: number, forms: Partial<Record<Intl.LDMLPluralRule, string>>, params: Record<string, string | number> = {}): string {
  let rule: Intl.LDMLPluralRule = "other";
  try {
    rule = new Intl.PluralRules(resolveLocale(locale)).select(count);
  } catch {
    rule = count === 1 ? "one" : "other";
  }
  const template = forms[rule] ?? forms.other ?? "{count}";
  return template.replaceAll("{count}", String(count)).replace(/\{(\w+)\}/g, (_, key: string) => String(params[key] ?? `{${key}}`));
}

export function formatLocalizedDate(value: Date | string | number, locale: string | null | undefined, options: Intl.DateTimeFormatOptions = { dateStyle: "medium" }): string {
  const date = value instanceof Date ? value : new Date(value);
  try {
    return new Intl.DateTimeFormat(locale || "en", options).format(date);
  } catch {
    return date.toISOString();
  }
}

export function formatLocalizedNumber(value: number, locale: string | null | undefined, options: Intl.NumberFormatOptions = {}): string {
  try {
    return new Intl.NumberFormat(locale || "en", options).format(value);
  } catch {
    return String(value);
  }
}

/** Parses accept-language by quality, retaining the highest-quality value first. */
export function preferredLocales(header: string | null | undefined): string[] {
  return (header ?? "")
    .split(",")
    .map((part) => {
      const [tag, ...params] = part.trim().split(";");
      const q = params.find((p) => p.trim().startsWith("q="));
      const quality = q ? Number(q.trim().slice(2)) : 1;
      return { tag: tag ?? "", quality: Number.isFinite(quality) ? quality : 0 };
    })
    .filter((p) => p.tag && p.quality > 0)
    .sort((a, b) => b.quality - a.quality)
    .map((p) => p.tag);
}

export const REGIONAL_COOKIE_NAMES = {
  locale: "avalon_locale",
  country: "avalon_country",
  currency: "avalon_currency",
} as const;

export const LEGACY_REGIONAL_COOKIE_NAMES = {
  locale: "aurex_locale",
  country: "aurex_country",
  currency: "aurex_currency",
} as const;
