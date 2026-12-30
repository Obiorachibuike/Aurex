import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { addCustomerNoteAction, allocatePaymentAction, creditAdjustmentAction, recordPaymentAction, reverseEntryAction } from "@/actions/customer-finance";
import { AdminHeader, Section, Stat } from "@/components/admin/bits";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { StatusBadge } from "@/components/ui/bits";
import { requireStaffPage } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/utils";
import { hasPermission } from "@/services/auth";
import { getCustomerFinancialOverview, getFinanceBranchScope, getOrCreateCustomerAccount } from "@/services/customer-finance";
import { getBranchOptions } from "@/services/locations";

export const metadata: Metadata = { title: "Customer account" };
const TABS = ["overview", "ledger", "invoices", "payments", "purchases", "notes"] as const;
type Tab = (typeof TABS)[number];

export default async function CustomerFinanceDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ tab?: string; from?: string; to?: string }> }) {
  const actor = await requireStaffPage("customer_finance.view");
  const { id } = await params;
  const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const scope = await getFinanceBranchScope(actor);
  let data;
  try {
    await getOrCreateCustomerAccount(id);
    data = await getCustomerFinancialOverview(id, scope);
  } catch {
    notFound();
  }
  const tab: Tab = TABS.includes(sp.tab as Tab) ? (sp.tab as Tab) : "overview";
  const branches = await getBranchOptions(scope);
  const { account, customer, ledger, payments, outstandingInvoices, purchases, notes, activity } = data;
  const canPay = hasPermission(actor, "customer_finance.payments");
  const canManage = hasPermission(actor, "customer_finance.manage");
  const canReverse = hasPermission(actor, "customer_finance.refunds");
  const now = new Date();
  const base = `/admin/finance/customers/${id}`;
  const tabHref = (t: Tab) => `${base}?tab=${t}`;
  const statementHref = `/api/admin/statements/${id}?${new URLSearchParams({ ...(sp.from ? { from: sp.from } : {}), ...(sp.to ? { to: sp.to } : {}) })}`;
  return (
    <>
      <AdminHeader
        title={customer.name}
        description={<>{customer.email}{customer.phone ? ` · ${customer.phone}` : ""} · account <span className="font-mono">{account.accountNumber}</span> · {account.currency}</>}
        actions={<><Link className="btn btn-outline" href="/admin/finance/customers">All accounts</Link><a className="btn btn-outline" href={statementHref}>PDF statement</a><a className="btn btn-outline" href={`${statementHref}&format=csv`}>CSV</a></>}
      />
      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Outstanding" value={formatMoney(account.outstanding, account.currency)} hint={`Balance ${formatMoney(account.currentBalance, account.currency)}`} metallic />
        <Stat label="Overdue" value={formatMoney(account.overdue, account.currency)} tone="warn" />
        <Stat label="Credit available" value={formatMoney(account.creditBalance, account.currency)} />
        <Stat label="Unallocated payments" value={formatMoney(account.unallocatedPayments, account.currency)} />
      </div>
      <nav className="no-scrollbar mb-5 flex gap-1 overflow-x-auto border-b border-line" aria-label="Customer account sections">
        {TABS.map((t) => <Link key={t} href={tabHref(t)} aria-current={tab === t ? "page" : undefined} className={`shrink-0 btn btn-sm ${tab === t ? "btn-gold" : "btn-ghost"}`}>{t[0]!.toUpperCase() + t.slice(1)}</Link>)}
      </nav>

      {tab === "overview" ? (
        <div className="grid gap-6 xl:grid-cols-2">
          {canPay ? (
            <Section title="Record payment" >
              <ActionForm action={recordPaymentAction} className="grid gap-3 p-5" resetOnSuccess>
                <input type="hidden" name="customerId" value={id} />
                <input type="hidden" name="idempotencyKey" value={crypto.randomUUID()} />
                <div className="grid gap-3 sm:grid-cols-2">
                  <div><label className="label" htmlFor="pay-amount">Amount ({account.currency})</label><input id="pay-amount" name="amount" className="input" inputMode="decimal" placeholder="0.00" required /></div>
                  <div><label className="label" htmlFor="pay-method">Method</label><select id="pay-method" name="method" className="input"><option value="BANK_TRANSFER">Bank transfer</option><option value="CASH">Cash</option><option value="CARD_TERMINAL">Card terminal</option><option value="PAYSTACK">Paystack (verified)</option><option value="FLUTTERWAVE">Flutterwave (verified)</option></select></div>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div><label className="label" htmlFor="pay-ref">Reference</label><input id="pay-ref" name="reference" className="input" placeholder="Bank/terminal reference" /></div>
                  <div><label className="label" htmlFor="pay-branch">Branch</label><select id="pay-branch" name="branchId" className="input"><option value="">Unattributed</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>
                </div>
                <div><label className="label" htmlFor="pay-order">Apply to order (optional)</label><select id="pay-order" name="orderId" className="input"><option value="">Auto-allocate oldest invoices</option>{purchases.filter((o) => o.userId).map((o) => <option key={o.id} value={o.id}>{o.number} · {formatMoney(o.baseTotal ?? o.total, o.baseCurrency)}</option>)}</select></div>
                <div><label className="label" htmlFor="pay-evidence">Evidence URL</label><input id="pay-evidence" name="evidenceUrl" type="url" className="input" placeholder="https://…" /></div>
                <div><label className="label" htmlFor="pay-note">Note</label><textarea id="pay-note" name="note" className="input" rows={2} /></div>
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="autoAllocate" defaultChecked /> Allocate to outstanding invoices</label>
                <SubmitButton pendingLabel="Committing receipt…">Record payment</SubmitButton>
                <p className="text-xs text-faint">A receipt number is issued only after the payment, ledger and allocations commit together.</p>
              </ActionForm>
            </Section>
          ) : null}
          <Section title="Account activity">
            <dl className="grid grid-cols-2 gap-4 p-5 text-sm">
              <div><dt className="text-faint">Total charges</dt><dd className="mt-1 font-medium tabular-nums">{formatMoney(account.totalCharges, account.currency)}</dd></div>
              <div><dt className="text-faint">Total payments</dt><dd className="mt-1 font-medium tabular-nums">{formatMoney(account.totalPayments, account.currency)}</dd></div>
              <div><dt className="text-faint">Status</dt><dd className="mt-1"><span className="badge badge-gold">{account.status.replace(/_/g, " ").toLowerCase()}</span></dd></div>
              <div><dt className="text-faint">Ledger entries</dt><dd className="mt-1 font-medium">{ledger.length}</dd></div>
            </dl>
            <div className="border-t border-line p-5 text-sm">
              <p className="font-medium">Recent activity</p>
              <ul className="mt-3 space-y-2">{activity.slice(0, 8).map((a) => <li key={a.id} className="text-xs text-muted"><span className="text-ink">{a.action}</span> · {formatDate(a.createdAt)}</li>)}{!activity.length ? <li className="text-xs text-muted">No audited activity yet.</li> : null}</ul>
            </div>
          </Section>
        </div>
      ) : null}

      {tab === "invoices" ? (
        <Section title="Outstanding invoices">
          <div className="overflow-x-auto table-scroll" tabIndex={0}><table className="table"><thead><tr><th>Invoice</th><th>Date</th><th>Due</th><th className="text-right">Outstanding</th>{canPay ? <th>Allocate payment</th> : null}</tr></thead><tbody>
            {outstandingInvoices.map((charge) => (
              <tr key={charge.id}>
                <td><span className="font-medium">{String((charge.metadata as Record<string, unknown>).orderNumber ?? charge.sourceId)}</span><div className="font-mono text-[11px] text-faint">{charge.entryNumber}</div></td>
                <td className="text-muted">{formatDate(charge.occurredAt)}</td>
                <td className={charge.dueAt && charge.dueAt.getTime() < now.getTime() ? "text-warning" : "text-muted"}>{charge.dueAt ? formatDate(charge.dueAt) : "On receipt"}</td>
                <td className="text-right tabular-nums">{formatMoney(charge.outstanding, charge.currency)}</td>
                {canPay ? <td>
                  {payments.some((payment) => payment.available > 0) ? (
                    <ActionForm action={allocatePaymentAction} className="flex flex-wrap items-end gap-2">
                      <input type="hidden" name="customerId" value={id} /><input type="hidden" name="chargeEntryId" value={charge.id} /><input type="hidden" name="idempotencyKey" value={crypto.randomUUID()} />
                      <label className="sr-only" htmlFor={`alloc-payment-${charge.id}`}>Payment</label>
                      <select id={`alloc-payment-${charge.id}`} name="paymentId" className="input input-sm max-w-44" required>
                        {payments.filter((payment) => payment.available > 0).map((payment) => <option key={payment.id} value={payment.id}>{payment.reference} · {formatMoney(payment.available, payment.currency)}</option>)}
                      </select>
                      <label className="sr-only" htmlFor={`alloc-${charge.id}`}>Allocation amount</label><input id={`alloc-${charge.id}`} name="amount" className="input input-sm w-32" inputMode="decimal" placeholder="0.00" required />
                      <SubmitButton className="btn-sm" pendingLabel="Applying…">Apply</SubmitButton>
                    </ActionForm>
                  ) : <span className="text-xs text-faint">No unallocated payment</span>}
                </td> : null}
              </tr>
            ))}
            {!outstandingInvoices.length ? <tr><td colSpan={5} className="py-10 text-center text-muted">No outstanding invoices.</td></tr> : null}
          </tbody></table></div>
        </Section>
      ) : null}

      {tab === "payments" ? (
        <Section title="Payments">
          <div className="overflow-x-auto table-scroll" tabIndex={0}><table className="table"><thead><tr><th>Receipt</th><th>Date</th><th>Method</th><th>Reference</th><th className="text-right">Amount</th><th>Evidence</th></tr></thead><tbody>
            {payments.map((p) => <tr key={p.id}><td><span className="font-mono text-xs">{p.reference}</span></td><td className="text-muted">{formatDate(p.paidAt)}</td><td>{p.method.replace(/_/g, " ").toLowerCase()}</td><td className="font-mono text-xs">{p.providerReference ?? p.reference}</td><td className="text-right tabular-nums">{formatMoney(p.amount, p.currency)}</td><td>{p.evidenceUrl ? <a className="link" href={p.evidenceUrl} target="_blank" rel="noreferrer">View</a> : "—"}</td></tr>)}
            {!payments.length ? <tr><td colSpan={6} className="py-10 text-center text-muted">No payments recorded.</td></tr> : null}
          </tbody></table></div>
        </Section>
      ) : null}

      {tab === "purchases" ? (
        <Section title="Purchases">
          <div className="overflow-x-auto table-scroll" tabIndex={0}><table className="table"><thead><tr><th>Order</th><th>Date</th><th>Status</th><th className="text-right">Total</th><th>Finance</th></tr></thead><tbody>
            {purchases.map((o) => <tr key={o.id}><td><Link className="link font-mono text-xs" href={`/admin/orders/${o.id}`}>{o.number}</Link><div className="text-xs text-faint">{o.source}</div></td><td className="text-muted">{formatDate(o.createdAt)}</td><td><StatusBadge status={o.status} /></td><td className="text-right tabular-nums">{formatMoney(o.baseTotal ?? o.total, o.baseCurrency)}</td><td><Link className="link text-xs" href={`/admin/orders/${o.id}`}>Finance & stock</Link></td></tr>)}
            {!purchases.length ? <tr><td colSpan={5} className="py-10 text-center text-muted">No purchases.</td></tr> : null}
          </tbody></table></div>
        </Section>
      ) : null}

      {tab === "ledger" ? (
        <div className="space-y-6">
          {canManage ? (
            <Section title="Credit, adjustment, write-off or opening balance">
              <ActionForm action={creditAdjustmentAction} className="grid gap-3 p-5 md:grid-cols-2" resetOnSuccess>
                <input type="hidden" name="customerId" value={id} /><input type="hidden" name="idempotencyKey" value={crypto.randomUUID()} />
                <div><label className="label" htmlFor="adj-kind">Entry type</label><select id="adj-kind" name="kind" className="input"><option value="CREDIT">Credit note</option><option value="ADJUSTMENT_DEBIT">Debit adjustment</option><option value="ADJUSTMENT_CREDIT">Credit adjustment</option><option value="WRITE_OFF">Write-off</option><option value="OPENING_BALANCE_DEBIT">Opening balance (customer owes)</option><option value="OPENING_BALANCE_CREDIT">Opening balance (customer in credit)</option></select></div>
                <div><label className="label" htmlFor="adj-amount">Amount</label><input id="adj-amount" name="amount" className="input" inputMode="decimal" required /></div>
                <div><label className="label" htmlFor="adj-branch">Branch</label><select id="adj-branch" name="branchId" className="input"><option value="">Unattributed</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>
                <div><label className="label" htmlFor="adj-charge">Apply to invoice (optional)</label><select id="adj-charge" name="chargeEntryId" className="input"><option value="">Leave as account credit/adjustment</option>{outstandingInvoices.map((c) => <option key={c.id} value={c.id}>{String((c.metadata as Record<string, unknown>).orderNumber ?? c.sourceId)} · {formatMoney(c.outstanding, c.currency)}</option>)}</select></div>
                <div className="md:col-span-2"><label className="label" htmlFor="adj-reason">Reason</label><input id="adj-reason" name="reason" className="input" minLength={3} required /></div>
                <SubmitButton pendingLabel="Posting…">Post financial entry</SubmitButton>
              </ActionForm>
            </Section>
          ) : null}
          <Section title="Immutable ledger" actions={<a className="link text-xs" href={`${statementHref}&format=csv`}>Export CSV</a>}>
            <div className="overflow-x-auto table-scroll" tabIndex={0}><table className="table"><thead><tr><th>Entry</th><th>Date</th><th>Type</th><th>Description</th><th className="text-right">Debit</th><th className="text-right">Credit</th><th className="text-right">Balance</th>{canReverse ? <th>Reverse</th> : null}</tr></thead><tbody>
              {ledger.map((entry) => <tr key={entry.id}><td><span className="font-mono text-xs">{entry.entryNumber}</span><div className="font-mono text-[10px] text-faint">{entry.transactionRef}</div></td><td className="text-muted">{formatDate(entry.occurredAt)}</td><td><span className="badge">{entry.type.replace(/_/g, " ").toLowerCase()}</span>{entry.reversalOfId ? <div className="text-[10px] text-faint">reversal linked</div> : null}</td><td>{entry.description}{entry.reason ? <div className="text-xs text-faint">{entry.reason}</div> : null}</td><td className="text-right tabular-nums">{entry.debit ? formatMoney(entry.debit, entry.currency) : "—"}</td><td className="text-right tabular-nums">{entry.credit ? formatMoney(entry.credit, entry.currency) : "—"}</td><td className="text-right tabular-nums">{formatMoney(entry.balanceAfter, entry.currency)}</td>{canReverse ? <td>{!entry.reversalOfId && entry.type !== "PAYMENT_ALLOCATION" && entry.type !== "CREDIT_ALLOCATION" ? <ActionForm action={reverseEntryAction} className="flex gap-1"><input type="hidden" name="customerId" value={id} /><input type="hidden" name="entryId" value={entry.id} /><input type="hidden" name="idempotencyKey" value={crypto.randomUUID()} /><label className="sr-only" htmlFor={`rev-${entry.id}`}>Reason</label><input id={`rev-${entry.id}`} name="reason" className="input input-sm w-28" placeholder="Reason" required minLength={3} /><SubmitButton className="btn-outline btn-sm">Reverse</SubmitButton></ActionForm> : <span className="text-xs text-faint">—</span>}</td> : null}</tr>)}
              {!ledger.length ? <tr><td colSpan={8} className="py-10 text-center text-muted">No ledger entries.</td></tr> : null}
            </tbody></table></div>
          </Section>
        </div>
      ) : null}

      {tab === "notes" ? (
        <div className="grid gap-6 xl:grid-cols-2">
          {canManage ? (
            <Section title="Add note">
              <ActionForm action={addCustomerNoteAction} className="space-y-3 p-5" resetOnSuccess>
                <input type="hidden" name="customerId" value={id} /><input type="hidden" name="idempotencyKey" value={crypto.randomUUID()} />
                <label className="label" htmlFor="note">Internal note</label><textarea id="note" name="note" className="input" rows={5} required />
                <SubmitButton>Add note</SubmitButton>
              </ActionForm>
            </Section>
          ) : null}
          <Section title="Notes & activity">
            <ul className="divide-y divide-line">{notes.map((n) => <li key={n.note.id} className="p-5 text-sm"><p>{n.note.note}</p><p className="mt-2 text-xs text-faint">{n.actorName ?? "Staff"} · {formatDate(n.note.createdAt)}</p></li>)}{!notes.length ? <li className="p-5 text-sm text-muted">No notes yet.</li> : null}</ul>
          </Section>
        </div>
      ) : null}
      <p className="mt-5 text-xs text-faint">Statement period: use ?from=YYYY-MM-DD&amp;to=YYYY-MM-DD. Financial refunds and physical stock returns are separate workflows linked by order and return references.</p>
    </>
  );
}
