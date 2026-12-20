import { AlertTriangle, CheckCircle2, Clock, Lock, MapPin, PackageCheck, Truck, XCircle } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cancelOrderAction, checkPaymentAction, requestRefundAction, retryPaymentAction } from "@/actions/checkout";
import { AutoRefresh } from "@/components/store/order-bits";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { ProductImage, StatusBadge } from "@/components/ui/bits";
import { cn, formatDate, formatMoney } from "@/lib/utils";
import { getViewer } from "@/lib/viewer";
import { ORDER_STATUS_LABELS, getOrderForViewer } from "@/services/orders";
import { orderMoneyTx, orderPayable, PAYMENT_STATE_LABELS } from "@/services/order-shared";
import { listCustomerQuotations, listRequestsForOrder } from "@/services/quotations";
import { decideQuotationAction } from "@/actions/quotations";
import { db } from "@/db";
import { orderAdjustments } from "@/db/schema";
import { desc, eq } from "drizzle-orm";
import { etaText } from "@/services/shipping";

export const metadata: Metadata = { title: "Order details", robots: { index: false, follow: false }, referrer: "no-referrer" };

const STEPS = [["PENDING", "Order placed"], ["PROCESSING", "Processing"], ["READY_FOR_DISPATCH", "Ready for dispatch"], ["SHIPPED", "Shipped"], ["DELIVERED", "Delivered"]] as const;

