import type { Metadata } from "next";
import Link from "next/link";
import {
  createProductFromRequestAction,
  linkProductRequestOrderAction,
  linkProductRequestProductAction,
  notifyProductRequestAction,
  progressProductRequestAction,
  startSourcingAction,
} from "@/actions/product-requests";
import { AdminHeader, Section, Stat } from "@/components/admin/bits";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { requireStaffPage } from "@/lib/auth/session";
import { permissionGranted } from "@/lib/auth/permissions";
import { formatDate, formatMoney } from "@/lib/utils";
import { listProductsAdmin } from "@/services/admin-catalog";
import { listStaffUsers } from "@/services/admin";
import { listVariantOptions, listWarehousesDetailed } from "@/services/locations";
import { listOrdersAdmin } from "@/services/orders";
import { listSuppliers } from "@/services/procurement";
import { getProductRequest, listProductRequests, listRequestTaxonomy } from "@/services/product-requests";
import { listQuotationsForRequest } from "@/services/quotations";
import { addQuotationToOrderAction, overrideQuotationAction, submitQuotationAction } from "@/actions/quotations";
import { QuotationBuilder } from "@/components/admin/quotation-builder";
import { PRODUCT_REQUEST_STATUSES } from "@/services/product-requests";

export const metadata: Metadata = { title: "Product requests" };

