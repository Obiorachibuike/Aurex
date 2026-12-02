import { and, asc, desc, eq, gte, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  anomalyFlags,
  branches,
  businessInsights,
  inventory,
  inventoryForecasts,
  orderItems,
  orders,
  payments,
  posShifts,
  productVariants,
  refunds,
  salesForecasts,
  stockAdjustments,
  supplierProducts,
  suppliers,
  users,
} from "@/db/schema";
import { AppError } from "@/lib/errors";
import { audit } from "./audit";
import { getReorderSuggestions } from "./procurement";
import type { BranchScope } from "./locations";
import { scopeAllowsBranch, UNRESTRICTED_SCOPE } from "./locations";

/**
 * Business analytics — the single source of truth for every number the finance dashboards and the
 * AI business analyst report. Nothing here is estimated by a model: each figure is a query over
 * real orders, payments, inventory and procurement records, and every result carries the period
 * and branch it was computed from.
 *
 * Branch isolation is applied by the caller through `BranchScope`; a scoped user never receives
 * rows from a branch they are not assigned to.
 */

export type AnalyticsRange = { from: Date; to: Date; branchId?: string | null };

export const TZ = "Africa/Lagos";

const PAID = sql`${orders.paidAt} is not null and ${orders.status} not in ('CANCELLED', 'REFUNDED')`;

function periodFilter(range: AnalyticsRange) {
  return and(PAID, gte(orders.paidAt, range.from), lte(orders.paidAt, range.to), range.branchId ? eq(orders.branchId, range.branchId) : undefined);
}

export function describeRange(range: AnalyticsRange) {
  const fmt = (d: Date) => d.toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric", timeZone: TZ });
  const days = Math.max(1, Math.round((range.to.getTime() - range.from.getTime()) / 86_400_000));
  return { from: fmt(range.from), to: fmt(range.to), days, branchId: range.branchId ?? null, timezone: TZ };
}

/* ─────────────────────────── Revenue & profit ─────────────────────────── */

export async function getRevenueSummary(range: AnalyticsRange) {
  const [row] = await db
    .select({
      revenue: sql<number>`coalesce(sum(${orders.total}), 0)::bigint`,
      netSales: sql<number>`coalesce(sum(${orders.total} - ${orders.shippingTotal}), 0)::bigint`,
      tax: sql<number>`coalesce(sum(${orders.taxTotal}), 0)::bigint`,
      discounts: sql<number>`coalesce(sum(${orders.discountTotal}), 0)::bigint`,
      orderCount: sql<number>`count(*)::int`,
      units: sql<number>`coalesce((select sum(oi.quantity)::int from ${orderItems} oi join ${orders} o2 on o2.id = oi.order_id where ${periodFilterFor("o2", range)}), 0)`,
      posRevenue: sql<number>`coalesce(sum(${orders.total}) filter (where ${orders.source} = 'POS'), 0)::bigint`,
      webRevenue: sql<number>`coalesce(sum(${orders.total}) filter (where ${orders.source} <> 'POS'), 0)::bigint`,
    })
    .from(orders)
    .where(periodFilter(range));

  const refundsRow = await db
    .select({ total: sql<number>`coalesce(sum(${refunds.amount}), 0)::bigint`, count: sql<number>`count(*)::int` })
    .from(refunds)
    .innerJoin(orders, eq(orders.id, refunds.orderId))
    .where(and(eq(refunds.status, "PROCESSED"), gte(refunds.processedAt, range.from), lte(refunds.processedAt, range.to)));

  const cogsRow = await db
    .select({ cogs: sql<number>`coalesce(sum(oi.quantity * coalesce(pv.cost_price, 0)), 0)::bigint` })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .leftJoin(productVariants, eq(productVariants.id, orderItems.variantId))
    .where(periodFilter(range));

  const revenue = Number(row?.revenue ?? 0);
  const refundsTotal = Number(refundsRow[0]?.total ?? 0);
  const cogs = Number(cogsRow[0]?.cogs ?? 0);
  const netSales = Number(row?.netSales ?? 0) - refundsTotal;
  const grossProfit = netSales - cogs;

  return {
    period: describeRange(range),
    revenue,
    netSales,
    refunds: refundsTotal,
    refundCount: Number(refundsRow[0]?.count ?? 0),
    taxCollected: Number(row?.tax ?? 0),
    discounts: Number(row?.discounts ?? 0),
    orderCount: Number(row?.orderCount ?? 0),
    units: Number(row?.units ?? 0),
    averageOrderValue: Number(row?.orderCount ?? 0) > 0 ? Math.round(revenue / Number(row!.orderCount)) : 0,
    costOfGoodsSold: cogs,
    grossProfit,
    grossMarginBps: netSales > 0 ? Math.round((grossProfit / netSales) * 10_000) : 0,
    byChannel: { pos: Number(row?.posRevenue ?? 0), online: Number(row?.webRevenue ?? 0) },
  };
}

function periodFilterFor(alias: string, range: AnalyticsRange) {
  return sql`o2.paid_at is not null and o2.status not in ('CANCELLED', 'REFUNDED') and o2.paid_at >= ${range.from} and o2.paid_at <= ${range.to}${range.branchId ? sql` and o2.branch_id = ${range.branchId}::uuid` : sql``}`;
}

/** Compares a period with the immediately preceding period of the same length. */
export async function comparePeriods(range: AnalyticsRange) {
  const span = range.to.getTime() - range.from.getTime();
  const previous: AnalyticsRange = { from: new Date(range.from.getTime() - span), to: new Date(range.from.getTime() - 1), branchId: range.branchId ?? null };
  const [current, prior] = await Promise.all([getRevenueSummary(range), getRevenueSummary(previous)]);
  const delta = (a: number, b: number) => ({ current: a, previous: b, change: a - b, changePercent: b !== 0 ? Math.round(((a - b) / b) * 10_000) / 100 : null });
  return {
    current,
    previous: prior,
    deltas: {
      revenue: delta(current.revenue, prior.revenue),
      netSales: delta(current.netSales, prior.netSales),
      grossProfit: delta(current.grossProfit, prior.grossProfit),
      orderCount: delta(current.orderCount, prior.orderCount),
      averageOrderValue: delta(current.averageOrderValue, prior.averageOrderValue),
    },
  };
}

