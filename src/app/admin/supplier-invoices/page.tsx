import type { Metadata } from "next";
import Link from "next/link";
import { matchSupplierInvoiceAction, overrideSupplierInvoiceMatchAction, recordSupplierInvoiceAction, recordSupplierPaymentAction } from "@/actions/erp";
import { AdminHeader, Section } from "@/components/admin/bits";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { requireStaffPage } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/utils";
import { getPayablesSummary, getSupplierStatement } from "@/services/accounting";
import { listPurchaseOrders, listSupplierInvoices, listSupplierPayments, listSuppliers } from "@/services/procurement";

export const metadata: Metadata = { title: "Supplier invoices & payables" };

export default async function SupplierInvoicesAdmin({ searchParams }: { searchParams: Promise<{ status?: string; supplier?: string }> }) {
  await requireStaffPage("finance.view");
  const sp = await searchParams;
  const status = sp.status ?? "ALL";
  const [invoices, payments, payables, suppliers, purchaseOrders] = await Promise.all([
    listSupplierInvoices({ status, limit: 100 }),
    listSupplierPayments(50),
    getPayablesSummary(),
    listSuppliers(),
    listPurchaseOrders("ALL", 250),
  ]);

  const supplierId = sp.supplier && /^[0-9a-f-]{36}$/i.test(sp.supplier) ? sp.supplier : null;
  const to = new Date();
  const from = new Date(to.getTime() - 364 * 86_400_000);
  const statement = supplierId ? await getSupplierStatement(supplierId, { from, to }).catch(() => null) : null;

  return (
    <>
      <AdminHeader
        title="Supplier invoices & payables"
        description="Invoices you have received and what you still owe. An invoice increases accounts payable; only a recorded payment reduces it."
        actions={<Link className="btn btn-ghost" href="/admin/receiving">Goods received</Link>}
      />

      <div className="grid gap-4 sm:grid-cols-3 mb-6">
        <Metric label="Total outstanding" value={formatMoney(payables.outstanding)} />
        <Metric label="Overdue" value={formatMoney(payables.overdue)} tone={payables.overdue > 0 ? "danger" : "ok"} />
        <Metric label="Suppliers with balances" value={String(payables.accounts.length)} />
      </div>

      {statement ? (
        <Section title={`Statement — ${statement.supplier.name}`} className="mb-6" actions={<Link className="link text-sm" href="/admin/supplier-invoices">Back to list</Link>}>
          <div className="grid gap-2 p-4 sm:grid-cols-3">
            <Fact label="Closing balance" value={formatMoney(statement.closingBalance)} />
            <Fact label="Entries" value={String(statement.lines.length)} />
            <Fact label="Period" value={`${formatDate(statement.range.from)} – ${formatDate(statement.range.to)}`} />
          </div>
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead><tr><th>When</th><th>Type</th><th>Reference</th><th>Debit</th><th>Credit</th><th>Balance after</th></tr></thead>
              <tbody>
                {statement.lines.map((l, i) => (
                  <tr key={`${l.reference}-${i}`}>
                    <td className="text-muted whitespace-nowrap">{formatDate(l.date)}</td>
                    <td className="text-muted">{l.type}</td>
                    <td className="font-mono text-xs text-faint">{l.reference}</td>
                    <td className="text-muted whitespace-nowrap">{l.debit ? formatMoney(l.debit) : "—"}</td>
                    <td className="text-muted whitespace-nowrap">{l.credit ? formatMoney(l.credit) : "—"}</td>
                    <td className="whitespace-nowrap">{formatMoney(l.balanceAfter)}</td>
                  </tr>
                ))}
                {!statement.lines.length ? <tr><td colSpan={6} className="py-8 text-center text-muted">No activity in the last 12 months.</td></tr> : null}
              </tbody>
            </table>
          </div>
        </Section>
      ) : null}

      <Section title="Supplier invoices" className="mb-6">
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table">
            <thead><tr><th>Invoice</th><th>Supplier</th><th>PO</th><th>Invoice date</th><th>Due date</th><th>Total</th><th>Paid</th><th>Outstanding</th><th>Three-way match</th><th>Status</th><th><span className="sr-only">Match actions</span></th></tr></thead>
            <tbody>
              {invoices.map((i) => (
                <tr key={i.id}>
                  <td className="font-medium">{i.number}</td>
                  <td className="text-muted"><Link className="link" href={`/admin/supplier-invoices?supplier=${payables.accounts.find((a) => a.name === i.supplierName)?.supplierId ?? ""}`}>{i.supplierName}</Link></td>
                  <td className="font-mono text-xs text-muted">{i.purchaseOrderNumber ?? "—"}</td>
                  <td className="text-muted whitespace-nowrap">{formatDate(i.invoiceDate)}</td>
                  <td className={`whitespace-nowrap ${i.isOverdue ? "text-danger" : "text-muted"}`}>{i.dueDate ? formatDate(i.dueDate) : "—"}</td>
                  <td className="text-muted whitespace-nowrap">{formatMoney(i.total)}</td>
                  <td className="text-muted whitespace-nowrap">{formatMoney(i.paidTotal)}</td>
                  <td className="whitespace-nowrap">{formatMoney(i.outstanding)}</td>
                  <td>
                    {i.purchaseOrderId ? (
                      <div className="min-w-44">
                        <span className={`badge ${i.matchStatus === "MATCHED" ? "badge-green" : i.matchStatus === "VARIANCE" ? "badge-amber" : ""}`}>{i.matchStatus.replace(/_/g, " ")}</span>
                        <div className="mt-1 text-xs text-muted">Value variance {formatMoney(i.matchVariance)}</div>
                        {typeof i.matchDetail.quantityVariance === "number" ? <div className="text-xs text-faint">Quantity variance {i.matchDetail.quantityVariance > 0 ? "+" : ""}{i.matchDetail.quantityVariance}</div> : null}
                        {typeof i.matchDetail.reason === "string" ? <div className="mt-1 max-w-56 text-xs text-faint">{i.matchDetail.reason}</div> : null}
                      </div>
                    ) : <span className="text-xs text-faint">Link a purchase order</span>}
                  </td>
                  <td><span className={`badge ${i.status === "PAID" ? "badge-green" : i.isOverdue ? "" : "badge-gold"}`}>{i.status}{i.isOverdue ? " · OVERDUE" : ""}</span></td>
                  <td>
                    <div className="flex min-w-40 flex-col gap-2">
                      {i.purchaseOrderId ? (
                        <JsonForm action={matchSupplierInvoiceAction}>
                          <input type="hidden" name="id" value={i.id} />
                          <Submit className="btn-sm btn-outline">Run match</Submit>
                        </JsonForm>
                      ) : null}
                      {i.matchStatus === "VARIANCE" ? (
                        <JsonForm action={overrideSupplierInvoiceMatchAction} className="flex flex-col gap-1">
                          <input type="hidden" name="id" value={i.id} />
                          <input name="note" required minLength={5} className="input" placeholder="Override reason" aria-label={`Variance override reason for ${i.number}`} />
                          <Submit className="btn-sm">Approve variance</Submit>
                        </JsonForm>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
              {!invoices.length ? <tr><td colSpan={11} className="py-8 text-center text-muted">No supplier invoices match this filter.</td></tr> : null}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap gap-2 border-t border-line p-3">
          {["ALL", "OPEN", "PARTIAL", "PAID", "VOID"].map((s) => (
            <Link key={s} className={`btn btn-sm ${status === s ? "btn-gold" : "btn-outline"}`} href={`/admin/supplier-invoices?status=${s}`}>{s}</Link>
          ))}
        </div>
      </Section>

      <Section title="Supplier payments" className="mb-6">
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table">
            <thead><tr><th>When</th><th>Supplier</th><th>Reference</th><th>Invoice</th><th>Method</th><th>Amount</th><th>Recorded by</th></tr></thead>
            <tbody>
              {payments.map((p) => (
                <tr key={p.id}>
                  <td className="text-muted whitespace-nowrap">{formatDate(p.paidAt, true)}</td>
                  <td className="text-muted">{p.supplierName}</td>
                  <td className="font-mono text-xs">{p.reference}</td>
                  <td className="text-muted">{p.invoiceNumber ?? "—"}</td>
                  <td className="text-muted">{p.method.replace(/_/g, " ")}</td>
                  <td className="whitespace-nowrap">{formatMoney(p.amount)}</td>
                  <td className="text-muted">{p.recordedByName ?? "System"}</td>
                </tr>
              ))}
              {!payments.length ? <tr><td colSpan={7} className="py-8 text-center text-muted">No supplier payments recorded yet.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </Section>

      <div className="grid gap-6 xl:grid-cols-2">
        <Section title="Record supplier invoice">
          <p className="px-4 pt-3 text-xs text-muted">Increases accounts payable and posts input VAT where applicable. Never changes stock quantities.</p>
          <JsonForm action={recordSupplierInvoiceAction} className="p-4 grid gap-3 sm:grid-cols-2" resetOnSuccess>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="si-supplier">Supplier *</label>
              <select id="si-supplier" name="supplierId" required className="input">
                <option value="">Select a supplier</option>
                {suppliers.map((s) => <option key={s.id} value={s.id}>{s.businessName ?? s.name}</option>)}
              </select>
            </div>
              <div className="sm:col-span-2">
                <label className="label" htmlFor="si-po">Purchase order for three-way match</label>
                <select id="si-po" name="purchaseOrderId" className="input">
                  <option value="">Not linked — match manually</option>
                  {purchaseOrders.map((po) => <option key={po.id} value={po.id}>{po.number} · {po.supplierName} · {formatMoney(po.total, po.currency)}</option>)}
                </select>
              </div>
            <div><label className="label" htmlFor="si-number">Invoice number *</label><input id="si-number" name="number" required className="input" /></div>
            <div><label className="label" htmlFor="si-subtotal">Subtotal (₦) *</label><input id="si-subtotal" name="subtotal" type="number" min={0} step="0.01" required className="input" /></div>
            <div><label className="label" htmlFor="si-tax">VAT %</label><input id="si-tax" name="taxPercent" type="number" min={0} max={100} step="0.01" className="input" /></div>
            <div><label className="label" htmlFor="si-date">Invoice date</label><input id="si-date" name="invoiceDate" type="date" className="input" /></div>
            <div><label className="label" htmlFor="si-due">Due date</label><input id="si-due" name="dueDate" type="date" className="input" /></div>
            <div className="sm:col-span-2"><label className="label" htmlFor="si-notes">Notes</label><input id="si-notes" name="notes" className="input" /></div>
            <div className="sm:col-span-2"><Submit>Record invoice</Submit></div>
          </JsonForm>
        </Section>

        <Section title="Record supplier payment">
          <p className="px-4 pt-3 text-xs text-muted">Reduces the payable balance and posts to the ledger. Paying more than the outstanding balance is rejected.</p>
          <JsonForm action={recordSupplierPaymentAction} className="p-4 grid gap-3 sm:grid-cols-2" resetOnSuccess>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="sp-supplier">Supplier *</label>
              <select id="sp-supplier" name="supplierId" required className="input">
                <option value="">Select a supplier</option>
                {suppliers.filter((s) => s.outstandingBalance > 0).map((s) => (
                  <option key={s.id} value={s.id}>{s.businessName ?? s.name} — outstanding {formatMoney(s.outstandingBalance)}</option>
                ))}
              </select>
              {!suppliers.some((s) => s.outstandingBalance > 0) ? <p className="mt-1 text-xs text-faint">No supplier has an outstanding balance right now.</p> : null}
            </div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="sp-invoice">Invoice to pay *</label>
              <select id="sp-invoice" name="invoiceId" required className="input">
                <option value="">Select an invoice</option>
                {invoices.filter((invoice) => invoice.outstanding > 0 && invoice.status !== "VOID").map((invoice) => (
                  <option key={invoice.id} value={invoice.id}>{invoice.number} · {invoice.supplierName} · outstanding {formatMoney(invoice.outstanding)}{invoice.purchaseOrderId ? ` · ${invoice.matchStatus.replace(/_/g, " ")}` : ""}</option>
                ))}
              </select>
              <p className="mt-1 text-xs text-faint">The selected invoice must belong to the supplier above. Purchase-order invoices must be matched, or have an approved variance override, before payment.</p>
            </div>
            <div><label className="label" htmlFor="sp-amount">Amount (₦) *</label><input id="sp-amount" name="amountNaira" type="number" min={0.01} step="0.01" required className="input" /></div>
            <div>
              <label className="label" htmlFor="sp-method">Method *</label>
              <select id="sp-method" name="method" required className="input">
                <option value="BANK_TRANSFER">Bank transfer</option>
                <option value="CASH">Cash</option>
                <option value="CHEQUE">Cheque</option>
              </select>
            </div>
            <div><label className="label" htmlFor="sp-ref">Reference *</label><input id="sp-ref" name="reference" required className="input" /></div>
            <div><label className="label" htmlFor="sp-date">Paid on *</label><input id="sp-date" name="paidAt" type="date" required className="input" /></div>
            <div className="sm:col-span-2"><label className="label" htmlFor="sp-note">Note</label><input id="sp-note" name="note" className="input" /></div>
            <div className="sm:col-span-2"><Submit>Record payment</Submit></div>
          </JsonForm>
        </Section>
      </div>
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
      <div className="mt-0.5 font-medium">{value}</div>
    </div>
  );
}
