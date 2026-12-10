"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { saveRegionalPreferencesAction } from "@/actions/regional";
import { cn } from "@/lib/utils";

export type RegionalOption = { code: string; name: string; nativeName?: string; symbol?: string; phoneCode?: string; currency?: string; locale?: string; supported?: boolean };

export function RegionalSelector({ locale, country, currency, locales, countries, currencies, compact = false }: {
  locale: string;
  country: string;
  currency: string;
  locales: RegionalOption[];
  countries: RegionalOption[];
  currencies: RegionalOption[];
  compact?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const currentCountry = countries.find((c) => c.code === country);
  const currentCurrency = currencies.find((c) => c.code === currency);
  const currentLocale = locales.find((l) => l.code === locale);
  return (
    <div className="relative">
      <button
        type="button"
        className={cn("btn btn-ghost btn-sm", compact && "px-2 text-xs")}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
      >
        <span aria-hidden>{currentCountry?.code === "NG" ? "🇳🇬" : "🌍"}</span>
        <span className="hidden md:inline">{currentLocale?.nativeName ?? locale.toUpperCase()}</span>
        <span className="text-faint">·</span>
        <span>{currentCurrency?.symbol ?? ""}{currency}</span>
      </button>
      {open ? (
        <div role="dialog" aria-label="Regional preferences" className="absolute right-0 z-50 mt-2 w-[min(22rem,calc(100vw-2rem))] rounded-xl border border-line bg-surface p-4 shadow-2xl">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-semibold">Region & language</h2>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setOpen(false)} aria-label="Close">✕</button>
          </div>
          <form
            action={(fd) => {
              setMessage(null);
              start(async () => {
                const res = await saveRegionalPreferencesAction(null, fd);
                if (res?.ok) {
                  setOpen(false);
                  router.refresh();
                } else setMessage(res?.error ?? "Could not save preferences.");
              });
            }}
            className="space-y-3"
          >
            <label className="block text-xs text-muted">
              Language
              <select name="locale" defaultValue={locale} className="input mt-1">
                {locales.filter((l) => l.supported !== false).map((l) => <option key={l.code} value={l.code}>{l.nativeName ?? l.name}</option>)}
              </select>
            </label>
            <label className="block text-xs text-muted">
              Country
              <select name="country" defaultValue={country} className="input mt-1">
                {countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
              </select>
            </label>
            <label className="block text-xs text-muted">
              Currency
              <select name="currency" defaultValue={currency} className="input mt-1">
                {currencies.map((c) => <option key={c.code} value={c.code}>{c.symbol} {c.code} — {c.name}</option>)}
              </select>
              <span className="hint">Changing country does not change a currency you have already selected.</span>
            </label>
            {message ? <p role="alert" className="text-xs text-danger">{message}</p> : null}
            <button type="submit" disabled={pending} className="btn btn-gold w-full">{pending ? "Saving…" : "Apply preferences"}</button>
          </form>
        </div>
      ) : null}
    </div>
  );
}
