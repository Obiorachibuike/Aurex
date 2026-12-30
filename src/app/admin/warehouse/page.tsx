import type { Metadata } from "next";
import {
  approveCycleCountAction,
  assignPickListAction,
  countLineAction,
  createBarcodeAction,
  createCycleCountAction,
  createLocationAction,
  createPickListAction,
  createZoneAction,
  dispatchPickListAction,
  notifyRestockAction,
  packPickListAction,
  pickItemAction,
  saveReorderRuleAction,
  scanWarehouseCodeAction,
  startCycleCountAction,
  submitCycleCountAction,
} from "@/actions/warehouse-admin";
import { AdminHeader, Section, Stat } from "@/components/admin/bits";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { permissionGranted } from "@/lib/auth/permissions";
import { requireStaffPage } from "@/lib/auth/session";
import { db } from "@/db";
import { cycleCountLines } from "@/db/schema";
import { eq } from "drizzle-orm";
import { ORDER_STATUS_LABELS, listOrdersAdmin } from "@/services/orders";
import { listVariantOptions } from "@/services/locations";
import {
  getPickList,
  getReorderRecommendations,
  getWarehouseLocations,
  listAccessibleWarehouses,
  listCycleCounts,
  listPickLists,
  listWarehouseLayout,
  listWarehouseOperators,
} from "@/services/warehouse";

export const metadata: Metadata = { title: "Warehouse operations" };

