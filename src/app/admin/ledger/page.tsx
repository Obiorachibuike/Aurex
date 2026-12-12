import type { Metadata } from "next";
import Link from "next/link";
import { reverseJournalEntryAction, upsertAccountAction, upsertExpenseCategoryAction, upsertTaxRateAction } from "@/actions/erp";
import { AdminHeader, Section } from "@/components/admin/bits";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { requireStaffPage } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/utils";
import { listAccounts, listExpenseCategories, listJournalEntries, listTaxRates, trialBalance } from "@/services/accounting";

export const metadata: Metadata = { title: "General ledger" };

export default async function LedgerAdmin({ searchParams }: { searchParams: Promise<{ from?: string; to?: string; entry?: string }> }) {
  await requireStaffPage("finance.view");
  const sp = await searchParams;
  const to = sp.to ? new Date(`${sp.to}T23:59:59+01:00`) : new Date();
  const from = sp.from ? new Date(`${sp.from}T00:00:00+01:00`) : new Date(to.getTime() - 89 * 86_400_000);
  const range = { from, to };

  const [entries, accounts, categories, taxRates, tb] = await Promise.all([
    listJournalEntries(range, 100),
    listAccounts(),
    listExpenseCategories(),
    listTaxRates(),
    trialBalance(range),
  ]);

  return (
    <>
      <AdminHeader
        title="General ledger"
        description="The double-entry ledger behind every financial figure. Entries are posted automatically by sales, refunds, receipts and payments — corrections are made by posting a reversal, never by editing a posted entry."
        actions={<Link className="btn btn-ghost" href="/admin/finance">Finance</Link>}
      />

      <div className="grid gap-4 sm:grid-cols-3 mb-6">
        <Metric label="Total debits" value={formatMoney(tb.totals.debit)} />
        <Metric label="Total credits" value={formatMoney(tb.totals.credit)} />
        <Metric label="Balanced" value={tb.totals.debit === tb.totals.credit ? "Yes" : "No"} tone={tb.totals.debit === tb.totals.credit ? "ok" : "danger"} />
      </div>

      <form className="mb-5 flex flex-wrap items-end gap-2" action="/admin/ledger" method="get">
        <div>
          <label className="label" htmlFor="ledger-from">From</label>
          <input id="ledger-from" name="from" type="date" className="input" defaultValue={sp.from ?? ""} />
        </div>
        <div>
          <label className="label" htmlFor="ledger-to">To</label>
          <input id="ledger-to" name="to" type="date" className="input" defaultValue={sp.to ?? ""} />
        </div>
        <Submit>Apply</Submit>
        <span className="text-xs text-faint">Showing {formatDate(from)} to {formatDate(to)}</span>
      </form>

      <Section title="Journal entries" className="mb-6">
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table">
            <thead><tr><th>Number</th><th>Date</th><th>Description</th><th>Source</th><th>Branch</th><th>Debit</th><th>Credit</th><th>Status</th><th>Posted by</th></tr></thead>
            <tbody>
              {entries.map((e) => (
                <tr key={e.id}>
                  <td className="font-mono text-xs">{e.number}</td>
                  <td className="text-muted whitespace-nowrap">{formatDate(e.entryDate)}</td>
                  <td className="max-w-xs"><span className="line-clamp-1">{e.description}</span><span className="block text-xs text-faint">{e.sourceId ? e.sourceId.slice(0, 8) : ""}</span></td>
                  <td className="text-muted">{e.sourceType.replace(/_/g, " ")}</td>
                  <td className="text-muted">{e.branchName ?? "Head office"}</td>
                  <td className="text-muted whitespace-nowrap">{formatMoney(e.totalDebit)}</td>
                  <td className="text-muted whitespace-nowrap">{formatMoney(e.totalCredit)}</td>
                  <td><span className={`badge ${e.status === "POSTED" ? "badge-green" : e.status === "REVERSED" ? "" : "badge-gold"}`}>{e.status}</span></td>
                  <td className="text-muted">{e.postedByName ?? "System"}</td>
                </tr>
              ))}
              {!entries.length ? <tr><td colSpan={9} className="py-8 text-center text-muted">No journal entries in this period.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </Section>

      <div className="grid gap-6 xl:grid-cols-2">
        <Section title="Trial balance">
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead><tr><th>Code</th><th>Account</th><th>Type</th><th>Debit</th><th>Credit</th><th>Balance</th></tr></thead>
              <tbody>
                {tb.lines.map((l) => (
                  <tr key={l.id}>
                    <td className="font-mono text-xs">{l.code}</td>
                    <td>{l.name}</td>
                    <td className="text-muted">{l.type}</td>
                    <td className="text-muted whitespace-nowrap">{l.debit ? formatMoney(l.debit) : "—"}</td>
                    <td className="text-muted whitespace-nowrap">{l.credit ? formatMoney(l.credit) : "—"}</td>
                    <td className="whitespace-nowrap">{formatMoney(l.balance)}</td>
                  </tr>
                ))}
                {!tb.lines.length ? <tr><td colSpan={6} className="py-8 text-center text-muted">No account movement in this period.</td></tr> : null}
              </tbody>
            </table>
          </div>
        </Section>

        <Section title="Chart of accounts">
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead><tr><th>Code</th><th>Name</th><th>Type</th><th>Normal</th><th>Status</th></tr></thead>
              <tbody>
                {accounts.map((a) => (
                  <tr key={a.id}>
                    <td className="font-mono text-xs">{a.code}</td>
                    <td>{a.name}</td>
                    <td className="text-muted">{a.type}</td>
                    <td className="text-muted">{a.normalBalance}</td>
                    <td><span className={`badge ${a.isActive ? "badge-green" : ""}`}>{a.isActive ? "Active" : "Inactive"}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <details className="border-t border-line p-4">
            <summary className="link cursor-pointer text-sm">Add or update an account</summary>
            <JsonForm action={upsertAccountAction} className="mt-3 grid gap-3 sm:grid-cols-2" resetOnSuccess>
              <div><label className="label" htmlFor="acc-code">Code *</label><input id="acc-code" name="code" required className="input" placeholder="e.g. 4300" /></div>
              <div><label className="label" htmlFor="acc-name">Name *</label><input id="acc-name" name="name" required className="input" /></div>
              <div>
                <label className="label" htmlFor="acc-type">Type *</label>
                <select id="acc-type" name="type" required className="input">
                  <option value="ASSET">Asset</option>
                  <option value="LIABILITY">Liability</option>
                  <option value="EQUITY">Equity</option>
                  <option value="REVENUE">Revenue</option>
                  <option value="EXPENSE">Expense</option>
                </select>
              </div>
              <div>
                <label className="label" htmlFor="acc-side">Normal balance *</label>
                <select id="acc-side" name="normalBalance" required className="input">
                  <option value="DEBIT">Debit</option>
                  <option value="CREDIT">Credit</option>
                </select>
              </div>
              <div className="sm:col-span-2"><Submit>Save account</Submit></div>
            </JsonForm>
          </details>
        </Section>
      </div>

      <div className="grid gap-6 xl:grid-cols-2 mt-6">
        <Section title="Income & expense categories">
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead><tr><th>Code</th><th>Name</th><th>Kind</th><th>Ledger account</th><th>Status</th></tr></thead>
              <tbody>
                {categories.map((c) => (
                  <tr key={c.id}>
                    <td className="font-mono text-xs">{c.code}</td>
                    <td>{c.name}</td>
                    <td className="text-muted">{c.kind}</td>
                    <td className="text-muted">{c.accountCode ? `${c.accountCode} · ${c.accountName}` : "—"}</td>
                    <td><span className={`badge ${c.isActive ? "badge-green" : ""}`}>{c.isActive ? "Active" : "Inactive"}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <details className="border-t border-line p-4">
            <summary className="link cursor-pointer text-sm">Add or update a category</summary>
            <JsonForm action={upsertExpenseCategoryAction} className="mt-3 grid gap-3 sm:grid-cols-2" resetOnSuccess>
              <div><label className="label" htmlFor="cat-code">Code *</label><input id="cat-code" name="code" required className="input" placeholder="e.g. RENT" /></div>
              <div><label className="label" htmlFor="cat-name">Name *</label><input id="cat-name" name="name" required className="input" /></div>
              <div>
                <label className="label" htmlFor="cat-kind">Kind *</label>
                <select id="cat-kind" name="kind" required className="input">
                  <option value="EXPENSE">Expense</option>
                  <option value="INCOME">Income</option>
                </select>
              </div>
              <div>
                <label className="label" htmlFor="cat-account">Ledger account</label>
                <select id="cat-account" name="accountCode" className="input">
                  <option value="">Default for this kind</option>
                  {accounts.map((a) => <option key={a.id} value={a.code}>{a.code} · {a.name}</option>)}
                </select>
              </div>
              <div className="sm:col-span-2"><Submit>Save category</Submit></div>
            </JsonForm>
          </details>
        </Section>

        <Section title="Tax rates">
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead><tr><th>Name</th><th>Rate</th><th>Prices include tax</th><th>From</th><th>Status</th></tr></thead>
              <tbody>
                {taxRates.map((t) => (
                  <tr key={t.id}>
                    <td className="font-medium">{t.name}</td>
                    <td className="text-muted">{(t.rateBps / 100).toFixed(2)}%</td>
                    <td className="text-muted">{t.pricesIncludeTax ? "Yes" : "No"}</td>
                    <td className="text-muted whitespace-nowrap">{formatDate(t.effectiveFrom)}</td>
                    <td><span className={`badge ${t.isActive ? "badge-green" : ""}`}>{t.isActive ? "Active" : "Inactive"}</span></td>
                  </tr>
                ))}
                {!taxRates.length ? <tr><td colSpan={5} className="py-8 text-center text-muted">No tax rates configured.</td></tr> : null}
              </tbody>
            </table>
          </div>
          <details className="border-t border-line p-4">
            <summary className="link cursor-pointer text-sm">Add a tax rate</summary>
            <JsonForm action={upsertTaxRateAction} className="mt-3 grid gap-3 sm:grid-cols-2" resetOnSuccess>
              <div><label className="label" htmlFor="tax-name">Name *</label><input id="tax-name" name="name" required className="input" placeholder="e.g. VAT" /></div>
              <div><label className="label" htmlFor="tax-rate">Rate % *</label><input id="tax-rate" name="ratePercent" type="number" min={0} max={100} step="0.01" required className="input" placeholder="e.g. 7.5" /></div>
              <div><label className="label" htmlFor="tax-from">Effective from *</label><input id="tax-from" name="effectiveFrom" type="date" required className="input" /></div>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="pricesIncludeTax" value="true" className="check" /> Prices include this tax</label>
              <div className="sm:col-span-2"><Submit>Save tax rate</Submit></div>
            </JsonForm>
          </details>
        </Section>
      </div>

      <Section title="Reverse a posted entry" className="mt-6">
        <p className="px-4 pt-3 text-xs text-muted">
          Posted entries are never edited. A reversal posts an equal and opposite entry, links it to the original, and marks the original reversed — so the audit trail stays intact.
        </p>
        <JsonForm action={reverseJournalEntryAction} className="p-4 grid gap-3 sm:grid-cols-2" resetOnSuccess>
          <div className="sm:col-span-2">
            <label className="label" htmlFor="rev-entry">Journal entry *</label>
            <select id="rev-entry" name="id" required className="input">
              <option value="">Select an entry</option>
              {entries.filter((e) => e.status === "POSTED").map((e) => (
                <option key={e.id} value={e.id}>{e.number} — {e.description} ({formatMoney(e.totalDebit)})</option>
              ))}
            </select>
          </div>
          <div className="sm:col-span-2"><label className="label" htmlFor="rev-reason">Reason *</label><input id="rev-reason" name="reason" required minLength={5} className="input" placeholder="Why is this being reversed?" /></div>
          <div className="sm:col-span-2"><Submit>Post reversal</Submit></div>
        </JsonForm>
      </Section>
      <span className="sr-only">{sp.entry ?? ""}</span>
    </>
  );
}

function Metric({ label, value, tone = "default" }: { label: string; value: string; tone?: "default" | "ok" | "danger" }) {
  return (
    <div className="rounded-xl border border-line bg-card p-4">
      <div className="text-xs uppercase tracking-wide text-faint">{label}</div>
      <div className={`mt-1 text-2xl font-semibold ${tone === "danger" ? "text-danger" : tone === "ok" ? "text-success" : ""}`}>{value}</div>
    </div>
  );
}
