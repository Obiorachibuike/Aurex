import type { Metadata } from "next";
import Link from "next/link";
import {
  approveFinancialTransactionAction,
  recordFinancialTransactionAction,
  recordReceivablePaymentAction,
} from "@/actions/erp";
import { AdminHeader, Section } from "@/components/admin/bits";
import { BranchFilter } from "@/components/admin/branch-filter";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { requireStaffPage } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/utils";
import {
  balanceSheet,
  cashFlowSummary,
  getFinancialDashboard,
  getPayablesSummary,
  getReceivablesSummary,
  getTaxSummary,
  incomeStatement,
  listExpenseCategories,
  listFinancialTransactions,
  listReconciliations,
} from "@/services/accounting";
import { getBranchOptions } from "@/services/locations";

export const metadata: Metadata = { title: "Finance" };

const PRESETS: [string, string, number][] = [
  ["this-month", "This month", 0],
  ["last-month", "Last month", 1],
  ["last-30", "Last 30 days", -30],
  ["last-90", "Last 90 days", -90],
  ["this-year", "This year", -365],
];

function rangeFor(key: string) {
  const now = new Date();
  const endOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59);
  switch (key) {
    case "last-month": {
      const from = new Date(now.getFullYear(), now.getMonth() - 1, 1);
      const to = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59);
      return { from, to, label: "Last month" };
    }
    case "last-30":
      return { from: new Date(now.getTime() - 30 * 86_400_000), to: endOfDay(now), label: "Last 30 days" };
    case "last-90":
      return { from: new Date(now.getTime() - 90 * 86_400_000), to: endOfDay(now), label: "Last 90 days" };
    case "this-year":
      return { from: new Date(now.getFullYear(), 0, 1), to: endOfDay(now), label: "This year" };
    default:
      return { from: new Date(now.getFullYear(), now.getMonth(), 1), to: endOfDay(now), label: "This month" };
  }
}

