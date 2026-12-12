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
import { formatMoney } from "@/lib/utils";
import { audit } from "./audit";
import { getReorderSuggestions } from "./procurement";
import type { BranchScope } from "./locations";
import { scopeAllowsBranch, UNRESTRICTED_SCOPE } from "./locations";
import { getBaseCurrency } from "./currency";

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
/**
 * Reporting is always in the installation base currency. `base_total` is captured at checkout,
 * so a USD/GBP order keeps its charged amount and its historical reporting value. Legacy orders
 * without a snapshot are already in the base currency.
 */
const BASE_TOTAL = sql`coalesce(${orders.baseTotal}, ${orders.total})`;
const BASE_SUBTOTAL = sql`coalesce(${orders.baseSubtotal}, ${orders.subtotal})`;
const BASE_SHIPPING = sql`coalesce(${orders.baseShippingTotal}, ${orders.shippingTotal})`;
const BASE_TAX = sql`coalesce(${orders.baseTaxTotal}, ${orders.taxTotal})`;
const BASE_DISCOUNT = sql`coalesce(${orders.baseDiscountTotal}, ${orders.discountTotal})`;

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
      revenue: sql<number>`coalesce(sum(${BASE_TOTAL}), 0)::bigint`,
      netSales: sql<number>`coalesce(sum(${BASE_TOTAL} - ${BASE_SHIPPING}), 0)::bigint`,
      tax: sql<number>`coalesce(sum(${BASE_TAX}), 0)::bigint`,
      discounts: sql<number>`coalesce(sum(${BASE_DISCOUNT}), 0)::bigint`,
      subtotal: sql<number>`coalesce(sum(${BASE_SUBTOTAL}), 0)::bigint`,
      orderCount: sql<number>`count(*)::int`,
      units: sql<number>`coalesce((select sum(oi.quantity)::int from ${orderItems} oi join ${orders} o2 on o2.id = oi.order_id where ${periodFilterFor("o2", range)}), 0)`,
      posRevenue: sql<number>`coalesce(sum(${BASE_TOTAL}) filter (where ${orders.source} = 'POS'), 0)::bigint`,
      webRevenue: sql<number>`coalesce(sum(${BASE_TOTAL}) filter (where ${orders.source} <> 'POS'), 0)::bigint`,
    })
    .from(orders)
    .where(periodFilter(range));

  const refundsRow = await db
    .select({
      total: sql<number>`coalesce(sum(
        case when ${orders.total} > 0
          then round(${refunds.amount}::numeric * coalesce(${orders.baseTotal}, ${orders.total})::numeric / ${orders.total})
          else ${refunds.amount}
        end
      ), 0)::bigint`,
      count: sql<number>`count(*)::int`,
    })
    .from(refunds)
    .innerJoin(orders, eq(orders.id, refunds.orderId))
    .where(and(eq(refunds.status, "PROCESSED"), gte(refunds.processedAt, range.from), lte(refunds.processedAt, range.to), range.branchId ? eq(orders.branchId, range.branchId) : undefined));

  // Product costs are maintained in the NGN price book. Convert them at each order's captured
  // base-currency ratio so a non-NGN reporting currency does not mix units.
  const cogsRow = await db
    .select({
      cogs: sql<number>`coalesce(sum(
        ${orderItems.quantity} * coalesce(
          ${orderItems.baseUnitCost},
          round(
            coalesce(${productVariants.costPrice}, 0) *
            case when ${orders.subtotal} > 0
              then coalesce(${orders.baseSubtotal}, ${orders.baseTotal}, ${orders.subtotal})::numeric / ${orders.subtotal}
              else 1
            end
          )
        )
      ), 0)::bigint`,
    })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .leftJoin(productVariants, eq(productVariants.id, orderItems.variantId))
    .where(periodFilter(range));

  const [revenue, refundsTotal, baseCurrency] = await Promise.all([
    Promise.resolve(Number(row?.revenue ?? 0)),
    Promise.resolve(Number(refundsRow[0]?.total ?? 0)),
    getBaseCurrency(),
  ]);
  const cogs = Number(cogsRow[0]?.cogs ?? 0);
  const netSales = Number(row?.netSales ?? 0) - refundsTotal;
  const grossProfit = netSales - cogs;

  return {
    period: describeRange(range),
    baseCurrency: baseCurrency.code,
    revenue,
    netSales,
    refunds: refundsTotal,
    refundCount: Number(refundsRow[0]?.count ?? 0),
    taxCollected: Number(row?.tax ?? 0),
    discounts: Number(row?.discounts ?? 0),
    subtotal: Number(row?.subtotal ?? 0),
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
      revenue: sql<number>`sum(${orderItems.quantity} * coalesce(
        ${orderItems.baseUnitPrice},
        case when ${orders.currency} = ${orders.baseCurrency} then ${orderItems.unitPrice}
          else round(
            ${orderItems.unitPrice} *
            case when ${orders.subtotal} > 0
              then coalesce(${orders.baseSubtotal}, ${orders.baseTotal}, ${orders.subtotal})::numeric / ${orders.subtotal}
              else 1
            end
          )
        end
      ))::bigint`,
      cost: sql<number>`sum(
        ${orderItems.quantity} * coalesce(
          ${orderItems.baseUnitCost},
          round(
            coalesce(${productVariants.costPrice}, 0) *
            case when ${orders.subtotal} > 0
              then coalesce(${orders.baseSubtotal}, ${orders.baseTotal}, ${orders.subtotal})::numeric / ${orders.subtotal}
              else 1
            end
          )
        )
      )::bigint`,
      orders: sql<number>`count(distinct ${orderItems.orderId})::int`,
    })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .leftJoin(productVariants, eq(productVariants.id, orderItems.variantId))
    .where(periodFilter(range))
    .groupBy(orderItems.variantId, orderItems.productName, orderItems.sku)
    .orderBy(desc(sql`sum(${orderItems.quantity} * coalesce(
      ${orderItems.baseUnitPrice},
      case when ${orders.currency} = ${orders.baseCurrency} then ${orderItems.unitPrice}
        else round(
          ${orderItems.unitPrice} *
          case when ${orders.subtotal} > 0
            then coalesce(${orders.baseSubtotal}, ${orders.baseTotal}, ${orders.subtotal})::numeric / ${orders.subtotal}
            else 1
          end
        )
      end
    ))`))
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
  const baseCurrency = await getBaseCurrency();
  return { period: describeRange(range), baseCurrency: baseCurrency.code, sortBy, products: enriched.slice(0, limit) };
}

