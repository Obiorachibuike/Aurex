import type { Metadata } from "next";
import {
  createSupplierAction,
  linkSupplierProductAction,
  recordSupplierInvoiceAction,
  recordSupplierPaymentAction,
  setSupplierActiveAction,
} from "@/actions/erp";
import { AdminHeader, Section } from "@/components/admin/bits";
import { JsonForm, Submit } from "@/components/admin/json-form";
import Link from "next/link";
import { requireStaffPage } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/utils";
import { getReorderSuggestions, listPurchaseOrders, listSuppliers } from "@/services/procurement";
import { listWarehousesDetailed } from "@/services/locations";
import { getPayablesSummary } from "@/services/accounting";

export const metadata: Metadata = { title: "Suppliers & purchasing" };

export default async function SuppliersAdmin() {
  await requireStaffPage("procurement.manage");
  const [suppliers, warehouses, pos, payables, reorder] = await Promise.all([
    listSuppliers(),
    listWarehousesDetailed(),
    listPurchaseOrders("ALL", 25),
    getPayablesSummary(),
    getReorderSuggestions().catch(() => null),
  ]);

  return (
    <>
      <AdminHeader
        title="Suppliers & purchasing"
        description="Supplier records, bank details (encrypted), outstanding payables, and replenishment suggestions. Raising a purchase order never changes stock — receiving goods does."
        actions={
          <>
            <Link className="btn btn-ghost" href="/admin/purchase-orders">Purchase orders</Link>
            <Link className="btn btn-gold" href="/admin/receiving">Goods received</Link>
          </>
        }
      />

      <div className="grid gap-4 sm:grid-cols-3 mb-6">
        <Metric label="Outstanding payables" value={formatMoney(payables.outstanding)} />
        <Metric label="Overdue" value={formatMoney(payables.overdue)} tone={payables.overdue > 0 ? "danger" : "ok"} />
        <Metric label="Suppliers with balances" value={String(payables.accounts.length)} />
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        <Section title="Suppliers">
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead>
                <tr><th>Supplier</th><th>Bank details</th><th>Purchased</th><th>Outstanding</th><th>Lead time</th><th>Status</th></tr>
              </thead>
              <tbody>
                {suppliers.map((s) => (
                  <tr key={s.id}>
                    <td>
                      <div className="font-medium">{s.businessName ?? s.name}</div>
                      <div className="text-xs text-faint">{[s.contactName, s.email ?? s.phone].filter(Boolean).join(" · ") || "—"}</div>
                      {s.taxId ? <div className="text-xs text-faint">TIN {s.taxId}</div> : null}
                    </td>
                    <td className="text-muted text-xs">
                      {s.bankName ? <div>{s.bankName}</div> : null}
                      <div className="font-mono">{s.bankAccountMasked ?? "—"}</div>
                      <div className="text-faint">{s.paymentTerms ?? (s.paymentTermsDays != null ? `Net ${s.paymentTermsDays}` : "—")}</div>
                    </td>
                    <td className="text-muted whitespace-nowrap">{formatMoney(s.totalPurchased)}</td>
                    <td className={`whitespace-nowrap ${s.outstandingBalance > 0 ? "text-danger" : "text-muted"}`}>{formatMoney(s.outstandingBalance)}</td>
                    <td className="text-muted">{s.leadTimeDays != null ? `${s.leadTimeDays} days` : "—"}</td>
                    <td>
                      <JsonForm action={setSupplierActiveAction}>
                        <input type="hidden" name="id" value={s.id} />
                        <input type="hidden" name="isActive" value={String(!s.isActive)} />
                        <button type="submit" className={`badge ${s.isActive ? "badge-green cursor-pointer" : "cursor-pointer"}`}>{s.isActive ? "Active" : "Inactive"}</button>
                      </JsonForm>
                    </td>
                  </tr>
                ))}
                {!suppliers.length ? <tr><td colSpan={6} className="py-8 text-center text-muted">No suppliers yet. Add one to raise purchase orders.</td></tr> : null}
              </tbody>
            </table>
          </div>
          <details className="border-t border-line p-4">
            <summary className="link cursor-pointer text-sm">Add supplier</summary>
            <JsonForm action={createSupplierAction} className="mt-3 grid gap-3 sm:grid-cols-2" resetOnSuccess>
              <div><label className="label" htmlFor="s-name">Supplier name *</label><input id="s-name" name="name" required className="input" /></div>
              <div><label className="label" htmlFor="s-business">Registered business name</label><input id="s-business" name="businessName" className="input" /></div>
              <div><label className="label" htmlFor="s-contact">Contact name</label><input id="s-contact" name="contactName" className="input" /></div>
              <div><label className="label" htmlFor="s-email">Email</label><input id="s-email" name="email" type="email" className="input" /></div>
              <div><label className="label" htmlFor="s-phone">Phone</label><input id="s-phone" name="phone" className="input" /></div>
              <div><label className="label" htmlFor="s-tax">Tax ID (TIN)</label><input id="s-tax" name="taxId" className="input" /></div>
              <div><label className="label" htmlFor="s-lead">Lead time (days)</label><input id="s-lead" name="leadTimeDays" type="number" min={0} className="input" /></div>
              <div><label className="label" htmlFor="s-terms">Payment terms</label><input id="s-terms" name="paymentTerms" className="input" placeholder="e.g. Net 30" /></div>
              <div><label className="label" htmlFor="s-term-days">Terms (days)</label><input id="s-term-days" name="paymentTermsDays" type="number" min={0} className="input" /></div>
              <div><label className="label" htmlFor="s-limit">Credit limit (₦)</label><input id="s-limit" name="creditLimitNaira" type="number" min={0} step="0.01" className="input" /></div>
              <div><label className="label" htmlFor="s-bank">Bank name</label><input id="s-bank" name="bankName" className="input" /></div>
              <div><label className="label" htmlFor="s-acc-name">Bank account name</label><input id="s-acc-name" name="bankAccountName" className="input" /></div>
              <div className="sm:col-span-2">
                <label className="label" htmlFor="s-acc">Bank account number</label>
                <input id="s-acc" name="bankAccountNumber" className="input" autoComplete="off" />
                <p className="text-xs text-faint mt-1">Encrypted at rest with AES-256-GCM. Only the last four digits are ever displayed.</p>
              </div>
              <div className="sm:col-span-2"><label className="label" htmlFor="s-notes">Notes</label><textarea id="s-notes" name="notes" className="input" rows={2} /></div>
              <div className="sm:col-span-2"><Submit>Create supplier</Submit></div>
            </JsonForm>
          </details>
        </Section>

        <Section title="Warehouses">
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead><tr><th>Warehouse</th><th>Branch</th><th>Location</th><th>Units</th><th>Cost value</th><th>Status</th></tr></thead>
              <tbody>
                {warehouses.map((w) => (
                  <tr key={w.id}>
                    <td>
                      <div className="font-medium">{w.name} {w.isDefault ? <span className="badge badge-gold ml-1">Default</span> : null}</div>
                      <div className="text-xs text-faint">{w.code}</div>
                    </td>
                    <td className="text-muted">{w.branchName ?? "—"}</td>
                    <td className="text-muted">{[w.city, w.state].filter(Boolean).join(", ") || "—"}</td>
                    <td className="text-muted whitespace-nowrap">{w.units.toLocaleString("en-NG")}</td>
                    <td className="text-muted whitespace-nowrap">{formatMoney(w.costValue)}</td>
                    <td><span className={`badge ${w.isActive ? "badge-green" : ""}`}>{w.isActive ? "Active" : "Inactive"}</span></td>
                  </tr>
                ))}
                {!warehouses.length ? <tr><td colSpan={6} className="py-8 text-center text-muted">No warehouses yet. Add one to track stock by location.</td></tr> : null}
              </tbody>
            </table>
          </div>
          <p className="px-4 py-2 text-xs text-faint border-t border-line">
            Warehouse management lives on the <a className="link" href="/admin/branches">Branches &amp; warehouses</a> page.
          </p>
        </Section>
      </div>

      <Section title="Recent purchase orders" className="mt-6" actions={<Link className="link text-sm" href="/admin/purchase-orders">Manage purchase orders</Link>}>
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table">
            <thead><tr><th>PO</th><th>Supplier</th><th>Warehouse</th><th>Status</th><th>Received</th><th>Total</th><th>Created</th></tr></thead>
            <tbody>
              {pos.map((po) => (
                <tr key={po.id}>
                  <td className="font-medium">{po.number}</td>
                  <td className="text-muted">{po.supplierName}</td>
                  <td className="text-muted">{po.warehouseName ?? "—"}</td>
                  <td><span className={`badge ${po.status === "APPROVED" || po.status === "RECEIVED" ? "badge-green" : ""}`}>{po.status.replace(/_/g, " ")}</span></td>
                  <td className="text-muted whitespace-nowrap">{po.receivedUnits}/{po.orderedUnits}</td>
                  <td className="text-muted whitespace-nowrap">{formatMoney(po.total, po.currency)}</td>
                  <td className="text-muted whitespace-nowrap">{formatDate(po.createdAt, true)}</td>
                </tr>
              ))}
              {!pos.length ? <tr><td colSpan={7} className="py-8 text-center text-muted">No purchase orders yet.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </Section>

      <div className="grid gap-6 xl:grid-cols-2 mt-6">
        <Section title="Record supplier invoice">
          <p className="px-4 pt-3 text-xs text-muted">
            A supplier invoice increases accounts payable and stock value (input VAT where applicable). It never changes stock quantities.
          </p>
          <JsonForm action={recordSupplierInvoiceAction} className="p-4 grid gap-3 sm:grid-cols-2" resetOnSuccess>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="si-supplier">Supplier *</label>
              <select id="si-supplier" name="supplierId" required className="input">
                <option value="">Select a supplier</option>
                {suppliers.map((s) => <option key={s.id} value={s.id}>{s.businessName ?? s.name}</option>)}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="si-grn">Goods received note (optional)</label>
              <input id="si-grn" name="grnId" className="input" placeholder="GRN id — links the invoice to received stock" />
            </div>
            <div><label className="label" htmlFor="si-number">Invoice number *</label><input id="si-number" name="invoiceNumber" required className="input" /></div>
            <div><label className="label" htmlFor="si-date">Invoice date *</label><input id="si-date" name="invoiceDate" type="date" required className="input" /></div>
            <div><label className="label" htmlFor="si-due">Due date</label><input id="si-due" name="dueDate" type="date" className="input" /></div>
            <div><label className="label" htmlFor="si-total">Total (₦) *</label><input id="si-total" name="totalNaira" type="number" min={0} step="0.01" required className="input" /></div>
            <div><label className="label" htmlFor="si-tax">VAT portion (₦)</label><input id="si-tax" name="taxNaira" type="number" min={0} step="0.01" className="input" /></div>
            <div><label className="label" htmlFor="si-wht">Withholding tax (₦)</label><input id="si-wht" name="withholdingNaira" type="number" min={0} step="0.01" className="input" /></div>
            <div className="sm:col-span-2"><Submit>Record invoice</Submit></div>
          </JsonForm>
        </Section>

        <Section title="Record supplier payment">
          <p className="px-4 pt-3 text-xs text-muted">
            A payment reduces what you owe and posts to the ledger. Paying more than the outstanding balance is rejected.
          </p>
          <JsonForm action={recordSupplierPaymentAction} className="p-4 grid gap-3 sm:grid-cols-2" resetOnSuccess>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="sp-supplier">Supplier *</label>
              <select id="sp-supplier" name="supplierId" required className="input">
                <option value="">Select a supplier</option>
                {suppliers.filter((s) => s.outstandingBalance > 0).map((s) => (
                  <option key={s.id} value={s.id}>{s.businessName ?? s.name} — outstanding {formatMoney(s.outstandingBalance)}</option>
                ))}
              </select>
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

      <div className="grid gap-6 xl:grid-cols-2 mt-6">
        <Section title="Link a product to a supplier">
          <p className="px-4 pt-3 text-xs text-muted">Links a product variant to a supplier with its cost price and lead time, which feeds reorder suggestions.</p>
          <JsonForm action={linkSupplierProductAction} className="p-4 grid gap-3 sm:grid-cols-2" resetOnSuccess>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="lp-supplier">Supplier *</label>
              <select id="lp-supplier" name="supplierId" required className="input">
                <option value="">Select a supplier</option>
                {suppliers.map((s) => <option key={s.id} value={s.id}>{s.businessName ?? s.name}</option>)}
              </select>
            </div>
            <div><label className="label" htmlFor="lp-variant">Product variant id *</label><input id="lp-variant" name="variantId" required className="input" /></div>
            <div><label className="label" htmlFor="lp-sku">Supplier SKU</label><input id="lp-sku" name="supplierSku" className="input" /></div>
            <div><label className="label" htmlFor="lp-cost">Unit cost (₦)</label><input id="lp-cost" name="unitCostNaira" type="number" min={0} step="0.01" className="input" /></div>
            <div><label className="label" htmlFor="lp-lead">Lead time (days)</label><input id="lp-lead" name="leadTimeDays" type="number" min={0} className="input" /></div>
            <div><label className="label" htmlFor="lp-min">Minimum order quantity</label><input id="lp-min" name="minOrderQuantity" type="number" min={0} className="input" /></div>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="isPreferred" value="true" className="check" /> Preferred supplier</label>
            <div className="sm:col-span-2"><Submit>Link product</Submit></div>
          </JsonForm>
        </Section>

        <Section title="Reorder suggestions">
          <p className="px-4 pt-3 text-xs text-muted">
            Advisory only, based on the last {reorder?.sampleDays ?? 0} days of sales. Nothing here is ordered automatically — raise and approve a purchase order to act on it.
          </p>
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead><tr><th>Product</th><th>Available</th><th>Suggest</th><th>Supplier</th><th>Est. cost</th></tr></thead>
              <tbody>
                {(reorder?.suggestions ?? []).slice(0, 15).map((s) => (
                  <tr key={`${s.variantId}`}>
                    <td><div className="font-medium">{s.product}</div><div className="text-xs text-faint">{s.sku}</div></td>
                    <td className="text-muted">{s.available}</td>
                    <td className="font-medium">{s.suggestedQuantity}</td>
                    <td className="text-muted">{s.supplierName ?? "—"}</td>
                    <td className="text-muted">{formatMoney(s.estimatedCost)}</td>
                  </tr>
                ))}
                {!reorder?.suggestions.length ? <tr><td colSpan={5} className="py-8 text-center text-muted">Nothing is below its reorder point right now.</td></tr> : null}
              </tbody>
            </table>
          </div>
          {reorder?.suggestions.length ? (
            <div className="border-t border-line px-4 py-3 text-sm text-muted">Estimated total: <span className="font-medium text-foreground">{formatMoney(reorder.totalEstimatedCost)}</span></div>
          ) : null}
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