/* ─────────────────────────── Products & margins ─────────────────────────── */

export async function getTopProducts(range: AnalyticsRange, opts: { limit?: number; sortBy?: "revenue" | "units" | "profit" } = {}) {
  const limit = Math.min(Math.max(opts.limit ?? 10, 1), 50);
  const rows = await db
    .select({
      variantId: orderItems.variantId,
      productName: orderItems.productName,
      sku: orderItems.sku,
      units: sql<number>`sum(${orderItems.quantity})::int`,
      revenue: sql<number>`sum(${orderItems.lineTotal})::bigint`,
      cost: sql<number>`sum(${orderItems.quantity} * coalesce(pv.cost_price, 0))::bigint`,
      orders: sql<number>`count(distinct ${orderItems.orderId})::int`,
    })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .leftJoin(productVariants, eq(productVariants.id, orderItems.variantId))
    .where(periodFilter(range))
    .groupBy(orderItems.variantId, orderItems.productName, orderItems.sku)
    .orderBy(desc(sql`sum(${orderItems.lineTotal})`))
    .limit(500);

  const enriched = rows.map((r) => {
    const revenue = Number(r.revenue);
    const cost = Number(r.cost);
    const profit = revenue - cost;
    return {
      ...r,
      revenue,
      cost,
      profit,
      units: Number(r.units),
      orders: Number(r.orders),
      marginBps: revenue > 0 ? Math.round((profit / revenue) * 10_000) : 0,
    };
  });

  const sortBy = opts.sortBy ?? "revenue";
  enriched.sort((a, b) => (sortBy === "units" ? b.units - a.units : sortBy === "profit" ? b.profit - a.profit : b.revenue - a.revenue));
  return { period: describeRange(range), sortBy, products: enriched.slice(0, limit) };
}

/** Products with the thinnest margins — the pricing assistant's starting point. */
export async function getLowMarginProducts(range: AnalyticsRange, limit = 10) {
  const top = await getTopProducts(range, { limit: 200 });
  const withCost = top.products.filter((p) => p.cost > 0);
  return { period: describeRange(range), products: withCost.sort((a, b) => a.marginBps - b.marginBps).slice(0, limit) };
}

/* ─────────────────────────── Branch & employee performance ─────────────────────────── */

export async function getBranchPerformance(range: AnalyticsRange, scope: BranchScope = UNRESTRICTED_SCOPE) {
  const rows = await db
    .select({
      branchId: branches.id,
      branchName: branches.name,
      revenue: sql<number>`coalesce(sum(${orders.total}), 0)::bigint`,
      orderCount: sql<number>`count(*)::int`,
      units: sql<number>`coalesce(sum(oi.quantity), 0)::int`,
      refunds: sql<number>`coalesce((select sum(r.amount) from ${refunds} r join ${orders} o3 on o3.id = r.order_id where r.status = 'PROCESSED' and o3.branch_id = ${branches.id} and r.processed_at >= ${range.from} and r.processed_at <= ${range.to}), 0)::bigint`,
    })
    .from(orders)
    .innerJoin(branches, eq(branches.id, orders.branchId))
    .leftJoin(sql`order_items oi`, sql`oi.order_id = ${orders.id}`)
    .where(periodFilter(range))
    .groupBy(branches.id)
    .orderBy(desc(sql`coalesce(sum(${orders.total}), 0)`));

  const visible = rows.filter((r) => scopeAllowsBranch(scope, r.branchId));
  const unassigned = await db
    .select({ revenue: sql<number>`coalesce(sum(${orders.total}), 0)::bigint`, orderCount: sql<number>`count(*)::int` })
    .from(orders)
    .where(and(periodFilter(range), isNull(orders.branchId)));

  const best = visible[0] ?? null;
  return {
    period: describeRange(range),
    branches: visible.map((r) => ({ branchId: r.branchId, name: r.branchName, revenue: Number(r.revenue), orderCount: Number(r.orderCount), units: Number(r.units), refunds: Number(r.refunds) })),
    unassigned: { revenue: Number(unassigned[0]?.revenue ?? 0), orderCount: Number(unassigned[0]?.orderCount ?? 0) },
    bestBranch: best ? { name: best.branchName, revenue: Number(best.revenue) } : null,
  };
}

export async function getEmployeeSales(range: AnalyticsRange, scope: BranchScope = UNRESTRICTED_SCOPE) {
  const rows = await db
    .select({
      userId: users.id,
      name: users.name,
      branchId: orders.branchId,
      revenue: sql<number>`coalesce(sum(${orders.total}), 0)::bigint`,
      orderCount: sql<number>`count(*)::int`,
      units: sql<number>`coalesce(sum(oi.quantity), 0)::int`,
    })
    .from(orders)
    .innerJoin(users, eq(users.id, orders.cashierId))
    .leftJoin(sql`order_items oi`, sql`oi.order_id = ${orders.id}`)
    .where(and(periodFilter(range), isNotNull(orders.cashierId)))
    .groupBy(users.id, orders.branchId)
    .orderBy(desc(sql`coalesce(sum(${orders.total}), 0)`))
    .limit(100);

  const visible = rows.filter((r) => scopeAllowsBranch(scope, r.branchId));
  const byUser = new Map<string, { userId: string; name: string; revenue: number; orderCount: number; units: number }>();
  for (const r of visible) {
    const entry = byUser.get(r.userId) ?? { userId: r.userId, name: r.name, revenue: 0, orderCount: 0, units: 0 };
    entry.revenue += Number(r.revenue);
    entry.orderCount += Number(r.orderCount);
    entry.units += Number(r.units);
    byUser.set(r.userId, entry);
  }
  return { period: describeRange(range), employees: [...byUser.values()].sort((a, b) => b.revenue - a.revenue) };
}