export default async function WarehouseAdmin() {
  const user = await requireStaffPage("warehouses.view");
  const has = (permission: string) => permissionGranted(user.permissions, permission);
  const canLayout = has("warehouses.create") || has("inventory.manage");
  const canPickCreate = has("inventory.create") || has("orders.edit");
  const canPickOperate = has("inventory.edit") || has("orders.edit");
  const canCount = has("inventory.create") || has("warehouses.manage");
  const canCountEdit = has("inventory.edit") || has("warehouses.manage");
  const canApprove = has("warehouses.approve") || has("inventory.approve") || has("inventory.manage");
  const canReorder = has("inventory.manage") || has("procurement.manage");

  const [layout, picks, variants, warehouses, orders, reorders, counts, operators] = await Promise.all([
    listWarehouseLayout(user),
    listPickLists(30, user),
    listVariantOptions(500),
    listAccessibleWarehouses(user),
    listOrdersAdmin({ pageSize: 100 }),
    getReorderRecommendations(100, user),
    listCycleCounts(user, 20),
    listWarehouseOperators(user),
  ]);
  const [countLines, locationsByWarehouse, pickDetails] = await Promise.all([
    Promise.all(counts.map(async (count) => ({ count, lines: await db.select().from(cycleCountLines).where(eq(cycleCountLines.cycleCountId, count.id)).limit(200) }))),
    Promise.all(warehouses.map(async (warehouse) => ({ warehouse, ...(await getWarehouseLocations(warehouse.id, user)) }))),
    Promise.all(picks.map(async (pick) => ({ id: pick.id, detail: await getPickList(pick.id, user) }))),
  ]);
  const details = new Map(pickDetails.map((row) => [row.id, row.detail]));
  const locationOptions = new Map(locationsByWarehouse.map((row) => [row.warehouse.id, row.locations]));
  const eligibleOrders = orders.rows.filter((order) => ["PENDING", "PROCESSING", "SOURCING", "READY_FOR_DISPATCH"].includes(order.status) && ["PAID", "OVERPAID"].includes(order.paymentState));

  return (
    <>
      <AdminHeader title="Warehouse operations" description="Zones, bins, barcode scanning, pick-pack-dispatch and cycle counts. Dispatch writes warehouse stock, bin stock and the inventory ledger in one transaction; order fulfilment status remains a separate sales action." />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Warehouses" value={layout.length} hint={`${layout.reduce((n, w) => n + w.zones, 0)} zones`} />
        <Stat label="Storage locations" value={layout.reduce((n, w) => n + w.locations, 0)} />
        <Stat label="Open pick lists" value={picks.filter((p) => p.status !== "DISPATCHED" && p.status !== "CANCELLED").length} />
        <Stat label="Reorder alerts" value={reorders.length} tone={reorders.length ? "warn" : "gold"} />
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-3">
        <Section title="Barcode / QR scanner" className="xl:col-span-2">
          <JsonForm action={scanWarehouseCodeAction} className="grid gap-3 p-5 sm:grid-cols-[1fr_auto]">
            <div><label className="label" htmlFor="scan">Scan or enter code</label><input id="scan" name="code" className="input font-mono" placeholder="EAN-13, CODE128, LOC-…" required /></div>
            <div className="flex items-end"><Submit className="btn-sm">Resolve code</Submit></div>
          </JsonForm>
          <div className="border-t border-line p-5 text-sm text-muted">
            <p>Scans resolve product barcodes, location barcodes and internal SKUs without changing stock. Use the scan field on a pick line below to record picked units.</p>
            <p className="mt-2 text-xs">For receiving, use <a className="link" href="/admin/receiving">goods receiving</a>; for transfers, use <a className="link" href="/admin/transfers">stock transfers</a>.</p>
          </div>
        </Section>

        <Section title="Generate product barcode">
          <JsonForm action={createBarcodeAction} className="grid gap-2 p-5">
            <div><label className="label">Product variant</label><select name="variantId" className="input" required><option value="">Select…</option>{variants.map((v) => <option key={v.id} value={v.id}>{v.productName} — {v.sku}</option>)}</select></div>
            <div><label className="label">Symbology</label><select name="symbology" className="input"><option value="CODE128">CODE128</option><option value="EAN13">EAN-13 (check digit calculated)</option><option value="QR">QR</option></select></div>
            <Submit className="btn-sm">Generate</Submit>
          </JsonForm>
        </Section>
      </div>

      <Section title="Warehouse layout" className="mt-6">
        <div className="overflow-x-auto table-scroll" tabIndex={0}><table className="table"><thead><tr><th>Warehouse</th><th>Zones</th><th>Locations</th><th>Units</th><th>Status</th></tr></thead>
          <tbody>{layout.map((w) => <tr key={w.id}><td className="font-medium">{w.name}<span className="ml-2 text-xs text-faint">{w.code}</span></td><td>{w.zones}</td><td>{w.locations}</td><td>{w.units.toLocaleString("en-NG")}</td><td><span className={`badge ${w.isActive ? "badge-green" : ""}`}>{w.isActive ? "Active" : "Inactive"}</span></td></tr>)}</tbody>
        </table></div>
        {canLayout ? (
          <div className="grid gap-5 border-t border-line p-5 lg:grid-cols-2">
            <JsonForm action={createZoneAction} className="grid gap-2">
              <h3 className="text-sm font-semibold">Add zone</h3>
              <select name="warehouseId" className="input" required><option value="">Warehouse…</option>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>
              <input name="name" className="input" placeholder="Zone name" required />
              <input name="code" className="input" placeholder="Code (A)" required />
              <select name="type" className="input"><option value="STORAGE">Storage</option><option value="RECEIVING">Receiving</option><option value="PICKING">Picking</option><option value="PACKING">Packing</option><option value="DISPATCH">Dispatch</option><option value="RETURNS">Returns</option><option value="DAMAGED">Damaged</option></select>
              <Submit className="btn-sm">Save zone</Submit>
            </JsonForm>
            <JsonForm action={createLocationAction} className="grid gap-2">
              <h3 className="text-sm font-semibold">Add storage location / bin</h3>
              <select name="warehouseId" className="input" required><option value="">Warehouse…</option>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>
              <input name="name" className="input" placeholder="Bin A-01-03" required />
              <input name="code" className="input" placeholder="Location code" required />
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4"><input name="aisle" className="input" placeholder="Aisle" /><input name="rack" className="input" placeholder="Rack" /><input name="shelf" className="input" placeholder="Shelf" /><input name="bin" className="input" placeholder="Bin" /></div>
              <input name="barcode" className="input font-mono" placeholder="Barcode (auto if empty)" />
              <Submit className="btn-sm">Save location</Submit>
            </JsonForm>
          </div>
        ) : null}
        <div className="grid gap-3 border-t border-line p-5 md:grid-cols-2 xl:grid-cols-3">
          {locationsByWarehouse.map(({ warehouse, zones, locations }) => (
            <div key={warehouse.id} className="rounded-xl border border-line p-4">
              <p className="font-medium">{warehouse.name}</p>
              <p className="mt-1 text-xs text-faint">{zones.length} zones · {locations.length} bins</p>
              <div className="mt-2 flex flex-wrap gap-1.5">{locations.slice(0, 20).map((l) => <span key={l.id} className="rounded border border-line px-1.5 py-0.5 font-mono text-[11px]">{l.code}</span>)}</div>
            </div>
          ))}
        </div>
      </Section>

      <Section title="Pick, pack & dispatch" className="mt-6">
        {canPickCreate ? (
          <JsonForm action={createPickListAction} className="grid gap-2 border-b border-line p-5 sm:grid-cols-4">
            <select name="orderId" className="input" required><option value="">Paid order…</option>{eligibleOrders.map((o) => <option key={o.id} value={o.id}>{o.number} — {o.customerName} ({ORDER_STATUS_LABELS[o.status]})</option>)}</select>
            <select name="warehouseId" className="input" required><option value="">Warehouse…</option>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>
            <select name="assignedTo" className="input"><option value="">Unassigned</option>{operators.map((o) => <option key={o.id} value={o.id}>{o.name} — {o.roleName}</option>)}</select>
            <Submit className="btn-sm">Create pick list</Submit>
          </JsonForm>
        ) : null}
        <div className="divide-y divide-line">
          {picks.map((pick) => {
            const detail = details.get(pick.id)!;
            const locations = locationOptions.get(pick.warehouseId) ?? [];
            return (
              <div key={pick.id} className="p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="font-medium">{pick.number} <span className={`badge ml-2 ${pick.status === "DISPATCHED" ? "badge-green" : pick.status === "PACKED" ? "badge-amber" : ""}`}>{pick.status}</span></p>
                    <p className="text-xs text-faint">{pick.orderNumber ?? "—"} · {pick.warehouseName} · {pick.assignedToName ?? "Unassigned"}{pick.carrier ? ` · ${pick.carrier}${pick.trackingNumber ? ` ${pick.trackingNumber}` : ""}` : ""}</p>
                  </div>
                  {canPickOperate && pick.status !== "DISPATCHED" && pick.status !== "CANCELLED" ? (
                    <JsonForm action={assignPickListAction} className="flex gap-1.5">
                      <input type="hidden" name="pickListId" value={pick.id} />
                      <select name="assignedTo" className="input h-8 w-44 text-xs" defaultValue={pick.assignedTo ?? ""}><option value="">Unassigned</option>{operators.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>
                      <Submit className="btn-sm btn-outline">Assign</Submit>
                    </JsonForm>
                  ) : null}
                </div>
                {pick.status !== "DISPATCHED" && pick.status !== "CANCELLED" ? (
                  <div className="mt-3 space-y-2">
                    {detail.items.map((item) => (
                      <div key={item.id} className="rounded-lg border border-line p-3 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p><span className="font-mono">{item.sku}</span> · {item.productName}{item.variantName ? ` — ${item.variantName}` : ""}</p>
                          <p className="text-faint">Picked {item.pickedQuantity}/{item.quantity}{item.locationCode ? ` · ${item.locationCode}` : ""} · {item.status}</p>
                        </div>
                        {canPickOperate && ["PENDING", "PICKING"].includes(pick.status) && item.pickedQuantity < item.quantity ? (
                          <JsonForm action={pickItemAction} className="mt-2 grid gap-1.5 sm:grid-cols-[1fr_1fr_5rem_auto]">
                            <input type="hidden" name="pickListId" value={pick.id} />
                            <input type="hidden" name="itemId" value={item.id} />
                            <input name="barcode" className="input h-8 font-mono text-xs" placeholder="Scan product barcode or SKU" required />
                            <select name="locationId" className="input h-8 text-xs" defaultValue={item.locationId ?? ""}><option value="">Auto / choose bin</option>{locations.map((l) => <option key={l.id} value={l.id}>{l.code}</option>)}</select>
                            <input name="quantity" type="number" min="1" max={item.quantity - item.pickedQuantity} defaultValue={1} className="input h-8 text-xs" />
                            <Submit className="btn-sm btn-outline">Pick</Submit>
                          </JsonForm>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : null}
                {canPickOperate && pick.status !== "DISPATCHED" && pick.status !== "CANCELLED" ? (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {["PENDING", "PICKING"].includes(pick.status) ? <JsonForm action={packPickListAction}><input type="hidden" name="pickListId" value={pick.id} /><Submit className="btn-sm btn-outline">Mark packed</Submit></JsonForm> : null}
                    {pick.status === "PACKED" ? <JsonForm action={dispatchPickListAction} className="flex flex-wrap gap-1.5"><input type="hidden" name="pickListId" value={pick.id} /><input name="carrier" className="input h-8 w-28 text-xs" placeholder="Carrier" /><input name="trackingNumber" className="input h-8 w-32 text-xs" placeholder="Tracking" /><Submit className="btn-sm" confirm="Dispatch reduces warehouse and bin stock for every line. Continue?">Dispatch</Submit></JsonForm> : null}
                  </div>
                ) : null}
              </div>
            );
          })}
          {!picks.length ? <p className="p-5 text-sm text-muted">No pick lists yet. Create one from a paid order above.</p> : null}
        </div>
      </Section>

      <Section title="Cycle counts" className="mt-6">
        {canCount ? (
          <JsonForm action={createCycleCountAction} className="grid gap-2 border-b border-line p-5 sm:grid-cols-4">
            <select name="warehouseId" className="input" required><option value="">Warehouse…</option>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>
            <select name="type" className="input"><option value="SCHEDULED">Scheduled</option><option value="RANDOM">Random sample</option><option value="LOCATION">By location</option><option value="BARCODE">By barcode</option></select>
            <select name="locationId" className="input"><option value="">All bins</option>{warehouses.flatMap((w) => (locationOptions.get(w.id) ?? []).map((l) => <option key={l.id} value={l.id}>{w.code} — {l.code}</option>))}</select>
            <input name="scheduledAt" type="datetime-local" className="input" aria-label="Scheduled start (optional)" />
            <input name="variantIds" className="input sm:col-span-2" placeholder="Variant IDs (comma separated; blank = warehouse stock)" />
            <input name="note" className="input sm:col-span-2" placeholder="Note" />
            <Submit className="btn-sm">Start / schedule count</Submit>
          </JsonForm>
        ) : null}
        <div className="grid gap-4 p-5 lg:grid-cols-2">
          {countLines.map(({ count, lines }) => (
            <div key={count.id} className="rounded-xl border border-line p-4">
              <div className="flex items-center justify-between gap-2"><p className="font-medium">{count.number} · {count.type}</p><span className={`badge ${count.status === "APPROVED" ? "badge-green" : count.status === "CANCELLED" ? "badge-red" : "badge-amber"}`}>{count.status}</span></div>
              <p className="text-xs text-faint">{count.scheduledAt ? `Scheduled ${new Date(count.scheduledAt).toLocaleString("en-NG")} · ` : ""}{count.startedAt ? `started ${new Date(count.startedAt).toLocaleString("en-NG")}` : "not started"} · {lines.length} lines</p>
              <div className="mt-3 max-h-56 space-y-2 overflow-y-auto">
                {lines.map((line) => (
                  <div key={line.id} className="rounded-lg border border-line p-2 text-xs">
                    <p className="font-mono">{line.variantId.slice(0, 8)}…</p>
                    <p className="text-faint">Expected {line.expectedQuantity} · counted {line.countedQuantity ?? "—"} · variance {line.variance ?? "—"}</p>
                    {canCountEdit && count.status === "COUNTING" ? <JsonForm action={countLineAction} className="mt-1 flex flex-wrap gap-1"><input type="hidden" name="cycleCountId" value={count.id} /><input type="hidden" name="lineId" value={line.id} /><input name="countedQuantity" type="number" min="0" className="input h-7 w-20 text-xs" required /><input name="reason" className="input h-7 flex-1 text-xs" placeholder="Reason" /><Submit className="btn-sm btn-outline">Count</Submit></JsonForm> : null}
                  </div>
                ))}
              </div>
              {canCountEdit && count.status === "DRAFT" ? <JsonForm action={startCycleCountAction} className="mt-3"><input type="hidden" name="cycleCountId" value={count.id} /><Submit className="btn-sm">Start count</Submit></JsonForm> : null}
              {canCountEdit && count.status === "COUNTING" ? <JsonForm action={submitCycleCountAction} className="mt-3"><input type="hidden" name="cycleCountId" value={count.id} /><Submit className="btn-sm">Submit for approval</Submit></JsonForm> : null}
              {canApprove && count.status === "PENDING_APPROVAL" ? <div className="mt-3 flex flex-wrap gap-2"><JsonForm action={approveCycleCountAction}><input type="hidden" name="cycleCountId" value={count.id} /><input type="hidden" name="decision" value="approve" /><Submit className="btn-sm">Approve adjustments</Submit></JsonForm><JsonForm action={approveCycleCountAction}><input type="hidden" name="cycleCountId" value={count.id} /><input type="hidden" name="decision" value="reject" /><Submit className="btn-sm btn-outline">Reject</Submit></JsonForm></div> : null}
            </div>
          ))}
          {!counts.length ? <p className="text-sm text-muted">No cycle counts yet.</p> : null}
        </div>
      </Section>

      <Section title="Reorder recommendations" className="mt-6">
        {canReorder ? (
          <JsonForm action={saveReorderRuleAction} className="grid gap-2 border-b border-line p-5 sm:grid-cols-4">
            <select name="variantId" className="input" required><option value="">Variant…</option>{variants.map((v) => <option key={v.id} value={v.id}>{v.productName} — {v.sku}</option>)}</select>
            <select name="warehouseId" className="input"><option value="">All warehouses (unrestricted)</option>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>
            <input name="reorderPoint" type="number" className="input" placeholder="Reorder point" defaultValue={5} />
            <input name="safetyStock" type="number" className="input" placeholder="Safety stock" defaultValue={2} />
            <input name="reorderQuantity" type="number" className="input" placeholder="Order quantity" defaultValue={20} />
            <input name="leadTimeDays" type="number" className="input" placeholder="Lead days" />
            <input name="maxStock" type="number" className="input" placeholder="Max stock" />
            <Submit className="btn-sm">Save rule</Submit>
          </JsonForm>
        ) : null}
        <div className="overflow-x-auto table-scroll" tabIndex={0}><table className="table"><thead><tr><th>Product</th><th>Available</th><th>On order</th><th>Rule</th><th>Suggested</th><th>Action</th></tr></thead>
          <tbody>{reorders.map((r) => <tr key={`${r.ruleId}-${r.variantId}`}><td className="font-medium">{r.productName}<span className="ml-2 font-mono text-xs text-faint">{r.sku}</span></td><td>{r.available}</td><td>{r.onOrder}</td><td className="text-xs text-muted">reorder ≤ {r.reorderPoint} · safety {r.safetyStock} · lead {r.leadTimeDays ?? "—"}d</td><td className="font-medium text-warning">{r.suggestedQuantity}</td><td>{canReorder ? <JsonForm action={notifyRestockAction}><input type="hidden" name="variantId" value={r.variantId} /><Submit className="btn-sm btn-outline">Notify subscribers</Submit></JsonForm> : null}</td></tr>)}</tbody>
        </table>{!reorders.length ? <p className="p-5 text-sm text-muted">No variants at or below their reorder point.</p> : null}</div>
      </Section>
    </>
  );
}