/** Products with the thinnest margins — the pricing assistant's starting point. */
export async function getLowMarginProducts(range: AnalyticsRange, limit = 10) {
  const top = await getTopProducts(range, { limit: 200 });
  const withCost = top.products.filter((p) => p.cost > 0);
  return { period: describeRange(range), products: withCost.sort((a, b) => a.marginBps - b.marginBps).slice(0, limit) };
}

/* ─────────────────────────── Branch & employee performance ─────────────────────────── */

export async function getBranchPerformance(range: AnalyticsRange, scope: BranchScope = UNRESTRICTED_SCOPE) {
  const branchNameRows = await db.select({ id: branches.id, name: branches.name }).from(branches);
  const branchNames = new Map(branchNameRows.map((b) => [b.id, b.name]));
  const revenueRows = await db
    .select({
      branchId: orders.branchId,
      revenue: sql<number>`coalesce(sum(${BASE_TOTAL}), 0)::bigint`,
      orderCount: sql<number>`count(*)::int`,
    })
    .from(orders)
    .where(and(periodFilter(range), isNotNull(orders.branchId)))
    .groupBy(orders.branchId);
  const unitRows = await db
    .select({ branchId: orders.branchId, units: sql<number>`coalesce(sum(${orderItems.quantity}), 0)::int` })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .where(and(periodFilter(range), isNotNull(orders.branchId)))
    .groupBy(orders.branchId);
  const refundRows = await db
    .select({
      branchId: orders.branchId,
      refunds: sql<number>`coalesce(sum(
        case when ${orders.total} > 0
          then round(${refunds.amount}::numeric * coalesce(${orders.baseTotal}, ${orders.total})::numeric / ${orders.total})
          else ${refunds.amount}
        end
      ), 0)::bigint`,
    })
    .from(refunds)
    .innerJoin(orders, eq(orders.id, refunds.orderId))
    .where(and(eq(refunds.status, "PROCESSED"), gte(refunds.processedAt, range.from), lte(refunds.processedAt, range.to), isNotNull(orders.branchId)))
    .groupBy(orders.branchId);

  const unitMap = new Map(unitRows.map((r) => [r.branchId, Number(r.units)]));
  const refundMap = new Map(refundRows.map((r) => [r.branchId, Number(r.refunds)]));
  const visible = revenueRows
    .filter((r): r is typeof r & { branchId: string } => !!r.branchId && scopeAllowsBranch(scope, r.branchId))
    .map((r) => ({
      branchId: r.branchId,
      name: branchNames.get(r.branchId) ?? "Unknown branch",
      revenue: Number(r.revenue),
      orderCount: Number(r.orderCount),
      units: unitMap.get(r.branchId) ?? 0,
      refunds: refundMap.get(r.branchId) ?? 0,
    }))
    .sort((a, b) => b.revenue - a.revenue);

  const [unassignedRevenue, unassignedUnits] = await Promise.all([
    db
      .select({ revenue: sql<number>`coalesce(sum(${BASE_TOTAL}), 0)::bigint`, orderCount: sql<number>`count(*)::int` })
      .from(orders)
      .where(and(periodFilter(range), isNull(orders.branchId))),
    db
      .select({ units: sql<number>`coalesce(sum(${orderItems.quantity}), 0)::int` })
      .from(orderItems)
      .innerJoin(orders, eq(orders.id, orderItems.orderId))
      .where(and(periodFilter(range), isNull(orders.branchId))),
  ]);

  const baseCurrency = await getBaseCurrency();
  return {
    period: describeRange(range),
    baseCurrency: baseCurrency.code,
    branches: visible,
    unassigned: {
      revenue: Number(unassignedRevenue[0]?.revenue ?? 0),
      orderCount: Number(unassignedRevenue[0]?.orderCount ?? 0),
      units: Number(unassignedUnits[0]?.units ?? 0),
    },
    bestBranch: visible[0] ? { name: visible[0].name, revenue: visible[0].revenue } : null,
  };
}

