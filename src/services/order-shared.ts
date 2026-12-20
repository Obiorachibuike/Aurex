import { and, eq, sql } from "drizzle-orm";
import { db, type DbOrTx } from "@/db";
import { customerProfiles, orderItems, orderStatusHistory, orders, payments, receivablePayments, refunds } from "@/db/schema";
import { hmacHex, safeEqual, sha256 } from "@/lib/crypto";
import { env } from "@/lib/env";
import { queueNotification } from "./notifications";
import type { TemplateKey } from "./notifications/templates";
import { getSetting } from "./settings";

export type OrderStatus = (typeof orders.$inferSelect)["status"];
export type OrderRow = typeof orders.$inferSelect;
export type PaymentState = (typeof orders.$inferSelect)["paymentState"];

export const PAYMENT_STATE_LABELS: Record<PaymentState, string> = {
  UNPAID: "Unpaid",
  PARTIALLY_PAID: "Partially paid",
  PAID: "Paid",
  OVERPAID: "Overpaid",
  PARTIALLY_REFUNDED: "Partially refunded",
  REFUNDED: "Refunded",
};

/**
 * Financial standing of an order from integer minor units only — never floating point.
 * `paid` counts captured money (gateway successes + recorded receipts), `refunded` counts
 * refunds whose money has actually been returned.
 */
export function derivePaymentState(input: { paid: number; refunded: number; total: number }): PaymentState {
  const { paid, refunded, total } = input;
  if (!Number.isFinite(paid) || !Number.isFinite(refunded) || !Number.isFinite(total)) return "UNPAID";
  if (refunded > 0 && paid - refunded <= 0) return "REFUNDED";
  if (refunded > 0) return "PARTIALLY_REFUNDED";
  if (paid <= 0) return "UNPAID";
  if (paid < total) return "PARTIALLY_PAID";
  if (paid > total) return "OVERPAID";
  return "PAID";
}

/** True when captured funds exist (pending gateway attempts never count). */
export function orderHasFunds(order: Pick<OrderRow, "paidAt" | "paymentState">): boolean {
  return order.paymentState !== "UNPAID" || order.paidAt !== null;
}

/** An order can take another payment while money is still owed and it has not been cancelled. */
export function orderPayable(order: Pick<OrderRow, "status" | "paymentState">): boolean {
  if (order.status === "CANCELLED") return false;
  return order.paymentState === "UNPAID" || order.paymentState === "PARTIALLY_PAID";
}

/**
 * Captured money on an order in integer minor units: gateway/POS payment rows plus recorded
 * receipts that are not mirrors of those rows (the ledger copies gateway and POS money into
 * `receivable_payments` with the same reference — summing both sides would double count).
 */
export async function orderMoneyTx(
  tx: DbOrTx,
  orderId: string,
): Promise<{ paid: number; refunded: number; outstanding: number; total: number; currency: string }> {
  const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!order) throw new Error("order not found");
  const [gateway] = await tx
    .select({ v: sql<number>`coalesce(sum(${payments.amount}), 0)::bigint` })
    .from(payments)
    .where(and(eq(payments.orderId, orderId), eq(payments.status, "SUCCESS"), eq(payments.currency, order.currency)));
  const [receipts] = await tx
    .select({ v: sql<number>`coalesce(sum(${receivablePayments.amount}), 0)::bigint` })
    .from(receivablePayments)
    .where(
      and(
        eq(receivablePayments.orderId, orderId),
        eq(receivablePayments.currency, order.currency),
        sql`not exists (select 1 from payments p where p.order_id = ${receivablePayments.orderId} and p.reference = ${receivablePayments.reference} and p.status = 'SUCCESS')`,
      ),
    );
  const [refunded] = await tx
    .select({ v: sql<number>`coalesce(sum(${refunds.amount}), 0)::bigint` })
    .from(refunds)
    .where(and(eq(refunds.orderId, orderId), eq(refunds.financialStatus, "PROCESSED")));
  const paid = Number(gateway?.v ?? 0) + Number(receipts?.v ?? 0);
  const refundTotal = Number(refunded?.v ?? 0);
  const net = paid - refundTotal;
  return { paid, refunded: refundTotal, outstanding: Math.max(0, order.total - net), total: order.total, currency: order.currency };
}

/**
 * Recomputes `orders.payment_state` from captured payments minus processed refunds and keeps
 * `paidAt` in step. Call inside the same transaction that changed a payment, refund or order
 * total so the stored state can never drift from the money records.
 */