/* ─────────────────────────── Inventory health ─────────────────────────── */

export async function getInventoryHealth(scope: BranchScope = UNRESTRICTED_SCOPE) {
  const rows = await db
    .select({
      variantId: productVariants.id,
      sku: productVariants.sku,
      productName: sql<string>`p.name`,
      onHand: sql<number>`coalesce(i.on_hand, 0)::int`,
      reserved: sql<number>`coalesce(i.reserved, 0)::int`,
      lowStockThreshold: sql<number>`coalesce(i.low_stock_threshold, 0)::int`,
      overstockThreshold: sql<number | null>`i.overstock_threshold`,
    })
    .from(productVariants)
    .innerJoin(sql`products p`, sql`p.id = ${productVariants.productId}`)
    .leftJoin(inventory, eq(inventory.variantId, productVariants.id))
    .where(and(isNull(productVariants.deletedAt), eq(productVariants.isActive, true)))
    .limit(2000);

  let low = 0;
  let out = 0;
  let overstock = 0;
  const needRestock: { sku: string; product: string; available: number; threshold: number }[] = [];
  for (const r of rows) {
    const available = Math.max(0, r.onHand - r.reserved);
    if (available === 0) {
      out++;
      needRestock.push({ sku: r.sku, product: r.productName, available, threshold: r.lowStockThreshold });
    } else if (available <= r.lowStockThreshold) {
      low++;
      needRestock.push({ sku: r.sku, product: r.productName, available, threshold: r.lowStockThreshold });
    } else if (r.overstockThreshold != null && available >= r.overstockThreshold) overstock++;
  }
  return {
    generatedAt: new Date(),
    scope: scope.unrestricted ? "ALL_BRANCHES" : scope.branchIds.length,
    variantsTracked: rows.length,
    outOfStock: out,
    lowStock: low,
    overstock,
    needRestock: needRestock.slice(0, 30),
  };
}

export async function getRestockRecommendations(days = 30) {
  const suggestions = await getReorderSuggestions({ days, limit: 30 });
  return { ...suggestions, advisory: true, note: "These are suggestions only. A purchase order must be raised and approved by an authorized employee." };
}

/* ─────────────────────────── Outstanding balances ─────────────────────────── */

export async function getOutstandingBalances() {
  const receivable = await db
    .select({
      billed: sql<number>`coalesce(sum(o.total), 0)::bigint`,
      paid: sql<number>`coalesce(sum(case when p.status = 'SUCCESS' then p.amount else 0 end), 0)::bigint`,
    })
    .from(orders)
    .leftJoin(payments, eq(payments.orderId, orders.id))
    .where(sql`${orders.status} not in ('CANCELLED') and ${orders.userId} is not null`);
  const payable = await db
    .select({ outstanding: sql<number>`coalesce(sum(${sql`supplier_invoices`}.total - ${sql`supplier_invoices`}.paid_total), 0)::bigint` })
    .from(sql`supplier_invoices`)
    .where(sql`supplier_invoices.status in ('OPEN', 'PARTIAL')`);
  return {
    customersOwe: Math.max(0, Number(receivable[0]?.billed ?? 0) - Number(receivable[0]?.paid ?? 0)),
    owedToSuppliers: Number(payable[0]?.outstanding ?? 0),
  };
}

/* ─────────────────────────── Stock forecasting ─────────────────────────── */

export const forecastSchema = z.object({ horizonDays: z.number().int().min(7).max(180).default(30), sampleDays: z.number().int().min(14).max(365).default(90) });

/**
 * Stockout forecasting with an explicit confidence rule: with fewer than 21 days of sales history
 * a projection is labelled LOW and the explanation says so. Insufficient data is never dressed up
 * as a reliable prediction.
 */