export default async function OrderPage({ params, searchParams }: { params: Promise<{ number: string }>; searchParams: Promise<{ t?: string; payment?: string }> }) {
  const [{ number }, sp, { user }] = await Promise.all([params, searchParams, getViewer()]);
  const token = typeof sp.t === "string" ? sp.t : null;
  // Same 404 whether the order does not exist or simply is not yours.
  const order = await getOrderForViewer(decodeURIComponent(number), { user, accessToken: token });
  if (!order) notFound();

  const unpaid = orderPayable(order);
  const ledger = await orderMoneyTx(db, order.id);
  const outstanding = unpaid ? ledger.outstanding : ledger.outstanding;
  const adjustments = await db.select().from(orderAdjustments).where(eq(orderAdjustments.orderId, order.id)).orderBy(desc(orderAdjustments.createdAt));
  const additionalMinor = adjustments.reduce((sum, a) => sum + a.amountMinor, 0);
  const originalTotal = order.total - additionalMinor;
  const [requests, quotations] = await Promise.all([
    listRequestsForOrder(order.id, { user, accessToken: token }),
    listCustomerQuotations(order.id, { user, accessToken: token }),
  ]);
  const money = (minor: number) => formatMoney(minor, order.currency);
  const paid = !!order.paidAt;
  const pendingPayment = order.payments.find((p) => p.status === "PENDING");
  const lastFailed = order.payments[0]?.status === "FAILED" || order.payments[0]?.status === "ABANDONED" ? order.payments[0] : null;
  const expired = unpaid && order.reservationExpiresAt && order.reservationExpiresAt < new Date();
  const stepIndex = STEPS.findIndex(([s]) => s === order.status);
  const shipment = order.shipments[0];
  const refund = order.refunds[0];
  const canRefund = ["PAID", "PARTIALLY_PAID", "OVERPAID", "PARTIALLY_REFUNDED"].includes(order.paymentState);
  const hidden = (
    <>
      <input type="hidden" name="number" value={order.number} />
      <input type="hidden" name="t" value={token ?? ""} />
    </>
  );

  return (
    <div className="container-x max-w-5xl py-8 sm:py-12">
      {unpaid && sp.payment === "pending" ? <AutoRefresh /> : null}

      {/* The banner reflects the stored, gateway-verified state — never the query string alone. */}
      {paid && order.paymentState !== "REFUNDED" && order.status !== "CANCELLED" && sp.payment ? (
        <div className="mb-6 flex items-start gap-3 rounded-xl border border-success/40 bg-success/10 p-4" role="status" data-testid="payment-success">
          <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-success" aria-hidden />
          <div>
            <p className="font-semibold text-success-ink">Payment confirmed — thank you!</p>
            <p className="mt-0.5 text-sm text-muted">We&apos;ve verified your payment and emailed a confirmation to {order.email}. We&apos;ll update you as your order moves.</p>
          </div>
        </div>
      ) : null}
      {unpaid && sp.payment === "pending" ? (
        <div className="mb-6 flex items-start gap-3 rounded-xl border border-warning/40 bg-warning/10 p-4" role="status" data-testid="payment-pending">
          <Clock className="mt-0.5 size-5 shrink-0 text-warning" aria-hidden />
          <div>
            <p className="font-semibold text-warning-ink">We&apos;re confirming your payment</p>
            <p className="mt-0.5 text-sm text-muted">Your bank has not confirmed the payment yet. This page updates automatically — you don&apos;t need to pay again.</p>
          </div>
        </div>
      ) : null}
      {unpaid && (sp.payment === "failed" || (lastFailed && !pendingPayment)) ? (
        <div className="mb-6 flex items-start gap-3 rounded-xl border border-danger/40 bg-danger/10 p-4" role="alert" data-testid="payment-failed">
          <XCircle className="mt-0.5 size-5 shrink-0 text-danger" aria-hidden />
          <div>
            <p className="font-semibold text-danger-ink">Payment was not completed</p>
            <p className="mt-0.5 text-sm text-muted">You have not been charged for this order. Your items are still reserved — you can try again below.</p>
          </div>
        </div>
      ) : null}
      {unpaid && sp.payment === "unavailable" ? (
        <div className="mb-6 flex items-start gap-3 rounded-xl border border-warning/40 bg-warning/10 p-4" role="alert">
          <AlertTriangle className="mt-0.5 size-5 shrink-0 text-warning" aria-hidden />
          <p className="text-sm text-muted"><strong className="text-warning-ink">We couldn&apos;t reach the payment provider.</strong> Your order is saved and your items are reserved. Use “Pay now” to try again.</p>
        </div>
      ) : null}
      {sp.payment === "review" ? (
        <div className="mb-6 flex items-start gap-3 rounded-xl border border-warning/40 bg-warning/10 p-4" role="alert">
          <AlertTriangle className="mt-0.5 size-5 shrink-0 text-warning" aria-hidden />
          <p className="text-sm text-muted"><strong className="text-warning-ink">Your payment needs a quick review by our team.</strong> We&apos;ve been notified and will contact you shortly. You will not lose any money.</p>
        </div>
      ) : null}

      {!user && !order.userId ? (
        <section className="mb-6 rounded-xl border border-gold/40 bg-card p-5" aria-labelledby="convert-h">
          <h2 id="convert-h" className="font-semibold">Keep this order in an account</h2>
          <p className="mt-1 text-sm text-muted">Create an account with <strong>{order.email}</strong> and verify the email. Your guest order history will be linked automatically without changing any payment or order amounts.</p>
          <Link href={`/register?email=${encodeURIComponent(order.email)}&next=${encodeURIComponent("/account/orders")}`} className="btn btn-gold btn-sm mt-4">Create account</Link>
        </section>
      ) : null}

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="eyebrow mb-1.5">Order</p>
          <h1 className="font-mono text-2xl font-semibold sm:text-3xl" data-testid="order-number">{order.number}</h1>
          <p className="mt-1.5 text-sm text-muted">Placed {formatDate(order.createdAt, true)}{order.source === "AI" ? " · via AVALON Assistant" : order.source === "WHATSAPP" ? " · via WhatsApp" : ""}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-sm"><span className="text-xs text-faint">Fulfilment</span><StatusBadge status={order.status} /></span>
          <span className="flex items-center gap-1.5 rounded-full border border-line px-3 py-1.5 text-sm" data-testid="payment-state-badge"><span className="text-xs text-faint">Payment</span><StatusBadge status={order.paymentState} labels={PAYMENT_STATE_LABELS} /></span>
        </div>
      </div>
      <p className="sr-only" data-testid="order-status">{order.status}</p>

      {unpaid ? (
        <section className="mt-6 rounded-xl border border-gold/40 bg-card p-5" aria-labelledby="pay-h">
          <h2 id="pay-h" className="flex items-center gap-2 text-lg font-semibold"><Lock className="size-4 text-gold-bright" aria-hidden /> Complete your payment</h2>
          <p className="mt-1.5 text-sm text-muted">
            Amount due: <strong className="text-gold-bright tabular-nums" data-testid="amount-due">{money(outstanding || order.total)}</strong>.{" "}
            {expired ? "The reservation window has passed — pay now if stock is still available." : order.reservationExpiresAt ? `Your items are reserved until ${formatDate(order.reservationExpiresAt, true)}.` : ""}
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            <ActionForm action={retryPaymentAction}>{hidden}<SubmitButton data-testid="pay-now" pendingLabel="Opening secure payment…">Pay now</SubmitButton></ActionForm>
            {pendingPayment ? <ActionForm action={checkPaymentAction}>{hidden}<SubmitButton className="btn-outline" pendingLabel="Checking…">I&apos;ve already paid</SubmitButton></ActionForm> : null}
            <ActionForm action={cancelOrderAction}>{hidden}<SubmitButton className="btn-ghost" confirm="Cancel this order? Your reserved items will be released.">Cancel order</SubmitButton></ActionForm>
          </div>
        </section>
      ) : null}

      {stepIndex >= 0 ? (
        <section className="panel mt-6 p-5" aria-label="Order progress">
          <ol className="grid gap-4 sm:grid-cols-5">
            {STEPS.map(([key, label], i) => {
              const done = i <= stepIndex;
              return (
                <li key={key} className="flex items-center gap-3 sm:flex-col sm:items-start sm:gap-2" aria-current={i === stepIndex ? "step" : undefined}>
                  <span className={cn("flex size-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold", done ? "border-gold bg-gold text-on-gold" : "border-line text-faint")}>{done ? "✓" : i + 1}</span>
                  <span className={cn("text-sm", done ? "font-medium" : "text-faint")}>{label}</span>
                </li>
              );
            })}
          </ol>
          {shipment?.trackingNumber || shipment?.carrier ? (
            <p className="mt-4 flex flex-wrap items-center gap-2 border-t border-line pt-4 text-sm text-muted">
              <Truck className="size-4 text-gold-bright" aria-hidden /> {shipment.carrier ?? "Courier"}{shipment.trackingNumber ? <> · Tracking <span className="font-mono text-ink">{shipment.trackingNumber}</span></> : null}
              {shipment.trackingUrl && /^https:\/\//.test(shipment.trackingUrl) ? <a href={shipment.trackingUrl} target="_blank" rel="noopener noreferrer" className="link">Track shipment</a> : null}
            </p>
          ) : null}
        </section>
      ) : null}

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_20rem]">
        <section className="panel" aria-labelledby="items-h">
          <h2 id="items-h" className="border-b border-line px-5 py-3.5 font-semibold">Items</h2>
          <ul className="divide-y divide-line px-5">
            {order.items.map((it) => (
              <li key={it.id} className="flex items-center gap-4 py-4 text-sm">
                <span className="relative size-14 shrink-0 overflow-hidden rounded-md bg-card"><ProductImage src={it.imageUrl} alt="" sizes="56px" /></span>
                <span className="min-w-0 flex-1">
                  {it.productSlug ? <Link href={`/products/${it.productSlug}`} className="line-clamp-2 font-medium hover:text-gold-bright">{it.productName}</Link> : <span className="font-medium">{it.productName}</span>}
                  <span className="block text-xs text-faint">SKU {it.sku}{it.qualityGrade ? ` · ${it.qualityGrade}` : ""}{it.warrantyMonths ? ` · ${it.warrantyMonths}-mo warranty` : ""}</span>
                  <span className="block text-xs text-muted">{it.quantity} × {money(it.unitPrice)}</span>
                </span>
                <span className="font-medium tabular-nums">{money(it.lineTotal)}</span>
              </li>
            ))}
          </ul>
          <dl className="space-y-2 border-t border-line px-5 py-4 text-sm">
            <div className="flex justify-between"><dt className="text-muted">Subtotal</dt><dd className="tabular-nums">{money(order.subtotal)}</dd></div>
            {order.discountTotal > 0 ? <div className="flex justify-between text-success"><dt>Discount{order.couponCode ? ` (${order.couponCode})` : ""}</dt><dd className="tabular-nums">− {money(order.discountTotal)}</dd></div> : null}
            <div className="flex justify-between"><dt className="text-muted">Delivery · {order.shippingMethod.name}</dt><dd className="tabular-nums">{order.shippingTotal === 0 ? "Free" : money(order.shippingTotal)}</dd></div>
            {order.taxTotal > 0 ? <div className="flex justify-between"><dt className="text-muted">Tax</dt><dd className="tabular-nums">{money(order.taxTotal)}</dd></div> : null}
            <div className="flex justify-between border-t border-line pt-3 text-base font-semibold"><dt>Total</dt><dd className="text-gold-bright tabular-nums" data-testid="order-total">{money(order.total)}</dd></div>
          </dl>
        </section>

        <div className="space-y-6">
          <section className="panel p-5" aria-labelledby="del-h">
            <h2 id="del-h" className="flex items-center gap-2 font-semibold"><MapPin className="size-4 text-gold-bright" aria-hidden /> Delivery</h2>
            <address className="mt-3 text-sm leading-relaxed text-muted not-italic">
              <span className="text-ink">{order.shippingAddress.fullName}</span><br />
              {order.shippingAddress.line1}{order.shippingAddress.line2 ? `, ${order.shippingAddress.line2}` : ""}<br />
              {order.shippingAddress.city}, {order.shippingAddress.state}<br />
              {order.shippingAddress.phone}
            </address>
            <p className="mt-3 flex items-center gap-2 text-sm text-muted"><PackageCheck className="size-4 text-gold-bright" aria-hidden /> {order.shippingMethod.name} · {etaText(order.shippingMethod.etaMinDays, order.shippingMethod.etaMaxDays)}</p>
          </section>

          <section className="panel p-5" aria-labelledby="payh">
            <h2 id="payh" className="font-semibold">Payment</h2>
            <p className="mt-2 text-sm text-muted" data-testid="payment-state">
              {PAYMENT_STATE_LABELS[order.paymentState]}{paid && order.paymentState !== "UNPAID" ? ` · verified ${formatDate(order.paidAt, true)}` : order.status === "CANCELLED" ? " · order cancelled" : ""}
            </p>
            {order.payments.length ? (
              <ul className="mt-3 space-y-2 text-xs" data-testid="payment-history">
                {order.payments.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-1">
                    <span className="truncate font-mono text-faint">{p.reference}</span>
                    <span className="tabular-nums">{money(p.amount)} · {formatDate(p.createdAt)}</span>
                    <StatusBadge status={p.status} />
                  </li>
                ))}
              </ul>
            ) : <p className="mt-3 text-xs text-faint">No payment transactions yet.</p>}
          </section>

          {refund ? (
            <section className="panel p-5">
              <h2 className="font-semibold">Refund</h2>
              <p className="mt-2 flex items-center gap-2 text-sm text-muted"><StatusBadge status={refund.status} /> {money(refund.amount)}</p>
              {refund.adminNote ? <p className="mt-2 text-sm text-muted">{refund.adminNote}</p> : null}
            </section>
          ) : canRefund ? (
            <details className="panel p-5">
              <summary className="cursor-pointer text-sm font-medium">Request a refund</summary>
              <ActionForm action={requestRefundAction} className="mt-4 space-y-3">
                {hidden}
                <label htmlFor="reason" className="label">Reason</label>
                <textarea id="reason" name="reason" required minLength={10} maxLength={1000} className="input" placeholder="Tell us what went wrong" />
                <SubmitButton className="btn-outline w-full">Submit request</SubmitButton>
                <p className="hint">See our <Link href="/policies/returns" className="link">returns & refund policy</Link>.</p>
              </ActionForm>
            </details>
          ) : null}
        </div>
      </div>

      <section className="panel mt-6 p-5" aria-labelledby="fin-h" data-testid="financial-summary">
        <h2 id="fin-h" className="font-semibold">Financial summary</h2>
        <dl className="mt-4 space-y-2 text-sm">
          <div className="flex justify-between"><dt className="text-muted">Original order total</dt><dd className="tabular-nums" data-testid="original-total">{money(originalTotal)}</dd></div>
          {adjustments.map((a) => (
            <div key={a.id} className="flex justify-between text-info">
              <dt>{a.description ?? "Additional items"}</dt>
              <dd className="tabular-nums">+ {money(a.amountMinor)}</dd>
            </div>
          ))}
          <div className="flex justify-between border-t border-line pt-3 text-base font-semibold"><dt>Revised order total</dt><dd className="tabular-nums" data-testid="revised-total">{money(order.total)}</dd></div>
          <div className="flex justify-between"><dt className="text-muted">Total paid</dt><dd className="tabular-nums" data-testid="total-paid">{money(ledger.paid)}</dd></div>
          <div className={`flex justify-between rounded-lg px-3 py-2.5 text-base font-bold ${ledger.outstanding > 0 ? "bg-warning/15 text-warning-ink" : "bg-success/10 text-success-ink"}`}>
            <dt>{ledger.outstanding > 0 ? "Outstanding balance" : "Balance"}</dt>
            <dd className="tabular-nums" data-testid="outstanding-balance">{money(ledger.outstanding)}</dd>
          </div>
        </dl>
        {ledger.outstanding > 0 && unpaid ? (
          <ActionForm action={retryPaymentAction} className="mt-4">{hidden}<SubmitButton className="w-full" data-testid="pay-balance" pendingLabel="Opening secure payment…">Pay {money(ledger.outstanding)} balance</SubmitButton></ActionForm>
        ) : null}
        <p className="mt-3 text-xs text-faint">Payments are verified by our payment provider before they count. Requested products are only charged after you approve their quotation.</p>
      </section>

      {requests.length ? (
        <section className="panel mt-6 p-5" aria-labelledby="req-h" data-testid="order-requests">
          <h2 id="req-h" className="font-semibold">Product requests on this order ({requests.length})</h2>
          <p className="mt-1 text-sm text-muted">Requested products stay separate from your payment and fulfilment statuses until their quotation is approved and added.</p>
          <ul className="mt-4 space-y-4">
            {requests.map((r) => {
              const rq = quotations.filter((q) => q.requestId === r.id);
              const latest = rq.reduce<typeof rq[number] | undefined>((acc, q) => (!acc || q.version > acc.version ? q : acc), undefined);
              return (
                <li key={r.id} className="rounded-xl border border-line p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-medium">{r.productName} <span className="text-faint">× {r.quantity}</span></p>
                      <p className="mt-0.5 text-xs text-faint">
                        {r.requestNumber}
                        {r.modelNumber ? ` · ${r.modelNumber}` : ""}
                        {r.compatibility ? ` · Fits ${r.compatibility}` : ""}
                      </p>
                    </div>
                    <StatusBadge status={r.status} labels={{ REQUESTED: "Pending Review" }} />
                  </div>
                  {rq.length ? (
                    <ul className="mt-3 space-y-2 border-t border-line pt-3">
                      {rq.map((q) => (
                        <li key={q.id} className="flex flex-wrap items-center justify-between gap-2 text-sm" data-testid="order-quotation">
                          <span className="text-muted">Quotation v{q.version} · {q.items.length} item{q.items.length === 1 ? "" : "s"} · <span className="font-medium tabular-nums text-ink">{money(q.totalMinor)}</span></span>
                          <span className="flex items-center gap-2">
                            <StatusBadge status={q.status} />
                            {q.status === "SUBMITTED" && latest?.id === q.id ? (
                              <>
                                <ActionForm action={decideQuotationAction}>
                                  {hidden}
                                  <input type="hidden" name="quotationId" value={q.id} />
                                  <input type="hidden" name="decision" value="APPROVED" />
                                  <SubmitButton className="btn-gold btn-sm" data-testid="approve-quotation" pendingLabel="Saving…">Approve</SubmitButton>
                                </ActionForm>
                                <ActionForm action={decideQuotationAction}>
                                  {hidden}
                                  <input type="hidden" name="quotationId" value={q.id} />
                                  <input type="hidden" name="decision" value="REJECTED" />
                                  <SubmitButton className="btn-ghost btn-sm" confirm="Reject this quotation? We'll review sourcing and may send a revised quote.">Reject</SubmitButton>
                                </ActionForm>
                              </>
                            ) : null}
                          </span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="mt-3 border-t border-line pt-3 text-xs text-faint">No quotation yet — our team is sourcing this request.</p>
                  )}
                  {latest && latest.status === "SUBMITTED" ? (
                    <details className="mt-3">
                      <summary className="link cursor-pointer text-sm">View quotation details</summary>
                      <ul className="mt-2 space-y-1.5 text-sm">
                        {latest.items.map((li) => (
                          <li key={li.id} className="flex justify-between gap-3">
                            <span className="min-w-0 text-muted">{li.productName} {li.modelNumber ? `(${li.modelNumber})` : ""} × {li.quotedQty}</span>
                            <span className="tabular-nums">{money(li.lineTotalMinor)}</span>
                          </li>
                        ))}
                        {latest.chargesMinor > 0 ? <li className="flex justify-between gap-3 text-muted"><span>Additional charges</span><span className="tabular-nums">{money(latest.chargesMinor)}</span></li> : null}
                        <li className="flex justify-between gap-3 border-t border-line pt-1.5 font-semibold"><span>Quotation total</span><span className="tabular-nums">{money(latest.totalMinor)}</span></li>
                        {latest.customerNote ? <li className="text-muted">{latest.customerNote}</li> : null}
                      </ul>
                    </details>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      <section className="panel mt-6 p-5" aria-labelledby="hist-h">
        <h2 id="hist-h" className="font-semibold">Order history</h2>
        <ol className="mt-4 space-y-3 text-sm">
          {order.history.map((h) => (
            <li key={h.id} className="flex gap-3">
              <span className="mt-1.5 size-2 shrink-0 rounded-full bg-gold" aria-hidden />
              <span>
                <span className="font-medium">{ORDER_STATUS_LABELS[h.toStatus]}</span>
                <span className="text-faint"> · {formatDate(h.createdAt, true)}</span>
                {h.note ? <span className="block text-muted">{h.note}</span> : null}
              </span>
            </li>
          ))}
        </ol>
      </section>

      <p className="mt-8 text-center text-sm text-muted">Need help with this order? <Link href="/contact" className="link">Contact support</Link></p>
    </div>
  );
}