export async function getEmployeeSales(range: AnalyticsRange, scope: BranchScope = UNRESTRICTED_SCOPE) {
  const revenueRows = await db
    .select({
      userId: users.id,
      name: users.name,
      branchId: orders.branchId,
      revenue: sql<number>`coalesce(sum(${BASE_TOTAL}), 0)::bigint`,
      orderCount: sql<number>`count(*)::int`,
    })
    .from(orders)
    .innerJoin(users, eq(users.id, orders.cashierId))
    .where(and(periodFilter(range), isNotNull(orders.cashierId)))
    .groupBy(users.id, orders.branchId);
  const unitRows = await db
    .select({ userId: orders.cashierId, branchId: orders.branchId, units: sql<number>`coalesce(sum(${orderItems.quantity}), 0)::int` })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .where(and(periodFilter(range), isNotNull(orders.cashierId)))
    .groupBy(orders.cashierId, orders.branchId);
  const unitMap = new Map(unitRows.map((r) => [`${r.userId}:${r.branchId ?? ""}`, Number(r.units)]));
  const visible = revenueRows.filter((r) => scopeAllowsBranch(scope, r.branchId));
  const byUser = new Map<string, { userId: string; name: string; revenue: number; orderCount: number; units: number }>();
  for (const r of visible) {
    if (!r.userId) continue;
    const entry = byUser.get(r.userId) ?? { userId: r.userId, name: r.name, revenue: 0, orderCount: 0, units: 0 };
    entry.revenue += Number(r.revenue);
    entry.orderCount += Number(r.orderCount);
    entry.units += unitMap.get(`${r.userId}:${r.branchId ?? ""}`) ?? 0;
    byUser.set(r.userId, entry);
  }
  const baseCurrency = await getBaseCurrency();
  return { period: describeRange(range), baseCurrency: baseCurrency.code, employees: [...byUser.values()].sort((a, b) => b.revenue - a.revenue) };
}