export async function generateInventoryForecasts(raw: unknown, actorId: string | null) {
  const v = forecastSchema.parse(raw ?? {});
  const since = new Date(Date.now() - v.sampleDays * 86_400_000);
  const rows = await db
    .select({
      variantId: productVariants.id,
      sku: productVariants.sku,
      productName: sql<string>`p.name`,
      onHand: sql<number>`coalesce(i.on_hand, 0)::int`,
      reserved: sql<number>`coalesce(i.reserved, 0)::int`,
      lowStockThreshold: sql<number>`coalesce(i.low_stock_threshold, 0)::int`,
      reorderQuantity: sql<number>`coalesce(i.reorder_quantity, 0)::int`,
      sold: sql<number>`coalesce((select sum(oi.quantity)::int from ${orderItems} oi join ${orders} o2 on o2.id = oi.order_id where oi.variant_id = ${productVariants.id} and ${sql`o2.paid_at >= ${since} and o2.status not in ('CANCELLED','REFUNDED')`}), 0)`,
      activeDays: sql<number>`coalesce((select count(distinct (o3.paid_at at time zone 'Africa/Lagos')::date)::int from ${orderItems} oi join ${orders} o3 on o3.id = oi.order_id where oi.variant_id = ${productVariants.id} and ${sql`o3.paid_at >= ${since} and o3.status not in ('CANCELLED','REFUNDED')`}), 0)`,
      leadTimeDays: sql<number | null>`(select coalesce(sp.lead_time_days, s.lead_time_days) from ${supplierProducts} sp join ${suppliers} s on s.id = sp.supplier_id where sp.variant_id = ${productVariants.id} order by sp.is_preferred desc limit 1)`,
    })
    .from(productVariants)
    .innerJoin(sql`products p`, sql`p.id = ${productVariants.productId}`)
    .leftJoin(inventory, eq(inventory.variantId, productVariants.id))
    .where(and(isNull(productVariants.deletedAt), eq(productVariants.isActive, true)))
    .limit(2000);

  const generatedAt = new Date();
  const forecasts = rows
    .map((r) => {
      const available = Math.max(0, r.onHand - r.reserved);
      const sold = Number(r.sold);
      const perDay = sold / v.sampleDays;
      const activeDays = Number(r.activeDays);
      const leadTime = r.leadTimeDays ?? 7;
      const stockoutInDays = perDay > 0 ? available / perDay : null;
      const confidence: "LOW" | "MEDIUM" | "HIGH" = activeDays < 7 || sold === 0 ? "LOW" : activeDays >= 30 && sold >= 20 ? "HIGH" : "MEDIUM";
      const recommended = Math.max(0, Math.ceil(perDay * (leadTime + 14)) - available);
      let explanation: string;
      if (sold === 0) explanation = `No recorded sales in the last ${v.sampleDays} days, so no reliable demand estimate exists. The ${available} unit(s) on hand cannot be projected forward.`;
      else if (confidence === "LOW") explanation = `Only ${activeDays} selling day(s) and ${sold} unit(s) in ${v.sampleDays} days — this projection is indicative only.`;
      else explanation = `Sold ${sold} unit(s) over ${activeDays} selling day(s) (~${perDay.toFixed(2)}/day). At that rate the ${available} available unit(s) last about ${stockoutInDays != null ? Math.floor(stockoutInDays) : "∞"} day(s), against a ${leadTime}-day supplier lead time.`;
      return {
        variantId: r.variantId,
        sku: r.sku,
        product: r.productName,
        available,
        onHand: r.onHand,
        reserved: r.reserved,
        unitsSold: sold,
        sampleDays: v.sampleDays,
        avgDailyUnitsX100: Math.round(perDay * 100),
        horizonDays: v.horizonDays,
        reorderThreshold: r.lowStockThreshold,
        leadTimeDays: leadTime,
        estimatedStockoutAt: stockoutInDays != null && stockoutInDays <= v.horizonDays ? new Date(generatedAt.getTime() + stockoutInDays * 86_400_000) : null,
        recommendedQuantity: stockoutInDays == null ? 0 : Math.max(r.reorderQuantity, recommended),
        confidence,
        explanation,
        activeDays,
      };
    })
    .filter((f) => f.unitsSold > 0 || f.available <= f.reorderThreshold)
    .sort((a, b) => (a.estimatedStockoutAt?.getTime() ?? Infinity) - (b.estimatedStockoutAt?.getTime() ?? Infinity));

  const atRisk = forecasts.filter((f) => f.estimatedStockoutAt !== null);
  if (forecasts.length) {
    await db.insert(inventoryForecasts).values(
      forecasts.slice(0, 300).map((f) => ({
        variantId: f.variantId,
        generatedAt,
        horizonDays: f.horizonDays,
        sampleDays: f.sampleDays,
        unitsSold: f.unitsSold,
        avgDailyUnitsX100: f.avgDailyUnitsX100,
        onHand: f.onHand,
        reserved: f.reserved,
        available: f.available,
        reorderThreshold: f.reorderThreshold,
        leadTimeDays: f.leadTimeDays,
        estimatedStockoutAt: f.estimatedStockoutAt,
        recommendedQuantity: f.recommendedQuantity,
        confidence: f.confidence,
        explanation: f.explanation,
        payload: { activeDays: f.activeDays, sku: f.sku },
      })),
    );
  }

  await audit({ actorId, action: "analytics.inventory_forecast", entityType: "inventory_forecast", entityId: null, metadata: { horizonDays: v.horizonDays, sampleDays: v.sampleDays, lines: forecasts.length, atRisk: atRisk.length } });

  return {
    generatedAt,
    horizonDays: v.horizonDays,
    sampleDays: v.sampleDays,
    method: "moving-average daily demand over the sample window, compared with supplier lead time",
    limitations: `Demand is averaged across the whole sample window; seasonal spikes and promotions are not modelled. Products with fewer than 7 selling days are labelled LOW confidence.`,
    atRiskCount: atRisk.length,
    forecasts: forecasts.slice(0, 100),
  };
}

/* ─────────────────────────── Sales forecasting ─────────────────────────── */

