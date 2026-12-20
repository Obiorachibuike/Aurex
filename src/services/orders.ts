import { and, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { productRequests, addresses, cartItems, carts, couponRedemptions, coupons, customerReturnItems, customerReturns, orderItems, orders, payments, refunds, shipments, type AddressSnapshot } from "@/db/schema";
import { randomToken } from "@/lib/crypto";
import { reportError } from "@/lib/monitoring";
import { AppError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { normalizeNigerianPhone } from "@/lib/nigeria";
import { escapeLike } from "@/lib/utils";
import { audit } from "./audit";
import { hasPermission, type SessionUser } from "./auth";
import { convertMinor, convertMoney, ensureCurrencySelectable } from "./currency";
import { evaluateCartCoupon, loadCartLines } from "./cart";
import { listPriceRules } from "./catalog";
import { postRefundJournal } from "./accounting";
import { reserveStock, restockOrder } from "./inventory";
import { notifyOrder, orderAccessToken, orderAccessTokenHash, orderHasFunds, recordOrderCreation, recordStatus, recalculateOrderPaymentStateTx, verifyOrderAccessToken, type OrderRow, type OrderStatus, type PaymentState } from "./order-shared";
import { cancelUnpaidOrderTx, createPaymentAttempt, gateways, initializePayment, resolveProvider, verifyPayment } from "./payments";
import type { ProviderKey } from "./payments/types";
import { pricingContextFor } from "./pricing";
import { getSetting } from "./settings";
import { quoteShipping } from "./shipping";
import { computeTotals, MAX_ORDER_TOTAL } from "./totals";
import { markCartRecovered } from "./crm";
import { getCountry, normalizeInternationalPhone } from "./regional";
import { gatewaySupportsCurrency } from "./currency";
import { ensureOrderChargeTx, postRefundFinancialsTx } from "./customer-finance";
import { awardOrderPointsTx, processReferralForCompletedOrderTx, reverseOrderPointsForRefundTx } from "./loyalty";
import { recordCustomerActivityForIdentity } from "./crm-directory";

export const ORDER_STATUS_LABELS: Record<OrderStatus, string> = {
  PENDING: "Pending",
  AWAITING_PAYMENT: "Awaiting payment",
  PAID: "Paid",
  PROCESSING: "Processing",
  SOURCING: "Sourcing",
  READY_FOR_DISPATCH: "Ready for dispatch",
  SHIPPED: "Shipped",
  DELIVERED: "Delivered",
  COMPLETED: "Completed",
  CANCELLED: "Cancelled",
  ON_HOLD: "On hold",
  REFUND_REQUESTED: "Refund requested",
  REFUNDED: "Refunded",
};

/**
 * Fulfilment steps staff may move an order through. Financial standing lives separately on
 * `payment_state`; legacy values remain listed so pre-upgrade rows can still be moved.
 */
export const FULFILMENT_TRANSITIONS: Partial<Record<OrderStatus, OrderStatus[]>> = {
  PENDING: ["PROCESSING", "SOURCING", "ON_HOLD", "CANCELLED"],
  PROCESSING: ["SOURCING", "READY_FOR_DISPATCH", "ON_HOLD", "CANCELLED"],
  SOURCING: ["PROCESSING", "READY_FOR_DISPATCH", "ON_HOLD", "CANCELLED"],
  READY_FOR_DISPATCH: ["PROCESSING", "SHIPPED", "ON_HOLD"],
  SHIPPED: ["DELIVERED", "ON_HOLD"],
  DELIVERED: ["COMPLETED"],
  COMPLETED: [],
  ON_HOLD: ["PROCESSING", "SOURCING", "CANCELLED"],
  CANCELLED: [],
  // Legacy states (pre-upgrade rows).
  AWAITING_PAYMENT: ["PENDING", "PROCESSING", "CANCELLED"],
  PAID: ["PROCESSING", "READY_FOR_DISPATCH", "CANCELLED"],
  REFUND_REQUESTED: ["PROCESSING", "DELIVERED", "COMPLETED", "CANCELLED"],
  REFUNDED: ["COMPLETED", "CANCELLED"],
};

/** Refunds only exist when money was actually captured — fulfilment state is irrelevant. */
const REFUNDABLE_PAYMENT_STATES: PaymentState[] = ["PAID", "PARTIALLY_PAID", "OVERPAID", "PARTIALLY_REFUNDED"];
function refundEligible(order: Pick<OrderRow, "paymentState" | "paidAt">): boolean {
  return REFUNDABLE_PAYMENT_STATES.includes(order.paymentState) || (!!order.paidAt && order.paymentState !== "REFUNDED");
}

function generateOrderNumber(): string {
  const d = new Date();
  const ymd = `${String(d.getUTCFullYear()).slice(2)}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const rand = Array.from(randomToken(8), (c) => alphabet[c.charCodeAt(0) % alphabet.length]).join("").slice(0, 6);
  return `AUR-${ymd}-${rand}`;
}

export type CreateOrderInput = {
  cartId: string;
  user: SessionUser | null;
  contact: { name: string; email: string; phone: string };
  address: Omit<AddressSnapshot, "country"> & { country?: string };
  shippingMethodId: string;
  notes?: string | null;
  provider?: ProviderKey | null;
  source?: "WEB" | "AI" | "WHATSAPP";
  conversationId?: string | null;
  saveAddress?: boolean;
  /** Shopper's independent currency/locale/country selections; defaults preserve legacy NGN checkout. */
  currency?: string;
  locale?: string;
  country?: string;
};

export type CreatedOrder = { order: OrderRow; paymentId: string; accessToken: string };

/**
 * Creates an order from a cart in ONE transaction:
 * prices are recomputed on the server, stock is reserved atomically, the coupon is locked and
 * counted, product data is snapshotted into order_items and a PENDING payment row is created.
 * Any failure rolls everything back.
 */
export async function createOrder(input: CreateOrderInput): Promise<CreatedOrder> {
  const countryCode = (input.country ?? input.address.country ?? "NG").toUpperCase();
  const country = await getCountry(countryCode);
  if (!country || !country.isActive) throw new AppError("That delivery country is not supported.", "COUNTRY_UNSUPPORTED", 400);
  const normalizePhone = (value: string) => countryCode === "NG" ? normalizeNigerianPhone(value) : normalizeInternationalPhone(value, countryCode);
  const phone = normalizePhone(input.contact.phone);
  const addressPhone = normalizePhone(input.address.phone);
  if (!phone || !addressPhone) throw new AppError(countryCode === "NG" ? "Enter a valid Nigerian mobile number." : "Enter a valid international phone number for the selected country.", "INVALID_PHONE");
  if (country.postalCodeRequired) {
    // Validated in checkoutSchema using the same country table; kept here as a server-side guard.
    const postal = (input.address as { postalCode?: string | null }).postalCode?.trim() ?? "";
    if (!postal) throw new AppError(`Enter the ${country.postalCodeLabel.toLowerCase()}.`, "POSTAL_CODE_REQUIRED", 400);
  }
  const email = input.contact.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AppError("Enter a valid email address.", "INVALID_EMAIL");
  const currency = (input.currency ?? "NGN").toUpperCase();
  const international = await getSetting("international");
  await ensureCurrencySelectable(currency);
  if (currency !== "NGN" && !international.internationalCheckoutEnabled) {
    throw new AppError("International checkout is not enabled for this store yet.", "INTERNATIONAL_CHECKOUT_DISABLED", 409);
  }
  // The catalogue price book remains in NGN for backwards compatibility. Every order captures
  // both the charged-currency rate and the reporting/base-currency equivalent at that same instant.
  const fxQuote = await convertMoney(100, "NGN", currency);
  const baseCurrency = international.baseCurrency || "NGN";
  const baseFxQuote = await convertMoney(100, "NGN", baseCurrency);
  const toCharged = (amount: number) => (currency === "NGN" ? amount : convertMinor(amount, fxQuote.ratePpm));
  const toBase = (amount: number) => (baseCurrency === "NGN" ? amount : convertMinor(amount, baseFxQuote.ratePpm));
  const provider = await resolveProvider(input.provider);
  if (!(await gatewaySupportsCurrency(provider, currency))) {
    throw new AppError(`${provider} cannot charge ${currency} on this merchant account. Select another currency or payment provider.`, "GATEWAY_CURRENCY_UNSUPPORTED", 409);
  }
  const ctx = pricingContextFor(input.user);
  const [tax, paymentSettings, rules] = await Promise.all([getSetting("tax"), getSetting("payments"), listPriceRules()]);
  const effectiveTax = countryCode === "NG" ? tax : { ratePercent: country.taxBps / 100, pricesIncludeTax: false, label: country.taxLabel };
  await getSetting("notifications"); // warm the cache so the transaction below needs no extra connection

  for (let attempt = 0; ; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        // Locking the cart row serialises double-submits of the same cart.
        const [cart] = await tx.select().from(carts).where(eq(carts.id, input.cartId)).for("update");
        if (!cart || cart.status !== "ACTIVE") throw new AppError("Your cart has already been checked out.", "CART_CONVERTED", 409);
        if (cart.userId && cart.userId !== input.user?.id) throw new ForbiddenError();

        const lines = await loadCartLines(cart.id, ctx, tx, rules, true);
        if (!lines.length) throw new AppError("Your cart is empty.", "CART_EMPTY");
        const unavailable = lines.find((l) => l.issue === "This product is no longer available.");
        if (unavailable) throw new AppError(`${unavailable.name} is no longer available. Please remove it from your cart.`, "PRODUCT_UNAVAILABLE", 409);

        const [placeholder] = await tx
          .insert(orders)
          .values({
            number: generateOrderNumber(),
            userId: input.user?.id ?? null,
            accessTokenHash: "pending",
            email,
            phone,
            customerName: input.contact.name.trim(),
            status: "PENDING",
            paymentState: "UNPAID",
            pricingTier: lines.some((l) => l.unitPrice < l.listPrice) ? "WHOLESALE" : "RETAIL",
            currency,
            baseCurrency,
            exchangeRatePpm: fxQuote.ratePpm,
            exchangeRateAt: fxQuote.rateAt,
            locale: input.locale ?? "en-NG",
            countryCode,
            subtotal: 0,
            total: 0,
            shippingAddress: { fullName: input.address.fullName.trim(), phone: addressPhone, line1: input.address.line1.trim(), line2: input.address.line2?.trim() || null, city: input.address.city.trim(), state: input.address.state, country: countryCode, postalCode: (input.address as { postalCode?: string | null }).postalCode?.trim() || null },
            shippingMethod: { id: "", name: "", zone: "", provider: "", etaMinDays: 0, etaMaxDays: 0 },
            notes: input.notes?.trim() || null,
            source: input.source ?? "WEB",
            conversationId: input.conversationId ?? null,
            reservationExpiresAt: new Date(Date.now() + paymentSettings.paymentWindowMinutes * 60_000),
          })
          .returning();
        const orderId = placeholder!.id;

        await reserveStock(tx, lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity, productName: l.name })), orderId);

        const pre = computeTotals(lines);
        let discount = 0;
        let freeShipping = false;
        let couponId: string | null = null;
        if (cart.couponCode) {
          const res = await evaluateCartCoupon(cart.couponCode, { subtotal: pre.subtotal, tier: ctx.tier, userId: input.user?.id, email }, tx, true);
          if (!res.evaluation.valid) throw new AppError(res.evaluation.reason || "This discount code is not valid.", "COUPON_INVALID");
          discount = res.evaluation.discount;
          freeShipping = res.evaluation.freeShipping;
          couponId = res.couponId;
        }
        const shipping = await quoteShipping(input.shippingMethodId, { state: input.address.state, country: countryCode, itemCount: pre.itemCount, subtotal: pre.subtotal - discount, freeShipping }, tx);
        const baseTotals = computeTotals(lines, { discount, shippingFee: shipping.fee, tax: effectiveTax });
        if (baseTotals.total <= 0) throw new AppError("Order total must be greater than zero.", "INVALID_TOTAL");
        if (baseTotals.total > MAX_ORDER_TOTAL) throw new AppError("This order exceeds the online order limit. Please contact our wholesale team.", "ORDER_TOO_LARGE");
        const chargedTotals = {
          subtotal: toCharged(baseTotals.subtotal),
          discountTotal: toCharged(baseTotals.discountTotal),
          shippingTotal: toCharged(baseTotals.shippingTotal),
          taxTotal: toCharged(baseTotals.taxTotal),
          total: toCharged(baseTotals.total),
        };
        const baseTotalsSnapshot = {
          subtotal: toBase(baseTotals.subtotal),
          discountTotal: toBase(baseTotals.discountTotal),
          shippingTotal: toBase(baseTotals.shippingTotal),
          taxTotal: toBase(baseTotals.taxTotal),
          total: toBase(baseTotals.total),
        };

        const [order] = await tx
          .update(orders)
          .set({
            accessTokenHash: orderAccessTokenHash(orderId),
            subtotal: chargedTotals.subtotal,
            discountTotal: chargedTotals.discountTotal,
            shippingTotal: chargedTotals.shippingTotal,
            taxTotal: chargedTotals.taxTotal,
            total: chargedTotals.total,
            baseSubtotal: baseTotalsSnapshot.subtotal,
            baseDiscountTotal: baseTotalsSnapshot.discountTotal,
            baseShippingTotal: baseTotalsSnapshot.shippingTotal,
            baseTaxTotal: baseTotalsSnapshot.taxTotal,
            baseTotal: baseTotalsSnapshot.total,
            couponCode: couponId ? cart.couponCode : null,
            shippingMethodId: shipping.id,
            shippingMethod: { id: shipping.id, name: shipping.name, zone: shipping.zone, provider: shipping.provider, etaMinDays: shipping.etaMinDays, etaMaxDays: shipping.etaMaxDays, fulfilmentType: shipping.fulfilmentType, branchId: shipping.branchId, pickupInstructions: shipping.pickupInstructions },
          })
          .where(eq(orders.id, orderId))
          .returning();

        await ensureOrderChargeTx(tx, order!, { actorId: input.user?.id ?? null, sourceType: input.source === "AI" ? "AI_ORDER" : input.source === "WHATSAPP" ? "WHATSAPP_ORDER" : "ORDER" });
        await recordCustomerActivityForIdentity({
          userId: order!.userId,
          email: order!.email,
          phone: order!.phone,
          type: "ORDER",
          title: `Order ${order!.number} placed`,
          description: `${order!.source} order · ${order!.status.replace(/_/g, " ")} · ${order!.total} ${order!.currency} minor units`,
          entityType: "order",
          entityId: order!.id,
          branchId: order!.branchId,
          metadata: { orderNumber: order!.number, source: order!.source, total: order!.total, currency: order!.currency },
        }, tx);
        await recordOrderCreation(tx, {
          orderId,
          status: "PENDING",
          note: input.source === "AI" ? "Order created through the AI shopping assistant." : "Order created.",
          actorId: input.user?.id ?? null,
          items: lines.map((l) => ({ variantId: l.variantId, productId: l.productId, productName: l.name, productSlug: l.slug, variantName: l.variantName, sku: l.sku, imageUrl: l.imageUrl, qualityGrade: l.qualityGrade, warrantyMonths: l.warrantyMonths, unitPrice: toCharged(l.unitPrice), listPrice: toCharged(l.listPrice), baseUnitCost: l.costPrice == null ? null : toBase(l.costPrice), quantity: l.quantity, lineTotal: toCharged(l.lineTotal), baseUnitPrice: toBase(l.unitPrice) })),
        });
        if (couponId) {
          await tx.update(coupons).set({ usedCount: sql`${coupons.usedCount} + 1` }).where(eq(coupons.id, couponId));
          await tx.insert(couponRedemptions).values({ couponId, orderId, userId: input.user?.id ?? null, email, amount: chargedTotals.discountTotal });
        }
        const payment = await createPaymentAttempt(tx, order!, provider, paymentSettings.paymentWindowMinutes);
        await tx.update(carts).set({ status: "CONVERTED" }).where(eq(carts.id, cart.id));
        await markCartRecovered(cart.id, orderId, tx);
        // Product requests the customer attached while shopping follow the cart onto
        // this order (same transaction: they can never be lost or attached elsewhere).
        await tx
          .update(productRequests)
          .set({
            orderId,
            cartId: null,
            userId: input.user ? sql`coalesce(${productRequests.userId}, ${input.user.id})` : productRequests.userId,
            updatedAt: new Date(),
          })
          .where(eq(productRequests.cartId, cart.id));
        await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));

        if (input.saveAddress && input.user) {
          const [has] = await tx.select({ id: addresses.id }).from(addresses).where(and(eq(addresses.userId, input.user.id), eq(addresses.line1, input.address.line1.trim()), sql`${addresses.deletedAt} is null`)).limit(1);
          if (!has) {
            const [any] = await tx.select({ id: addresses.id }).from(addresses).where(and(eq(addresses.userId, input.user.id), sql`${addresses.deletedAt} is null`)).limit(1);
            await tx.insert(addresses).values({ userId: input.user.id, fullName: input.address.fullName.trim(), phone: addressPhone, line1: input.address.line1.trim(), line2: input.address.line2?.trim() || null, city: input.address.city.trim(), state: input.address.state, country: countryCode, isDefault: !any });
          }
        }
        await notifyOrder(tx, order!, "order_confirmation", {}, { dedupeKey: `created:${orderId}` });
        return { order: order!, paymentId: payment.id, accessToken: orderAccessToken(orderId) };
      });
    } catch (e) {
      // Extremely rare order-number collision → retry with a new number.
      const pgErr = (e as { cause?: { constraint?: string } })?.cause ?? (e as { constraint?: string });
      if (attempt < 2 && pgErr?.constraint === "orders_number_unique") continue;
      throw e;
    }
  }
}

/** createOrder + gateway initialisation. If the gateway is unreachable the order remains payable from its page. */
export async function placeOrder(input: CreateOrderInput): Promise<CreatedOrder & { authorizationUrl: string | null; paymentError: string | null }> {
  const created = await createOrder(input);
  try {
    const { authorizationUrl } = await initializePayment(created.paymentId);
    return { ...created, authorizationUrl, paymentError: null };
  } catch (e) {
    return { ...created, authorizationUrl: null, paymentError: e instanceof AppError ? e.message : "Payment could not be started." };
  }
}

/* ───────────────────────── Reading orders ───────────────────────── */

export async function getOrderFull(where: { id: string } | { number: string }) {
  return db.query.orders.findFirst({
    where: "id" in where ? eq(orders.id, where.id) : eq(orders.number, where.number.trim().toUpperCase()),
    with: {
      items: true,
      payments: { orderBy: (p, { desc }) => [desc(p.createdAt)] },
      history: { orderBy: (h, { asc }) => [asc(h.createdAt)], with: { actor: { columns: { name: true } } } },
      shipments: true,
      refunds: { orderBy: (r, { desc }) => [desc(r.createdAt)] },
    },
  });
}
export type OrderFull = NonNullable<Awaited<ReturnType<typeof getOrderFull>>>;

export type Viewer = { user: SessionUser | null; accessToken?: string | null };

export function canViewOrder(order: Pick<OrderRow, "userId" | "accessTokenHash">, viewer: Viewer): boolean {
  if (viewer.user && order.userId === viewer.user.id) return true;
  if (hasPermission(viewer.user, "orders.view")) return true;
  return verifyOrderAccessToken(order, viewer.accessToken);
}

/** Returns the order only when the viewer owns it, holds its secret link, or is authorised staff. */
export async function getOrderForViewer(number: string, viewer: Viewer): Promise<OrderFull | null> {
  const order = await getOrderFull({ number });
  if (!order || !canViewOrder(order, viewer)) return null;
  return order;
}

/** Guest order tracking: order number + the email used at checkout. */
export async function trackOrder(number: string, email: string): Promise<OrderFull | null> {
  const order = await getOrderFull({ number });
  if (!order || order.email.toLowerCase() !== email.trim().toLowerCase()) return null;
  return order;
}

export async function listOrdersForUser(userId: string, limit = 50) {
  return db.query.orders.findMany({ where: eq(orders.userId, userId), orderBy: (o, { desc }) => [desc(o.createdAt)], limit, with: { items: { columns: { productName: true, quantity: true, imageUrl: true } } } });
}

export async function listOrdersAdmin(filter: {
  q?: string;
  status?: OrderStatus;
  paymentState?: PaymentState;
  /** Dependent taxonomy filters: only orders containing matching products. */
  categoryId?: string;
  brandId?: string;
  subBrandId?: string;
  page?: number;
  pageSize?: number;
}) {
  const pageSize = filter.pageSize ?? 25;
  const page = Math.max(1, filter.page ?? 1);
  const where: SQL[] = [];
  if (filter.status) where.push(eq(orders.status, filter.status));
  if (filter.paymentState) where.push(eq(orders.paymentState, filter.paymentState));
  const itemsExist = (productCond: SQL) =>
    sql`exists (select 1 from order_items oi join products p on p.id = oi.product_id where oi.order_id = ${orders.id} and ${productCond})`;
  if (filter.subBrandId) where.push(itemsExist(sql`p.sub_brand_id = ${filter.subBrandId}`));
  else if (filter.brandId) {
    where.push(itemsExist(sql`p.brand_id = ${filter.brandId} or p.sub_brand_id in (select sb.id from sub_brands sb where sb.brand_id = ${filter.brandId})`));
  }
  if (filter.categoryId) where.push(itemsExist(sql`p.category_id = ${filter.categoryId}`));
  if (filter.q?.trim()) {
    const like = `%${escapeLike(filter.q.trim())}%`;
    where.push(or(ilike(orders.number, like), ilike(orders.email, like), ilike(orders.customerName, like), ilike(orders.phone, like))!);
  }
  const cond = where.length ? and(...where) : undefined;
  const [rows, [count]] = await Promise.all([
    db.select().from(orders).where(cond).orderBy(desc(orders.createdAt)).limit(pageSize).offset((page - 1) * pageSize),
    db.select({ n: sql<number>`count(*)::int` }).from(orders).where(cond),
  ]);
  return { rows, total: count?.n ?? 0, page, pageSize, pageCount: Math.max(1, Math.ceil((count?.n ?? 0) / pageSize)) };
}

/* ───────────────────────── Lifecycle changes ───────────────────────── */

const STATUS_TEMPLATE: Partial<Record<OrderStatus, "order_processing" | "order_ready" | "order_shipped" | "order_delivered">> = {
  PROCESSING: "order_processing",
  READY_FOR_DISPATCH: "order_ready",
  SHIPPED: "order_shipped",
  DELIVERED: "order_delivered",
};

export async function updateFulfilmentStatus(orderId: string, to: OrderStatus, actor: SessionUser, details: { note?: string; carrier?: string; trackingNumber?: string; trackingUrl?: string } = {}): Promise<void> {
  if (!hasPermission(actor, "orders.manage")) throw new ForbiddenError();
  await db.transaction(async (tx) => {
    const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update");
    if (!order) throw new NotFoundError("Order not found.");
    if (!FULFILMENT_TRANSITIONS[order.status]?.includes(to)) throw new AppError(`An order that is "${ORDER_STATUS_LABELS[order.status]}" cannot be moved to "${ORDER_STATUS_LABELS[to]}".`, "INVALID_TRANSITION", 409);
    await recordStatus(tx, order, to, details.note?.trim() || null, actor.id);
    await recordCustomerActivityForIdentity({
      userId: order.userId,
      email: order.email,
      phone: order.phone,
      type: "ORDER",
      title: `Order ${order.number} → ${ORDER_STATUS_LABELS[to]}`,
      description: details.note?.trim() || `Fulfilment status changed from ${ORDER_STATUS_LABELS[order.status]} to ${ORDER_STATUS_LABELS[to]}.`,
      entityType: "order",
      entityId: order.id,
      branchId: order.branchId,
      actorId: actor.id,
      metadata: { from: order.status, to, trackingNumber: details.trackingNumber ?? null },
    }, tx);
    if (to === "SHIPPED") await tx.insert(shipments).values({ orderId, carrier: details.carrier?.trim() || order.shippingMethod.name, trackingNumber: details.trackingNumber?.trim() || null, trackingUrl: details.trackingUrl?.trim() || null, shippedAt: new Date() });
    if (to === "DELIVERED") {
      await tx.update(shipments).set({ deliveredAt: new Date() }).where(eq(shipments.orderId, orderId));
      await awardOrderPointsTx(tx, orderId, actor.id);
      await processReferralForCompletedOrderTx(tx, orderId, actor.id);
    }
    const template = STATUS_TEMPLATE[to];
    if (template) await notifyOrder(tx, order, template, { carrier: details.carrier, trackingNumber: details.trackingNumber }, { dedupeKey: `${to}:${orderId}` });
    await audit({ actorId: actor.id, action: "order.status_changed", entityType: "order", entityId: orderId, metadata: { number: order.number, from: order.status, to } }, tx);
  });
}

/** Cancels an unpaid order (customer or staff). Checks the gateway first so a paid order is never cancelled. */
export async function cancelOrder(orderId: string, viewer: Viewer, reason: string): Promise<void> {
  const pending = await db.select().from(payments).where(and(eq(payments.orderId, orderId), eq(payments.status, "PENDING")));
  for (const p of pending) {
    if (!p.authorizationUrl) continue;
    try {
      await verifyPayment(p.reference, "pre-cancel check");
    } catch {
      throw new AppError("We could not confirm the payment status with the provider. Please try again shortly.", "GATEWAY_UNAVAILABLE", 502);
    }
  }
  await db.transaction(async (tx) => {
    const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update");
    if (!order) throw new NotFoundError("Order not found.");
    const staff = hasPermission(viewer.user, "orders.manage");
    if (!staff && !canViewOrder(order, viewer)) throw new ForbiddenError();
    if (orderHasFunds(order)) throw new AppError("Only unpaid orders can be cancelled. For paid orders, request a refund instead.", "INVALID_TRANSITION", 409);
    if (["SHIPPED", "DELIVERED", "COMPLETED", "CANCELLED"].includes(order.status)) {
      throw new AppError(`An order that is "${ORDER_STATUS_LABELS[order.status]}" cannot be cancelled.`, "INVALID_TRANSITION", 409);
    }
    await cancelUnpaidOrderTx(tx, order, reason.trim().slice(0, 300) || (staff ? "Cancelled by AVALON staff." : "Cancelled by customer."), viewer.user?.id ?? null);
    if (staff) await audit({ actorId: viewer.user!.id, action: "order.cancelled", entityType: "order", entityId: orderId, metadata: { number: order.number } }, tx);
  });
}

export async function requestRefund(orderId: string, viewer: Viewer, reason: string): Promise<void> {
  if (reason.trim().length < 5) throw new AppError("Please tell us why you are requesting a refund.");
  await db.transaction(async (tx) => {
    const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update");
    if (!order) throw new NotFoundError("Order not found.");
    if (!canViewOrder(order, viewer)) throw new ForbiddenError();
    if (!refundEligible(order)) throw new AppError("This order is not eligible for a refund request.", "INVALID_TRANSITION", 409);
    const [payment] = await tx.select().from(payments).where(and(eq(payments.orderId, orderId), eq(payments.status, "SUCCESS"))).limit(1);
    await tx.insert(refunds).values({ orderId, paymentId: payment?.id ?? null, amount: order.total, reason: reason.trim().slice(0, 1000), requestedBy: viewer.user?.id ?? null });
    await notifyOrder(tx, order, "refund_update", { status: "Requested", note: "Our team will review your request." });
  });
}

/**
 * Approves (and executes with the gateway for online payments, or records a verified counter refund
 * for in-store POS payments) or rejects a refund.
 * Any gateway call happens before our records change, so a failed call leaves the refund REQUESTED.
 */
export async function decideRefund(refundId: string, actor: SessionUser, decision: { approve: boolean; note?: string; restock?: boolean }): Promise<void> {
  if (!hasPermission(actor, "payments.manage")) throw new ForbiddenError();
  const [refund] = await db.select().from(refunds).where(eq(refunds.id, refundId));
  if (!refund) throw new NotFoundError("Refund not found.");
  if (refund.status !== "REQUESTED") throw new AppError("This refund has already been handled.", "INVALID_TRANSITION", 409);
  const [payment] = refund.paymentId
    ? await db.select().from(payments).where(eq(payments.id, refund.paymentId))
    : await db.select().from(payments).where(and(eq(payments.orderId, refund.orderId), eq(payments.status, "SUCCESS"))).limit(1);

  let providerReference: string | null = null;
  if (decision.approve) {
    if (!payment) throw new AppError("No captured payment is linked to this refund. No financial change was made.", "NO_PAYMENT");
    // Claim the refund first so two admins cannot both trigger the gateway or record a duplicate counter refund.
    const claimed = await db.update(refunds).set({ status: "APPROVED", processedBy: actor.id }).where(and(eq(refunds.id, refundId), eq(refunds.status, "REQUESTED"))).returning();
    if (!claimed.length) throw new AppError("This refund has already been handled.", "INVALID_TRANSITION", 409);

    if (payment.paymentMethod === "GATEWAY" && payment.provider) {
      try {
        providerReference = (await gateways[payment.provider].refund({ reference: payment.reference, transactionId: payment.providerTransactionId, amount: refund.amount })).providerReference;
      } catch (e) {
        await db.update(refunds).set({ status: "REQUESTED", processedBy: null }).where(eq(refunds.id, refundId));
        throw new AppError(`The payment provider rejected the refund: ${e instanceof Error ? e.message : "unknown error"}`, "REFUND_FAILED", 502);
      }
    } else {
      providerReference = `MANUAL-${payment.paymentMethod}-${refundId.slice(0, 8).toUpperCase()}`;
    }
  }

  await db.transaction(async (tx) => {
    const [order] = await tx.select().from(orders).where(eq(orders.id, refund.orderId)).for("update");
    if (!order) throw new NotFoundError("Order not found.");
    if (decision.approve) {
      await tx.update(refunds).set({ status: "PROCESSED", paymentId: payment?.id ?? refund.paymentId, providerReference, adminNote: decision.note?.trim() || null, processedBy: actor.id, processedAt: new Date(), financialStatus: "PROCESSED", physicalStatus: decision.restock ? "RECEIVED" : "NOT_REQUIRED" }).where(eq(refunds.id, refundId));
      await postRefundFinancialsTx(tx, { refund: { ...refund, paymentId: payment?.id ?? refund.paymentId, status: "PROCESSED" }, order, actorId: actor.id });
      await reverseOrderPointsForRefundTx(tx, { orderId: order.id, refundId, actorId: actor.id, refundAmount: refund.amount });
      await recordCustomerActivityForIdentity({
        userId: order.userId,
        email: order.email,
        phone: order.phone,
        type: "REFUND",
        title: `Refund processed for ${order.number}`,
        description: `${refund.amount} ${order.currency} minor units · ${decision.note?.trim() || refund.reason}`,
        entityType: "refund",
        entityId: refundId,
        branchId: order.branchId,
        actorId: actor.id,
        metadata: { refundId, amount: refund.amount, currency: order.currency, restocked: Boolean(decision.restock) },
      }, tx);
      const fullRefund = payment && refund.amount >= payment.amount && payment.status === "SUCCESS";
      if (fullRefund) await tx.update(payments).set({ status: "REFUNDED" }).where(eq(payments.id, payment.id));
      // Financial standing is derived from the refund records — never a manual status flip.
      {
        if (decision.restock && order.inventoryState === "COMMITTED") {
          // Restores only the sellable units a physical return has not already restored.
          await restockOrder(tx, order.id, actor.id);

          // Reuse the physical return document when one exists. This prevents a second return
          // record from looking like a second stock receipt, and any later restock of it is
          // physical-only because the refund has now restored the sellable stock.
          const existingReturns = await tx
            .select()
            .from(customerReturns)
            .where(eq(customerReturns.orderId, order.id))
            .for("update");
          const activeReturns = existingReturns.filter((row) => !["REJECTED", "CANCELLED"].includes(row.status));
          const linkedReturn = activeReturns.find((row) => row.id === refund.returnId)
            ?? activeReturns.find((row) => row.refundId === refundId)
            ?? activeReturns.find((row) => row.status === "RESTOCKED")
            ?? activeReturns[0];

          if (linkedReturn) {
            await tx.update(customerReturns).set({
              refundId: linkedReturn.refundId ?? refundId,
              stockMode: linkedReturn.status === "RESTOCKED" ? linkedReturn.stockMode : "PHYSICAL_ONLY",
              updatedAt: new Date(),
            }).where(eq(customerReturns.id, linkedReturn.id));
            await tx.update(refunds).set({
              returnId: linkedReturn.id,
              physicalStatus: linkedReturn.status === "RESTOCKED" ? "RESTOCKED" : linkedReturn.status === "RECEIVED" ? "RECEIVED" : "AWAITING_RETURN",
              restockedAt: new Date(),
              restockedBy: actor.id,
            }).where(eq(refunds.id, refundId));
          } else {
            const [physicalReturn] = await tx.insert(customerReturns).values({
              number: `RTN-${new Date().toISOString().slice(2, 10).replace(/-/g, "")}-${randomToken(4).replace(/[^A-Za-z0-9]/g, "").slice(0, 6).toUpperCase()}`,
              orderId: order.id,
              customerId: order.userId,
              refundId,
              branchId: order.branchId,
              warehouseId: null,
              status: "RESTOCKED",
              stockMode: "PHYSICAL_ONLY",
              reason: refund.reason,
              note: "Sellable stock restored at refund approval; no physical receipt is pending",
              requestedBy: actor.id,
              approvedBy: actor.id,
              approvedAt: new Date(),
              receivedBy: actor.id,
              receivedAt: new Date(),
              restockedBy: actor.id,
              restockedAt: new Date(),
            }).returning();
            const soldItems = await tx.select().from(orderItems).where(eq(orderItems.orderId, order.id));
            if (soldItems.length) await tx.insert(customerReturnItems).values(soldItems.map((item) => ({
              returnId: physicalReturn!.id,
              orderItemId: item.id,
              variantId: item.variantId,
              sku: item.sku,
              productName: item.productName,
              quantity: item.quantity,
              receivedQuantity: item.quantity,
              restockedQuantity: item.quantity,
              restock: true,
              condition: "UNOPENED" as const,
            })));
            await tx.update(refunds).set({ returnId: physicalReturn!.id, physicalStatus: "RESTOCKED", restockedAt: new Date(), restockedBy: actor.id }).where(eq(refunds.id, refundId));
          }
        }
        await recalculateOrderPaymentStateTx(tx, order.id);
      }
      // Financial reversal for the refund. Restocked goods also reverse their cost of goods sold.
      try {
        await postRefundJournal(tx, {
          refundId,
          orderId: order.id,
          amount: refund.amount,
          restocked: !!(decision.restock && order.inventoryState === "COMMITTED"),
          actorId: actor.id,
          branchId: order.branchId,
        });
      } catch (e) {
        reportError(e, { scope: "accounting.refund_journal", orderId: order.id, refundId });
      }
      const isOnline = payment?.paymentMethod === "GATEWAY";
      if (!order.email.endsWith(".invalid")) {
        await notifyOrder(
          tx,
          order,
          "refund_update",
          {
            status: "Processed",
            note: isOnline
              ? "The refund has been sent to your original payment method. Banks usually take 3–10 business days."
              : "Your in-store refund has been completed.",
          },
          { dedupeKey: `refund:${refundId}` },
        );
      }
    } else {
      await tx.update(refunds).set({ status: "REJECTED", adminNote: decision.note?.trim() || null, processedBy: actor.id, processedAt: new Date() }).where(eq(refunds.id, refundId));
      if (!order.email.endsWith(".invalid")) {
        await notifyOrder(tx, order, "refund_update", { status: "Declined", note: decision.note }, { dedupeKey: `refund:${refundId}` });
      }
    }
    await audit({ actorId: actor.id, action: decision.approve ? "refund.processed" : "refund.rejected", entityType: "refund", entityId: refundId, metadata: { orderNumber: order.number, amount: refund.amount, paymentMethod: payment?.paymentMethod ?? null, restocked: !!decision.restock } }, tx);
  });
}

/**
 * Initiates and immediately processes a staff-verified return/refund on a paid order
 * (supports both POS/in-store cash/card/transfer sales and online gateway orders).
 */
export async function recordStaffRefund(
  orderId: string,
  actor: SessionUser,
  input: { amount?: number | null; reason: string; note?: string; restock?: boolean },
): Promise<{ refundId: string; amount: number }> {
  if (!hasPermission(actor, "payments.manage")) throw new ForbiddenError();
  const cleanReason = input.reason.trim();
  if (cleanReason.length < 5) throw new AppError("Enter a return or refund reason (at least 5 characters).", "VALIDATION_ERROR", 400);

  const created = await db.transaction(async (tx) => {
    const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update");
    if (!order) throw new NotFoundError("Order not found.");
    if (!refundEligible(order)) {
      throw new AppError("Only paid orders that have not already been refunded can be refunded.", "INVALID_TRANSITION", 409);
    }

    const existingRefunds = await tx.select().from(refunds).where(and(eq(refunds.orderId, orderId), inArray(refunds.status, ["REQUESTED", "APPROVED", "PROCESSED"])));
    const alreadyCommitted = existingRefunds.reduce((sum, r) => sum + r.amount, 0);
    const maxRefundable = Math.max(0, order.total - alreadyCommitted);
    if (maxRefundable <= 0) {
      throw new AppError("This order already has an open or completed refund covering its full amount.", "ALREADY_REFUNDED", 409);
    }

    const amount = input.amount && input.amount > 0 ? input.amount : maxRefundable;
    if (!Number.isInteger(amount) || amount <= 0 || amount > maxRefundable) {
      throw new AppError("Refund amount exceeds the remaining refundable balance on this order.", "INVALID_REFUND_AMOUNT", 400);
    }

    const [payment] = await tx
      .select()
      .from(payments)
      .where(and(eq(payments.orderId, orderId), eq(payments.status, "SUCCESS")))
      .orderBy(desc(payments.amount))
      .limit(1);
    if (!payment) throw new AppError("No captured payment record was found for this order.", "NO_PAYMENT", 409);

    const [refund] = await tx
      .insert(refunds)
      .values({
        orderId,
        paymentId: payment.id,
        amount,
        reason: cleanReason.slice(0, 1000),
        requestedBy: actor.id,
      })
      .returning();

    return { refundId: refund!.id, amount };
  });

  await decideRefund(created.refundId, actor, { approve: true, note: input.note, restock: input.restock });
  return created;
}

export async function listOpenRefunds() {
  return db.select({ refund: refunds, orderNumber: orders.number, customerName: orders.customerName }).from(refunds).innerJoin(orders, eq(orders.id, refunds.orderId)).where(inArray(refunds.status, ["REQUESTED", "APPROVED"])).orderBy(desc(refunds.createdAt));
}
