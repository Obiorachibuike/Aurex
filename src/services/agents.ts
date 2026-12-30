import { and, asc, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db } from "@/db";
import {
  inventory, orders, productQuestions, productRequests, productVariants, products,
  quotations, roles, supportTickets, users, wholesaleApplications,
} from "@/db/schema";

const n = (v: unknown) => Number(v ?? 0);

/** Start of the current Africa/Lagos day, as a timestamptz fragment for WHERE clauses. */
const LAGOS_TODAY = sql`date_trunc('day', now() at time zone 'Africa/Lagos') at time zone 'Africa/Lagos'`;

const orderCols = {
  id: orders.id,
  number: orders.number,
  customerName: orders.customerName,
  email: orders.email,
  phone: orders.phone,
  status: orders.status,
  paymentState: orders.paymentState,
  source: orders.source,
  total: orders.total,
  currency: orders.currency,
  createdAt: orders.createdAt,
};

/* ───────────────────────── Sales Agent ───────────────────────── */

/** Live sales workload: today's Naira sales, quotations to chase, questions and low stock. */
export async function getSalesAgentQueue() {
  const liveProduct = and(
    isNull(productVariants.deletedAt),
    isNull(products.deletedAt),
    eq(products.status, "ACTIVE"),
  );
  const [[today], [draftQ], [submittedQ], [pendingQ], [lowStockCountRow], [outOfStockRow], lowStock, recentQuotations, recentQuestions] = await Promise.all([
    // Naira-only takings for today (Africa/Lagos), excluding cancelled and refunded orders.
    db.select({
      total: sql<number>`coalesce(sum(${orders.total}), 0)::int`,
      orderCount: sql<number>`count(*)::int`,
    }).from(orders).where(and(
      sql`${orders.createdAt} >= ${LAGOS_TODAY}`,
      eq(orders.currency, "NGN"),
      sql`${orders.status} not in ('CANCELLED', 'REFUNDED')`,
    )),
    db.select({ c: sql<number>`count(*)::int` }).from(quotations).where(eq(quotations.status, "DRAFT")),
    db.select({ c: sql<number>`count(*)::int` }).from(quotations).where(eq(quotations.status, "SUBMITTED")),
    db.select({ c: sql<number>`count(*)::int` }).from(productQuestions).where(eq(productQuestions.status, "PENDING")),
    db.select({ c: sql<number>`count(*)::int` }).from(inventory)
      .innerJoin(productVariants, eq(productVariants.id, inventory.variantId))
      .innerJoin(products, eq(products.id, productVariants.productId))
      .where(and(liveProduct, sql`${inventory.onHand} - ${inventory.reserved} > 0 and ${inventory.onHand} - ${inventory.reserved} <= ${inventory.lowStockThreshold}`)),
    db.select({ c: sql<number>`count(*)::int` }).from(inventory)
      .innerJoin(productVariants, eq(productVariants.id, inventory.variantId))
      .innerJoin(products, eq(products.id, productVariants.productId))
      .where(and(liveProduct, sql`${inventory.onHand} - ${inventory.reserved} <= 0`)),
    db.select({
      productId: products.id,
      productName: products.name,
      sku: productVariants.sku,
      variantName: productVariants.name,
      onHand: inventory.onHand,
      reserved: inventory.reserved,
      threshold: inventory.lowStockThreshold,
      available: sql<number>`(${inventory.onHand} - ${inventory.reserved})::int`,
    }).from(inventory)
      .innerJoin(productVariants, eq(productVariants.id, inventory.variantId))
      .innerJoin(products, eq(products.id, productVariants.productId))
      .where(and(liveProduct, sql`${inventory.onHand} - ${inventory.reserved} > 0 and ${inventory.onHand} - ${inventory.reserved} <= ${inventory.lowStockThreshold}`))
      .orderBy(asc(sql`${inventory.onHand} - ${inventory.reserved}`))
      .limit(12),
    db.select({
      id: quotations.id,
      status: quotations.status,
      totalMinor: quotations.totalMinor,
      currency: quotations.currency,
      updatedAt: quotations.updatedAt,
      customerName: productRequests.customerName,
      productName: productRequests.productName,
    }).from(quotations)
      .innerJoin(productRequests, eq(productRequests.id, quotations.requestId))
      .where(inArray(quotations.status, ["DRAFT", "SUBMITTED"]))
      .orderBy(desc(quotations.updatedAt))
      .limit(10),
    db.select({
      id: productQuestions.id,
      authorName: productQuestions.authorName,
      email: productQuestions.email,
      question: productQuestions.question,
      createdAt: productQuestions.createdAt,
      productName: products.name,
    }).from(productQuestions)
      .innerJoin(products, eq(products.id, productQuestions.productId))
      .where(eq(productQuestions.status, "PENDING"))
      .orderBy(desc(productQuestions.createdAt))
      .limit(10),
  ]);
  return {
    todaySalesMinor: n(today?.total),
    todayOrders: n(today?.orderCount),
    draftQuotations: n(draftQ?.c),
    submittedQuotations: n(submittedQ?.c),
    pendingQuestions: n(pendingQ?.c),
    lowStockCount: n(lowStockCountRow?.c),
    outOfStock: n(outOfStockRow?.c),
    lowStock,
    recentQuotations,
    recentQuestions,
  };
}