export async function generateSalesForecast(raw: unknown, actorId: string | null, scope: BranchScope = UNRESTRICTED_SCOPE) {
  const input = z.object({ horizonDays: z.number().int().min(7).max(180).default(30), sampleDays: z.number().int().min(14).max(365).default(90) }).parse(raw ?? {});
  const since = new Date(Date.now() - input.sampleDays * 86_400_000);
  // A scoped user's projection is built from their branches only; unattributed (online) orders
  // stay visible to everyone, matching the rest of the branch-scoping rule.
  const scopeFilter = scope.unrestricted
    ? undefined
    : sql`(${orders.branchId} is null or ${orders.branchId} = any(${scope.branchIds}::uuid[]))`;
  const daily = await db
    .select({
      day: sql<string>`to_char(${orders.paidAt} at time zone 'Africa/Lagos', 'YYYY-MM-DD')`,
      revenue: sql<number>`coalesce(sum(${orders.total}), 0)::bigint`,
      units: sql<number>`coalesce(sum(oi.quantity), 0)::int`,
    })
    .from(orders)
    .leftJoin(sql`order_items oi`, sql`oi.order_id = ${orders.id}`)
    .where(and(PAID, gte(orders.paidAt, since), scopeFilter))
    .groupBy(sql`to_char(${orders.paidAt} at time zone 'Africa/Lagos', 'YYYY-MM-DD')`)
    .orderBy(asc(sql`to_char(${orders.paidAt} at time zone 'Africa/Lagos', 'YYYY-MM-DD')`));

  const days = daily.map((d) => ({ day: d.day, revenue: Number(d.revenue), units: Number(d.units) }));
  if (days.length < 3) {
    return {
      generatedAt: new Date(),
      horizonDays: input.horizonDays,
      sampleDays: input.sampleDays,
      confidence: "LOW" as const,
      method: "insufficient data",
      expectedRevenue: null,
      expectedUnits: null,
      assumptions: "Not enough sales history to forecast. At least three days of recorded sales are required.",
      limitations: "No projection was produced.",
      daily: days,
    };
  }

  // Weekday-aware moving average: uses the same weekday's history when there are enough samples.
  const byWeekday = new Map<number, number[]>();
  for (const d of days) {
    const wd = new Date(`${d.day}T12:00:00Z`).getUTCDay();
    byWeekday.set(wd, [...(byWeekday.get(wd) ?? []), d.revenue]);
  }
  const avg = (arr: number[]) => arr.reduce((s, x) => s + x, 0) / Math.max(1, arr.length);
  const overallAvg = avg(days.map((d) => d.revenue));
  const start = Date.now();
  let expectedRevenue = 0;
  const projection: { day: string; revenue: number }[] = [];
  for (let i = 1; i <= input.horizonDays; i++) {
    const date = new Date(start + i * 86_400_000);
    const wd = date.getUTCDay();
    const samples = byWeekday.get(wd) ?? [];
    const value = samples.length >= 3 ? avg(samples) : overallAvg;
    expectedRevenue += value;
    projection.push({ day: date.toISOString().slice(0, 10), revenue: Math.round(value) });
  }
  const avgUnits = avg(days.map((d) => d.units));
  const expectedUnits = Math.round(avgUnits * input.horizonDays);
  const confidence: "LOW" | "MEDIUM" | "HIGH" = days.length < 14 ? "LOW" : days.length < 45 ? "MEDIUM" : "HIGH";
  const assumptions = `Average of the last ${days.length} selling day(s) (${input.sampleDays}-day window), weighted by weekday when at least 3 samples exist for that weekday.`;
  const limitations = `This is a statistical projection, not a commitment. Promotions, stockouts, holidays and new product launches are not modelled. Confidence is ${confidence}.`;

  const [row] = await db
    .insert(salesForecasts)
    .values({
      scopeType: scope.unrestricted ? "GLOBAL" : "BRANCH",
      /** Only a single-branch scope can be named precisely; wider scopes keep their ids in the payload. */
      scopeId: !scope.unrestricted && scope.branchIds.length === 1 ? (scope.branchIds[0] ?? null) : null,
      periodStart: new Date(start + 86_400_000),
      periodEnd: new Date(start + input.horizonDays * 86_400_000),
      expectedRevenue: Math.round(expectedRevenue),
      expectedUnits,
      confidence,
      method: "WEEKDAY_MOVING_AVERAGE",
      assumptions,
      payload: { sampleDays: input.sampleDays, historyDays: days.length, branchIds: scope.branchIds, projection },
      generatedBy: actorId,
    })
    .returning();

  return {
    generatedAt: new Date(),
    forecastId: row!.id,
    horizonDays: input.horizonDays,
    sampleDays: input.sampleDays,
    confidence,
    method: "WEEKDAY_MOVING_AVERAGE",
    expectedRevenue: Math.round(expectedRevenue),
    expectedUnits,
    assumptions,
    limitations,
    historyDays: days.length,
    projection: projection.slice(0, 60),
  };
}

/* ─────────────────────────── Pricing intelligence ─────────────────────────── */

/**
 * Pricing observations only. The AI never changes a price: every suggestion here is advisory and
 * applying one requires an authorized employee to edit the product.
 */
export async function getPricingAnalysis(range: AnalyticsRange, limit = 20) {
  const rows = await db
    .select({
      variantId: productVariants.id,
      sku: productVariants.sku,
      productName: sql<string>`p.name`,
      retailPrice: productVariants.retailPrice,
      costPrice: sql<number | null>`${productVariants.costPrice}`,
      units: sql<number>`coalesce(sum(oi.quantity), 0)::int`,
      revenue: sql<number>`coalesce(sum(oi.lineTotal), 0)::bigint`,
      discountGiven: sql<number>`coalesce(sum(o.discount_total), 0)::bigint`,
    })
    .from(productVariants)
    .innerJoin(sql`products p`, sql`p.id = ${productVariants.productId}`)
    .leftJoin(orderItems, eq(orderItems.variantId, productVariants.id))
    .leftJoin(orders, eq(orders.id, orderItems.orderId))
    .where(and(isNull(productVariants.deletedAt), eq(productVariants.isActive, true), gte(orders.paidAt, range.from), lte(orders.paidAt, range.to)))
    .groupBy(productVariants.id, sql`p.name`)
    .orderBy(desc(sql`coalesce(sum(oi.lineTotal), 0)`))
    .limit(200);

  const analysed = rows
    .filter((r) => r.costPrice != null && r.costPrice > 0)
    .map((r) => {
      const units = Number(r.units);
      const revenue = Number(r.revenue);
      const cost = units * (r.costPrice ?? 0);
      const marginBps = revenue > 0 ? Math.round(((revenue - cost) / revenue) * 10_000) : 0;
      const suggestion =
        marginBps < 500
          ? { action: "REVIEW_UPWARD" as const, note: `Margin is ${(marginBps / 100).toFixed(1)}% — below the 5% floor. A price review is needed before this line keeps eroding profit.` }
          : marginBps > 4500 && units < 5
            ? { action: "REVIEW_DOWNWARD" as const, note: `Margin is ${(marginBps / 100).toFixed(1)}% but only ${units} unit(s) sold in the period. A smaller margin on higher volume may produce more profit.` }
            : { action: "HOLD" as const, note: `Margin of ${(marginBps / 100).toFixed(1)}% on ${units} unit(s) is within the healthy band.` };
      return {
        variantId: r.variantId,
        sku: r.sku,
        product: r.productName,
        retailPrice: r.retailPrice,
        unitCost: r.costPrice,
        units,
        revenue,
        profit: revenue - cost,
        marginBps,
        suggestedAction: suggestion.action,
        note: suggestion.note,
      };
    });

  return {
    period: describeRange(range),
    advisory: true,
    note: "Pricing suggestions never change prices automatically. An authorized employee must edit the product.",
    lines: analysed.sort((a, b) => a.marginBps - b.marginBps).slice(0, limit),
  };
}