export default async function ProductRequestsAdmin({ searchParams }: { searchParams: Promise<{ status?: string; q?: string; id?: string }> }) {
  const user = await requireStaffPage("products.manage");
  const sp = await searchParams;
  const canManage = permissionGranted(user.permissions, "products.manage") || permissionGranted(user.permissions, "customers.manage");
  const canProcure = permissionGranted(user.permissions, "procurement.manage");
  const [requests, suppliers, warehouses, variants, products, staff, orders] = await Promise.all([
    listProductRequests(user, { status: sp.status ?? "ALL", q: sp.q }),
    listSuppliers(),
    listWarehousesDetailed(),
    listVariantOptions(500),
    listProductsAdmin({ status: "ACTIVE", page: 1, pageSize: 100 }),
    listStaffUsers(),
    listOrdersAdmin({ page: 1, pageSize: 100 }),
  ]);
  const selected = sp.id ? await getProductRequest(sp.id, user).catch(() => null) : null;
  const canQuote = permissionGranted(user.permissions, "quotations.manage");
  const canOverride = permissionGranted(user.permissions, "quotations.override");
  const [taxonomy, quotations] = await Promise.all([
    selected && (canQuote || canManage) ? listRequestTaxonomy() : Promise.resolve(null),
    canQuote && selected ? listQuotationsForRequest(selected.request.id, user).catch(() => []) : Promise.resolve([]),
  ]);
  const counts = {
    open: requests.filter((row) => ["REQUESTED", "SOURCING", "ORDERED"].includes(row.request.status)).length,
    listed: requests.filter((row) => ["LISTED", "NOTIFIED"].includes(row.request.status)).length,
    fulfilled: requests.filter((row) => row.request.status === "FULFILLED").length,
  };
  return (
    <>
      <AdminHeader
        title="Product requests"
        description="Customer demand turned into sourcing, supplier purchase orders, catalogue listing, notification and eventual order fulfilment."
        actions={<Link className="btn btn-ghost btn-sm" href="/admin/requisitions">Purchase requisitions</Link>}
      />
      <div className="mb-6 grid gap-4 sm:grid-cols-3">
        <Stat label="Open sourcing" value={counts.open} />
        <Stat label="Listed / notified" value={counts.listed} />
        <Stat label="Fulfilled" value={counts.fulfilled} />
      </div>
      <div className="grid gap-6 xl:grid-cols-[1.5fr_1fr]">
        <Section title="Requests">
          <form className="flex flex-wrap gap-2 border-b border-line p-4" action="/admin/product-requests">
            <input name="q" defaultValue={sp.q ?? ""} className="input max-w-xs" placeholder="Search request, product or customer" />
            <select name="status" defaultValue={sp.status ?? "ALL"} className="input max-w-[14rem]">
              {["ALL", ...PRODUCT_REQUEST_STATUSES].map((status) => <option key={status} value={status}>{status === "REQUESTED" ? "REQUESTED (pending review)" : status.replace(/_/g, " ")}</option>)}
            </select>
            <button className="btn btn-sm btn-outline" type="submit">Filter</button>
          </form>
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead><tr><th>Request</th><th>Customer</th><th>Status</th><th>Supplier</th><th>Created</th><th>Actions</th></tr></thead>
              <tbody>
                {requests.map((row) => (
                  <tr key={row.request.id}>
                    <td><div className="font-medium">{row.request.productName} × {row.request.quantity}</div><div className="font-mono text-xs text-faint">{row.request.requestNumber}</div></td>
                    <td><div>{row.request.customerName}</div><div className="text-xs text-faint">{row.request.email ?? row.request.phone ?? "No contact"}</div></td>
                    <td><span className="badge">{row.request.status.replace(/_/g, " ")}</span></td>
                    <td className="text-muted">{row.supplierName ?? "—"}</td>
                    <td className="text-muted">{formatDate(row.request.createdAt)}</td>
                    <td><Link className="link text-xs" href={`/admin/product-requests?id=${row.request.id}`}>Manage</Link></td>
                  </tr>
                ))}
                {!requests.length ? <tr><td colSpan={6} className="py-8 text-center text-muted">No product requests match this view.</td></tr> : null}
              </tbody>
            </table>
          </div>
        </Section>

        <div className="space-y-6">
          {selected ? (
            <>
              <Section title={`${selected.request.requestNumber} · ${selected.request.productName}`}>
                <div className="space-y-2 p-5 text-sm">
                  <p><span className="text-faint">Customer:</span> {selected.request.customerName} · {selected.request.email ?? selected.request.phone ?? "No contact"}</p>
                  <p><span className="text-faint">Status:</span> <span className="badge badge-gold">{selected.request.status.replace(/_/g, " ")}</span></p>
                  <p><span className="text-faint">Quantity:</span> {selected.request.quantity}</p>
                  {selected.request.budgetMinor ? <p><span className="text-faint">Budget:</span> {formatMoney(selected.request.budgetMinor, selected.request.currency)}</p> : null}
                  {selected.request.description ? <p className="text-muted">{selected.request.description}</p> : null}
                  {selected.request.modelNumber ? <p><span className="text-faint">Model:</span> {selected.request.modelNumber}</p> : null}
                  {selected.request.compatibility ? <p><span className="text-faint">Customer-stated compatibility:</span> {selected.request.compatibility}</p> : null}
                  {selected.request.specifications ? <p><span className="text-faint">Specifications:</span> {selected.request.specifications}</p> : null}
                  {selected.request.referenceImageUrl ? <p><span className="text-faint">Reference photo:</span> <a className="link" href={selected.request.referenceImageUrl} target="_blank" rel="noreferrer">Open</a></p> : null}
                  {selected.productName ? <p><span className="text-faint">Catalogue:</span> <Link className="link" href={`/products/${selected.productSlug}`}>{selected.productName}</Link></p> : null}
                  {selected.purchaseOrderNumber ? <p><span className="text-faint">Purchase order:</span> {selected.purchaseOrderNumber}</p> : null}
                  {selected.orderNumber ? <p><span className="text-faint">Customer order:</span> {selected.orderNumber}</p> : null}
                  {selected.request.expectedAt ? <p><span className="text-faint">Expected:</span> {formatDate(selected.request.expectedAt)}</p> : null}
                  {selected.assignedName ? <p><span className="text-faint">Assigned to:</span> {selected.assignedName}</p> : null}
                </div>
                <div className="border-t border-line p-5">
                  <h3 className="text-sm font-semibold">Timeline</h3>
                  <ol className="mt-3 space-y-2 border-l border-line pl-4">
                    {selected.events.map(({ event, actorName }) => (
                      <li key={event.id} className="text-sm">
                        <span className="font-medium">{event.toStatus.replace(/_/g, " ")}</span> <span className="text-faint">· {formatDate(event.createdAt)}{actorName ? ` · ${actorName}` : ""}</span>
                        {event.note ? <p className="text-muted">{event.note}</p> : null}
                        {!event.isCustomerVisible ? <p className="text-xs text-faint">Staff only</p> : null}
                      </li>
                    ))}
                  </ol>
                </div>
              </Section>

              {canManage ? (
                <Section title="Sourcing & assignment">
                  <JsonForm action={startSourcingAction} className="grid gap-3 p-5 sm:grid-cols-2">
                    <input type="hidden" name="requestId" value={selected.request.id} />
                    <div><label className="label">Supplier</label><select name="supplierId" className="input" defaultValue={selected.request.supplierId ?? ""}><option value="">Select supplier</option>{suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.businessName ?? supplier.name}</option>)}</select></div>
                    <div><label className="label">Assign to</label><select name="assignedTo" className="input" defaultValue={selected.request.assignedTo ?? ""}><option value="">Unassigned</option>{staff.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}</select></div>
                    <div><label className="label">Expected date</label><input name="expectedAt" type="date" className="input" /></div>
                    <div className="sm:col-span-2"><label className="label">Sourcing note *</label><textarea name="note" required minLength={3} rows={2} className="input" placeholder="Availability, quoted cost, lead time and next step" /></div>
                    <div className="sm:col-span-2"><Submit className="btn-sm">Save sourcing</Submit></div>
                  </JsonForm>
                </Section>
              ) : null}

              {canProcure ? (
                <Section title="Purchase requisition">
                  <div className="p-5">
                    <p className="mb-3 text-sm text-muted">Raise a draft requisition linked to this request. Once approved it converts to a supplier purchase order.</p>
                    <JsonForm action={createRequisitionFromRequestActionInline} className="grid gap-3 sm:grid-cols-2">
                      <input type="hidden" name="productRequestId" value={selected.request.id} />
                      <input type="hidden" name="description" value={selected.request.productName} />
                      <input type="hidden" name="quantity" value={selected.request.quantity} />
                      <div><label className="label">Variant (optional)</label><select name="variantId" className="input"><option value="">Link later</option>{variants.map((variant) => <option key={variant.id} value={variant.id}>{variant.productName} · {variant.sku}</option>)}</select></div>
                      <div><label className="label">Estimated unit cost (₦)</label><input name="estimatedUnitCost" type="number" min={0} step="0.01" defaultValue={0} className="input" /></div>
                      <div><label className="label">Supplier</label><select name="supplierId" className="input" defaultValue={selected.request.supplierId ?? ""}><option value="">Choose later</option>{suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.businessName ?? supplier.name}</option>)}</select></div>
                      <div><label className="label">Warehouse</label><select name="warehouseId" className="input"><option value="">Choose later</option>{warehouses.map((warehouse) => <option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}</select></div>
                      <div className="sm:col-span-2"><Submit className="btn-sm">Create draft requisition</Submit></div>
                    </JsonForm>
                  </div>
                </Section>
              ) : null}

              {canManage ? (
                <Section title="Catalogue listing & customer notification">
                  <JsonForm action={linkProductRequestProductAction} className="grid gap-3 p-5 sm:grid-cols-2">
                    <input type="hidden" name="requestId" value={selected.request.id} />
                    <div className="sm:col-span-2"><label className="label">Catalogue product</label><select name="productId" required className="input"><option value="">Select product</option>{products.rows.map((product) => <option key={product.id} value={product.id}>{product.name}</option>)}</select></div>
                    <div className="sm:col-span-2"><label className="label">Variant (optional)</label><select name="variantId" className="input"><option value="">Any / not specified</option>{variants.map((variant) => <option key={variant.id} value={variant.id}>{variant.productName} · {variant.sku}</option>)}</select></div>
                    <div className="sm:col-span-2"><label className="label">Customer-visible note</label><input name="note" className="input" /></div>
                    <div className="sm:col-span-2"><Submit className="btn-sm">Link product & mark listed</Submit></div>
                  </JsonForm>
                  {!selected.request.productId ? (
                    <JsonForm action={createProductFromRequestAction} className="grid gap-3 border-t border-line p-5 sm:grid-cols-2" data-testid="create-product-form">
                      <input type="hidden" name="requestId" value={selected.request.id} />
                      <div className="sm:col-span-2">
                        <p className="text-sm font-medium">No catalogue product yet? Create one from this request</p>
                        <p className="text-sm text-muted">Name, description, specifications, model number, customer-stated compatibility{selected.request.referenceImageUrl ? " and the reference photo" : ""} carry over automatically — just confirm the category/brand and set a price. It starts as a draft unless you choose live; publish it before notifying the customer.</p>
                      </div>
                      <div className="sm:col-span-2"><label className="label">Product name</label><input name="name" required defaultValue={selected.request.productName} className="input" /></div>
                      <div><label className="label">Category</label><select name="categoryId" required defaultValue={selected.request.categoryId ?? ""} className="input"><option value="">Choose a category</option>{(taxonomy?.categories ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></div>
                      <div><label className="label">Brand (optional)</label><select name="brandId" defaultValue={selected.request.brandId ?? ""} className="input"><option value="">No brand</option>{(taxonomy?.brands ?? []).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>
                      <div><label className="label">Retail price (₦)</label><input name="retailPrice" required inputMode="decimal" defaultValue={selected.request.budgetMinor ? String(selected.request.budgetMinor / 100) : ""} className="input" placeholder="e.g. 45000" /></div>
                      <div><label className="label">Starts as</label><select name="status" className="input" defaultValue="DRAFT"><option value="DRAFT">Draft (recommended)</option><option value="ACTIVE">Live on the shop</option></select></div>
                      <div className="sm:col-span-2"><label className="label">Note (optional)</label><input name="note" className="input" placeholder="Recorded on the request timeline" /></div>
                      <div className="sm:col-span-2"><Submit className="btn-sm btn-outline" confirm="Create a catalogue product from this request and link it? The request will be marked listed.">Create product from request</Submit></div>
                    </JsonForm>
                  ) : null}
                  <JsonForm action={notifyProductRequestAction} className="grid gap-3 border-t border-line p-5">
                    <input type="hidden" name="requestId" value={selected.request.id} />
                    <div><label className="label">Notification note</label><input name="note" className="input" placeholder="Optional price, compatibility or pickup note" /></div>
                    <Submit className="btn-sm" confirm="Queue availability updates to this customer?">Notify customer</Submit>
                  </JsonForm>
                </Section>
              ) : null}

              {canQuote && taxonomy ? (
                <Section title="Quotation">
                  {quotations.length ? (
                    <div className="overflow-x-auto table-scroll" tabIndex={0}>
                      <table className="table">
                        <thead><tr><th>Version</th><th>Status</th><th>Total</th><th>Timeline</th><th>Approval</th><th>Actions</th></tr></thead>
                        <tbody>
                          {quotations.map((q) => (
                            <tr key={q.id} data-testid="quotation-row">
                              <td className="font-medium">v{q.version}</td>
                              <td><span className="badge badge-gold">{q.status.replace(/_/g, " ")}</span></td>
                              <td className="tabular-nums">{formatMoney(q.totalMinor, q.currency)}</td>
                              <td className="text-xs text-muted">{q.submittedAt ? `Sent ${formatDate(q.submittedAt)}` : "Draft"}</td>
                              <td className="text-xs text-muted">
                                {q.decidedAt ? (
                                  <>
                                    {q.approvalMethod === "ADMIN_OVERRIDE" ? "Override" : "Customer"} · {q.status.replace(/_/g, " ")} · {formatDate(q.decidedAt)}
                                    {q.overrideReason ? <span className="block text-warning-ink">Reason: {q.overrideReason}</span> : null}
                                  </>
                                ) : "Awaiting customer"}
                                {q.addedToOrderAt ? <span className="block text-success">Added to order {formatDate(q.addedToOrderAt)}</span> : null}
                              </td>
                              <td>
                                <div className="flex flex-wrap gap-2">
                                  {q.status === "DRAFT" ? (
                                    <JsonForm action={submitQuotationAction}><input type="hidden" name="quotationId" value={q.id} /><Submit className="btn-sm btn-gold" confirm="Send this quotation to the customer for approval?">Submit</Submit></JsonForm>
                                  ) : null}
                                  {q.status === "APPROVED" && q.orderId ? (
                                    <JsonForm action={addQuotationToOrderAction}><input type="hidden" name="quotationId" value={q.id} /><Submit className="btn-sm btn-gold" confirm={`Add quotation v${q.version} to the customer's linked order? Stock is reserved and totals are recalculated in one transaction.`}>Add to order</Submit></JsonForm>
                                  ) : q.status === "APPROVED" && !q.orderId ? (
                                    <span className="text-xs text-warning-ink">No customer order linked yet</span>
                                  ) : null}
                                  {(q.status === "SUBMITTED" || q.status === "REJECTED") && canOverride ? (
                                    <JsonForm action={overrideQuotationAction} className="contents">
                                      <input type="hidden" name="quotationId" value={q.id} />
                                      <input name="reason" required minLength={10} maxLength={1000} className="input max-w-[10rem]" placeholder="Override reason *" />
                                      <Submit className="btn-sm btn-outline" confirm="Approve this quotation without the customer's decision? They will be notified of the override.">Override approve</Submit>
                                    </JsonForm>
                                  ) : null}
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : (
                    <p className="p-5 text-sm text-muted">No quotation yet. Prepare one below — the customer can approve or reject it from their order page.</p>
                  )}
                  <QuotationBuilder
                    requestId={selected.request.id}
                    variants={variants}
                    taxonomy={taxonomy}
                    existing={(() => {
                      const q = quotations[0];
                      if (!q) return null;
                      return {
                        id: q.id,
                        status: q.status as string,
                        customerNote: q.customerNote ?? "",
                        internalNote: q.internalNote ?? "",
                        supplierName: q.supplierName ?? "",
                        supplierContact: q.supplierContact ?? "",
                        estimatedAvailability: q.estimatedAvailability ?? "",
                        sourcingTimeframe: q.sourcingTimeframe ?? "",
                        chargesMinor: q.chargesMinor,
                        lines: q.items.map((li) => ({
                          id: li.id,
                          productName: li.productName,
                          description: li.description ?? "",
                          modelNumber: li.modelNumber ?? "",
                          compatibility: li.compatibility ?? "",
                          requestedQty: li.requestedQty,
                          quotedQty: li.quotedQty,
                          unitPriceMinor: li.unitPriceMinor,
                          currency: q.currency,
                          internalCostMinor: li.internalCostMinor ?? "",
                          supplierSku: li.supplierSku ?? "",
                          variantId: li.variantId ?? "",
                          brandId: li.brandId ?? "",
                          subBrandId: li.subBrandId ?? "",
                          warrantyMonths: "",
                          qualityGrade: "",
                        })),
                      };
                    })()}
                  />
                </Section>
              ) : null}

              {canManage ? (
                <Section title="Workflow & fulfilment">
                  <JsonForm action={progressProductRequestAction} className="grid gap-3 p-5 sm:grid-cols-2">
                    <input type="hidden" name="requestId" value={selected.request.id} />
                    <div><label className="label">Move to</label><select name="status" className="input">{["SOURCING", "ORDERED", "LISTED", "NOTIFIED", "FULFILLED", "REJECTED", "CANCELLED"].map((status) => <option key={status} value={status}>{status.replace(/_/g, " ")}</option>)}</select></div>
                    <div><label className="label">Visible to customer?</label><select name="customerVisible" className="input"><option value="true">Yes</option><option value="false">Staff only</option></select></div>
                    <div className="sm:col-span-2"><label className="label">Note</label><input name="note" className="input" /></div>
                    <div className="sm:col-span-2"><Submit className="btn-sm btn-outline">Update status</Submit></div>
                  </JsonForm>
                  <JsonForm action={linkProductRequestOrderAction} className="grid gap-3 border-t border-line p-5 sm:grid-cols-2">
                    <input type="hidden" name="requestId" value={selected.request.id} />
                    <div className="sm:col-span-2"><label className="label">Customer order</label><select name="orderId" required className="input"><option value="">Select order</option>{orders.rows.map((order) => <option key={order.id} value={order.id}>{order.number} · {order.customerName} · {formatMoney(order.total, order.currency)}</option>)}</select></div>
                    <div className="sm:col-span-2"><Submit className="btn-sm">Link order & fulfil</Submit></div>
                  </JsonForm>
                </Section>
              ) : null}
            </>
          ) : (
            <Section title="Manage a request"><p className="p-5 text-sm text-muted">Choose “Manage” on a request to assign sourcing, create a requisition, link a product, notify the customer and connect the eventual order.</p></Section>
          )}
        </div>
      </div>
    </>
  );
}

// Inline server action kept here so the form uses the same RBAC/audit path as the requisitions module.
import { createRequisitionFromRequestAction as createRequisitionFromRequestActionInline } from "@/actions/requisitions";
