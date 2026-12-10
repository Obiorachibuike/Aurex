import { NextResponse } from "next/server";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth/session";
import { isSameOrigin, jsonError } from "@/lib/http";
import { AppError } from "@/lib/errors";
import { enforceRateLimit } from "@/lib/rate-limit";
import { getRequestReferenceId } from "@/lib/http";
import { listCurrencies, listEnabledCurrencies } from "@/services/currency";
import { getRegionalContext, listCountries, saveRegionalPreferences } from "@/services/regional";
import { ARCHITECTED_LOCALES, LOCALE_META, isSupportedLocale } from "@/lib/i18n";

export const dynamic = "force-dynamic";

export async function GET() {
  const [region, currencies, countries, allCurrencies] = await Promise.all([
    getRegionalContext(),
    listEnabledCurrencies(),
    listCountries(true),
    listCurrencies(true),
  ]);
  const byCode = new Map(allCurrencies.map((c) => [c.code, c]));
  return NextResponse.json({
    success: true,
    locale: region.locale,
    direction: region.direction,
    country: region.country,
    currency: region.currency,
    sources: region.sources,
    detected: region.detected,
    currencies: currencies.map((c) => ({ code: c.code, name: c.name, symbol: c.symbol, locale: c.defaultLocale, gatewaySupport: { paystack: c.paystackSupported, flutterwave: c.flutterwaveSupported } })),
    countries: countries.map((c) => ({ code: c.code, name: c.name, currency: c.defaultCurrency, locale: c.defaultLocale, phoneCode: c.phoneCode, phoneExample: c.phoneExample, postalCodeLabel: c.postalCodeLabel, postalCodeRequired: c.postalCodeRequired, timezone: c.timezone })),
    locales: ARCHITECTED_LOCALES.map((code) => ({ code, ...LOCALE_META[code], supported: isSupportedLocale(code), currency: byCode.get(region.currency)?.code ?? "NGN" })),
  }, { headers: { "Cache-Control": "private, no-store" } });
}

const schema = z.object({
  locale: z.string().trim().min(2).max(10).optional(),
  country: z.string().trim().length(2).optional(),
  currency: z.string().trim().length(3).optional(),
});

export async function POST(req: Request) {
  const referenceId = getRequestReferenceId(req);
  try {
    if (!isSameOrigin(req)) throw new AppError("Cross-site regional preference updates are not allowed.", "CSRF_REJECTED", 403);
    await enforceRateLimit(`regional:${req.headers.get("x-forwarded-for") ?? "unknown"}`, 30, 60);
    const parsed = schema.parse(await req.json().catch(() => ({})));
    const user = await getCurrentUser();
    const patch = await saveRegionalPreferences(user?.id ?? null, parsed);
    const res = NextResponse.json({ success: true, ...patch, referenceId }, { headers: { "Cache-Control": "no-store" } });
    const opts = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/", maxAge: 365 * 86400 };
    if (patch.locale) res.cookies.set("avalon_locale", patch.locale, opts);
    if (patch.country) res.cookies.set("avalon_country", patch.country, opts);
    if (patch.currency) res.cookies.set("avalon_currency", patch.currency, opts);
    return res;
  } catch (e) {
    return jsonError(e, "api.regional", { req });
  }
}