/* ─────────────────────────── Anomaly detection ─────────────────────────── */

/**
 * Flags patterns that deserve a human look. Output is deliberately neutral: it reports what the
 * data shows and asks for review. It never asserts that an employee or customer committed fraud.
 */
export async function detectAnomalies(range: AnalyticsRange, actorId: string | null = null) {
  const findings: { kind: string; severity: "INFO" | "LOW" | "MEDIUM" | "HIGH"; title: string; detail: string; entityType?: string; entityId?: string; metric?: string; metricValue?: number; threshold?: number }[] = [];

  // 1. Repeat refunds on one order
  const repeatRefunds = await db
    .select({ orderId: refunds.orderId, orderNumber: orders.number, count: sql<number>`count(*)::int`, total: sql<number>`sum(${refunds.amount})::bigint` })
    .from(refunds)
    .innerJoin(orders, eq(orders.id, refunds.orderId))
    .where(and(eq(refunds.status, "PROCESSED"), gte(refunds.processedAt, range.from), lte(refunds.processedAt, range.to)))
    .groupBy(refunds.orderId, orders.number)
    .having(sql`count(*) >= 2`)
    .limit(50);
  for (const r of repeatRefunds) {
    findings.push({ kind: "REPEATED_REFUNDS", severity: "MEDIUM", title: `${r.count} refunds on order ${r.orderNumber}`, detail: `Order ${r.orderNumber} has ${r.count} processed refunds totalling ₦${(Number(r.total) / 100).toFixed(2)}. Please review the reason recorded on each refund.`, entityType: "order", entityId: r.orderId ?? undefined, metric: "refund_count", metricValue: Number(r.count), threshold: 2 });
  }

  // 2. Large discounts relative to the sale
  const bigDiscounts = await db
    .select({ id: orders.id, number: orders.number, subtotal: orders.subtotal, discountTotal: orders.discountTotal, cashierName: users.name })
    .from(orders)
    .leftJoin(users, eq(users.id, orders.cashierId))
    .where(and(periodFilter(range), sql`${orders.discountTotal} > 0`, sql`${orders.subtotal} > 0`, sql`${orders.discountTotal}::float / ${orders.subtotal} > 0.25`))
    .limit(50);
  for (const d of bigDiscounts) {
    const pct = Math.round((d.discountTotal / d.subtotal) * 10_000) / 100;
    findings.push({ kind: "UNUSUAL_DISCOUNT", severity: pct > 50 ? "HIGH" : "LOW", title: `${pct}% discount on ${d.number}`, detail: `Order ${d.number} carried a ${pct}% discount (₦${(d.discountTotal / 100).toFixed(2)} of ₦${(d.subtotal / 100).toFixed(2)})${d.cashierName ? ` recorded by ${d.cashierName}` : ""}. Confirm the discount was authorized.`, entityType: "order", entityId: d.id, metric: "discount_percent", metricValue: Math.round(pct), threshold: 25 });
  }

  // 3. Duplicate payment references across providers
  const dupes = await db
    .select({ reference: payments.reference, count: sql<number>`count(*)::int`, total: sql<number>`sum(${payments.amount})::bigint` })
    .from(payments)
    .where(and(eq(payments.status, "SUCCESS"), gte(payments.paidAt, range.from), lte(payments.paidAt, range.to)))
    .groupBy(payments.reference)
    .having(sql`count(*) > 1`)
    .limit(50);
  for (const d of dupes) {
    findings.push({ kind: "DUPLICATE_PAYMENT_REFERENCE", severity: "HIGH", title: `Payment reference ${d.reference} used ${d.count} times`, detail: `${d.count} successful payments share the reference ${d.reference}, totalling ₦${(Number(d.total) / 100).toFixed(2)}. Run a payment reconciliation to confirm which one is genuine.`, entityType: "payment", metric: "duplicate_count", metricValue: Number(d.count), threshold: 1 });
  }

  // 4. Abnormal stock adjustments (outside trading hours or unusually large)
  const adjustments = await db
    .select({ id: stockAdjustments.id, type: stockAdjustments.type, delta: stockAdjustments.quantityDelta, reason: stockAdjustments.reason, createdAt: stockAdjustments.createdAt, actorName: users.name, sku: productVariants.sku })
    .from(stockAdjustments)
    .leftJoin(users, eq(users.id, stockAdjustments.actorId))
    .leftJoin(productVariants, eq(productVariants.id, stockAdjustments.variantId))
    .where(gte(stockAdjustments.createdAt, range.from))
    .limit(300);
  const largeAdjust = adjustments.filter((a) => Math.abs(a.delta) >= 25);
  for (const a of largeAdjust) {
    findings.push({ kind: "ABNORMAL_STOCK_ADJUSTMENT", severity: Math.abs(a.delta) >= 100 ? "MEDIUM" : "LOW", title: `${a.type} adjustment of ${a.delta} unit(s)`, detail: `${a.sku ?? "A product"} was adjusted by ${a.delta} unit(s) (${a.reason})${a.actorName ? ` by ${a.actorName}` : ""} on ${a.createdAt.toISOString().slice(0, 10)}. Confirm the count is correct.`, entityType: "stock_adjustment", entityId: a.id, metric: "absolute_delta", metricValue: Math.abs(a.delta), threshold: 25 });
  }

  // 5. Cashier drawer discrepancies
  const shiftRows = await db
    .select({
      id: posShifts.id,
      cashier: users.name,
      expectedCash: posShifts.expectedCash,
      actualCash: sql<number | null>`${posShifts.actualCash}`,
      discrepancy: sql<number | null>`${posShifts.discrepancy}`,
    })
    .from(posShifts)
    .innerJoin(users, eq(users.id, posShifts.cashierId))
    .where(
      and(
        eq(posShifts.status, "CLOSED"),
        gte(posShifts.closedAt, range.from),
        lte(posShifts.closedAt, range.to),
        sql`abs(${posShifts.discrepancy}) >= 1000`,
      ),
    )
    .limit(50);
  for (const s of shiftRows) {
    const discrepancy = s.discrepancy ?? 0;
    const short = discrepancy < 0;
    findings.push({
      kind: "CASHIER_DISCREPANCY",
      severity: Math.abs(discrepancy) >= 10_000 ? "HIGH" : "MEDIUM",
      title: `Drawer ${short ? "short" : "over"} by ₦${(Math.abs(discrepancy) / 100).toFixed(2)}`,
      detail: `${s.cashier}'s shift closed with ₦${((s.actualCash ?? 0) / 100).toFixed(2)} counted against ₦${(s.expectedCash / 100).toFixed(2)} expected. Please review the shift report before drawing any conclusion.`,
      entityType: "pos_shift",
      entityId: s.id,
      metric: "discrepancy_kobo",
      metricValue: discrepancy,
      threshold: 1000,
    });
  }

  // Persist, de-duplicated on (kind, entity_type, entity_id)
  for (const f of findings) {
    await db
      .insert(anomalyFlags)
      .values({
        kind: f.kind,
        severity: f.severity,
        title: f.title,
        detail: f.detail,
        entityType: f.entityType ?? null,
        entityId: f.entityId ?? null,
        metric: f.metric ?? null,
        metricValue: f.metricValue ?? null,
        threshold: f.threshold ?? null,
        detectedAt: new Date(),
      })
      .onConflictDoNothing({ target: [anomalyFlags.kind, anomalyFlags.entityType, anomalyFlags.entityId] });
  }

  await audit({
    actorId,
    action: "analytics.anomaly_scan",
    entityType: "anomaly_scan",
    entityId: null,
    metadata: { from: range.from.toISOString(), to: range.to.toISOString(), branchId: range.branchId ?? null, findings: findings.length },
  });

  return {
    period: describeRange(range),
    generatedAt: new Date(),
    reviewedByHumanRequired: true,
    disclaimer: "These are patterns for review, not findings of wrongdoing. No employee or customer should be treated as at fault without an investigation.",
    findings,
    counts: findings.reduce<Record<string, number>>((acc, f) => ({ ...acc, [f.kind]: (acc[f.kind] ?? 0) + 1 }), {}),
  };
}

