import { and, desc, eq, gte, inArray, isNotNull, isNull, lte, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { z } from "zod";
import { db } from "@/db";
import {
  customerAccountBalances,
  customerCreditProfiles,
  customerLedgerAllocations,
  customerLedgerEntries,
  inventory,
  orderItems,
  orders,
  productVariants,
  purchaseOrderItems,
  purchaseOrders,
  supplierProducts,
  suppliers,
  users,
} from "@/db/schema";
import { ForbiddenError, NotFoundError } from "@/lib/errors";
import { formatMoney } from "@/lib/utils";
import { getBaseCurrency } from "../currency";
import { hasPermission, type SessionUser } from "../auth";
import { scopeAllowsBranch, type BranchScope } from "../locations";
import { getBranchScope } from "../locations";
import { computeAccountBalanceMapTx, deriveStatusesForCustomers, scopedCustomerIds } from "../customer-finance";
import { describeRange, type AnalyticsRange } from "../analytics";

/**
 * Read-only business intelligence for the AI analyst.
 *
 * Every export is a secured service: it checks a named permission, derives branch scope from the
 * authenticated staff member, and never accepts a scope or actor identity from tool arguments.
 * Results carry their source records, freshness, confidence and limitations so the model can
 * explain a number instead of presenting it as an unsupported opinion.
 */

const DAY = 86_400_000;
const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const customerInsightSchema = z.object({
  customerId: z.string().uuid().optional(),
  from: dateOnly.optional(),
  to: dateOnly.optional(),
  branchId: z.string().uuid().optional(),
});

export const creditExposureSchema = z.object({
  branchId: z.string().uuid().optional(),
});

export const purchasingRecommendationSchema = z.object({
  days: z.number().int().min(7).max(180).default(30),
  reviewDays: z.number().int().min(1).max(60).default(14),
  limit: z.number().int().min(1).max(50).default(12),
  branchId: z.string().uuid().optional(),
});

type ScopedRange = { range: AnalyticsRange; scope: BranchScope; requestedBranchId: string | null };

function branchCondition(column: AnyPgColumn, scope: BranchScope): SQL | undefined {
  if (scope.unrestricted) return undefined;
  // Analytics must be attributable to real branches. Historical rows with no branch belong to
  // the whole business, so including them in every branch report would double-count revenue and
  // exposure across branches. Unassigned records remain available in unrestricted reports.
  return scope.branchIds.length ? inArray(column, scope.branchIds) : sql`false`;
}

function narrowScope(scope: BranchScope, branchId?: string | null): BranchScope {
  if (!branchId) return scope;
  if (!scopeAllowsBranch(scope, branchId)) {
    throw new ForbiddenError("You do not have access to that branch.", "BRANCH_ACCESS_DENIED", {
      description: "The requested analysis is outside your assigned branch scope.",
      action: "Choose one of your assigned branches or ask an administrator to update your branch access.",
    });
  }
  return { unrestricted: false, branchIds: [branchId] };
}

function resolveScopedRange(input: { from?: string; to?: string; branchId?: string }, scope: BranchScope): ScopedRange {
  const to = input.to ? new Date(`${input.to}T23:59:59+01:00`) : new Date();
  const from = input.from ? new Date(`${input.from}T00:00:00+01:00`) : new Date(to.getTime() - 29 * DAY);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime()) || from > to) {
    throw new ForbiddenError("The reporting period is invalid.", "INVALID_DATE", {
      description: "Dates must use YYYY-MM-DD and the start date must not be after the end date.",
      action: "Choose a valid reporting period and try again.",
    });
  }
  return {
    range: { from, to, branchId: input.branchId ?? null },
    scope: narrowScope(scope, input.branchId),
    requestedBranchId: input.branchId ?? null,
  };
}

function metadata(input: {
  sources: string[];
  scope: BranchScope;
  requestedBranchId?: string | null;
  generatedAt: Date;
  confidenceBps: number;
  limitations: string;
}) {
  const freshness = input.generatedAt.toISOString();
  return {
    dataSource: input.sources.join(" + "),
    dataSources: input.sources,
    freshness,
    generatedAt: freshness,
    freshnessDescription: "Live query over the recorded data available at generatedAt.",
    scope: {
      branchId: input.requestedBranchId ?? null,
      branchIds: input.scope.unrestricted ? [] : input.scope.branchIds,
      coverage: input.requestedBranchId ? "SINGLE_BRANCH" : input.scope.unrestricted ? "ALL_BRANCHES" : "ASSIGNED_BRANCHES",
    },
    confidenceBps: input.confidenceBps,
    confidence: input.confidenceBps >= 7500 ? "HIGH" : input.confidenceBps >= 4500 ? "MEDIUM" : "LOW",
    limitations: input.limitations,
  };
}