export default async function FinanceAdmin({ searchParams }: { searchParams: Promise<{ range?: string; branchId?: string }> }) {
  await requireStaffPage("finance.view");
  const sp = await searchParams;
  const range = rangeFor(sp.range ?? "this-month");
  const branchId = sp.branchId && /^[0-9a-f-]{36}$/i.test(sp.branchId) ? sp.branchId : null;
  const scoped = { ...range, branchId };

  const [dashboard, pnl, bs, cash, tax, receivables, payables, categories, transactions, reconciliations, branches] = await Promise.all([
    getFinancialDashboard(scoped),
    incomeStatement(scoped),
    balanceSheet(scoped),
    cashFlowSummary(scoped),
    getTaxSummary(scoped),
    getReceivablesSummary(branchId),
    getPayablesSummary(),
    listExpenseCategories(),
    listFinancialTransactions({ from: range.from, to: range.to, branchId, limit: 100 }),
    listReconciliations(10),
    getBranchOptions(),
  ]);

  const href = (patch: Record<string, string>) =>
    `/admin/finance?${new URLSearchParams({ range: sp.range ?? "this-month", ...(branchId ? { branchId } : {}), ...patch })}`;

  return (
    <>
      <AdminHeader
        title="Finance"
        description="Every figure here is derived from posted records — orders, payments, refunds, supplier invoices and manual entries. Nothing is typed in as a balance."
        actions={
          <>
            <Link className="btn btn-ghost" href="/admin/ledger">General ledger</Link>
            <Link className="btn btn-ghost" href="/admin/receivables">Receivables</Link>
          </>
        }
      />

      <div className="mb-5 flex flex-wrap items-end gap-2">
        {PRESETS.map(([key, label]) => (
          <Link key={key} className={`btn btn-sm ${(sp.range ?? "this-month") === key ? "btn-gold" : "btn-outline"}`} href={href({ range: key })}>
            {label}
          </Link>
        ))}
        <BranchFilter branches={branches} basePath="/admin/finance" label="Branch filter" />
        <span className="text-xs text-faint">{range.label} · {formatDate(range.from)} to {formatDate(range.to)}</span>
      </div>

      {!dashboard.ledgerBalanced ? (
        <p className="mb-4 rounded-lg border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-sm text-warning-ink">
          The ledger is not balanced for this period. Check the <Link className="link" href="/admin/ledger">journal entries</Link> before relying on these figures.
        </p>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4 mb-6">
        <Stat label="Gross revenue" value={formatMoney(dashboard.grossRevenue)} hint={`${dashboard.orderCount} paid order(s)`} />
        <Stat label="Cash received" value={formatMoney(dashboard.cashReceived)} hint="Verified payments only" />
        <Stat label="Gross profit" value={formatMoney(dashboard.grossProfit)} hint={`COGS ${formatMoney(dashboard.costOfGoodsSold)}`} />
        <Stat label="Net profit" value={formatMoney(dashboard.netProfit)} hint={`after ${formatMoney(dashboard.operatingExpenses)} expenses`} tone={dashboard.netProfit < 0 ? "warn" : undefined} />
        <Stat label="Customers owe" value={formatMoney(dashboard.outstandingReceivables)} hint={`${formatMoney(receivables.overdue)} overdue`} href="/admin/receivables" />
        <Stat label="Owed to suppliers" value={formatMoney(dashboard.outstandingPayables)} hint={`${formatMoney(dashboard.overduePayables)} overdue`} href="/admin/supplier-invoices" />
        <Stat label="Cash & bank" value={formatMoney(dashboard.cashPosition.total)} hint="From the ledger" />
        <Stat label={`VAT payable (${tax.label})`} value={formatMoney(tax.netPayable)} hint={`output ${formatMoney(tax.outputVat)}, input ${formatMoney(tax.inputVat)}`} />
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        <Section title={`Profit & loss — ${range.label}`}>
          <div className="p-4 space-y-1.5 text-sm">
            <p className="text-xs uppercase tracking-wide text-faint">Revenue</p>
            {pnl.revenueLines.map((l) => <Row key={l.id} label={`${l.code} · ${l.name}`} value={l.balance} muted />)}
            {!pnl.revenueLines.length ? <p className="text-muted text-xs">No revenue posted in this period.</p> : null}
            <Row label="Total revenue" value={pnl.grossRevenue} strong />
            <p className="pt-2 text-xs uppercase tracking-wide text-faint">Cost of goods sold</p>
            {pnl.cogsLines.map((l) => <Row key={l.id} label={`${l.code} · ${l.name}`} value={-l.balance} muted />)}
            <Row label="Total COGS" value={-pnl.costOfGoodsSold} strong />
            <Row label="Gross profit" value={pnl.grossProfit} strong />
            <p className="pt-2 text-xs uppercase tracking-wide text-faint">Operating expenses</p>
            {pnl.expenseLines.map((l) => <Row key={l.id} label={`${l.code} · ${l.name}`} value={-l.balance} muted />)}
            {!pnl.expenseLines.length ? <p className="text-muted text-xs">No operating expenses posted in this period.</p> : null}
            <Row label="Total operating expenses" value={-pnl.operatingExpenses} strong />
            <Row label="Net profit" value={pnl.netProfit} strong />
            <p className="pt-2 text-xs text-faint">
              Gross margin {(pnl.grossMarginBps / 100).toFixed(1)}% · net margin {(pnl.netMarginBps / 100).toFixed(1)}% · VAT collected {formatMoney(pnl.vatCollected)} · ledger balanced: {String(pnl.balanced)}
            </p>
          </div>
        </Section>

        <Section title={`Balance sheet — as at ${formatDate(range.to)}`}>
          <div className="p-4 space-y-3 text-sm">
            <div>
              <p className="mb-1 text-xs uppercase tracking-wide text-faint">Assets</p>
              {bs.lines.filter((l) => l.type === "ASSET").map((l) => <Row key={l.id} label={`${l.code} · ${l.name}`} value={l.balance} />)}
              <Row label="Total assets" value={bs.assets} strong />
            </div>
            <div>
              <p className="mb-1 text-xs uppercase tracking-wide text-faint">Liabilities</p>
              {bs.lines.filter((l) => l.type === "LIABILITY").map((l) => <Row key={l.id} label={`${l.code} · ${l.name}`} value={l.balance} />)}
              <Row label="Total liabilities" value={bs.liabilities} strong />
            </div>
            <div>
              <p className="mb-1 text-xs uppercase tracking-wide text-faint">Equity</p>
              {bs.lines.filter((l) => l.type === "EQUITY").map((l) => <Row key={l.id} label={`${l.code} · ${l.name}`} value={l.balance} />)}
              <Row label="Retained earnings" value={bs.retainedEarnings} muted />
              <Row label="Total equity" value={bs.equity} strong />
            </div>
            <p className="text-xs text-faint">Assets = liabilities + equity: {String(bs.balanced)}</p>
          </div>
        </Section>
      </div>

      <div className="grid gap-6 xl:grid-cols-2 mt-6">
        <Section title={`Cash flow — ${range.label}`}>
          <div className="p-4 space-y-1.5 text-sm">
            <Row label="Cash in" value={cash.inflow} />
            <Row label="Cash out" value={-cash.outflow} />
            <Row label="Net movement" value={cash.netMovement} strong />
            <Row label="Closing cash & bank" value={cash.closingCash} strong />
            <div className="pt-3">
              <p className="mb-1 text-xs uppercase tracking-wide text-faint">By account</p>
              {cash.byAccount.map((a) => <Row key={a.code} label={`${a.code} · ${a.name}`} value={a.closing} muted />)}
            </div>
            <div className="pt-3">
              <p className="mb-1 text-xs uppercase tracking-wide text-faint">Payments by tender</p>
              {dashboard.byTender.map((t) => <Row key={t.method} label={`${t.method.replace(/_/g, " ")} (${t.count})`} value={t.total} muted />)}
              {!dashboard.byTender.length ? <p className="text-xs text-muted">No successful payments in this period.</p> : null}
            </div>
          </div>
        </Section>

        <Section title={`Tax — ${tax.label}`}>
          <div className="p-4 space-y-1.5 text-sm">
            <Row label="Output VAT (collected)" value={tax.outputVat} />
            <Row label="Input VAT (paid)" value={tax.inputVat} />
            <Row label="Net VAT payable" value={tax.netPayable} strong />
            <Row label="Withholding tax held" value={tax.withholdingTax} />
            <p className="pt-2 text-xs text-faint">Configured rate {tax.ratePercent}%. Change it in <Link className="link" href="/admin/settings">settings</Link>.</p>
          </div>
        </Section>
      </div>

      <div className="grid gap-6 xl:grid-cols-2 mt-6">
        <Section title="Record an expense or other income">
          <p className="px-4 pt-3 text-xs text-muted">
            Entries post to the ledger straight away if you hold <code className="font-mono">finance.manage</code>; otherwise they wait for approval. Every entry keeps its category and who recorded it.
          </p>
          <JsonForm action={recordFinancialTransactionAction} className="p-4 grid gap-3 sm:grid-cols-2" resetOnSuccess>
            <div>
              <label className="label" htmlFor="ft-kind">Type *</label>
              <select id="ft-kind" name="kind" required className="input">
                <option value="EXPENSE">Expense</option>
                <option value="INCOME">Other income</option>
              </select>
            </div>
            <div><label className="label" htmlFor="ft-amount">Amount (₦) *</label><input id="ft-amount" name="amountNaira" type="number" min={0.01} step="0.01" required className="input" /></div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="ft-category">Category *</label>
              <select id="ft-category" name="categoryCode" required className="input">
                <option value="">Select a category</option>
                {categories.map((c) => <option key={c.id} value={c.code}>{c.name} ({c.kind.toLowerCase()}{c.accountCode ? ` · ${c.accountCode}` : ""})</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="ft-method">Payment method *</label>
              <select id="ft-method" name="paymentMethod" required className="input">
                <option value="CASH">Cash</option>
                <option value="BANK_TRANSFER">Bank transfer</option>
                <option value="CARD">Card</option>
                <option value="CHEQUE">Cheque</option>
                <option value="OTHER">Other</option>
              </select>
            </div>
            <div><label className="label" htmlFor="ft-date">Occurred on *</label><input id="ft-date" name="occurredOn" type="date" required className="input" /></div>
            <div className="sm:col-span-2"><label className="label" htmlFor="ft-desc">Description *</label><input id="ft-desc" name="description" required minLength={3} className="input" /></div>
            <div>
              <label className="label" htmlFor="ft-branch">Branch</label>
              <select id="ft-branch" name="branchId" className="input">
                <option value="">Head office</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
            <div><label className="label" htmlFor="ft-ref">Reference</label><input id="ft-ref" name="reference" className="input" /></div>
            <div className="sm:col-span-2"><Submit>Record entry</Submit></div>
          </JsonForm>
        </Section>

        <Section title="Record a customer payment">
          <p className="px-4 pt-3 text-xs text-muted">
            Records money received outside a payment gateway — bank transfer, cash on delivery settled later, cheque. It reduces what the customer owes and posts to the ledger.
          </p>
          <JsonForm action={recordReceivablePaymentAction} className="p-4 grid gap-3 sm:grid-cols-2" resetOnSuccess>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="rp-customer">Customer *</label>
              <select id="rp-customer" name="customerId" required className="input">
                <option value="">Select a customer</option>
                {receivables.accounts.map((a) => <option key={a.customerId} value={a.customerId}>{a.name} — outstanding {formatMoney(a.outstanding)}</option>)}
              </select>
              {!receivables.accounts.length ? <p className="mt-1 text-xs text-faint">No customer has an outstanding balance right now.</p> : null}
            </div>
            <div><label className="label" htmlFor="rp-amount">Amount (₦) *</label><input id="rp-amount" name="amountNaira" type="number" min={0.01} step="0.01" required className="input" /></div>
            <div>
              <label className="label" htmlFor="rp-method">Method *</label>
              <select id="rp-method" name="method" required className="input">
                <option value="BANK_TRANSFER">Bank transfer</option>
                <option value="CASH">Cash</option>
                <option value="CHEQUE">Cheque</option>
                <option value="CARD">Card</option>
              </select>
            </div>
            <div><label className="label" htmlFor="rp-ref">Reference *</label><input id="rp-ref" name="reference" required className="input" /></div>
            <div><label className="label" htmlFor="rp-date">Received on *</label><input id="rp-date" name="receivedAt" type="date" required className="input" /></div>
            <div className="sm:col-span-2"><Submit>Record payment</Submit></div>
          </JsonForm>
        </Section>
      </div>

      <Section title="Income & expense records" className="mt-6">
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table">
            <thead><tr><th>Date</th><th>Type</th><th>Description</th><th>Category</th><th>Method</th><th>Branch</th><th>Amount</th><th>Status</th><th>By</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {transactions.map((t) => (
                <tr key={t.id}>
                  <td className="text-muted whitespace-nowrap">{formatDate(t.occurredOn)}</td>
                  <td><span className={`badge ${t.kind === "INCOME" ? "badge-green" : ""}`}>{t.kind}</span></td>
                  <td className="max-w-xs"><span className="line-clamp-1">{t.description}</span></td>
                  <td className="text-muted">{t.categoryName ?? "—"}</td>
                  <td className="text-muted">{t.paymentMethod.replace(/_/g, " ")}</td>
                  <td className="text-muted">{t.branchName ?? "Head office"}</td>
                  <td className="whitespace-nowrap">{formatMoney(t.amount)}</td>
                  <td><span className={`badge ${t.status === "APPROVED" ? "badge-green" : t.status === "REJECTED" ? "" : "badge-gold"}`}>{t.status}</span></td>
                  <td className="text-muted">{t.recordedBy ?? "System"}</td>
                  <td>
                    {t.status === "PENDING" ? (
                      <div className="flex gap-2">
                        <JsonForm action={approveFinancialTransactionAction}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="decision" value="approve" /><Submit className="btn-sm">Approve</Submit></JsonForm>
                        <JsonForm action={approveFinancialTransactionAction}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="decision" value="reject" /><Submit className="btn-sm btn-outline">Reject</Submit></JsonForm>
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
              {!transactions.length ? <tr><td colSpan={10} className="py-8 text-center text-muted">No income or expense records in this period.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </Section>

      <div className="grid gap-6 xl:grid-cols-2 mt-6">
        <Section title="Customer balances" actions={<Link className="link text-sm" href="/admin/receivables">All receivables</Link>}>
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead><tr><th>Customer</th><th>Outstanding</th><th>Credit limit</th><th>Oldest unpaid</th></tr></thead>
              <tbody>
                {receivables.accounts.slice(0, 10).map((a) => (
                  <tr key={a.customerId}>
                    <td><div className="font-medium">{a.name}</div><div className="text-xs text-faint">{a.email}</div></td>
                    <td className={a.limitExceeded ? "text-danger" : ""}>{formatMoney(a.outstanding)}</td>
                    <td className="text-muted">{a.creditLimit != null ? formatMoney(a.creditLimit) : "—"}</td>
                    <td className="text-muted whitespace-nowrap">{a.oldestUnpaid ?? "—"}</td>
                  </tr>
                ))}
                {!receivables.accounts.length ? <tr><td colSpan={4} className="py-8 text-center text-muted">No outstanding customer balances.</td></tr> : null}
              </tbody>
            </table>
          </div>
          <div className="border-t border-line px-4 py-3 text-sm text-muted">
            Total outstanding <span className="font-medium text-foreground">{formatMoney(receivables.outstanding)}</span> · overdue {formatMoney(receivables.overdue)} · {receivables.overLimit} over limit
          </div>
        </Section>

        <Section title="Supplier balances" actions={<Link className="link text-sm" href="/admin/supplier-invoices">All payables</Link>}>
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead><tr><th>Supplier</th><th>Open invoices</th><th>Overdue</th><th>Outstanding</th></tr></thead>
              <tbody>
                {payables.accounts.slice(0, 10).map((a) => (
                  <tr key={a.supplierId}>
                    <td><div className="font-medium">{a.name}</div><div className="text-xs text-faint">{a.openInvoices} open invoice(s)</div></td>
                    <td className="text-muted">{a.openInvoices}</td>
                    <td className={a.overdue > 0 ? "text-danger" : "text-muted"}>{formatMoney(a.overdue)}</td>
                    <td className={a.overdue > 0 ? "text-danger" : ""}>{formatMoney(a.outstanding)}</td>
                  </tr>
                ))}
                {!payables.accounts.length ? <tr><td colSpan={4} className="py-8 text-center text-muted">No outstanding supplier balances.</td></tr> : null}
              </tbody>
            </table>
          </div>
          <div className="border-t border-line px-4 py-3 text-sm text-muted">
            Total outstanding <span className="font-medium text-foreground">{formatMoney(payables.outstanding)}</span> · overdue {formatMoney(payables.overdue)}
          </div>
        </Section>
      </div>

      <Section title="Payment provider reconciliations" className="mt-6">
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table">
            <thead><tr><th>When</th><th>Provider</th><th>Period</th><th>Matched</th><th>Unmatched (provider)</th><th>Unmatched (local)</th><th>Amount differences</th><th>Duplicate refs</th><th>Status</th><th>Run by</th></tr></thead>
            <tbody>
              {reconciliations.map((r) => (
                <tr key={r.id}>
                  <td className="text-muted whitespace-nowrap">{formatDate(r.createdAt, true)}</td>
                  <td className="text-muted">{r.provider}</td>
                  <td className="text-muted whitespace-nowrap">{formatDate(r.periodStart)} – {formatDate(r.periodEnd)}</td>
                  <td className="text-muted">{r.matchedCount}</td>
                  <td className={r.unmatchedProviderCount ? "text-danger" : "text-muted"}>{r.unmatchedProviderCount}</td>
                  <td className={r.unmatchedLocalCount ? "text-danger" : "text-muted"}>{r.unmatchedLocalCount}</td>
                  <td className={r.discrepancyCount ? "text-danger" : "text-muted"}>{r.discrepancyCount}</td>
                  <td className={r.duplicateReferenceCount ? "text-warning" : "text-muted"}>{r.duplicateReferenceCount}</td>
                  <td><span className={`badge ${r.status === "COMPLETED" ? "badge-green" : "badge-gold"}`}>{r.status}</span></td>
                  <td className="text-muted">{r.runByName ?? "System"}</td>
                </tr>
              ))}
              {!reconciliations.length ? <tr><td colSpan={10} className="py-8 text-center text-muted">No reconciliation runs yet. Reconcile from the payments page.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </Section>

      <p className="mt-6 text-xs text-faint">{transactions.length} record(s) shown for {range.label}. Generated {formatDate(new Date(), true)}.</p>
    </>
  );
}

function Stat({ label, value, hint, href, tone }: { label: string; value: string; hint?: string; href?: string; tone?: "warn" }) {
  const body = (
    <>
      <div className="text-xs uppercase tracking-wide text-faint">{label}</div>
      <div className={`mt-1 text-xl font-semibold ${tone === "warn" ? "text-warning" : ""}`}>{value}</div>
      {hint ? <div className="mt-0.5 text-xs text-muted">{hint}</div> : null}
    </>
  );
  return href ? <Link className="rounded-xl border border-line bg-card p-4 transition-colors hover:border-gold/50" href={href}>{body}</Link> : <div className="rounded-xl border border-line bg-card p-4">{body}</div>;
}

function Row({ label, value, strong, muted }: { label: string; value: number; strong?: boolean; muted?: boolean }) {
  return (
    <div className={`flex items-baseline justify-between gap-3 ${muted ? "text-muted" : ""}`}>
      <span>{label}</span>
      <span className={`tabular-nums whitespace-nowrap ${strong ? "font-semibold" : ""}`}>{formatMoney(value)}</span>
    </div>
  );
}