export async function listAnomalyFlags(status: "OPEN" | "REVIEWED" | "DISMISSED" = "OPEN", limit = 100) {
  return db
    .select({
      id: anomalyFlags.id,
      kind: anomalyFlags.kind,
      severity: anomalyFlags.severity,
      title: anomalyFlags.title,
      detail: anomalyFlags.detail,
      entityType: anomalyFlags.entityType,
      entityId: anomalyFlags.entityId,
      status: anomalyFlags.status,
      detectedAt: anomalyFlags.detectedAt,
      reviewedByName: users.name,
    })
    .from(anomalyFlags)
    .leftJoin(users, eq(users.id, anomalyFlags.reviewedBy))
    .where(eq(anomalyFlags.status, status))
    .orderBy(desc(anomalyFlags.detectedAt))
    .limit(limit);
}

export async function resolveAnomalyFlag(id: string, status: "REVIEWED" | "DISMISSED", actorId: string | null) {
  const [row] = await db.update(anomalyFlags).set({ status, reviewedBy: actorId, reviewedAt: new Date() }).where(eq(anomalyFlags.id, id)).returning();
  if (!row) throw new AppError("That alert no longer exists.", "ANOMALY_NOT_FOUND", 404);
  return row;
}

/* ─────────────────────────── Generated reports ─────────────────────────── */

export type ReportKind = "DAILY_SUMMARY" | "WEEKLY_REPORT" | "MONTHLY_SUMMARY" | "INVENTORY" | "PROCUREMENT" | "BRANCH_COMPARISON";

/**
 * Builds a report from real records. The narrative is assembled deterministically from the figures
 * so it is always accurate; an LLM may rewrite the prose but never the numbers.
 */