function paidOrderFilter(scope: BranchScope, from: Date, to: Date): SQL {
  return and(
    isNotNull(orders.paidAt),
    sql`${orders.status} not in ('CANCELLED', 'REFUNDED')`,
    gte(orders.paidAt, from),
    lte(orders.paidAt, to),
    branchCondition(orders.branchId, scope),
  )!;
}

function customerKeyExpression() {
  return sql<string>`coalesce(${orders.userId}::text, 'guest:' || lower(${orders.email}))`;
}

function money(minor: number, currency: string) {
  return formatMoney(minor, currency);
}

/* ───────────────────────────── Customer insight ───────────────────────────── */

/**
 * Portfolio mode (no customerId) summarises the customers who bought in the period. Customer mode
 * returns one registered customer's real order history. Both modes are branch-scoped and read-only.
 */
export async function getCustomerInsight(raw: unknown, actor: SessionUser) {
  if (!hasPermission(actor, "customers.view") && !hasPermission(actor, "customer_finance.view")) throw new ForbiddenError();
  const input = customerInsightSchema.parse(raw ?? {});
  const actorScope = await getBranchScope(actor);
  const scoped = resolveScopedRange(input, actorScope);
  const generatedAt = new Date();
  const baseCurrency = await getBaseCurrency();

  if (input.customerId) {
    const [customer] = await db
      .select({ id: users.id, name: users.name, email: users.email, phone: users.phone, createdAt: users.createdAt })
      .from(users)
      .where(and(eq(users.id, input.customerId), isNull(users.deletedAt)))
      .limit(1);
    if (!customer) throw new NotFoundError("Customer not found.", "CUSTOMER_NOT_FOUND");

    if (!scoped.scope.unrestricted) {
      const [activity] = await db
        .select({ id: orders.id })
        .from(orders)
        .where(and(eq(orders.userId, customer.id), branchCondition(orders.branchId, scoped.scope)))
        .limit(1);
      const [ledgerActivity] = activity ? [] : await db
        .select({ id: customerLedgerEntries.id })
        .from(customerLedgerEntries)
        .where(and(eq(customerLedgerEntries.customerId, customer.id), branchCondition(customerLedgerEntries.branchId, scoped.scope)))
        .limit(1);
      if (!activity && !ledgerActivity) throw new ForbiddenError("This customer has no records in your branch scope.", "BRANCH_ACCESS_DENIED");
    }

    const customerFilter = and(eq(orders.userId, customer.id), paidOrderFilter(scoped.scope, scoped.range.from, scoped.range.to));
    const [[summary], recentOrders, favouriteRows] = await Promise.all([
      db
        .select({
          orderCount: sql<number>`count(*)::int`,
          revenue: sql<number>`coalesce(sum(coalesce(${orders.baseTotal}, ${orders.total})), 0)::bigint`,
          averageOrderValue: sql<number>`coalesce(round(avg(coalesce(${orders.baseTotal}, ${orders.total}))), 0)::bigint`,
          firstOrderAt: sql<Date | null>`min(${orders.paidAt})`,
          lastOrderAt: sql<Date | null>`max(${orders.paidAt})`,
        })
        .from(orders)
        .where(customerFilter),
      db
        .select({
          number: orders.number,
          status: orders.status,
          total: orders.total,
          baseTotal: orders.baseTotal,
          currency: orders.currency,
          branchId: orders.branchId,
          paidAt: orders.paidAt,
          createdAt: orders.createdAt,
        })
        .from(orders)
        .where(and(eq(orders.userId, customer.id), branchCondition(orders.branchId, scoped.scope)))
        .orderBy(desc(orders.createdAt))
        .limit(10),
      db
        .select({
          productName: orderItems.productName,
          sku: orderItems.sku,
          units: sql<number>`sum(${orderItems.quantity})::int`,
          revenue: sql<number>`coalesce(sum(coalesce(${orderItems.baseUnitPrice}, ${orderItems.unitPrice}) * ${orderItems.quantity}), 0)::bigint`,
        })
        .from(orderItems)
        .innerJoin(orders, eq(orders.id, orderItems.orderId))
        .where(customerFilter)
        .groupBy(orderItems.productName, orderItems.sku)
        .orderBy(desc(sql`sum(${orderItems.quantity})`))
        .limit(5),
    ]);
    const orderCount = Number(summary?.orderCount ?? 0);
    const confidenceBps = orderCount >= 5 ? 8500 : orderCount > 0 ? 6500 : 1500;
    const result = {
      mode: "CUSTOMER" as const,
      period: describeRange(scoped.range),
      baseCurrency: baseCurrency.code,
      customer: {
        id: customer.id,
        name: customer.name,
        email: customer.email,
        phone: customer.phone,
        registeredAt: customer.createdAt,
      },
      metrics: {
        orderCount,
        revenue: Number(summary?.revenue ?? 0),
        averageOrderValue: Number(summary?.averageOrderValue ?? 0),
        firstOrderAt: summary?.firstOrderAt ?? null,
        lastOrderAt: summary?.lastOrderAt ?? null,
      },
      favouriteProducts: favouriteRows.map((row) => ({ ...row, units: Number(row.units), revenue: Number(row.revenue) })),
      recentOrders,
      ...metadata({
        sources: ["users", "orders", "order_items"],
        scope: scoped.scope,
        requestedBranchId: scoped.requestedBranchId,
        generatedAt,
        confidenceBps,
        limitations: "Registered-account history only; unlinked guest orders are not attributed to this customer. Revenue uses paid, non-cancelled orders in the selected branch scope. Historical figures do not predict future spending.",
      }),
      evidence: [
        `${orderCount} paid order(s) in scope.`,
        `${money(Number(summary?.revenue ?? 0), baseCurrency.code)} recorded revenue in scope.`,
        `${favouriteRows.length} product group(s) observed in this customer's paid orders.`,
      ],
      nextAuthorisedAction: "Open the customer's orders or CRM timeline to review the underlying records. No customer data is changed by this analysis.",
    };
    return result;
  }

  const [periodRows, sourceRows, productRows] = await Promise.all([
    db
      .select({
        key: customerKeyExpression(),
        userId: sql<string | null>`max(${orders.userId}::text)`,
        name: sql<string>`max(coalesce(${users.name}, ${orders.customerName}, 'Guest customer'))`,
        email: sql<string>`max(${orders.email})`,
        orderCount: sql<number>`count(*)::int`,
        revenue: sql<number>`coalesce(sum(coalesce(${orders.baseTotal}, ${orders.total})), 0)::bigint`,
        lastOrderAt: sql<Date | null>`max(${orders.paidAt})`,
      })
      .from(orders)
      .leftJoin(users, eq(users.id, orders.userId))
      .where(paidOrderFilter(scoped.scope, scoped.range.from, scoped.range.to))
      .groupBy(customerKeyExpression())
      .orderBy(desc(sql`sum(coalesce(${orders.baseTotal}, ${orders.total}))`))
      .limit(5000),
    db
      .select({
        source: orders.source,
        orderCount: sql<number>`count(*)::int`,
        revenue: sql<number>`coalesce(sum(coalesce(${orders.baseTotal}, ${orders.total})), 0)::bigint`,
      })
      .from(orders)
      .where(paidOrderFilter(scoped.scope, scoped.range.from, scoped.range.to))
      .groupBy(orders.source),
    db
      .select({
        productName: orderItems.productName,
        units: sql<number>`sum(${orderItems.quantity})::int`,
        revenue: sql<number>`coalesce(sum(coalesce(${orderItems.baseUnitPrice}, ${orderItems.unitPrice}) * ${orderItems.quantity}), 0)::bigint`,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orders.id, orderItems.orderId))
      .where(paidOrderFilter(scoped.scope, scoped.range.from, scoped.range.to))
      .groupBy(orderItems.productName)
      .orderBy(desc(sql`sum(${orderItems.quantity})`))
      .limit(5),
  ]);

  const keys = periodRows.map((row) => row.key);
  const firstOrderRows = keys.length
    ? await db
      .select({ key: customerKeyExpression(), firstOrderAt: sql<Date | null>`min(${orders.paidAt})` })
      .from(orders)
      .where(and(isNotNull(orders.paidAt), sql`${orders.status} not in ('CANCELLED', 'REFUNDED')`, inArray(customerKeyExpression(), keys), branchCondition(orders.branchId, scoped.scope)))
      .groupBy(customerKeyExpression())
    : [];
  const firstOrder = new Map(firstOrderRows.map((row) => [row.key, row.firstOrderAt]));
  const customers = periodRows.map((row) => {
    const first = firstOrder.get(row.key) ?? null;
    const orderCount = Number(row.orderCount);
    const revenue = Number(row.revenue);
    return {
      customerId: row.userId,
      name: row.name,
      email: row.email,
      orderCount,
      revenue,
      averageOrderValue: orderCount ? Math.round(revenue / orderCount) : 0,
      firstOrderAt: first,
      lastOrderAt: row.lastOrderAt,
      relationship: first && first >= scoped.range.from ? "NEW" : "RETURNING",
    };
  });
  const newCustomers = customers.filter((row) => row.relationship === "NEW").length;
  const returningCustomers = customers.length - newCustomers;
  const totalRevenue = customers.reduce((sum, row) => sum + row.revenue, 0);
  const totalOrders = customers.reduce((sum, row) => sum + row.orderCount, 0);
  const confidenceBps = totalOrders >= 20 ? 8500 : totalOrders >= 5 ? 6500 : totalOrders > 0 ? 4000 : 1000;
  return {
    mode: "PORTFOLIO" as const,
    period: describeRange(scoped.range),
    baseCurrency: baseCurrency.code,
    metrics: {
      activeCustomers: customers.length,
      registeredCustomers: customers.filter((row) => row.customerId).length,
      guestCustomers: customers.filter((row) => !row.customerId).length,
      newCustomers,
      returningCustomers,
      repeatRateBps: customers.length ? Math.round((returningCustomers / customers.length) * 10_000) : 0,
      orderCount: totalOrders,
      revenue: totalRevenue,
      averageOrderValue: totalOrders ? Math.round(totalRevenue / totalOrders) : 0,
    },
    topCustomers: customers.slice(0, 10),
    bySource: sourceRows.map((row) => ({ source: row.source, orderCount: Number(row.orderCount), revenue: Number(row.revenue) })),
    topProducts: productRows.map((row) => ({ productName: row.productName, units: Number(row.units), revenue: Number(row.revenue) })),
    ...metadata({
      sources: ["orders", "order_items", "users"],
      scope: scoped.scope,
      requestedBranchId: scoped.requestedBranchId,
      generatedAt,
      confidenceBps,
      limitations: "Customer identity is the linked account where present, otherwise the normalized guest email. Guest history can be split when different emails are used. Revenue is paid, non-cancelled order value in scope; this is not a churn forecast.",
    }),
    evidence: [
      `${customers.length} active customer identity(ies) and ${totalOrders} paid order(s) in scope.`,
      `${newCustomers} new and ${returningCustomers} returning customer(s), based on first recorded paid order.`,
      `${money(totalRevenue, baseCurrency.code)} recorded paid order revenue in scope.`,
    ],
    nextAuthorisedAction: "Review the CRM directory or individual order timelines for the underlying records. Marketing follow-up still requires the normal consent and frequency-cap checks.",
  };
}

