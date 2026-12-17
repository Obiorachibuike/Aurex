import type { Metadata } from "next";
import Link from "next/link";
import {
  cancelPurchaseOrderAction,
  createPurchaseOrderAction,
  decidePurchaseOrderAction,
  submitPurchaseOrderAction,
} from "@/actions/erp";
import { AdminHeader, Section } from "@/components/admin/bits";
import { LineForm } from "@/components/admin/line-form";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { requireStaffPage } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/utils";
import { getPurchaseOrder, listGoodsReceivedNotes, listPurchaseOrders, listSuppliers } from "@/services/procurement";
import { getBranchOptions, listVariantOptions, listWarehousesDetailed } from "@/services/locations";

export const metadata: Metadata = { title: "Purchase orders" };

const BADGE: Record<string, string> = {
  DRAFT: "",
  SUBMITTED: "badge-gold",
  APPROVED: "badge-green",
  REJECTED: "",
  PARTIALLY_RECEIVED: "badge-gold",
  RECEIVED: "badge-green",
  CANCELLED: "",
};

export default async function PurchaseOrdersAdmin({ searchParams }: { searchParams: Promise<{ status?: string; po?: string }> }) {
  const user = await requireStaffPage("procurement.manage");
  const sp = await searchParams;
  const [pos, suppliers, warehouses, variants, branches, grns] = await Promise.all([
    listPurchaseOrders(sp.status ?? "ALL", 100),
    listSuppliers(),
    listWarehousesDetailed(),
    listVariantOptions(),
    getBranchOptions(),
    listGoodsReceivedNotes(30),
  ]);
  const openId = sp.po && /^[0-9a-f-]{36}$/i.test(sp.po) ? sp.po : null;
  const detail = openId ? await getPurchaseOrder(openId).catch(() => null) : null;

  return (
    <>
      <AdminHeader
        title="Purchase orders"
        description="Raise, approve and receive purchase orders. A purchase order never changes stock and never counts as paid — receiving the goods does both."
        actions={<Link className="btn btn-ghost" href="/admin/receiving">Goods received</Link>}
      />

      <Section title="Purchase orders" className="mb-6">
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table">
            <thead><tr><th>PO</th><th>Supplier</th><th>Warehouse</th><th>Status</th><th>Received</th><th>Total</th><th>Expected</th><th>Created</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {pos.map((po) => (
                <tr key={po.id}>
                  <td><Link className="font-mono text-xs link" href={`/admin/purchase-orders?po=${po.id}`}>{po.number}</Link></td>
                  <td className="text-muted">{po.supplierName}</td>
                  <td className="text-muted">{po.warehouseName ?? "—"}</td>
                  <td><span className={`badge ${BADGE[po.status] ?? ""}`}>{po.status.replace(/_/g, " ")}</span></td>
                  <td className="text-muted whitespace-nowrap">{po.receivedUnits}/{po.orderedUnits}</td>
                  <td className="text-muted whitespace-nowrap">{formatMoney(po.total, po.currency)}</td>
                  <td className="text-muted whitespace-nowrap">{po.expectedAt ? formatDate(po.expectedAt) : "—"}</td>
                  <td className="text-muted whitespace-nowrap">{formatDate(po.createdAt, true)}</td>
                  <td>
                    <div className="flex flex-wrap gap-2">
                      {po.status === "DRAFT" ? (
                        <>
                          <JsonForm action={submitPurchaseOrderAction}><input type="hidden" name="id" value={po.id} /><Submit className="btn-sm">Submit</Submit></JsonForm>
                          <JsonForm action={cancelPurchaseOrderAction}><input type="hidden" name="id" value={po.id} /><input type="hidden" name="reason" value="Cancelled from the purchase orders page" /><Submit className="btn-sm btn-outline">Cancel</Submit></JsonForm>
                        </>
                      ) : null}
                      {po.status === "SUBMITTED" ? (
                        <>
                          <JsonForm action={decidePurchaseOrderAction}><input type="hidden" name="id" value={po.id} /><input type="hidden" name="decision" value="approve" /><Submit className="btn-sm">Approve</Submit></JsonForm>
                          <Link className="btn btn-outline btn-sm" href={`/admin/purchase-orders?po=${po.id}&reject=1`}>Reject</Link>
                        </>
                      ) : null}
                      {po.status === "APPROVED" || po.status === "PARTIALLY_RECEIVED" ? (
                        <Link className="link text-xs" href={`/admin/receiving?po=${po.id}`}>Receive goods</Link>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
              {!pos.length ? <tr><td colSpan={9} className="py-8 text-center text-muted">No purchase orders match this filter.</td></tr> : null}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap gap-2 border-t border-line p-3">
          {["ALL", "DRAFT", "SUBMITTED", "APPROVED", "PARTIALLY_RECEIVED", "RECEIVED", "CANCELLED", "REJECTED"].map((s) => (
            <Link key={s} className={`btn btn-sm ${(sp.status ?? "ALL") === s ? "btn-gold" : "btn-outline"}`} href={`/admin/purchase-orders?status=${s}`}>
              {s.replace(/_/g, " ")}
            </Link>
          ))}
        </div>
      </Section>

      {detail ? (
        <Section title={`Purchase order ${detail.po.number}`} className="mb-6" actions={<Link className="link text-sm" href="/admin/purchase-orders">Back to list</Link>}>
          <div className="grid gap-4 p-4 sm:grid-cols-4">
            <Fact label="Supplier" value={detail.supplierName} />
            <Fact label="Warehouse" value={detail.warehouseName ?? "Not assigned"} />
            <Fact label="Status" value={detail.po.status.replace(/_/g, " ")} />
            <Fact label="Total" value={formatMoney(detail.po.total, detail.po.currency)} />
            <Fact label="Subtotal" value={formatMoney(detail.po.subtotal, detail.po.currency)} />
            <Fact label="Discount" value={formatMoney(detail.po.discountTotal, detail.po.currency)} />
            <Fact label="Tax" value={formatMoney(detail.po.taxTotal, detail.po.currency)} />
            <Fact label="Expected" value={detail.po.expectedAt ? formatDate(detail.po.expectedAt) : "—"} />
          </div>
          {detail.po.rejectedReason ? (
            <p className="mx-4 mb-4 rounded-lg border border-danger/40 bg-danger/10 px-3.5 py-2.5 text-sm">Rejected: {detail.po.rejectedReason}</p>
          ) : null}
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead><tr><th>Product</th><th>Ordered</th><th>Received</th><th>Damaged</th><th>Unit cost</th><th>Line total</th></tr></thead>
              <tbody>
                {detail.items.map((i) => (
                  <tr key={i.id}>
                    <td><div className="font-medium">{i.productName}</div><div className="text-xs text-faint">{i.sku} · {i.variantName}</div></td>
                    <td className="text-muted">{i.quantityOrdered}</td>
                    <td className="text-muted">{i.quantityReceived}</td>
                    <td className="text-muted">{i.quantityDamaged}</td>
                    <td className="text-muted whitespace-nowrap">{formatMoney(i.unitCost, detail.po.currency)}</td>
                    <td className="text-muted whitespace-nowrap">{formatMoney(i.lineTotal, detail.po.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {detail.po.status === "SUBMITTED" ? (
            <div className="border-t border-line p-4">
              <h3 className="mb-2 text-sm font-semibold">Approval decision</h3>
              <div className="flex flex-wrap gap-2">
                <JsonForm action={decidePurchaseOrderAction}><input type="hidden" name="id" value={detail.po.id} /><input type="hidden" name="decision" value="approve" /><Submit>Approve order</Submit></JsonForm>
                <JsonForm action={decidePurchaseOrderAction} className="flex items-center gap-2">
                  <input type="hidden" name="id" value={detail.po.id} />
                  <input type="hidden" name="decision" value="reject" />
                  <input name="reason" required minLength={3} className="input" placeholder="Why is this being rejected?" aria-label="Rejection reason" />
                  <Submit className="btn-outline">Reject order</Submit>
                </JsonForm>
              </div>
              <p className="mt-2 text-xs text-faint">Approving needs <code className="font-mono">procurement.approve</code>, which is separate from raising the order.</p>
            </div>
          ) : null}
          {grns.filter((g) => g.purchaseOrderNumber === detail.po.number).length ? (
            <div className="border-t border-line p-4">
              <h3 className="mb-2 text-sm font-semibold">Goods received against this order</h3>
              <ul className="space-y-1 text-sm text-muted">
                {grns.filter((g) => g.purchaseOrderNumber === detail.po.number).map((g) => (
                  <li key={g.id} className="font-mono text-xs">{g.number} — {g.units} unit(s) received, {g.damaged} damaged · {formatDate(g.receivedAt, true)}</li>
                ))}
              </ul>
            </div>
          ) : null}
        </Section>
      ) : null}

      <Section title="New purchase order">
        <p className="px-4 pt-3 text-xs text-muted">
          Unit costs are stored in minor units and drive the weighted-average cost when the goods arrive. Submitting the order routes it to someone with <code className="font-mono">procurement.approve</code>.
        </p>
        <div className="p-4">
          <LineForm
            action={createPurchaseOrderAction}
            title="po"
            submitLabel="Create purchase order"
            options={variants.slice(0, 800).map((v) => ({ id: v.id, productId: v.productId, label: v.productName, sub: `${v.sku} · ${v.name}`, cost: v.costPrice ?? undefined }))}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="po-supplier">Supplier *</label>
                <select id="po-supplier" name="supplierId" required className="input">
                  <option value="">Select a supplier</option>
                  {suppliers.filter((s) => s.isActive).map((s) => <option key={s.id} value={s.id}>{s.businessName ?? s.name}</option>)}
                </select>
              </div>
              <div>
                <label className="label" htmlFor="po-warehouse">Deliver to warehouse</label>
                <select id="po-warehouse" name="warehouseId" className="input">
                  <option value="">Unassigned</option>
                  {warehouses.filter((w) => w.isActive).map((w) => <option key={w.id} value={w.id}>{w.name} ({w.code})</option>)}
                </select>
              </div>
              <div>
                <label className="label" htmlFor="po-branch">Branch</label>
                <select id="po-branch" name="branchId" className="input">
                  <option value="">Head office</option>
                  {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                </select>
              </div>
              <div><label className="label" htmlFor="po-expected">Expected delivery</label><input id="po-expected" name="expectedAt" type="date" className="input" /></div>
              <div><label className="label" htmlFor="po-discount">Supplier discount (₦)</label><input id="po-discount" name="discount" type="number" min={0} step="0.01" className="input" /></div>
              <div><label className="label" htmlFor="po-ship">Freight / shipping (₦)</label><input id="po-ship" name="shippingCost" type="number" min={0} step="0.01" className="input" /></div>
              <div><label className="label" htmlFor="po-currency">Currency</label><input id="po-currency" name="currency" defaultValue="NGN" maxLength={3} className="input" /></div>
              <div className="sm:col-span-2"><label className="label" htmlFor="po-notes">Notes</label><textarea id="po-notes" name="notes" rows={2} className="input" /></div>
            </div>
          </LineForm>
        </div>
      </Section>

      <Section title="Recent goods receipts" className="mt-6" actions={<Link className="link text-sm" href="/admin/receiving">All receipts</Link>}>
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table">
            <thead><tr><th>GRN</th><th>PO</th><th>Supplier</th><th>Warehouse</th><th>Units</th><th>Damaged</th><th>Received by</th><th>When</th></tr></thead>
            <tbody>
              {grns.map((g) => (
                <tr key={g.id}>
                  <td className="font-mono text-xs">{g.number}</td>
                  <td className="font-mono text-xs text-muted">{g.purchaseOrderNumber}</td>
                  <td className="text-muted">{g.supplierName}</td>
                  <td className="text-muted">{g.warehouseName ?? "—"}</td>
                  <td className="text-muted">{g.units}</td>
                  <td className="text-muted">{g.damaged}</td>
                  <td className="text-muted">{g.receivedByName ?? "—"}</td>
                  <td className="text-muted whitespace-nowrap">{formatDate(g.receivedAt, true)}</td>
                </tr>
              ))}
              {!grns.length ? <tr><td colSpan={8} className="py-8 text-center text-muted">No goods received yet.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </Section>
      <p className="mt-4 text-xs text-faint">Signed in as {user.name}.</p>
    </>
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

