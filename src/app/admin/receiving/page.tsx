import type { Metadata } from "next";
import Link from "next/link";
import { receiveGoodsAction, recordSupplierInvoiceAction, recordSupplierPaymentAction } from "@/actions/erp";
import { AdminHeader, Section } from "@/components/admin/bits";
import { LineForm } from "@/components/admin/line-form";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { requireStaffPage } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/utils";
import { getPurchaseOrder, listGoodsReceivedNotes, listPurchaseOrders, listSuppliers } from "@/services/procurement";
import { listWarehousesDetailed } from "@/services/locations";
import { getPayablesSummary } from "@/services/accounting";

export const metadata: Metadata = { title: "Goods received" };

export default async function ReceivingAdmin({ searchParams }: { searchParams: Promise<{ po?: string }> }) {
  await requireStaffPage("goods.receive");
  const sp = await searchParams;
  const [receivable, warehouses, suppliers, grns, payables] = await Promise.all([
    listPurchaseOrders("APPROVED", 100),
    listWarehousesDetailed(),
    listSuppliers(),
    listGoodsReceivedNotes(50),
    getPayablesSummary(),
  ]);
  const partially = await listPurchaseOrders("PARTIALLY_RECEIVED", 50);
  const openPos = [...receivable, ...partially];

  const selectedId = sp.po && /^[0-9a-f-]{36}$/i.test(sp.po) ? sp.po : null;
  const selected = selectedId ? await getPurchaseOrder(selectedId).catch(() => null) : null;
  const active = selected && (selected.po.status === "APPROVED" || selected.po.status === "PARTIALLY_RECEIVED") ? selected : null;

  return (
    <>
      <AdminHeader
        title="Goods received"
        description="Record stock that physically arrived. This is the only place purchase quantities enter stock: ordered units never touch inventory until a goods received note is posted."
        actions={<Link className="btn btn-ghost" href="/admin/purchase-orders">Purchase orders</Link>}
      />

      <div className="grid gap-4 sm:grid-cols-3 mb-6">
        <Metric label="Awaiting receipt" value={String(openPos.length)} />
        <Metric label="Outstanding payables" value={formatMoney(payables.outstanding)} />
        <Metric label="Overdue" value={formatMoney(payables.overdue)} tone={payables.overdue > 0 ? "danger" : "ok"} />
      </div>

      {active ? (
        <Section title={`Receive against ${active.po.number}`} className="mb-6" actions={<Link className="link text-sm" href="/admin/receiving">Choose another</Link>}>
          <div className="grid gap-2 p-4 sm:grid-cols-4">
            <Fact label="Supplier" value={active.supplierName} />
            <Fact label="Status" value={active.po.status.replace(/_/g, " ")} />
            <Fact label="Order total" value={formatMoney(active.po.total, active.po.currency)} />
            <Fact label="Expected" value={active.po.expectedAt ? formatDate(active.po.expectedAt) : "—"} />
          </div>
          <div className="p-4">
            <LineForm
              action={receiveGoodsAction}
              title="grn"
              submitLabel="Post goods receipt"
              quantityLabel="Received"
              extraQuantity={{ key: "damaged" }}
              extraQuantityLabel="Damaged"
              secondExtra={{ key: "missing" }}
              secondExtraLabel="Missing"
              traceability
              lineIdKey="purchaseOrderItemId"
              options={active.items
                .filter((i) => i.quantityOrdered - i.quantityReceived - i.quantityDamaged > 0)
                .map((i) => ({
                  id: i.id,
                  label: i.productName,
                  sub: `${i.sku} · ${i.variantName}`,
                  available: i.quantityOrdered - i.quantityReceived - i.quantityDamaged,
                }))}
            >
              <input type="hidden" name="purchaseOrderId" value={active.po.id} />
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <label className="label" htmlFor="grn-warehouse">Warehouse *</label>
                  <select id="grn-warehouse" name="warehouseId" required className="input" defaultValue={active.warehouseId ?? ""}>
                    <option value="">Select a warehouse</option>
                    {warehouses.filter((w) => w.isActive).map((w) => <option key={w.id} value={w.id}>{w.name} ({w.code})</option>)}
                  </select>
                </div>
                <div><label className="label" htmlFor="grn-note">Note</label><input id="grn-note" name="note" className="input" placeholder="e.g. delivered by ABC Logistics" /></div>
                <label className="flex items-center gap-2 text-sm sm:col-span-2">
                  <input type="checkbox" name="createInvoice" value="true" className="check" />
                  Also create a supplier invoice for the received value
                </label>
                <div><label className="label" htmlFor="grn-inv-number">Invoice number</label><input id="grn-inv-number" name="invoiceNumber" className="input" /></div>
                <div><label className="label" htmlFor="grn-inv-due">Invoice due date</label><input id="grn-inv-due" name="invoiceDueDate" type="date" className="input" /></div>
                <div><label className="label" htmlFor="grn-inv-tax">Invoice VAT %</label><input id="grn-inv-tax" name="invoiceTaxPercent" type="number" min={0} max={100} step="0.01" className="input" /></div>
              </div>
            </LineForm>
            <div className="mt-4 overflow-x-auto table-scroll" tabIndex={0}>
              <table className="table">
                <thead><tr><th>Product</th><th>Ordered</th><th>Received</th><th>Damaged</th><th>Outstanding</th><th>Unit cost</th></tr></thead>
                <tbody>
                  {active.items.map((i) => (
                    <tr key={i.id}>
                      <td><div className="font-medium">{i.productName}</div><div className="text-xs text-faint">{i.sku} · {i.variantName}</div></td>
                      <td className="text-muted">{i.quantityOrdered}</td>
                      <td className="text-muted">{i.quantityReceived}</td>
                      <td className="text-muted">{i.quantityDamaged}</td>
                      <td className="font-medium">{Math.max(0, i.quantityOrdered - i.quantityReceived - i.quantityDamaged)}</td>
                      <td className="text-muted whitespace-nowrap">{formatMoney(i.unitCost, active.po.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-3 text-xs text-faint">
              Received units update the warehouse balance, the network sellable figure and the weighted-average cost price. Damaged units are held aside and never become sellable. A partial receipt leaves the remainder outstanding.
            </p>
          </div>
        </Section>
      ) : null}

      <Section title="Approved orders awaiting receipt" className="mb-6">
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table">
            <thead><tr><th>PO</th><th>Supplier</th><th>Warehouse</th><th>Ordered / received</th><th>Total</th><th>Expected</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {openPos.map((po) => (
                <tr key={po.id}>
                  <td className="font-mono text-xs">{po.number}</td>
                  <td className="text-muted">{po.supplierName}</td>
                  <td className="text-muted">{po.warehouseName ?? "Unassigned"}</td>
                  <td className="text-muted whitespace-nowrap">{po.receivedUnits}/{po.orderedUnits}</td>
                  <td className="text-muted whitespace-nowrap">{formatMoney(po.total, po.currency)}</td>
                  <td className="text-muted whitespace-nowrap">{po.expectedAt ? formatDate(po.expectedAt) : "—"}</td>
                  <td><Link className="link text-xs" href={`/admin/receiving?po=${po.id}`}>Receive</Link></td>
                </tr>
              ))}
              {!openPos.length ? <tr><td colSpan={7} className="py-8 text-center text-muted">Nothing is approved and waiting. Approve a purchase order first.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="Goods received notes" className="mb-6">
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table">
            <thead><tr><th>GRN</th><th>PO</th><th>Supplier</th><th>Warehouse</th><th>Units</th><th>Damaged</th><th>Status</th><th>Received by</th><th>When</th></tr></thead>
            <tbody>
              {grns.map((g) => (
                <tr key={g.id}>
                  <td className="font-mono text-xs">{g.number}</td>
                  <td className="font-mono text-xs text-muted">{g.purchaseOrderNumber}</td>
                  <td className="text-muted">{g.supplierName}</td>
                  <td className="text-muted">{g.warehouseName ?? "—"}</td>
                  <td className="text-muted">{g.units}</td>
                  <td className="text-muted">{g.damaged}</td>
                  <td><span className={`badge ${g.status === "POSTED" ? "badge-green" : "badge-gold"}`}>{g.status.replace(/_/g, " ")}</span></td>
                  <td className="text-muted">{g.receivedByName ?? "—"}</td>
                  <td className="text-muted whitespace-nowrap">{formatDate(g.receivedAt, true)}</td>
                </tr>
              ))}
              {!grns.length ? <tr><td colSpan={9} className="py-8 text-center text-muted">No goods received yet.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </Section>

      <div className="grid gap-6 xl:grid-cols-2">
        <Section title="Record supplier invoice">
          <p className="px-4 pt-3 text-xs text-muted">An invoice increases accounts payable. It never changes stock quantities.</p>
          <JsonForm action={recordSupplierInvoiceAction} className="p-4 grid gap-3 sm:grid-cols-2" resetOnSuccess>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="inv-supplier">Supplier *</label>
              <select id="inv-supplier" name="supplierId" required className="input">
                <option value="">Select a supplier</option>
                {suppliers.map((s) => <option key={s.id} value={s.id}>{s.businessName ?? s.name}</option>)}
              </select>
            </div>
            <div><label className="label" htmlFor="inv-number">Invoice number *</label><input id="inv-number" name="number" required className="input" /></div>
            <div><label className="label" htmlFor="inv-subtotal">Subtotal (₦) *</label><input id="inv-subtotal" name="subtotal" type="number" min={0} step="0.01" required className="input" /></div>
            <div><label className="label" htmlFor="inv-tax">VAT %</label><input id="inv-tax" name="taxPercent" type="number" min={0} max={100} step="0.01" className="input" /></div>
            <div><label className="label" htmlFor="inv-date">Invoice date</label><input id="inv-date" name="invoiceDate" type="date" className="input" /></div>
            <div><label className="label" htmlFor="inv-due">Due date</label><input id="inv-due" name="dueDate" type="date" className="input" /></div>
            <div className="sm:col-span-2"><Submit>Record invoice</Submit></div>
          </JsonForm>
        </Section>

        <Section title="Record supplier payment">
          <p className="px-4 pt-3 text-xs text-muted">A payment reduces the payable balance and posts to the ledger. Overpayment is rejected.</p>
          <JsonForm action={recordSupplierPaymentAction} className="p-4 grid gap-3 sm:grid-cols-2" resetOnSuccess>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="pay-supplier">Supplier *</label>
              <select id="pay-supplier" name="supplierId" required className="input">
                <option value="">Select a supplier</option>
                {suppliers.filter((s) => s.outstandingBalance > 0).map((s) => (
                  <option key={s.id} value={s.id}>{s.businessName ?? s.name} — outstanding {formatMoney(s.outstandingBalance)}</option>
                ))}
              </select>
            </div>
            <div><label className="label" htmlFor="pay-amount">Amount (₦) *</label><input id="pay-amount" name="amountNaira" type="number" min={0.01} step="0.01" required className="input" /></div>
            <div>
              <label className="label" htmlFor="pay-method">Method *</label>
              <select id="pay-method" name="method" required className="input">
                <option value="BANK_TRANSFER">Bank transfer</option>
                <option value="CASH">Cash</option>
                <option value="CHEQUE">Cheque</option>
              </select>
            </div>
            <div><label className="label" htmlFor="pay-ref">Reference *</label><input id="pay-ref" name="reference" required className="input" /></div>
            <div><label className="label" htmlFor="pay-date">Paid on *</label><input id="pay-date" name="paidAt" type="date" required className="input" /></div>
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