/* ───────────────────────────── Credit exposure ───────────────────────────── */

/**
 * Branch-safe credit exposure from the immutable customer ledger. Restricted users receive only
 * balances recomputed from entries in their assigned branches; a caller-selected branch narrows
 * rather than widens that scope.
 */
export async function getCreditExposure(raw: unknown, actor: SessionUser) {
  if (!hasPermission(actor, "customer_finance.view") && !hasPermission(actor, "finance.view")) throw new ForbiddenError();
  const input = creditExposureSchema.parse(raw ?? {});
  const actorScope = await getBranchScope(actor);
  const scope = narrowScope(actorScope, input.branchId);
  const balanceScope: BranchScope = input.branchId ? { unrestricted: false, branchIds: [input.branchId] } : scope;
  const generatedAt = new Date();
  const baseCurrency = await getBaseCurrency();
  // Branch analytics use branch-attributed financial activity only. Treating unassigned ledger
  // rows as visible in every branch would duplicate network-wide exposure in each branch report.
  const strictBranch = !balanceScope.unrestricted;
  const customerIds = await scopedCustomerIds(scope, input.branchId, { includeUnassigned: !strictBranch });
  if (customerIds && !customerIds.length) {
    return emptyCreditExposure(scope, input.branchId ?? null, generatedAt, baseCurrency.code);
  }

  const conditions = [];
  if (customerIds) conditions.push(inArray(customerAccountBalances.customerId, customerIds));
  const rows = await db
    .select({
      customerId: customerAccountBalances.customerId,
      currency: customerAccountBalances.currency,
      cachedBalance: customerAccountBalances.currentBalance,
      name: users.name,
      email: users.email,
      facilityStatus: customerCreditProfiles.status,
      creditLimit: customerCreditProfiles.creditLimit,
      paymentTermsDays: customerCreditProfiles.paymentTermsDays,
    })
    .from(customerAccountBalances)
    .innerJoin(users, eq(users.id, customerAccountBalances.customerId))
    .leftJoin(customerCreditProfiles, eq(customerCreditProfiles.customerId, customerAccountBalances.customerId))
    .where(and(...conditions))
    .limit(5000);
  const ids = rows.map((row) => row.customerId);
  if (!ids.length) return emptyCreditExposure(scope, input.branchId ?? null, generatedAt, baseCurrency.code);

  const currencies = new Map(rows.map((row) => [row.customerId, row.currency]));
  const balanceOptions = { includeUnassigned: !strictBranch };
  const balances = await computeAccountBalanceMapTx(db, ids, currencies, balanceScope, balanceOptions);
  const statuses = await deriveStatusesForCustomers(ids, balances, balanceScope, balanceOptions);

  const visibleCharges = await db
    .select({
      id: customerLedgerEntries.id,
      customerId: customerLedgerEntries.customerId,
      dueAt: customerLedgerEntries.dueAt,
      occurredAt: customerLedgerEntries.occurredAt,
      debit: customerLedgerEntries.debit,
    })
    .from(customerLedgerEntries)
    .where(and(
      inArray(customerLedgerEntries.customerId, ids),
      inArray(customerLedgerEntries.type, ["CHARGE", "OPENING_BALANCE"]),
      sql`${customerLedgerEntries.debit} > 0`,
      branchCondition(customerLedgerEntries.branchId, balanceScope),
    ))
    .limit(20_000);
  const chargeIds = visibleCharges.map((charge) => charge.id);
  const [allocationRows, reversalRows] = await Promise.all([
    chargeIds.length
      ? db
        .select({ targetId: customerLedgerAllocations.targetEntryId, amount: sql<number>`coalesce(sum(${customerLedgerAllocations.amount}), 0)::bigint` })
        .from(customerLedgerAllocations)
        .where(inArray(customerLedgerAllocations.targetEntryId, chargeIds))
        .groupBy(customerLedgerAllocations.targetEntryId)
      : Promise.resolve([]),
    chargeIds.length
      ? db
        .select({ targetId: customerLedgerEntries.reversalOfId, amount: sql<number>`coalesce(sum(${customerLedgerEntries.debit} - ${customerLedgerEntries.credit}), 0)::bigint` })
        .from(customerLedgerEntries)
        .where(inArray(customerLedgerEntries.reversalOfId, chargeIds))
        .groupBy(customerLedgerEntries.reversalOfId)
      : Promise.resolve([]),
  ]);
  const allocated = new Map(allocationRows.map((row) => [row.targetId, Number(row.amount)]));
  const reversed = new Map(reversalRows.map((row) => [row.targetId, Number(row.amount)]));
  const now = Date.now();
  const aging = { current: 0, days1To30: 0, days31To60: 0, days61To90: 0, over90: 0 };
  const perCustomer = new Map<string, { open: number; overdue: number; oldestDueAt: Date | null }>();
  for (const charge of visibleCharges) {
    const open = Math.max(0, charge.debit - (allocated.get(charge.id) ?? 0) - (reversed.get(charge.id) ?? 0));
    if (open <= 0) continue;
    const entry = perCustomer.get(charge.customerId) ?? { open: 0, overdue: 0, oldestDueAt: null };
    entry.open += open;
    if (charge.dueAt && charge.dueAt.getTime() < now) {
      entry.overdue += open;
      const days = Math.floor((now - charge.dueAt.getTime()) / DAY);
      if (days <= 30) aging.days1To30 += open;
      else if (days <= 60) aging.days31To60 += open;
      else if (days <= 90) aging.days61To90 += open;
      else aging.over90 += open;
    } else {
      aging.current += open;
    }
    if (charge.dueAt && (!entry.oldestDueAt || charge.dueAt < entry.oldestDueAt)) entry.oldestDueAt = charge.dueAt;
    perCustomer.set(charge.customerId, entry);
  }

  const accounts = rows.map((row) => {
    const balance = balances.get(row.customerId);
    const outstanding = Math.max(0, balance?.currentBalance ?? 0);
    const approved = row.facilityStatus === "APPROVED";
    const creditLimit = approved ? Number(row.creditLimit ?? 0) : null;
    const charge = perCustomer.get(row.customerId);
    const limitExceeded = creditLimit != null && creditLimit > 0 && outstanding > creditLimit;
    return {
      customerId: row.customerId,
      name: row.name,
      email: row.email,
      status: statuses.get(row.customerId) ?? "NO_ACTIVITY",
      facilityStatus: row.facilityStatus ?? "NONE",
      paymentTermsDays: row.paymentTermsDays ?? null,
      creditLimit,
      outstanding,
      openInvoiceBalance: charge?.open ?? 0,
      overdue: charge?.overdue ?? 0,
      available: creditLimit != null ? Math.max(0, creditLimit - outstanding) : 0,
      utilisationBps: creditLimit && creditLimit > 0 ? Math.round((outstanding / creditLimit) * 10_000) : null,
      limitExceeded,
      oldestDueAt: charge?.oldestDueAt ?? null,
      lastEntryAt: balance?.lastEntryAt ?? null,
    };
  }).sort((a, b) => b.outstanding - a.outstanding || b.overdue - a.overdue);

  const withExposure = accounts.filter((account) => account.outstanding > 0 || account.overdue > 0 || account.limitExceeded);
  const totalOutstanding = accounts.reduce((sum, account) => sum + Math.max(0, account.outstanding), 0);
  const totalOverdue = accounts.reduce((sum, account) => sum + account.overdue, 0);
  const overLimit = accounts.filter((account) => account.limitExceeded).length;
  const approvedLimits = accounts.reduce((sum, account) => sum + (account.creditLimit ?? 0), 0);
  const approvedOutstanding = accounts.reduce((sum, account) => sum + (account.creditLimit != null ? account.outstanding : 0), 0);
  const confidenceBps = accounts.length >= 5 ? 9000 : accounts.length > 0 ? 7500 : 1000;
  return {
    baseCurrency: baseCurrency.code,
    metrics: {
      accountCount: accounts.length,
      accountsWithExposure: withExposure.length,
      totalOutstanding,
      totalOverdue,
      overLimitAccounts: overLimit,
      overdueAccountCount: accounts.filter((account) => account.status === "OVERDUE").length,
      approvedCreditLimit: approvedLimits,
      utilisationBps: approvedLimits > 0 ? Math.round((approvedOutstanding / approvedLimits) * 10_000) : null,
      availableHeadroom: accounts.reduce((sum, account) => sum + account.available, 0),
    },
    aging,
    accounts: withExposure.slice(0, 50),
    ...metadata({
      sources: ["customer_ledger_entries", "customer_ledger_allocations", "customer_account_balances", "customer_credit_profiles"],
      scope,
      requestedBranchId: input.branchId ?? null,
      generatedAt,
      confidenceBps,
      limitations: "Branch-scoped balances are recomputed from visible ledger entries and allocations. Open-invoice ageing uses recorded due dates; it is an exposure review, not a provision for doubtful debts or an automated credit decision.",
    }),
    evidence: [
      `${money(totalOutstanding, baseCurrency.code)} outstanding across ${withExposure.length} account(s) with exposure.`,
      `${money(totalOverdue, baseCurrency.code)} sits on open charges past their recorded due date.`,
      `${overLimit} account(s) exceed an approved credit limit.`,
    ],
    nextAuthorisedAction: "Open customer receivables to review the underlying invoices and allocations. Credit-limit changes require customer_finance.manage and independent review.",
  };
}

