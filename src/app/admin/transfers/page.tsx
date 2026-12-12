import type { Metadata } from "next";
import Link from "next/link";
import {
  adjustStockAction,
  cancelTransferAction,
  createTransferAction,
  decideTransferAction,
  dispatchTransferAction,
  receiveTransferAction,
  runValuationAction,
} from "@/actions/erp";
import { AdminHeader, Section } from "@/components/admin/bits";
import { LineForm } from "@/components/admin/line-form";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { ActionForm } from "@/components/ui/action-form";
import { requireStaffPage } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/utils";
import { getTransfer, listValuationRuns, listStockAdjustments, listTransfers } from "@/services/stock-ops";
import { listVariantOptions, listWarehousesDetailed, listWarehouseStockOptions } from "@/services/locations";

export const metadata: Metadata = { title: "Stock transfers & adjustments" };

const STATUS_BADGE: Record<string, string> = {
  DRAFT: "",
  PENDING_APPROVAL: "badge-gold",
  APPROVED: "badge-green",
  REJECTED: "",
  IN_TRANSIT: "badge-gold",
  RECEIVED: "badge-green",
  PARTIALLY_RECEIVED: "badge-gold",
  CANCELLED: "",
};

export default async function TransfersAdmin({ searchParams }: { searchParams: Promise<{ status?: string; source?: string; receive?: string }> }) {
  await requireStaffPage("inventory.transfer");
  const sp = await searchParams;
  const receiveId = sp.receive && /^[0-9a-f-]{36}$/i.test(sp.receive) ? sp.receive : null;
  const receiving = receiveId ? await getTransfer(receiveId).catch(() => null) : null;
  const [transfers, warehouses, variants, adjustments, valuations] = await Promise.all([
    listTransfers(sp.status ?? "ALL"),
    listWarehousesDetailed(),
    listVariantOptions(),
    listStockAdjustments(50),
    listValuationRuns(10),
  ]);
  const sourceStock = sp.source && /^[0-9a-f-]{36}$/i.test(sp.source) ? await listWarehouseStockOptions(sp.source) : [];

  return (
    <>
      <AdminHeader
        title="Stock transfers & adjustments"
        description="Move units between warehouses and correct stock counts. A transfer never changes the network-wide sellable figure — it only moves physical stock from one location to another."
        actions={<Link className="btn btn-ghost" href="/admin/inventory">Stock overview</Link>}
      />

      <Section title="Transfers" className="mb-6">
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table">
            <thead><tr><th>Reference</th><th>From → To</th><th>Requested by</th><th>Lines</th><th>Received</th><th>Status</th><th>Created</th><th><span className="sr-only">Actions</span></th></tr></thead>
            <tbody>
              {transfers.map((t) => (
                <tr key={t.id}>
                  <td className="font-mono text-xs">{t.reference}</td>
                  <td className="text-muted whitespace-nowrap">{t.fromName} → {t.toName}</td>
                  <td className="text-muted">{t.requestedBy ?? "—"}</td>
                  <td className="text-muted">{t.lineCount}</td>
                  <td className="text-muted whitespace-nowrap">{t.receivedUnits}/{t.units}</td>
                  <td><span className={`badge ${STATUS_BADGE[t.status] ?? ""}`}>{t.status.replace(/_/g, " ")}</span></td>
                  <td className="text-muted whitespace-nowrap">{formatDate(t.createdAt, true)}</td>
                  <td>
                    <div className="flex flex-wrap gap-2">
                      {t.status === "PENDING_APPROVAL" ? (
                        <>
                          <JsonForm action={decideTransferAction}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="decision" value="approve" /><Submit className="btn-sm">Approve</Submit></JsonForm>
                          <JsonForm action={cancelTransferAction}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="reason" value="Cancelled from the transfers page" /><Submit className="btn-sm btn-outline">Cancel</Submit></JsonForm>
                        </>
                      ) : null}
                      {t.status === "APPROVED" ? <JsonForm action={dispatchTransferAction}><input type="hidden" name="id" value={t.id} /><Submit className="btn-sm">Dispatch</Submit></JsonForm> : null}
                      {t.status === "IN_TRANSIT" ? <Link className="link text-xs" href={`/admin/transfers?receive=${t.id}`}>Receive</Link> : null}
                    </div>
                  </td>
                </tr>
              ))}
              {!transfers.length ? <tr><td colSpan={8} className="py-8 text-center text-muted">No transfers match this filter.</td></tr> : null}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap gap-2 border-t border-line p-3">
          {["ALL", "PENDING_APPROVAL", "APPROVED", "IN_TRANSIT", "PARTIALLY_RECEIVED", "RECEIVED", "CANCELLED"].map((s) => (
            <Link key={s} className={`btn btn-sm ${(sp.status ?? "ALL") === s ? "btn-gold" : "btn-outline"}`} href={`/admin/transfers?status=${s}`}>
              {s.replace(/_/g, " ")}
            </Link>
          ))}
        </div>
      </Section>

      {receiving && receiving.transfer.status !== "CANCELLED" ? (
        <Section title={`Receive transfer ${receiving.transfer.reference}`} className="mb-6">
          <p className="px-4 pt-3 text-xs text-muted">
            {receiving.transfer.fromWarehouseId === receiving.transfer.toWarehouseId ? "" : ""}
            Received units become available at the destination. Damaged units are recorded separately and never become sellable. Anything you leave uncounted stays in transit so a follow-up receipt can close the transfer.
          </p>
          <div className="p-4">
            <LineForm
              action={receiveTransferAction}
              title={`receive-${receiving.transfer.id}`}
              quantityLabel="Received"
              extraQuantity={{ key: "damaged" }}
              extraQuantityLabel="Damaged"
              submitLabel="Post goods receipt"
              options={receiving.items.map((i) => ({
                id: i.id,
                label: i.productName,
                sub: `${i.sku} · ${i.variantName}`,
                available: i.quantity - i.receivedQuantity - i.damagedQuantity,
              }))}
            >
              <input type="hidden" name="id" value={receiving.transfer.id} />
              <div>
                <label className="label" htmlFor={`receive-note-${receiving.transfer.id}`}>Note</label>
                <input id={`receive-note-${receiving.transfer.id}`} name="note" className="input" placeholder="e.g. carton 3 crushed in transit" />
              </div>
            </LineForm>
            <div className="mt-4 overflow-x-auto table-scroll" tabIndex={0}>
              <table className="table">
                <thead><tr><th>Item</th><th>Sent</th><th>Already received</th><th>Damaged so far</th><th>Outstanding</th></tr></thead>
                <tbody>
                  {receiving.items.map((i) => (
                    <tr key={i.id}>
                      <td><div className="font-medium">{i.productName}</div><div className="text-xs text-faint">{i.sku} · {i.variantName}</div></td>
                      <td className="text-muted">{i.quantity}</td>
                      <td className="text-muted">{i.receivedQuantity}</td>
                      <td className="text-muted">{i.damagedQuantity}</td>
                      <td className="font-medium">{Math.max(0, i.quantity - i.receivedQuantity - i.damagedQuantity)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </Section>
      ) : null}

      <div className="grid gap-6 xl:grid-cols-2">
        <Section title="New stock transfer">
          <p className="px-4 pt-3 text-xs text-muted">
            Available units at the source are on-hand minus reserved minus damaged. Stock leaves the source only when the transfer is dispatched, and arrives at the destination when it is received.
          </p>
          <div className="p-4">
            <TransferCreate
              warehouses={warehouses.filter((w) => w.isActive).map((w) => ({ id: w.id, name: w.name, code: w.code, available: w.units - w.reservedUnits - w.damagedUnits }))}
              variants={variants}
              stock={sourceStock.map((s) => ({ variantId: s.id, available: Number(s.available) }))}
              sourceId={sp.source ?? ""}
            />
          </div>
        </Section>

        <Section title="Stock adjustment">
          <p className="px-4 pt-3 text-xs text-muted">
            Every adjustment is recorded with who made it, why, and the quantity before and after. Damage, loss and write-off are always stored as a reduction.
          </p>
          <JsonForm action={adjustStockAction} className="p-4 grid gap-3 sm:grid-cols-2" resetOnSuccess>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="adj-variant">Product variant *</label>
              <select id="adj-variant" name="variantId" required className="input">
                <option value="">Select a product</option>
                {variants.slice(0, 500).map((v) => <option key={v.id} value={v.id}>{v.productName} — {v.sku} ({v.available} available)</option>)}
              </select>
            </div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="adj-warehouse">Warehouse (leave blank for the network figure)</label>
              <select id="adj-warehouse" name="warehouseId" className="input">
                <option value="">All warehouses</option>
                {warehouses.filter((w) => w.isActive).map((w) => <option key={w.id} value={w.id}>{w.name} ({w.code})</option>)}
              </select>
            </div>
            <div>
              <label className="label" htmlFor="adj-type">Reason type *</label>
              <select id="adj-type" name="type" required className="input">
                <option value="COUNT">Physical count</option>
                <option value="CORRECTION">Correction</option>
                <option value="RETURN">Return to stock</option>
                <option value="DAMAGE">Damage (always negative)</option>
                <option value="LOSS">Loss (always negative)</option>
                <option value="WRITE_OFF">Write-off (always negative)</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="adj-qty">Quantity change *</label>
              <input id="adj-qty" name="quantityDelta" type="number" required className="input" placeholder="e.g. -3 or 12" />
              <p className="text-xs text-faint mt-1">Signed. Damage, loss and write-off are stored as negative even if you type a positive number.</p>
            </div>
            <div className="sm:col-span-2"><label className="label" htmlFor="adj-note">Explanation *</label><input id="adj-note" name="reason" required minLength={3} className="input" placeholder="What did the count find, and why?" /></div>
            <div className="sm:col-span-2"><label className="label" htmlFor="adj-ref">Reference</label><input id="adj-ref" name="referenceId" className="input" placeholder="e.g. count sheet ID" /></div>
            <div className="sm:col-span-2"><Submit>Record adjustment</Submit></div>
          </JsonForm>
        </Section>
      </div>

      <Section title="Recent adjustments" className="mt-6">
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table">
            <thead><tr><th>When</th><th>Product</th><th>Warehouse</th><th>Type</th><th>Change</th><th>Before → After</th><th>Reason</th><th>By</th></tr></thead>
            <tbody>
              {adjustments.map((a) => (
                <tr key={a.id}>
                  <td className="text-muted whitespace-nowrap">{formatDate(a.createdAt, true)}</td>
                  <td><div className="font-medium">{a.productName}</div><div className="text-xs text-faint">{a.sku}</div></td>
                  <td className="text-muted">{a.warehouseName ?? "All"}</td>
                  <td><span className="badge">{a.type.replace(/_/g, " ")}</span></td>
                  <td className={a.quantityDelta < 0 ? "text-danger" : "text-success"}>{a.quantityDelta > 0 ? "+" : ""}{a.quantityDelta}</td>
                  <td className="text-muted whitespace-nowrap">{a.previousQuantity} → {a.newQuantity}</td>
                  <td className="text-xs text-faint max-w-xs"><span className="line-clamp-2">{a.reason}</span></td>
                  <td className="text-muted">{a.actorName ?? "System"}</td>
                </tr>
              ))}
              {!adjustments.length ? <tr><td colSpan={8} className="py-8 text-center text-muted">No adjustments recorded yet.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </Section>

      <Section title="Inventory valuation" className="mt-6">
        <p className="px-4 pt-3 text-xs text-muted">
          A valuation run snapshots every variant&apos;s cost and retail value. It reads stock; it does not change anything.
        </p>
        <ActionForm action={runValuationAction} className="px-4 py-3">
          <Submit>Run valuation now</Submit>
        </ActionForm>
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table">
            <thead><tr><th>When</th><th>Method</th><th>Units</th><th>Cost value</th><th>Retail value</th><th>Run by</th></tr></thead>
            <tbody>
              {valuations.map((v) => (
                <tr key={v.id}>
                  <td className="text-muted whitespace-nowrap">{formatDate(v.createdAt, true)}</td>
                  <td className="text-muted">{v.method}</td>
                  <td className="text-muted">{v.totalUnits.toLocaleString("en-NG")}</td>
                  <td className="text-muted whitespace-nowrap">{formatMoney(v.totalCost)}</td>
                  <td className="text-muted whitespace-nowrap">{formatMoney(v.totalRetail)}</td>
                  <td className="text-muted">{v.generatedBy ?? "System"}</td>
                </tr>
              ))}
              {!valuations.length ? <tr><td colSpan={6} className="py-8 text-center text-muted">No valuation runs yet.</td></tr> : null}
            </tbody>
          </table>
        </div>
      </Section>
    </>
  );
}

function TransferCreate({
  warehouses,
  variants,
  stock,
  sourceId,
}: {
  warehouses: { id: string; name: string; code: string; available: number }[];
  variants: { id: string; sku: string; name: string; productName: string; available: number }[];
  stock: { variantId: string; available: number }[];
  sourceId: string;
}) {
  const source = warehouses.find((w) => w.id === sourceId);
  const options = (source ? stock.map((s) => ({ ...s, variant: variants.find((v) => v.id === s.variantId) })) : [])
    .filter((s): s is { variantId: string; available: number; variant: (typeof variants)[number] } => Boolean(s.variant))
    .map((s) => ({ id: s.variantId, label: s.variant.productName, sub: `${s.variant.sku} · ${s.variant.name}`, available: s.available }));

  if (!source) {
    return (
      <form action="/admin/transfers" method="get" className="grid gap-3">
        <label className="label" htmlFor="transfer-source">Choose the source warehouse first</label>
        <select id="transfer-source" name="source" className="input" required>
          <option value="">Select a warehouse…</option>
          {warehouses.map((w) => <option key={w.id} value={w.id}>{w.name} ({w.code}) — {w.available} units available</option>)}
        </select>
        <Submit>Continue</Submit>
      </form>
    );
  }

  return (
    <LineForm
      action={createTransferAction}
      title="transfer"
      options={options}
      submitLabel="Create transfer"
      quantityLabel="Units to move"
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <input type="hidden" name="fromWarehouseId" value={source.id} />
        <input type="hidden" name="submitForApproval" value="true" />
        <div>
          <label className="label" htmlFor="transfer-to">Destination warehouse *</label>
          <select id="transfer-to" name="toWarehouseId" required className="input">
            <option value="">Select a destination</option>
            {warehouses.filter((w) => w.id !== source.id).map((w) => <option key={w.id} value={w.id}>{w.name} ({w.code})</option>)}
          </select>
        </div>
        <div><label className="label" htmlFor="transfer-note">Note</label><input id="transfer-note" name="note" className="input" placeholder="e.g. weekly replenishment" /></div>
      </div>
    </LineForm>
  );
}