/* ───────────────────────── Order Agent ───────────────────────── */

/** Paid orders waiting to be fulfilled, plus orders needing payment or attention. */
const TO_FULFIL = and(
  inArray(orders.status, ["PENDING", "PROCESSING", "SOURCING", "READY_FOR_DISPATCH"]),
  inArray(orders.paymentState, ["PAID", "OVERPAID"]),
);
/** Orders still waiting for money: awaiting payment, or pending with an unpaid balance. */
const AWAITING_PAYMENT = or(
  eq(orders.status, "AWAITING_PAYMENT"),
  and(eq(orders.status, "PENDING"), inArray(orders.paymentState, ["UNPAID", "PARTIALLY_PAID"])),
);
const NEEDS_ATTENTION = or(
  eq(orders.status, "ON_HOLD"),
  eq(orders.status, "REFUND_REQUESTED"),
);
/** Stock reservations whose expiry has passed on orders that have not moved to fulfilment. */
const STALE_RESERVATION = and(
  eq(orders.inventoryState, "RESERVED"),
  sql`${orders.reservationExpiresAt} is not null`,
  lt(orders.reservationExpiresAt, sql`now()`),
  inArray(orders.status, ["PENDING", "AWAITING_PAYMENT"]),
);

export async function getOrderAgentQueue() {
  const [[toFulfilRow], [awaitingRow], [onHoldRow], [refundRow], [staleRow], toFulfil, awaitingPayment, attention, staleReservations] = await Promise.all([
    db.select({ c: sql<number>`count(*)::int` }).from(orders).where(TO_FULFIL),
    db.select({ c: sql<number>`count(*)::int` }).from(orders).where(AWAITING_PAYMENT),
    db.select({ c: sql<number>`count(*)::int` }).from(orders).where(eq(orders.status, "ON_HOLD")),
    db.select({ c: sql<number>`count(*)::int` }).from(orders).where(eq(orders.status, "REFUND_REQUESTED")),
    db.select({ c: sql<number>`count(*)::int` }).from(orders).where(STALE_RESERVATION),
    db.select(orderCols).from(orders).where(TO_FULFIL).orderBy(asc(orders.createdAt)).limit(20),
    db.select(orderCols).from(orders).where(AWAITING_PAYMENT).orderBy(asc(orders.createdAt)).limit(15),
    db.select(orderCols).from(orders).where(NEEDS_ATTENTION).orderBy(asc(orders.createdAt)).limit(15),
    db.select(orderCols).from(orders).where(STALE_RESERVATION).orderBy(asc(orders.reservationExpiresAt)).limit(10),
  ]);
  return {
    toFulfil: n(toFulfilRow?.c),
    awaitingPayment: n(awaitingRow?.c),
    onHold: n(onHoldRow?.c),
    refundRequested: n(refundRow?.c),
    staleReservations: n(staleRow?.c),
    fulfilNow: toFulfil,
    awaitingPaymentList: awaitingPayment,
    attention,
    staleList: staleReservations,
  };
}