function emptyCreditExposure(scope: BranchScope, branchId: string | null, generatedAt: Date, currency: string) {
  return {
    baseCurrency: currency,
    metrics: { accountCount: 0, accountsWithExposure: 0, totalOutstanding: 0, totalOverdue: 0, overLimitAccounts: 0, overdueAccountCount: 0, approvedCreditLimit: 0, utilisationBps: null, availableHeadroom: 0 },
    aging: { current: 0, days1To30: 0, days31To60: 0, days61To90: 0, over90: 0 },
    accounts: [],
    ...metadata({
      sources: ["customer_ledger_entries", "customer_ledger_allocations", "customer_account_balances", "customer_credit_profiles"],
      scope,
      requestedBranchId: branchId,
      generatedAt,
      confidenceBps: 1000,
      limitations: "No customer ledger activity is visible in this branch scope, so there is no exposure to report.",
    }),
    evidence: ["No customer ledger activity is visible in this branch scope."],
    nextAuthorisedAction: "No collection action is suggested from this empty scope.",
  };
}

/* ───────────────────────────── Purchasing recommendations ───────────────────────────── */

/**
 * Advisory purchasing only. It ranks real stock and demand signals but never creates a
 * requisition or purchase order; the next authorised action is always a human review.
 */
export async function getPurchasingRecommendations(raw: unknown, actor: SessionUser) {
  if (!hasPermission(actor, "procurement.manage") && !hasPermission(actor, "procurement.approve") && !hasPermission(actor, "inventory.view") && !hasPermission(actor, "inventory.manage")) throw new ForbiddenError();
  const input = purchasingRecommendationSchema.parse(raw ?? {});
  const actorScope = await getBranchScope(actor);
  const scope = narrowScope(actorScope, input.branchId);
  const generatedAt = new Date();
  const to = generatedAt;
  const from = new Date(to.getTime() - (input.days - 1) * DAY);
  const baseCurrency = await getBaseCurrency();

  const [variants, demandRows, onOrderRows] = await Promise.all([
    db
      .select({
        variantId: productVariants.id,
        sku: productVariants.sku,
        variantName: productVariants.name,
        productName: sql<string>`p.name`,
        costPrice: productVariants.costPrice,
        onHand: sql<number>`coalesce(${inventory.onHand}, 0)::int`,
        reserved: sql<number>`coalesce(${inventory.reserved}, 0)::int`,
        reorderPoint: sql<number>`coalesce(${inventory.lowStockThreshold}, 5)::int`,
        reorderQuantity: sql<number>`coalesce(${inventory.reorderQuantity}, 20)::int`,
        supplierId: sql<string | null>`(select sp.supplier_id from ${supplierProducts} sp join ${suppliers} s on s.id = sp.supplier_id where sp.variant_id = ${productVariants.id} and s.is_active = true order by sp.is_preferred desc, sp.unit_cost asc limit 1)`,
        supplierName: sql<string | null>`(select s.name from ${supplierProducts} sp join ${suppliers} s on s.id = sp.supplier_id where sp.variant_id = ${productVariants.id} and s.is_active = true order by sp.is_preferred desc, sp.unit_cost asc limit 1)`,
        supplierUnitCost: sql<number | null>`(select sp.unit_cost from ${supplierProducts} sp join ${suppliers} s on s.id = sp.supplier_id where sp.variant_id = ${productVariants.id} and s.is_active = true order by sp.is_preferred desc, sp.unit_cost asc limit 1)`,
        supplierCurrency: sql<string | null>`(select sp.currency from ${supplierProducts} sp join ${suppliers} s on s.id = sp.supplier_id where sp.variant_id = ${productVariants.id} and s.is_active = true order by sp.is_preferred desc, sp.unit_cost asc limit 1)`,
        leadTimeDays: sql<number | null>`(select coalesce(sp.lead_time_days, s.lead_time_days) from ${supplierProducts} sp join ${suppliers} s on s.id = sp.supplier_id where sp.variant_id = ${productVariants.id} and s.is_active = true order by sp.is_preferred desc, sp.unit_cost asc limit 1)`,
      })
      .from(productVariants)
      .innerJoin(sql`products p`, sql`p.id = ${productVariants.productId} and p.deleted_at is null and p.status = 'ACTIVE'`)
      .leftJoin(inventory, eq(inventory.variantId, productVariants.id))
      .where(and(isNull(productVariants.deletedAt), eq(productVariants.isActive, true)))
      .limit(2000),
    db
      .select({
        variantId: orderItems.variantId,
        units: sql<number>`coalesce(sum(${orderItems.quantity}), 0)::int`,
        activeDays: sql<number>`count(distinct to_char(${orders.paidAt} at time zone 'Africa/Lagos', 'YYYY-MM-DD'))::int`,
      })
      .from(orderItems)
      .innerJoin(orders, eq(orders.id, orderItems.orderId))
      .where(and(paidOrderFilter(scope, from, to), isNotNull(orderItems.variantId)))
      .groupBy(orderItems.variantId),
    db
      .select({
        variantId: purchaseOrderItems.variantId,
        onOrder: sql<number>`coalesce(sum(${purchaseOrderItems.quantityOrdered} - ${purchaseOrderItems.quantityReceived} - ${purchaseOrderItems.quantityDamaged}), 0)::int`,
      })
      .from(purchaseOrderItems)
      .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderItems.purchaseOrderId))
      .where(and(
        inArray(purchaseOrders.status, ["SUBMITTED", "APPROVED", "PARTIALLY_RECEIVED"]),
        branchCondition(purchaseOrders.branchId, scope),
      ))
      .groupBy(purchaseOrderItems.variantId),
  ]);

  const demand = new Map(demandRows.map((row) => [row.variantId, { units: Number(row.units), activeDays: Number(row.activeDays) }]));
  const onOrder = new Map(onOrderRows.map((row) => [row.variantId, Number(row.onOrder)]));
  const recommendations = [];
  for (const variant of variants) {
    const available = Math.max(0, variant.onHand - variant.reserved);
    const sold = demand.get(variant.variantId)?.units ?? 0;
    const activeDays = demand.get(variant.variantId)?.activeDays ?? 0;
    const avgDaily = sold / input.days;
    const leadTimeDays = variant.leadTimeDays ?? 7;
    const incoming = onOrder.get(variant.variantId) ?? 0;
    const daysOfCover = avgDaily > 0 ? available / avgDaily : null;
    const needsReorder = available <= variant.reorderPoint || (daysOfCover != null && daysOfCover <= leadTimeDays);
    if (!needsReorder) continue;
    const demandDuringLeadAndReview = Math.ceil(avgDaily * (leadTimeDays + input.reviewDays));
    const target = Math.max(variant.reorderQuantity, demandDuringLeadAndReview + variant.reorderPoint);
    const suggestedQuantity = Math.max(1, target - available - incoming);
    const confidenceBps = Math.max(1000, Math.min(9000, 2500 + activeDays * 180 + (sold >= 20 ? 1500 : 0)));
    const unitCost = variant.supplierUnitCost && variant.supplierUnitCost > 0 ? variant.supplierUnitCost : variant.costPrice ?? 0;
    const costCurrency = variant.supplierUnitCost ? variant.supplierCurrency : baseCurrency.code;
    const canCompareCurrency = !costCurrency || costCurrency === baseCurrency.code;
    recommendations.push({
      variantId: variant.variantId,
      sku: variant.sku,
      product: variant.productName,
      variant: variant.variantName,
      available,
      onHand: variant.onHand,
      reserved: variant.reserved,
      onOrder: incoming,
      reorderPoint: variant.reorderPoint,
      soldInSample: sold,
      avgDailyUnits: Math.round(avgDaily * 100) / 100,
      daysOfCover: daysOfCover == null ? null : Math.round(daysOfCover * 10) / 10,
      leadTimeDays,
      suggestedQuantity,
      supplier: variant.supplierId ? { id: variant.supplierId, name: variant.supplierName } : null,
      estimatedUnitCost: canCompareCurrency && unitCost > 0 ? unitCost : null,
      estimatedCost: canCompareCurrency && unitCost > 0 ? unitCost * suggestedQuantity : null,
      costCurrency: canCompareCurrency ? baseCurrency.code : costCurrency,
      urgency: available === 0 ? "OUT_OF_STOCK" : daysOfCover != null && daysOfCover <= leadTimeDays ? "BELOW_LEAD_TIME" : "BELOW_THRESHOLD",
      confidenceBps,
      confidence: confidenceBps >= 7500 ? "HIGH" : confidenceBps >= 4500 ? "MEDIUM" : "LOW",
      evidence: [
        `${available} available (${variant.onHand} on hand, ${variant.reserved} reserved), ${incoming} on open purchase orders.`,
        `${sold} unit(s) sold over ${input.days} days across ${activeDays} active selling day(s).`,
        `Recorded lead time ${leadTimeDays} day(s); reorder threshold ${variant.reorderPoint}.`,
      ],
      limitations: "Demand is a historical average; promotions, stockouts, holidays and supplier delays are not forecast. Costs are current records, not supplier quotes.",
      nextAuthorisedAction: variant.supplierId
        ? "Review the evidence and create a purchase requisition if needed. A separate authorised approver must approve any purchase order."
        : "Link an active supplier, then review a purchase requisition. No automatic purchase is created.",
    });
  }
  recommendations.sort((a, b) => {
    const rank = { OUT_OF_STOCK: 0, BELOW_LEAD_TIME: 1, BELOW_THRESHOLD: 2 } as const;
    return rank[a.urgency as keyof typeof rank] - rank[b.urgency as keyof typeof rank] || (a.daysOfCover ?? 9999) - (b.daysOfCover ?? 9999);
  });
  const visible = recommendations.slice(0, input.limit);
  const knownCostTotal = visible.reduce((sum, row) => sum + (row.estimatedCost ?? 0), 0);
  return {
    advisory: true,
    period: describeRange({ from, to, branchId: input.branchId ?? null }),
    baseCurrency: baseCurrency.code,
    sampleDays: input.days,
    reviewDays: input.reviewDays,
    metrics: {
      candidates: recommendations.length,
      returned: visible.length,
      outOfStock: recommendations.filter((row) => row.urgency === "OUT_OF_STOCK").length,
      belowLeadTime: recommendations.filter((row) => row.urgency === "BELOW_LEAD_TIME").length,
      estimatedCostForReturned: knownCostTotal,
    },
    recommendations: visible,
    ...metadata({
      sources: ["orders", "order_items", "inventory", "product_variants", "supplier_products", "suppliers", "purchase_orders", "purchase_order_items"],
      scope,
      requestedBranchId: input.branchId ?? null,
      generatedAt,
      confidenceBps: visible.length ? Math.round(visible.reduce((sum, row) => sum + row.confidenceBps, 0) / visible.length) : 1000,
      limitations: "Inventory is a shared catalogue quantity; demand and open-purchase-order quantities are branch-scoped. Recommendations are historical-demand estimates, not supplier commitments, and never create spend automatically.",
    }),
    evidence: [
      `${recommendations.length} active variant(s) met the reorder rule from ${variants.length} tracked variant(s).`,
      `${demandRows.length} variant(s) had paid demand in the selected period.`,
      `${visible.length} recommendation(s) returned; estimated recorded cost ${money(knownCostTotal, baseCurrency.code)} where currency matches.`,
    ],
    nextAuthorisedAction: "Open purchase requisitions to review selected lines. Creating a requisition requires procurement.manage; approving a purchase order requires procurement.approve.",
  };
}