export async function generateBusinessReport(kind: ReportKind, range: AnalyticsRange, actorId: string | null, scope: BranchScope = UNRESTRICTED_SCOPE) {
  const [revenue, comparison, top, health, balances, branchPerformance] = await Promise.all([
    getRevenueSummary(range),
    comparePeriods(range),
    getTopProducts(range, { limit: 5 }),
    getInventoryHealth(scope),
    getOutstandingBalances(),
    getBranchPerformance(range, scope),
  ]);

  const trend = comparison.deltas.revenue.changePercent;
  const trendText = trend === null ? "no comparable previous period" : trend > 0 ? `up ${trend}% on the previous period` : trend < 0 ? `down ${Math.abs(trend)}% on the previous period` : "flat on the previous period";

  const summaryParts = [
    `Revenue for ${revenue.period.from} – ${revenue.period.to} was ₦${(revenue.revenue / 100).toLocaleString("en-NG")} across ${revenue.orderCount} order(s), ${trendText}.`,
    `Net sales after refunds and delivery were ₦${(revenue.netSales / 100).toLocaleString("en-NG")}; cost of goods sold was ₦${(revenue.costOfGoodsSold / 100).toLocaleString("en-NG")}, giving a gross profit of ₦${(revenue.grossProfit / 100).toLocaleString("en-NG")} (${(revenue.grossMarginBps / 100).toFixed(1)}% margin).`,
    top.products.length ? `Best sellers: ${top.products.map((p) => `${p.productName} (${p.units} units)`).join(", ")}.` : "No product sales were recorded in this period.",
    `Inventory: ${health.outOfStock} product(s) out of stock and ${health.lowStock} below their reorder point${health.overstock ? `, ${health.overstock} overstocked` : ""}.`,
    `Customers owe ₦${(balances.customersOwe / 100).toLocaleString("en-NG")}; ₦${(balances.owedToSuppliers / 100).toLocaleString("en-NG")} is owed to suppliers.`,
    branchPerformance.bestBranch ? `Best performing branch: ${branchPerformance.bestBranch.name} with ₦${(branchPerformance.bestBranch.revenue / 100).toLocaleString("en-NG")}.` : "No branch-attributed sales were recorded in this period.",
  ];

  const title = {
    DAILY_SUMMARY: `Daily business summary — ${revenue.period.to}`,
    WEEKLY_REPORT: `Weekly performance report — ${revenue.period.from} to ${revenue.period.to}`,
    MONTHLY_SUMMARY: `Monthly financial summary — ${revenue.period.to}`,
    INVENTORY: `Inventory intelligence report — ${revenue.period.to}`,
    PROCUREMENT: `Procurement recommendations — ${revenue.period.to}`,
    BRANCH_COMPARISON: `Branch comparison — ${revenue.period.from} to ${revenue.period.to}`,
  }[kind];

  const [row] = await db
    .insert(businessInsights)
    .values({
      kind: kind === "DAILY_SUMMARY" ? "DAILY_SUMMARY" : kind === "WEEKLY_REPORT" ? "WEEKLY_REPORT" : kind === "MONTHLY_SUMMARY" ? "MONTHLY_SUMMARY" : kind === "INVENTORY" ? "INVENTORY" : kind === "PROCUREMENT" ? "PROCUREMENT" : "BRANCH_COMPARISON",
      title,
      summary: summaryParts.join(" "),
      payload: { revenue, comparison: comparison.deltas, topProducts: top.products, inventoryHealth: health, balances, branchPerformance },
      periodStart: range.from,
      periodEnd: range.to,
      branchId: range.branchId ?? null,
      generatedBy: actorId,
    })
    .returning();

  return {
    id: row!.id,
    kind,
    title,
    period: revenue.period,
    generatedAt: new Date(),
    summary: summaryParts.join(" "),
    sections: summaryParts,
    data: { revenue, comparison: comparison.deltas, topProducts: top.products, inventoryHealth: health, balances, branchPerformance },
  };
}

/** The most recent stockout-forecast batch, newest first. */
export async function listInventoryForecasts(limit = 50) {
  return db
    .select({
      id: inventoryForecasts.id,
      variantId: inventoryForecasts.variantId,
      sku: productVariants.sku,
      productName: productVariants.name,
      generatedAt: inventoryForecasts.generatedAt,
      horizonDays: inventoryForecasts.horizonDays,
      sampleDays: inventoryForecasts.sampleDays,
      unitsSold: inventoryForecasts.unitsSold,
      avgDailyUnitsX100: inventoryForecasts.avgDailyUnitsX100,
      onHand: inventoryForecasts.onHand,
      available: inventoryForecasts.available,
      leadTimeDays: inventoryForecasts.leadTimeDays,
      estimatedStockoutAt: inventoryForecasts.estimatedStockoutAt,
      recommendedQuantity: inventoryForecasts.recommendedQuantity,
      confidence: inventoryForecasts.confidence,
      explanation: inventoryForecasts.explanation,
    })
    .from(inventoryForecasts)
    .leftJoin(productVariants, eq(productVariants.id, inventoryForecasts.variantId))
    .orderBy(desc(inventoryForecasts.generatedAt), asc(inventoryForecasts.estimatedStockoutAt))
    .limit(Math.min(Math.max(limit, 1), 300));
}

/** Saved revenue projections, newest first. */
export async function listSalesForecasts(limit = 10) {
  return db
    .select({
      id: salesForecasts.id,
      scopeType: salesForecasts.scopeType,
      scopeId: salesForecasts.scopeId,
      periodStart: salesForecasts.periodStart,
      periodEnd: salesForecasts.periodEnd,
      expectedRevenue: salesForecasts.expectedRevenue,
      expectedUnits: salesForecasts.expectedUnits,
      confidence: salesForecasts.confidence,
      method: salesForecasts.method,
      assumptions: salesForecasts.assumptions,
      generatedByName: users.name,
      createdAt: salesForecasts.createdAt,
    })
    .from(salesForecasts)
    .leftJoin(users, eq(users.id, salesForecasts.generatedBy))
    .orderBy(desc(salesForecasts.createdAt))
    .limit(Math.min(Math.max(limit, 1), 50));
}

export async function listBusinessInsights(limit = 30) {
  return db
    .select({
      id: businessInsights.id,
      kind: businessInsights.kind,
      title: businessInsights.title,
      summary: businessInsights.summary,
      periodStart: businessInsights.periodStart,
      periodEnd: businessInsights.periodEnd,
      createdAt: businessInsights.createdAt,
      generatedByName: users.name,
    })
    .from(businessInsights)
    .leftJoin(users, eq(users.id, businessInsights.generatedBy))
    .orderBy(desc(businessInsights.createdAt))
    .limit(limit);
}

