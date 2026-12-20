import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { orderStatusAction, refundDecisionAction, staffRefundAction, verifyPaymentAction } from "@/actions/admin";
import { createReturnAction } from "@/actions/customer-finance";
import { issueOrderInvoiceAction, shareDocumentAction } from "@/actions/document-admin";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { AdminHeader, Section } from "@/components/admin/bits";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { StatusBadge } from "@/components/ui/bits";
import { requireStaffPage } from "@/lib/auth/session";
import { displayPhone } from "@/lib/nigeria";
import { formatDate, formatMoney } from "@/lib/utils";
import { hasPermission } from "@/services/auth";
import { FULFILMENT_TRANSITIONS, getOrderFull, ORDER_STATUS_LABELS } from "@/services/orders";
import { getFinanceBranchScope, getOrderFinance } from "@/services/customer-finance";
import { listWarehousesDetailed, scopeAllowsBranch } from "@/services/locations";
import { listDocuments } from "@/services/documents";
import { listQuotationsForRequest, listRequestsForOrder } from "@/services/quotations";
import { addQuotationToOrderAction } from "@/actions/quotations";

export const metadata: Metadata = { title: "Order" };

export default async function OrderAdmin({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireStaffPage("orders.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const o = await getOrderFull({ id });
  if (!o) notFound();
  const orderInvoices = await listDocuments({ type: "INVOICE", entityType: "order", entityId: id, limit: 10 });
  let canViewFinance = hasPermission(user, "customer_finance.view");
  let canReturn = hasPermission(user, "inventory.returns");
  const financeScope = canViewFinance || canReturn ? await getFinanceBranchScope(user) : null;
  if (financeScope && !scopeAllowsBranch(financeScope, o.branchId)) {
    canViewFinance = false;
    canReturn = false;
  }
  const [finance, warehouses] = await Promise.all([
    canViewFinance ? getOrderFinance(id) : Promise.resolve(null),
    canReturn && financeScope ? listWarehousesDetailed(financeScope) : Promise.resolve([]),
  ]);
  const canManage = hasPermission(user, "orders.manage");
  const canPay = hasPermission(user, "payments.manage");
  const canQuote = hasPermission(user, "quotations.manage");
  const orderRequests = canQuote ? await listRequestsForOrder(id, { user }).catch(() => []) : [];
  const requestQuotations = new Map<string, Awaited<ReturnType<typeof listQuotationsForRequest>>>();
  if (canQuote) {
    for (const r of orderRequests) requestQuotations.set(r.id, await listQuotationsForRequest(r.id, user).catch(() => []));
  }
  const next = (FULFILMENT_TRANSITIONS[o.status] ?? []).filter((s) => s !== "CANCELLED");
  const canCancel = !o.paidAt && o.paymentState === "UNPAID" && !["SHIPPED", "DELIVERED", "COMPLETED", "CANCELLED"].includes(o.status);
  const refundedSoFar = o.refunds.filter((r) => r.status === "PROCESSED").reduce((s, r) => s + r.amount, 0);
  const refundableBalance = Math.max(0, o.total - refundedSoFar);
  const canIssueStaffRefund = canPay && o.paymentState !== "REFUNDED" && o.paymentState !== "UNPAID" && refundableBalance > 0;
  const a = o.shippingAddress;
  const money = (minor: number) => formatMoney(minor, o.currency);

  return (
    <>
      <AdminHeader
        title={`Order ${o.number}`}
        description={
          <>
            Placed {formatDate(o.createdAt, true)} · {o.source === "POS" ? "in-store POS" : o.source === "AI" ? "via AI assistant" : o.source === "WHATSAPP" ? "via WhatsApp" : "via website"} ·{" "}
            {o.pricingTier === "WHOLESALE" ? "wholesale pricing" : "retail pricing"}
          </>
        }
        actions={
          <>
            <StatusBadge status={o.status} />
            <StatusBadge status={o.paymentState} />
            <Link href="/admin/orders" className="btn btn-outline btn-sm">
              Back
            </Link>
          </>
        }
      />
      <div className="grid gap-6 xl:grid-cols-[1.6fr_1fr]">
        <div className="space-y-6">
          <Section title="Items">
            <div className="overflow-x-auto table-scroll" tabIndex={0}>
              <table className="table">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th className="text-right">Unit</th>
                    <th className="text-right">Qty</th>
                    <th className="text-right">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {o.items.map((i) => (
                    <tr key={i.id}>
                      <td>
                        {i.productName}
                        <div className="text-xs text-faint">
                          <span className="font-mono">{i.sku}</span>
                          {i.variantName && i.variantName !== "Standard" ? ` · ${i.variantName}` : ""}
                        </div>
                      </td>
                      <td className="text-right tabular-nums">{money(i.unitPrice)}</td>
                      <td className="text-right tabular-nums">{i.quantity}</td>
                      <td className="text-right tabular-nums">{money(i.lineTotal)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <dl className="space-y-1.5 border-t border-line p-5 text-sm">
              <div className="flex justify-between">
                <dt className="text-muted">Subtotal</dt>
                <dd className="tabular-nums">{money(o.subtotal)}</dd>
              </div>
              {o.discountTotal ? (
                <div className="flex justify-between">
                  <dt className="text-muted">Discount{o.couponCode ? ` (${o.couponCode})` : ""}</dt>
                  <dd className="tabular-nums">−{money(o.discountTotal)}</dd>
                </div>
              ) : null}
              <div className="flex justify-between">
                <dt className="text-muted">Delivery — {o.shippingMethod.name}</dt>
                <dd className="tabular-nums">{money(o.shippingTotal)}</dd>
              </div>
              {o.taxTotal ? (
                <div className="flex justify-between">
                  <dt className="text-muted">Tax</dt>
                  <dd className="tabular-nums">{money(o.taxTotal)}</dd>
                </div>
              ) : null}
              <div className="flex justify-between border-t border-line pt-2 text-base font-semibold">
                <dt>Total</dt>
                <dd className="text-gold-bright tabular-nums">{money(o.total)}</dd>
              </div>
              {refundedSoFar > 0 ? (
                <div className="flex justify-between text-xs text-warning">
                  <dt>Refunded so far</dt>
                  <dd className="tabular-nums">{money(refundedSoFar)}</dd>
                </div>
              ) : null}
            </dl>
          </Section>

          {canQuote && orderRequests.length ? (
            <Section title="Requested products & quotations">
              <div className="space-y-4 p-5">
                <p className="text-sm text-muted">Approved quotations were added to this order in a single transaction — stock reserved, totals recalculated, payment balance updated, and a supplementary invoice issued. Amounts below come from the order ledger.</p>
                {orderRequests.map((r) => {
                  const qs = requestQuotations.get(r.id) ?? [];
                  return (
                    <div key={r.id} className="rounded-xl border border-line p-4" data-testid="order-request">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <p className="text-sm font-medium">{r.productName} × {r.quantity}</p>
                          <p className="text-xs text-faint">{r.requestNumber}{r.orderId ? "" : " · not linked to this order"}</p>
                        </div>
                        <StatusBadge status={r.status} labels={{ REQUESTED: "Pending Review" }} />
                      </div>
                      {qs.length ? (
                        <ul className="mt-3 space-y-2 border-t border-line pt-3 text-sm">
                          {qs.map((q) => (
                            <li key={q.id} className="flex flex-wrap items-center justify-between gap-2">
                              <span className="text-muted">v{q.version} · {q.status.replace(/_/g, " ")} · <span className="tabular-nums text-ink">{formatMoney(q.totalMinor, q.currency)}</span>{q.decidedAt ? ` · ${q.approvalMethod === "ADMIN_OVERRIDE" ? "override" : "customer"} ${q.status.toLowerCase()}` : ""}</span>
                              {q.status === "APPROVED" && !q.addedToOrderAt && q.orderId === id ? (
                                <JsonForm action={addQuotationToOrderAction}>
                                  <input type="hidden" name="quotationId" value={q.id} />
                                  <Submit className="btn-sm btn-gold" confirm="Add this approved quotation to the order? Stock, totals, balance and a supplementary invoice are handled in one transaction.">Add to order</Submit>
                                </JsonForm>
                              ) : q.status === "ADDED" ? (
                                <span className="text-xs text-success">Added {q.addedToOrderAt ? formatDate(q.addedToOrderAt) : ""}</span>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="mt-3 border-t border-line pt-3 text-xs text-faint">No quotation yet — prepare one on the requests desk.</p>
                      )}
                    </div>
                  );
                })}
                <Link href="/admin/product-requests" className="btn btn-outline btn-sm">Open requests desk</Link>
              </div>
            </Section>
          ) : null}

          <Section title="Invoice">
            <div className="space-y-4 p-5">
              {orderInvoices.map((invoice) => (
                <div key={invoice.id} className="rounded-lg border border-line bg-card/40 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <p className="font-semibold">{invoice.number}</p>
                      <p className="text-xs text-muted">{invoice.status} · issued {invoice.issuedAt ? formatDate(invoice.issuedAt, true) : "—"}</p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <a className="btn btn-outline btn-sm" href={`/api/documents/${invoice.id}?format=html`} target="_blank" rel="noreferrer">Preview / Print</a>
                      <a className="btn btn-gold btn-sm" href={`/api/documents/${invoice.id}?format=pdf&download=1`}>Download PDF</a>
                    </div>
                  </div>
                  {invoice.status !== "VOID" && hasPermission(user, "documents.export") ? (
                    <div className="mt-4 flex flex-wrap gap-2 border-t border-line pt-3">
                      <JsonForm action={shareDocumentAction} className="flex flex-wrap items-center gap-2">
                        <input type="hidden" name="documentId" value={invoice.id} />
                        <input type="hidden" name="channel" value="EMAIL" />
                        <input name="recipient" type="email" defaultValue={o.email} aria-label="Invoice email recipient" className="input h-9 w-56 text-sm" required />
                        <Submit className="btn-outline btn-sm">Share by email</Submit>
                      </JsonForm>
                      <JsonForm action={shareDocumentAction} className="flex flex-wrap items-center gap-2">
                        <input type="hidden" name="documentId" value={invoice.id} />
                        <input type="hidden" name="channel" value="WHATSAPP" />
                        <input name="recipient" type="tel" defaultValue={o.phone} aria-label="Invoice WhatsApp recipient" className="input h-9 w-44 text-sm" required />
                        <Submit className="btn-outline btn-sm">Share by WhatsApp</Submit>
                      </JsonForm>
                    </div>
                  ) : null}
                </div>
              ))}
              {!orderInvoices.length ? <p className="text-sm text-muted">No invoice has been issued for this order.</p> : null}
              {!orderInvoices.length && canManage ? (
                <JsonForm action={issueOrderInvoiceAction}>
                  <input type="hidden" name="orderId" value={o.id} />
                  <Submit className="btn-gold btn-sm">Issue invoice</Submit>
                </JsonForm>
              ) : null}
              <p className="text-xs text-faint">Issued invoice numbers are permanent. Previewing and printing never create a new invoice. Print from the browser preview or save it as PDF.</p>
            </div>
          </Section>

          <Section title="Payments">
            {o.payments.length ? (
              <ul className="divide-y divide-line">
                {o.payments.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm">
                    <div>
                      <p className="font-mono text-xs">{p.reference}</p>
                      <p className="text-xs text-faint">
                        {p.paymentMethod === "GATEWAY" ? p.provider : p.paymentMethod.replace(/_/g, " ")} · {formatDate(p.createdAt, true)}
                        {p.channel ? ` · ${p.channel}` : ""}
                        {p.failureReason ? ` · ${p.failureReason}` : ""}
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <StatusBadge status={p.status} />
                      <span className="tabular-nums">{formatMoney(p.amount, p.currency)}</span>
                      {canPay && p.paymentMethod === "GATEWAY" ? (
                        <ActionForm action={verifyPaymentAction}>
                          <input type="hidden" name="reference" value={p.reference} />
                          <SubmitButton className="btn-outline btn-sm">Re-check with gateway</SubmitButton>
                        </ActionForm>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="p-5 text-sm text-muted">No payment attempts.</p>
            )}
            <p className="border-t border-line px-5 py-3 text-xs text-faint">
              Online orders are marked paid only by server-side gateway verification; POS orders record counter tenders directly inside the POS checkout transaction.
            </p>
          </Section>

          {canViewFinance ? (
            <Section title="Customer finance & stock link">
              <div className="grid gap-4 p-5 text-sm sm:grid-cols-3">
                <div><p className="text-xs text-faint">Charge / invoice</p><p className="mt-1 font-medium">{finance?.entries.find((e) => e.type === "CHARGE")?.entryNumber ?? "Not posted"}</p></div>
                <div><p className="text-xs text-faint">Outstanding</p><p className="mt-1 font-medium tabular-nums">{formatMoney(finance?.outstanding.reduce((sum, row) => sum + row.outstanding, 0) ?? 0, o.baseCurrency)}</p></div>
                <div><p className="text-xs text-faint">Inventory state</p><p className="mt-1 font-medium">{o.inventoryState.toLowerCase()}</p></div>
              </div>
            </Section>
          ) : null}

          {canReturn ? (
            <Section title="Create physical return / exchange">
              <div className="p-5">
                <ActionForm action={createReturnAction} className="grid gap-3 sm:grid-cols-2" resetOnSuccess>
                  <input type="hidden" name="orderId" value={o.id} />
                  <input type="hidden" name="refundId" value={o.refunds[0]?.id ?? ""} />
                  <div><label className="label" htmlFor="return-item">Item</label><select id="return-item" name="orderItemId" className="input" required>{o.items.map((item) => <option key={item.id} value={item.id}>{item.sku} · {item.productName}</option>)}</select></div>
                  <div><label className="label" htmlFor="return-qty">Quantity</label><input id="return-qty" name="quantity" type="number" min={1} defaultValue={1} className="input" required /></div>
                  <div><label className="label" htmlFor="return-warehouse">Receiving warehouse</label><select id="return-warehouse" name="warehouseId" className="input"><option value="">Select later</option>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select></div>
                  <div><label className="label" htmlFor="return-condition">Condition</label><select id="return-condition" name="condition" className="input"><option value="UNOPENED">Unopened</option><option value="OPENED">Opened</option><option value="DAMAGED">Damaged</option><option value="DEFECTIVE">Defective</option></select></div>
                  <div className="sm:col-span-2"><label className="label" htmlFor="return-reason">Return reason</label><input id="return-reason" name="reason" className="input" required minLength={3} /></div>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="restock" defaultChecked /> Eligible for restocking after receipt/approval</label>
                  <SubmitButton className="btn-outline btn-sm">Create physical return</SubmitButton>
                </ActionForm>
                <p className="mt-2 text-xs text-faint">This only records the physical return. Approve, receive and restock it on the Returns page; refund money separately if required.</p>
              </div>
            </Section>
          ) : null}

          {o.refunds.length ? (
            <Section title="Refunds">
              <ul className="divide-y divide-line">
                {o.refunds.map((r) => (
                  <li key={r.id} className="px-5 py-4 text-sm">
                    <div className="flex items-center justify-between gap-3">
                      <span>
                        <StatusBadge status={r.status} /> <span className="ml-2 tabular-nums">{money(r.amount)}</span>
                        {r.providerReference ? <span className="ml-2 font-mono text-xs text-faint">{r.providerReference}</span> : null}
                      </span>
                      <span className="text-xs text-faint">{formatDate(r.createdAt, true)}</span>
                    </div>
                    <p className="mt-2 text-muted">{r.reason}</p>
                    {r.adminNote ? <p className="mt-1 text-xs text-faint">Admin note: {r.adminNote}</p> : null}
                    {r.status === "REQUESTED" && canPay ? (
                      <ActionForm action={refundDecisionAction} className="mt-3 flex flex-wrap items-center gap-3">
                        <input type="hidden" name="refundId" value={r.id} />
                        <input name="note" aria-label="Note" placeholder="Note to the customer (optional)" className="input max-w-xs" />
                        <label className="flex items-center gap-2 text-xs text-muted">
                          <input type="checkbox" name="restock" className="check" /> Physical goods received and verified — restock (separate from refund)
                        </label>
                        <SubmitButton
                          name="decision"
                          value="approve"
                          className="btn-sm"
                          confirm={`Approve refund of ${money(r.amount)}?`}
                        >
                          Approve &amp; refund
                        </SubmitButton>
                        <SubmitButton name="decision" value="reject" className="btn-outline btn-sm">
                          Decline
                        </SubmitButton>
                      </ActionForm>
                    ) : null}
                  </li>
                ))}
              </ul>
            </Section>
          ) : null}

          <Section title="History">
            <ol className="space-y-3 p-5 text-sm">
              {o.history.map((h) => (
                <li key={h.id} className="flex gap-3">
                  <span className="mt-1.5 size-2 shrink-0 rounded-full bg-gold" aria-hidden />
                  <div>
                    <p>
                      {ORDER_STATUS_LABELS[h.toStatus] ?? h.toStatus}
                      {h.note ? <span className="text-muted"> — {h.note}</span> : null}
                    </p>
                    <p className="text-xs text-faint">
                      {formatDate(h.createdAt, true)} · {h.actor?.name ?? "System"}
                    </p>
                  </div>
                </li>
              ))}
            </ol>
          </Section>
        </div>

        <div className="space-y-6">
          {canManage && (next.length || canCancel) ? (
            <Section title="Update order">
              <div className="space-y-4 p-5">
                {next.map((to) => (
                  <ActionForm key={to} action={orderStatusAction} className="space-y-3">
                    <input type="hidden" name="orderId" value={o.id} />
                    <input type="hidden" name="to" value={to} />
                    {to === "SHIPPED" ? (
                      <div className="grid gap-2">
                        <input name="carrier" aria-label="Courier" placeholder="Courier (e.g. GIG Logistics)" className="input" />
                        <input name="trackingNumber" aria-label="Tracking number" placeholder="Tracking number" className="input" />
                        <input name="trackingUrl" aria-label="Tracking link" type="url" placeholder="Tracking link (optional)" className="input" />
                      </div>
                    ) : null}
                    <SubmitButton className="w-full" data-testid={`mark-${to}`}>
                      Mark as {ORDER_STATUS_LABELS[to].toLowerCase()}
                    </SubmitButton>
                  </ActionForm>
                ))}
                {canCancel ? (
                  <ActionForm action={orderStatusAction} className="space-y-2 border-t border-line pt-4">
                    <input type="hidden" name="orderId" value={o.id} />
                    <input type="hidden" name="to" value="CANCELLED" />
                    <input name="note" aria-label="Reason" placeholder="Reason for cancelling" className="input" />
                    <SubmitButton className="btn-danger w-full" confirm="Cancel this unpaid order and release its stock?">
                      Cancel order
                    </SubmitButton>
                  </ActionForm>
                ) : null}
                <p className="text-xs text-faint">The customer is emailed at each step. Paid orders are cancelled through a refund.</p>
              </div>
            </Section>
          ) : null}

          {canIssueStaffRefund ? (
            <Section title="Issue return / refund">
              <ActionForm action={staffRefundAction} resetOnSuccess className="space-y-3 p-5">
                <input type="hidden" name="orderId" value={o.id} />
                <div>
                  <label htmlFor="rf-amount" className="label">
                    Refund amount (₦, blank = full {formatMoney(refundableBalance)})
                  </label>
                  <input
                    id="rf-amount"
                    name="amount"
                    inputMode="decimal"
                    placeholder={(refundableBalance / 100).toFixed(2)}
                    className="input"
                  />
                </div>
                <div>
                  <label htmlFor="rf-reason" className="label">
                    Return / refund reason
                  </label>
                  <textarea
                    id="rf-reason"
                    name="reason"
                    required
                    minLength={5}
                    maxLength={1000}
                    rows={2}
                    placeholder="e.g. Defective display assembly returned at counter"
                    className="input"
                  />
                </div>
                <input name="note" aria-label="Customer note" placeholder="Note on receipt / email (optional)" className="input" />
                <label className="flex items-center gap-2 text-xs text-muted">
                  <input type="checkbox" name="restock" defaultChecked={o.source === "POS"} className="check" /> Return items to sellable inventory (full refund)
                </label>
                <SubmitButton
                  className="btn-outline w-full text-danger"
                  confirm="Process this refund and update the order & inventory ledger?"
                >
                  Process refund
                </SubmitButton>
              </ActionForm>
            </Section>
          ) : null}

          <Section title="Customer">
            <div className="space-y-1 p-5 text-sm">
              <p className="font-medium">{o.customerName}</p>
              <p>
                <a href={`mailto:${o.email}`} className="link">
                  {o.email}
                </a>
              </p>
              <p className="text-muted">{displayPhone(o.phone)}</p>
              {o.userId ? (
                <p>
                  <Link href={`/admin/customers/${o.userId}`} className="link">
                    View customer
                  </Link>
                </p>
              ) : (
                <p className="text-xs text-faint">Guest / walk-in</p>
              )}
            </div>
          </Section>
          <Section title="Delivery">
            <address className="p-5 text-sm leading-relaxed text-muted not-italic">
              {a.fullName}
              <br />
              {a.line1}
              {a.line2 ? `, ${a.line2}` : ""}
              <br />
              {a.city}, {a.state}
              <br />
              {displayPhone(a.phone)}
              {o.notes ? <p className="mt-3 rounded-lg bg-card p-3 text-ink">Note: {o.notes}</p> : null}
              {o.shipments.map((s) => (
                <p key={s.id} className="mt-3">
                  Shipped with {s.carrier ?? "courier"}
                  {s.trackingNumber ? ` · ${s.trackingNumber}` : ""}
                </p>
              ))}
            </address>
          </Section>
        </div>
      </div>
    </>
  );
}
