import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import {
  cancelRequisitionAction,
  convertRequisitionAction,
  createRequisitionAction,
  reviewRequisitionAction,
  submitRequisitionAction,
} from "@/actions/requisitions";
import { RequisitionLines, type VariantOption } from "@/components/admin/requisition-builder";
import { AdminHeader, Section, Stat } from "@/components/admin/bits";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { requireStaffPage } from "@/lib/auth/session";
import { permissionGranted } from "@/lib/auth/permissions";
import { formatDate, formatMoney } from "@/lib/utils";
import { getBranchOptions, listVariantOptions, listWarehousesDetailed } from "@/services/locations";
import { getReorderSuggestions, listSuppliers } from "@/services/procurement";
import { getRequisition, listRequisitions } from "@/services/requisitions";

export const metadata: Metadata = { title: "Purchase requisitions" };

export default async function RequisitionsAdmin({ searchParams }: { searchParams: Promise<{ status?: string; id?: string; lowStock?: string }> }) {
  const user = await requireStaffPage();
  const canManage = permissionGranted(user.permissions, "procurement.manage");
  const canApprove = permissionGranted(user.permissions, "procurement.approve");
  if (!canManage && !canApprove && !permissionGranted(user.permissions, "finance.view") && !permissionGranted(user.permissions, "inventory.view")) notFound();
  const sp = await searchParams;
  const [requisitions, suppliers, branches, warehouses, variants, reorder] = await Promise.all([
    listRequisitions(user, { status: sp.status ?? "ALL" }),
    listSuppliers(),
    getBranchOptions(),
    listWarehousesDetailed(),
    listVariantOptions(500),
    sp.lowStock === "1" ? getReorderSuggestions().catch(() => null) : Promise.resolve(null),
  ]);
  const selected = sp.id ? await getRequisition(sp.id, user).catch(() => null) : null;
  const initialLines = (reorder?.suggestions ?? []).filter((s) => s.supplierId).slice(0, 20).map((s) => ({
    variantId: s.variantId,
    description: `${s.product}${s.variant && s.variant !== "Default" ? ` — ${s.variant}` : ""}`,
    quantity: s.suggestedQuantity,
    estimatedUnitCost: s.unitCost / 100,
  }));
  return (
    <>
      <AdminHeader
        title="Purchase requisitions"
        description="Internal purchasing requests with independent approval before they become supplier purchase orders. Low-stock suggestions are advisory until you create and approve one."
        actions={<Link className="btn btn-ghost btn-sm" href="/admin/requisitions?lowStock=1">From low stock</Link>}
      />
      <div className="mb-6 grid gap-4 sm:grid-cols-4">
        <Stat label="Draft" value={requisitions.filter((r) => r.requisition.status === "DRAFT").length} />
        <Stat label="Awaiting approval" value={requisitions.filter((r) => r.requisition.status === "SUBMITTED").length} />
        <Stat label="Approved" value={requisitions.filter((r) => r.requisition.status === "APPROVED").length} />
        <Stat label="Converted" value={requisitions.filter((r) => r.requisition.status === "CONVERTED").length} />
      </div>
      <div className="grid gap-6 xl:grid-cols-[1.4fr_1fr]">
        <Section title="Requisitions">
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead><tr><th>Number</th><th>Branch / warehouse</th><th>Supplier</th><th>Items</th><th>Estimate</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>
                {requisitions.map((row) => (
                  <tr key={row.requisition.id}>
                    <td><div className="font-mono text-xs">{row.requisition.number}</div><div className="text-xs text-faint">{row.requestedByName ?? "Staff"}</div></td>
                    <td className="text-muted">{row.branchName ?? "All branches"}{row.warehouseName ? ` · ${row.warehouseName}` : ""}</td>
                    <td className="text-muted">{row.supplierName ?? "Not selected"}</td>
                    <td className="text-muted">{row.itemCount}</td>
                    <td className="text-muted">{formatMoney(Number(row.estimatedTotal))}</td>
                    <td><span className={`badge ${row.requisition.status === "APPROVED" || row.requisition.status === "CONVERTED" ? "badge-green" : row.requisition.status === "REJECTED" ? "badge-red" : ""}`}>{row.requisition.status}</span></td>
                    <td><Link className="link text-xs" href={`/admin/requisitions?id=${row.requisition.id}`}>Manage</Link></td>
                  </tr>
                ))}
                {!requisitions.length ? <tr><td colSpan={7} className="py-8 text-center text-muted">No requisitions yet. Create one from low-stock suggestions or a customer request.</td></tr> : null}
              </tbody>
            </table>
          </div>
        </Section>

        <div className="space-y-6">
          {canManage ? (
            <Section title={sp.lowStock === "1" ? "New from low-stock suggestions" : "New requisition"}>
              <JsonForm action={createRequisitionAction} className="space-y-4 p-5" resetOnSuccess>
                <div className="grid gap-3 sm:grid-cols-2">
                  <div><label className="label">Branch</label><select name="branchId" className="input"><option value="">Not branch-specific</option>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></div>
                  <div><label className="label">Warehouse</label><select name="warehouseId" className="input"><option value="">Choose later</option>{warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}</select></div>
                  <div><label className="label">Supplier</label><select name="supplierId" className="input"><option value="">Choose later</option>{suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.businessName ?? supplier.name}</option>)}</select></div>
                  <div><label className="label">Needed by</label><input name="neededBy" type="date" className="input" /></div>
                </div>
                <div><label className="label">Notes</label><input name="notes" className="input" defaultValue={sp.lowStock === "1" ? "Created from advisory low-stock suggestions." : ""} /></div>
                <RequisitionLines variants={variants as VariantOption[]} initial={initialLines} />
                <Submit className="btn-sm">Create draft</Submit>
              </JsonForm>
            </Section>
          ) : null}

          {selected ? (
            <Section title={`${selected.requisition.number} · ${selected.requisition.status}`}>
              <div className="space-y-2 p-5 text-sm">
                <p><span className="text-faint">Requester:</span> {selected.requestedByName ?? "Staff"}</p>
                <p><span className="text-faint">Supplier:</span> {selected.supplierName ?? "Not selected"}</p>
                <p><span className="text-faint">Warehouse:</span> {selected.warehouseName ?? "Not selected"}</p>
                {selected.requisition.neededBy ? <p><span className="text-faint">Needed by:</span> {formatDate(selected.requisition.neededBy)}</p> : null}
                {selected.requisition.notes ? <p className="text-muted">{selected.requisition.notes}</p> : null}
                {selected.requisition.rejectedReason ? <p className="text-danger">Reason: {selected.requisition.rejectedReason}</p> : null}
                {selected.purchaseOrderNumber ? <p><span className="text-faint">Purchase order:</span> <Link className="link" href="/admin/purchase-orders">{selected.purchaseOrderNumber}</Link></p> : null}
              </div>
              <div className="overflow-x-auto table-scroll border-t border-line" tabIndex={0}>
                <table className="table"><thead><tr><th>Item</th><th>Variant</th><th>Qty</th><th>Estimate</th></tr></thead><tbody>
                  {selected.items.map(({ item, sku, requestNumber }) => <tr key={item.id}><td>{item.description}{requestNumber ? <div className="text-xs text-faint">Request {requestNumber}</div> : null}</td><td className="font-mono text-xs">{sku ?? "Not linked"}</td><td>{item.quantity}</td><td>{formatMoney(item.quantity * item.estimatedUnitCost)}</td></tr>)}
                </tbody></table>
              </div>
              <div className="space-y-3 border-t border-line p-5">
                {canManage && ["DRAFT", "REJECTED"].includes(selected.requisition.status) ? <JsonForm action={submitRequisitionAction}><input type="hidden" name="requisitionId" value={selected.requisition.id} /><Submit className="btn-sm">Submit for approval</Submit></JsonForm> : null}
                {canApprove && selected.requisition.status === "SUBMITTED" ? (
                  <JsonForm action={reviewRequisitionAction} className="space-y-2">
                    <input type="hidden" name="requisitionId" value={selected.requisition.id} />
                    <label className="label" htmlFor="req-review-note">Decision note</label>
                    <input id="req-review-note" name="note" required minLength={3} className="input" />
                    <div className="flex gap-2"><button className="btn btn-sm btn-outline" name="decision" value="reject" type="submit">Reject</button><button className="btn btn-sm" name="decision" value="approve" type="submit">Approve</button></div>
                  </JsonForm>
                ) : null}
                {canManage && selected.requisition.status === "APPROVED" ? <JsonForm action={convertRequisitionAction}><input type="hidden" name="requisitionId" value={selected.requisition.id} /><Submit className="btn-sm" confirm="Create and submit a supplier purchase order from this approved requisition?">Convert to purchase order</Submit></JsonForm> : null}
                {canManage && !["CONVERTED", "CANCELLED"].includes(selected.requisition.status) ? (
                  <JsonForm action={cancelRequisitionAction} className="space-y-2">
                    <input type="hidden" name="requisitionId" value={selected.requisition.id} />
                    <input name="reason" required minLength={3} className="input" placeholder="Cancellation reason" />
                    <Submit className="btn-sm btn-outline">Cancel requisition</Submit>
                  </JsonForm>
                ) : null}
              </div>
            </Section>
          ) : null}
        </div>
      </div>
    </>
  );
}