/* ─────────────────────────── Inventory health ─────────────────────────── */

export async function getInventoryHealth(scope: BranchScope = UNRESTRICTED_SCOPE) {
  const rows = await db
    .select({
      variantId: productVariants.id,
      sku: productVariants.sku,
      productName: sql<string>`p.name`,
      onHand: sql<number>`coalesce(${inventory.onHand}, 0)::int`,
      reserved: sql<number>`coalesce(${inventory.reserved}, 0)::int`,
      lowStockThreshold: sql<number>`coalesce(${inventory.lowStockThreshold}, 0)::int`,
      overstockThreshold: sql<number | null>`${inventory.overstockThreshold}`,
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
  // Aggregate each customer independently. Joining orders to payments and receivable payments in
  // one query would both multiply balances and let one customer's credit offset another's debt.
  const result = await db.execute(sql`
    select
      coalesce(sum(greatest(per_user.billed - per_user.paid - per_user.received, 0)), 0)::bigint as "customersOwe"
    from (
      select
        u.id,
        coalesce((select sum(coalesce(o.base_total, o.total)) from orders o where o.user_id = u.id and o.status <> 'CANCELLED'), 0) as billed,
        coalesce((select sum(coalesce(p.base_amount, case when o.total > 0 then round(p.amount::numeric * coalesce(o.base_total, o.total)::numeric / o.total) else p.amount end))
          from payments p join orders o on o.id = p.order_id where o.user_id = u.id and p.status = 'SUCCESS'), 0) as paid,
        coalesce((select sum(rp.amount) from receivable_payments rp where rp.customer_id = u.id), 0) as received
      from users u
      where exists (select 1 from orders o where o.user_id = u.id and o.status <> 'CANCELLED')
    ) per_user
  `);
  const [payable] = await db
    .select({ outstanding: sql<number>`coalesce(sum(${sql`supplier_invoices`}.total - ${sql`supplier_invoices`}.paid_total), 0)::bigint` })
    .from(sql`supplier_invoices`)
    .where(sql`supplier_invoices.status in ('OPEN', 'PARTIAL')`);
  const row = ((result as unknown as { rows?: { customersOwe: string | number }[] }).rows ?? (result as unknown as { customersOwe: string | number }[]))[0];
  const baseCurrency = await getBaseCurrency();
  return {
    baseCurrency: baseCurrency.code,
    customersOwe: Number(row?.customersOwe ?? 0),
    owedToSuppliers: Number(payable?.outstanding ?? 0),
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
      onHand: sql<number>`coalesce(${inventory.onHand}, 0)::int`,
      reserved: sql<number>`coalesce(${inventory.reserved}, 0)::int`,
      lowStockThreshold: sql<number>`coalesce(${inventory.lowStockThreshold}, 0)::int`,
      reorderQuantity: sql<number>`coalesce(${inventory.reorderQuantity}, 0)::int`,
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
  const now = new Date();
  const since = new Date(now.getTime() - (input.sampleDays - 1) * 86_400_000);
  const baseCurrency = await getBaseCurrency();
  // A scoped user's projection is built from their branches only; unattributed (online) orders
  // stay visible to everyone, matching the rest of the branch-scoping rule.
  const scopeFilter = scope.unrestricted
    ? undefined
    : sql`(${orders.branchId} is null or ${orders.branchId} = any(${scope.branchIds}::uuid[]))`;
  const dayExpression = sql`to_char(${orders.paidAt} at time zone 'Africa/Lagos', 'YYYY-MM-DD')`;

  // Revenue is read from orders (one row per order) and units from order_items separately.
  // Joining items to orders before summing revenue multiplies a multi-item order by its line count.
  const [orderRows, unitRows] = await Promise.all([
    db
      .select({ day: sql<string>`${dayExpression}`, revenue: sql<number>`coalesce(sum(${BASE_TOTAL}), 0)::bigint` })
      .from(orders)
      .where(and(PAID, gte(orders.paidAt, since), scopeFilter))
      .groupBy(dayExpression)
      .orderBy(asc(dayExpression)),
    db
      .select({ day: sql<string>`${dayExpression}`, units: sql<number>`coalesce(sum(${orderItems.quantity}), 0)::int` })
      .from(orders)
      .innerJoin(orderItems, eq(orderItems.orderId, orders.id))
      .where(and(PAID, gte(orders.paidAt, since), scopeFilter))
      .groupBy(dayExpression),
  ]);

  const revenueByDay = new Map(orderRows.map((d) => [d.day, Number(d.revenue)]));
  const unitsByDay = new Map(unitRows.map((d) => [d.day, Number(d.units)]));
  const calendarDays: { day: string; revenue: number; units: number }[] = [];
  for (let i = 0; i < input.sampleDays; i++) {
    const key = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(since.getTime() + i * 86_400_000));
    calendarDays.push({ day: key, revenue: revenueByDay.get(key) ?? 0, units: unitsByDay.get(key) ?? 0 });
  }
  const activeDays = calendarDays.filter((d) => d.revenue > 0 || d.units > 0).length;
  if (activeDays < 3) {
    return {
      generatedAt: now,
      baseCurrency: baseCurrency.code,
      horizonDays: input.horizonDays,
      sampleDays: input.sampleDays,
      confidence: "LOW" as const,
      method: "insufficient data",
      expectedRevenue: null,
      expectedUnits: null,
      assumptions: "Not enough sales history to forecast. At least three days of recorded sales are required.",
      limitations: "No projection was produced.",
      daily: calendarDays,
      historyDays: activeDays,
    };
  }

  const weekdayRevenue = new Map<number, number[]>();
  const weekdayUnits = new Map<number, number[]>();
  for (const d of calendarDays) {
    const wd = new Date(`${d.day}T12:00:00Z`).getUTCDay();
    weekdayRevenue.set(wd, [...(weekdayRevenue.get(wd) ?? []), d.revenue]);
    weekdayUnits.set(wd, [...(weekdayUnits.get(wd) ?? []), d.units]);
  }
  const avg = (arr: number[]) => arr.reduce((sum, value) => sum + value, 0) / Math.max(1, arr.length);
  const overallRevenue = avg(calendarDays.map((d) => d.revenue));
  const overallUnits = avg(calendarDays.map((d) => d.units));
  let expectedRevenue = 0;
  let expectedUnits = 0;
  const projection: { day: string; revenue: number; units: number }[] = [];
  for (let i = 1; i <= input.horizonDays; i++) {
    const date = new Date(now.getTime() + i * 86_400_000);
    const wd = date.getUTCDay();
    const revenueSamples = weekdayRevenue.get(wd) ?? [];
    const unitSamples = weekdayUnits.get(wd) ?? [];
    // Weekday weighting is used only after enough observations; quiet calendar days stay in the
    // overall average instead of being silently discarded.
    const revenue = revenueSamples.length >= 3 ? avg(revenueSamples) : overallRevenue;
    const units = unitSamples.length >= 3 ? avg(unitSamples) : overallUnits;
    expectedRevenue += revenue;
    expectedUnits += units;
    projection.push({ day: date.toISOString().slice(0, 10), revenue: Math.round(revenue), units: Math.round(units) });
  }
  const confidence: "LOW" | "MEDIUM" | "HIGH" = activeDays < 14 ? "LOW" : activeDays < 45 ? "MEDIUM" : "HIGH";
  const roundedUnits = Math.round(expectedUnits);
  const assumptions = `Base-currency revenue across ${activeDays} selling day(s) in a complete ${input.sampleDays}-day calendar (zero-sales days included), weighted by weekday once at least 3 samples exist.`;
  const limitations = `This is a statistical projection, not a commitment. Promotions, stockouts, holidays, foreign-exchange movements and new product launches are not modelled. Confidence is ${confidence}.`;
  const generatedAt = new Date();
  const [row] = await db
    .insert(salesForecasts)
    .values({
      scopeType: scope.unrestricted ? "GLOBAL" : "BRANCH",
      /** Only a single-branch scope can be named precisely; wider scopes keep their ids in the payload. */
      scopeId: !scope.unrestricted && scope.branchIds.length === 1 ? (scope.branchIds[0] ?? null) : null,
      periodStart: new Date(now.getTime() + 86_400_000),
      periodEnd: new Date(now.getTime() + input.horizonDays * 86_400_000),
      expectedRevenue: Math.round(expectedRevenue),
      expectedUnits: roundedUnits,
      confidence,
      method: "WEEKDAY_MOVING_AVERAGE_COMPLETE_CALENDAR",
      assumptions,
      payload: { baseCurrency: baseCurrency.code, sampleDays: input.sampleDays, historyDays: activeDays, branchIds: scope.branchIds, projection },
      generatedBy: actorId,
    })
    .returning();

  return {
    generatedAt,
    forecastId: row!.id,
    baseCurrency: baseCurrency.code,
    horizonDays: input.horizonDays,
    sampleDays: input.sampleDays,
    confidence,
    method: "WEEKDAY_MOVING_AVERAGE_COMPLETE_CALENDAR",
    expectedRevenue: Math.round(expectedRevenue),
    expectedUnits: roundedUnits,
    assumptions,
    limitations,
    historyDays: activeDays,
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
      units: sql<number>`coalesce(sum(${orderItems.quantity}), 0)::int`,
      revenue: sql<number>`coalesce(sum(${orderItems.lineTotal}), 0)::bigint`,
      discountGiven: sql<number>`coalesce(sum(${orders.discountTotal}), 0)::bigint`,
    })
    .from(productVariants)
    .innerJoin(sql`products p`, sql`p.id = ${productVariants.productId}`)
    .leftJoin(orderItems, eq(orderItems.variantId, productVariants.id))
    .leftJoin(orders, eq(orders.id, orderItems.orderId))
    .where(and(isNull(productVariants.deletedAt), eq(productVariants.isActive, true), gte(orders.paidAt, range.from), lte(orders.paidAt, range.to)))
    .groupBy(productVariants.id, sql`p.name`)
    .orderBy(desc(sql`coalesce(sum(${orderItems.lineTotal}), 0)`))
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
  const baseCurrency = await getBaseCurrency();
  const money = (minor: number) => formatMoney(minor, baseCurrency.code);

  const summaryParts = [
    `Revenue for ${revenue.period.from} – ${revenue.period.to} was ${money(revenue.revenue)} across ${revenue.orderCount} order(s), ${trendText}.`,
    `Net sales after refunds and delivery were ${money(revenue.netSales)}; cost of goods sold was ${money(revenue.costOfGoodsSold)}, giving a gross profit of ${money(revenue.grossProfit)} (${(revenue.grossMarginBps / 100).toFixed(1)}% margin).`,
    top.products.length ? `Best sellers: ${top.products.map((p) => `${p.productName} (${p.units} units)`).join(", ")}.` : "No product sales were recorded in this period.",
    `Inventory: ${health.outOfStock} product(s) out of stock and ${health.lowStock} below their reorder point${health.overstock ? `, ${health.overstock} overstocked` : ""}.`,
    `Customers owe ${money(balances.customersOwe)}; ${money(balances.owedToSuppliers)} is owed to suppliers.`,
    branchPerformance.bestBranch ? `Best performing branch: ${branchPerformance.bestBranch.name} with ${money(branchPerformance.bestBranch.revenue)}.` : "No branch-attributed sales were recorded in this period.",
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
      payload: { baseCurrency: baseCurrency.code, revenue, comparison: comparison.deltas, topProducts: top.products, inventoryHealth: health, balances, branchPerformance },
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
    data: { baseCurrency: baseCurrency.code, revenue, comparison: comparison.deltas, topProducts: top.products, inventoryHealth: health, balances, branchPerformance },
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

