import type { Metadata } from "next";
import {
  addManualRateAction,
  refreshRatesAction,
  saveCountryAction,
  saveInternationalSettingsAction,
  setCurrencyActiveAction,
} from "@/actions/global-admin";
import { AdminHeader, Section, Stat } from "@/components/admin/bits";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { requireStaffPage } from "@/lib/auth/session";
import { permissionGranted } from "@/lib/auth/permissions";
import { formatDate } from "@/lib/utils";
import { listCurrencies, currencySummary, getRateHistory } from "@/services/currency";
import { listCountries } from "@/services/regional";
import { getSetting } from "@/services/settings";

export const metadata: Metadata = { title: "International & currency" };

export default async function GlobalAdmin() {
  const user = await requireStaffPage("settings.manage");
  const [currencies, countries, settings, summary, history] = await Promise.all([
    listCurrencies(false),
    listCountries(false),
    getSetting("international"),
    currencySummary(),
    getRateHistory("NGN", "USD", 8),
  ]);
  const has = (permission: string) => permissionGranted(user.permissions, permission);
  const canManage = has("settings.manage");
  const canFinance = has("finance.manage");

  return (
    <>
      <AdminHeader
        title="International & currency"
        description="Product prices keep their original currency. Conversion uses the rate captured at the transaction, so historical orders, invoices and analytics never change when rates move."
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Base currency" value={settings.baseCurrency} hint={`${currencies.filter((c) => c.isActive).length} active currencies`} />
        <Stat label="Countries" value={countries.filter((c) => c.isActive).length} hint="Active selling regions" />
        <Stat label="International checkout" value={settings.internationalCheckoutEnabled ? "On" : "Off"} tone={settings.internationalCheckoutEnabled ? "gold" : "warn"} />
        <Stat label="Rate provider" value={settings.rateProvider} hint="Manual + optional API" />
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-3">
        {canManage ? (
          <Section title="Global settings" className="xl:col-span-2">
            <JsonForm action={saveInternationalSettingsAction} className="grid gap-3 p-5 sm:grid-cols-2">
              <div><label className="label" htmlFor="baseCurrency">Base currency</label>
                <select id="baseCurrency" name="baseCurrency" className="input" defaultValue={settings.baseCurrency}>
                  {currencies.map((c) => <option key={c.code} value={c.code}>{c.code} — {c.name}</option>)}
                </select>
              </div>
              <div><label className="label" htmlFor="rateProvider">Rate provider</label>
                <select id="rateProvider" name="rateProvider" className="input" defaultValue={settings.rateProvider}>
                  <option value="manual">Manual rates</option>
                  <option value="exchangerate_host">exchangerate.host compatible API</option>
                  <option value="openexchangerates">Open Exchange Rates compatible API</option>
                </select>
              </div>
              <div><label className="label" htmlFor="fallbackLocale">Fallback locale</label>
                <select id="fallbackLocale" name="fallbackLocale" className="input" defaultValue={settings.fallbackLocale}>
                  <option value="en-NG">English (Nigeria)</option><option value="en-GH">English (Ghana)</option>
                  <option value="en-KE">English (Kenya)</option><option value="en-GB">English (UK)</option>
                </select>
              </div>
              <div><label className="label" htmlFor="defaultCountry">Default country</label>
                <select id="defaultCountry" name="defaultCountry" className="input" defaultValue={settings.defaultCountry}>
                  {countries.map((c) => <option key={c.code} value={c.code}>{c.name}</option>)}
                </select>
              </div>
              <fieldset className="sm:col-span-2">
                <legend className="label">Enabled currencies</legend>
                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {currencies.map((c) => (
                    <label key={c.code} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" name="enabledCurrencies" value={c.code} defaultChecked={settings.enabledCurrencies.includes(c.code)} className="check" />
                      {c.code}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="sm:col-span-2 flex flex-wrap gap-x-6 gap-y-2">
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="autoDetectCountry" defaultChecked={settings.autoDetectCountry} className="check" /> Detect country from browser locale</label>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="autoDetectLanguage" defaultChecked={settings.autoDetectLanguage} className="check" /> Detect language from browser</label>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="internationalCheckoutEnabled" defaultChecked={settings.internationalCheckoutEnabled} className="check" /> Enable international checkout</label>
              </div>
              <div className="sm:col-span-2"><Submit className="btn-sm">Save global settings</Submit></div>
            </JsonForm>
          </Section>
        ) : null}

        <Section title="Exchange rates">
          <div className="p-5 space-y-4">
            {canFinance ? (
              <JsonForm action={refreshRatesAction} className="flex flex-wrap items-end gap-2">
                <input type="hidden" name="provider" value={settings.rateProvider} />
                <Submit className="btn-sm btn-outline">Fetch latest rates</Submit>
                <span className="text-xs text-faint">Cached for 6 hours; immutable history is kept.</span>
              </JsonForm>
            ) : null}
            <ul className="space-y-1.5 text-sm">
              {history.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-2 rounded-lg border border-line px-3 py-2">
                  <span>NGN → USD <span className="text-xs text-faint">{r.source}</span></span>
                  <span className="tabular-nums">{(r.ratePpm / 1_000_000).toFixed(4)}</span>
                </li>
              ))}
              {!history.length ? <li className="text-muted">No NGN/USD rates yet.</li> : null}
            </ul>
          </div>
        </Section>
      </div>

      <Section title="Currencies" className="mt-6">
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table">
            <thead><tr><th>Code</th><th>Name</th><th>Symbol</th><th>Minor units</th><th>Gateway</th><th>Status</th><th>Manual rate</th></tr></thead>
            <tbody>
              {currencies.map((c) => (
                <tr key={c.code}>
                  <td className="font-medium">{c.code}{settings.baseCurrency === c.code ? <span className="ml-1 text-xs text-gold-bright">base</span> : null}</td>
                  <td>{c.name}</td><td className="text-muted">{c.symbol}</td><td>{c.minorUnit}</td>
                  <td className="text-muted text-xs">{c.paystackSupported ? "Paystack" : "—"}{c.flutterwaveSupported ? " · Flutterwave" : ""}</td>
                  <td>
                    {canManage ? (
                      <JsonForm action={setCurrencyActiveAction} className="inline">
                        <input type="hidden" name="code" value={c.code} />
                        <input type="hidden" name="active" value={String(!c.isActive)} />
                        <button type="submit" className={`badge cursor-pointer ${c.isActive ? "badge-green" : ""}`}>{c.isActive ? "Active" : "Inactive"}</button>
                      </JsonForm>
                    ) : <span className={`badge ${c.isActive ? "badge-green" : ""}`}>{c.isActive ? "Active" : "Inactive"}</span>}
                  </td>
                  <td>{summary.latestRates.find((r) => r.quoteCurrency === c.code) ? (summary.latestRates.find((r) => r.quoteCurrency === c.code)!.ratePpm / 1_000_000).toFixed(4) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>

      {canFinance ? (
        <Section title="Add manual exchange-rate override" className="mt-6">
          <JsonForm action={addManualRateAction} className="grid gap-3 p-5 sm:grid-cols-3">
            <div><label className="label" htmlFor="rate-base">Base</label><input id="rate-base" name="baseCurrency" defaultValue={settings.baseCurrency} className="input" required /></div>
            <div><label className="label" htmlFor="rate-quote">Quote currency</label><input id="rate-quote" name="quoteCurrency" placeholder="USD" className="input" required /></div>
            <div><label className="label" htmlFor="rate-value">Rate (1 base = quote)</label><input id="rate-value" name="rate" type="number" step="0.000001" min="0.000001" className="input" required /></div>
            <div><label className="label" htmlFor="rate-expires">Expires (optional)</label><input id="rate-expires" name="expiresAt" type="date" className="input" /></div>
            <div className="sm:col-span-2"><label className="label" htmlFor="rate-note">Note</label><input id="rate-note" name="note" className="input" /></div>
            <div><Submit className="btn-sm">Save override</Submit></div>
          </JsonForm>
        </Section>
      ) : null}

      <Section title="Country configuration" className="mt-6">
        <div className="grid gap-4 p-4 lg:grid-cols-2">
          {countries.map((c) => (
            <details key={c.code} className="rounded-xl border border-line p-4">
              <summary className="cursor-pointer text-sm font-medium">{c.name} <span className="ml-2 text-xs text-faint">{c.code} · {c.defaultCurrency} · {c.defaultLocale} · {c.timezone}</span></summary>
              <JsonForm action={saveCountryAction} className="mt-3 grid gap-2 sm:grid-cols-2">
                <input type="hidden" name="code" value={c.code} />
                <div><label className="label">Currency</label><input name="defaultCurrency" defaultValue={c.defaultCurrency} className="input" /></div>
                <div><label className="label">Locale</label><input name="defaultLocale" defaultValue={c.defaultLocale} className="input" /></div>
                <div><label className="label">Timezone</label><input name="timezone" defaultValue={c.timezone} className="input" /></div>
                <div><label className="label">Tax label</label><input name="taxLabel" defaultValue={c.taxLabel ?? ""} className="input" /></div>
                <div><label className="label">Tax (basis points)</label><input name="taxBps" type="number" defaultValue={c.taxBps} className="input" /></div>
                <div className="flex items-end gap-3">
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="isActive" defaultChecked={c.isActive} className="check" /> Active</label>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="international" defaultChecked={Boolean((c.delivery as { international?: boolean }).international)} className="check" /> Deliver</label>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="customsRequired" defaultChecked={Boolean((c.delivery as { customsRequired?: boolean }).customsRequired)} className="check" /> Customs</label>
                </div>
                <div className="sm:col-span-2"><Submit className="btn-sm">Save {c.name}</Submit></div>
              </JsonForm>
            </details>
          ))}
        </div>
      </Section>
      <p className="mt-4 text-xs text-faint">Updated {formatDate(new Date())} · Prices display in {settings.baseCurrency} by default.</p>
    </>
  );
}
