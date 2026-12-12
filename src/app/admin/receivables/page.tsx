import type { Metadata } from "next";
import Link from "next/link";
import { recordReceivablePaymentAction } from "@/actions/erp";
import { AdminHeader, Section } from "@/components/admin/bits";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { requireStaffPage } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/utils";
import { getReceivablesSummary, getCustomerStatement } from "@/services/accounting";

export const metadata: Metadata = { title: "Receivables" };

export default async function ReceivablesAdmin({ searchParams }: { searchParams: Promise<{ customer?: string }> }) {
  await requireStaffPage("customers.view");
  const sp = await searchParams;
  const summary = await getReceivablesSummary();
  const customerId = sp.customer && /^[0-9a-f-]{36}$/i.test(sp.customer) ? sp.customer : null;
  const to = new Date();
  const from = new Date(to.getTime() - 364 * 86_400_000);
  const statement = customerId ? await getCustomerStatement(customerId, { from, to }).catch(() => null) : null;

  return (
    <>
      <AdminHeader
        title="Receivables"
        description="What customers owe, derived from real orders minus verified payments and recorded receipts. There is no typed-in balance anywhere on this page."
        actions={<Link className="btn btn-ghost" href="/admin/finance">Finance</Link>}
      />

      <div className="grid gap-4 sm:grid-cols-4 mb-6">
        <Metric label="Total outstanding" value={formatMoney(summary.outstanding)} />
        <Metric label="Overdue" value={formatMoney(summary.overdue)} tone={summary.overdue > 0 ? "danger" : "ok"} />
        <Metric label="Accounts with a balance" value={String(summary.accounts.length)} />
        <Metric label="Over credit limit" value={String(summary.overLimit)} tone={summary.overLimit > 0 ? "danger" : "ok"} />
      </div>

      {statement ? (
        <Section title={`Statement — ${statement.customer.name}`} className="mb-6" actions={<Link className="link text-sm" href="/admin/receivables">Back to list</Link>}>
          <div className="grid gap-2 p-4 sm:grid-cols-3">
            <Fact label="Email" value={statement.customer.email} />
            <Fact label="Opening balance" value={formatMoney(statement.openingBalance)} />
            <Fact label="Closing balance" value={formatMoney(statement.closingBalance)} />
          </div>
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead><tr><th>When</th><th>Type</th><th>Reference</th><th>Debit</th><th>Credit</th><th>Balance after</th></tr></thead>
              <tbody>
                {statement.lines.map((e, i) => (
                  <tr key={`${e.reference}-${i}`}>
                    <td className="text-muted whitespace-nowrap">{formatDate(e.date)}</td>
                    <td className="text-muted">{e.type}</td>
                    <td className="font-mono text-xs text-faint">{e.reference}</td>
                    <td className="text-muted whitespace-nowrap">{e.debit ? formatMoney(e.debit) : "—"}</td>
                    <td className="text-muted whitespace-nowrap">{e.credit ? formatMoney(e.credit) : "—"}</td>
                    <td className="whitespace-nowrap">{formatMoney(e.balanceAfter)}</td>
                  </tr>
                ))}
                {!statement.lines.length ? <tr><td colSpan={6} className="py-8 text-center text-muted">No activity in the last 12 months.</td></tr> : null}
              </tbody>
            </table>
          </div>
        </Section>
      ) : null}

      <Section title="Customer balances">
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table">
            <thead><tr><th>Customer</th><th>Outstanding</th><th>Credit limit</th><th>Oldest unpaid</th><th>Overdue by</th><th>Status</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {summary.accounts.map((a) => (
                <tr key={a.customerId}>
                  <td><div className="font-medium">{a.name}</div><div className="text-xs text-faint">{a.email}</div></td>
                  <td className={a.limitExceeded ? "text-danger font-medium" : ""}>{formatMoney(a.outstanding)}</td>
                  <td className="text-muted">{a.creditLimit != null ? formatMoney(a.creditLimit) : "—"}</td>
                  <td className="text-muted whitespace-nowrap">{a.oldestUnpaid ?? "—"}</td>
                  <td className="text-muted whitespace-nowrap">{a.overdueDays > 0 ? `${a.overdueDays} days` : "—"}</td>
                  <td>
                    {a.limitExceeded ? <span className="badge">Over limit</span> : a.overdueDays > 0 ? <span className="badge badge-gold">Overdue</span> : <span className="badge badge-green">Current</span>}
                  </td>
                  <td><Link className="link text-xs" href={`/admin/receivables?customer=${a.customerId}`}>Statement</Link></td>
                </tr>
              ))}
              {!summary.accounts.length ? <tr><td colSpan={7} className="py-8 text-center text-muted">No customer has an outstanding balance.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="Record a customer payment" className="mt-6">
        <p className="px-4 pt-3 text-xs text-muted">
          For money received outside a payment gateway — bank transfer, cash on delivery settled later, cheque. It reduces the balance and posts to the ledger.
        </p>
        <JsonForm action={recordReceivablePaymentAction} className="p-4 grid gap-3 sm:grid-cols-2" resetOnSuccess>
          <div className="sm:col-span-2">
            <label className="label" htmlFor="rp-customer">Customer *</label>
            <select id="rp-customer" name="customerId" required className="input">
              <option value="">Select a customer</option>
              {summary.accounts.map((a) => <option key={a.customerId} value={a.customerId}>{a.name} — outstanding {formatMoney(a.outstanding)}</option>)}
            </select>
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
          <div><label className="label" htmlFor="rp-ref">Reference *</label><input id="rp-ref" name="reference" required className="input" placeholder="e.g. transfer receipt number" /></div>
          <div><label className="label" htmlFor="rp-date">Received on *</label><input id="rp-date" name="receivedAt" type="date" required className="input" /></div>
          <div className="sm:col-span-2"><label className="label" htmlFor="rp-note">Note</label><input id="rp-note" name="note" className="input" /></div>
          <div className="sm:col-span-2"><Submit>Record payment</Submit></div>
        </JsonForm>
      </Section>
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

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-xs uppercase tracking-wide text-faint">{label}</div>
      <div className="mt-0.5 font-medium break-all">{value}</div>
    </div>
  );
}