export async function recalculateOrderPaymentStateTx(
  tx: DbOrTx,
  orderId: string,
  opts: { legacyPaidFallback?: number } = {},
): Promise<PaymentState | null> {
  const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!order) return null;
  const money = await orderMoneyTx(tx, orderId);
  let paid = money.paid;
  if (paid === 0) {
    // Legacy orders were marked paid without payment rows; fall back to the caller's snapshot
    // (or the current total) so they never read as unpaid after this upgrade.
    const fallback = opts.legacyPaidFallback ?? (order.paidAt ? order.total : 0);
    if (fallback > 0) paid = fallback;
  }
  const state = derivePaymentState({ paid, refunded: money.refunded, total: order.total });
  const patch: Partial<typeof orders.$inferInsert> = {};
  if (state !== order.paymentState) patch.paymentState = state;
  const fundsSettled = state === "PAID" || state === "OVERPAID" || state === "PARTIALLY_REFUNDED" || state === "REFUNDED";
  if (fundsSettled && !order.paidAt) patch.paidAt = new Date();
  if (Object.keys(patch).length) await tx.update(orders).set(patch).where(eq(orders.id, orderId));
  return state;
}

export type OrderSnapshotLine = {
  variantId: string | null;
  productId: string | null;
  productName: string;
  productSlug: string | null;
  variantName: string;
  sku: string;
  imageUrl: string | null;
  qualityGrade: string | null;
  warrantyMonths: number;
  unitPrice: number;
  listPrice: number;
  /** Base-currency cost at sale; null when the variant has no cost or for legacy rows. */
  baseUnitCost?: number | null;
  quantity: number;
  lineTotal: number;
};

/** Persists the immutable item snapshots and initial timeline event shared by every sales channel. */
export async function recordOrderCreation(tx: DbOrTx, input: { orderId: string; status: OrderStatus; note: string; actorId: string | null; items: OrderSnapshotLine[] }): Promise<void> {
  await tx.insert(orderItems).values(input.items.map((item) => ({ ...item, orderId: input.orderId })));
  await tx.insert(orderStatusHistory).values({ orderId: input.orderId, fromStatus: null, toStatus: input.status, note: input.note, actorId: input.actorId });
}

/** Secret link token for guests. Derived from the server secret so emails can always rebuild the link. */
export function orderAccessToken(orderId: string): string {
  return hmacHex("sha256", env.authSecret, `order-access:${orderId}`).slice(0, 40);
}
export const orderAccessTokenHash = (orderId: string) => sha256(orderAccessToken(orderId));
export function verifyOrderAccessToken(order: Pick<OrderRow, "accessTokenHash">, token: string | null | undefined): boolean {
  return !!token && safeEqual(sha256(token), order.accessTokenHash);
}
export function orderUrl(order: Pick<OrderRow, "id" | "number">): string {
  return `${env.appUrl}/orders/${order.number}?t=${orderAccessToken(order.id)}`;
}

export async function recordStatus(tx: DbOrTx, order: Pick<OrderRow, "id" | "status">, to: OrderStatus, note: string | null, actorId: string | null = null, extra: Partial<typeof orders.$inferInsert> = {}): Promise<void> {
  await tx.update(orders).set({ status: to, ...extra }).where(eq(orders.id, order.id));
  await tx.insert(orderStatusHistory).values({ orderId: order.id, fromStatus: order.status, toStatus: to, note, actorId });
}

export async function notifyOrder(tx: DbOrTx, order: OrderRow, template: TemplateKey, extra: Record<string, unknown> = {}, opts: { recipient?: string; dedupeKey?: string; adminUrl?: boolean } = {}): Promise<void> {
  const items = await tx.select({ name: orderItems.productName, quantity: orderItems.quantity, lineTotal: orderItems.lineTotal }).from(orderItems).where(eq(orderItems.orderId, order.id));
  const payload = { name: order.customerName, orderNumber: order.number, total: order.total, currency: order.currency, items, url: opts.adminUrl ? `${env.appUrl}/admin/orders/${order.id}` : orderUrl(order), ...extra };
  await queueNotification(
    {
      template,
      recipient: opts.recipient ?? order.email,
      userId: opts.recipient ? null : order.userId,
      dedupeKey: opts.dedupeKey,
      payload,
    },
    tx,
  );

  // Transactional WhatsApp updates for customers (not admin alerts). Requires whatsapp enabled and a phone number.
  const isAdminAlert = !!opts.recipient || !!opts.adminUrl;
  if (!isAdminAlert && order.phone) {
    try {
      const nSettings = await getSetting("notifications", tx);
      if (nSettings.whatsappEnabled) {
        let allowed = true;
        if (order.userId) {
          const [profile] = await tx.select({ whatsappOptIn: customerProfiles.whatsappOptIn, marketingOptIn: customerProfiles.marketingOptIn }).from(customerProfiles).where(eq(customerProfiles.userId, order.userId));
          // Transactional order updates are allowed unless explicitly opted out in future; respect whatsappOptIn when set.
          if (profile && profile.whatsappOptIn === false) allowed = false;
        }
        if (allowed) {
          await queueNotification({ template, recipient: order.phone, userId: order.userId, dedupeKey: opts.dedupeKey ? `${opts.dedupeKey}:wa` : undefined, payload, channel: "WHATSAPP" }, tx);
        }
      }
    } catch {
      // WhatsApp is best-effort; never block order flow.
    }
  }
}

export { db };