/* ───────────────────────── Customer Agent ───────────────────────── */

/** Customer-care workload: open tickets, unanswered questions, wholesale applications and new sign-ups. */
export async function getCustomerAgentQueue() {
  const assignee = alias(users, "assignee");
  const [[openRow], [progressRow], [pendingQRow], [wholesaleRow], [newRow], tickets, questions, wholesaleApplicationsList] = await Promise.all([
    db.select({ c: sql<number>`count(*)::int` }).from(supportTickets).where(eq(supportTickets.status, "OPEN")),
    db.select({ c: sql<number>`count(*)::int` }).from(supportTickets).where(eq(supportTickets.status, "IN_PROGRESS")),
    db.select({ c: sql<number>`count(*)::int` }).from(productQuestions).where(eq(productQuestions.status, "PENDING")),
    db.select({ c: sql<number>`count(*)::int` }).from(wholesaleApplications).where(eq(wholesaleApplications.status, "PENDING")),
    db.select({ c: sql<number>`count(*)::int` }).from(users)
      .innerJoin(roles, eq(roles.id, users.roleId))
      .where(and(eq(roles.isStaff, false), isNull(users.deletedAt), sql`${users.createdAt} >= now() - interval '7 days'`)),
    db.select({
      id: supportTickets.id,
      number: supportTickets.number,
      subject: supportTickets.subject,
      name: supportTickets.name,
      email: supportTickets.email,
      phone: supportTickets.phone,
      status: supportTickets.status,
      createdAt: supportTickets.createdAt,
      assigneeName: assignee.name,
    }).from(supportTickets)
      .leftJoin(assignee, eq(assignee.id, supportTickets.assignedTo))
      .where(inArray(supportTickets.status, ["OPEN", "IN_PROGRESS"]))
      .orderBy(asc(supportTickets.createdAt))
      .limit(20),
    db.select({
      id: productQuestions.id,
      authorName: productQuestions.authorName,
      email: productQuestions.email,
      question: productQuestions.question,
      createdAt: productQuestions.createdAt,
      productName: products.name,
    }).from(productQuestions)
      .innerJoin(products, eq(products.id, productQuestions.productId))
      .where(eq(productQuestions.status, "PENDING"))
      .orderBy(asc(productQuestions.createdAt))
      .limit(15),
    db.select({
      id: wholesaleApplications.id,
      userId: wholesaleApplications.userId,
      businessName: wholesaleApplications.businessName,
      businessType: wholesaleApplications.businessType,
      phone: wholesaleApplications.phone,
      state: wholesaleApplications.state,
      createdAt: wholesaleApplications.createdAt,
      applicantName: users.name,
      applicantEmail: users.email,
    }).from(wholesaleApplications)
      .innerJoin(users, eq(users.id, wholesaleApplications.userId))
      .where(eq(wholesaleApplications.status, "PENDING"))
      .orderBy(asc(wholesaleApplications.createdAt))
      .limit(15),
  ]);
  return {
    openTickets: n(openRow?.c),
    inProgressTickets: n(progressRow?.c),
    pendingQuestions: n(pendingQRow?.c),
    wholesalePending: n(wholesaleRow?.c),
    newCustomers7d: n(newRow?.c),
    tickets,
    questions,
    wholesaleApplications: wholesaleApplicationsList,
  };
}
