import { and, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { aiRecommendations, businessInsights, financialTransactions, orders, payments } from "@/db/schema";
import { ForbiddenError } from "@/lib/errors";
import { formatMoney } from "@/lib/utils";
import { hasPermission, type SessionUser } from "../auth";
import { audit } from "../audit";
import { getCashPosition, getPayablesSummary, getReceivablesSummary } from "../accounting";
import { getBranchScope, UNRESTRICTED_SCOPE, type BranchScope } from "../locations";
import { getBaseCurrency } from "../currency";
import {
  comparePeriods,
  getInventoryHealth,
  getRevenueSummary,
  getTopProducts,
  listAnomalyFlags,
  type AnalyticsRange,
} from "../analytics";

const DAY = 86_400_000;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export const businessHealthSchema = z.object({
  days: z.number().int().min(7).max(365).default(30),
});

export type HealthRecommendation = {
  domain: "INVENTORY" | "SALES" | "RISK" | "PRICING" | "CRM";
  priority: "HIGH" | "MEDIUM" | "LOW";
  title: string;
  detail: string;
  action: string;
  href: string;
  confidenceBps: number;
  entityType?: string;
  entityId?: string;
  /** The observations behind the recommendation, its uncertainty and the next human action. */
  evidence?: string[];
  limitations?: string;
  nextAuthorisedAction?: string;
};

const CHANGE_PERMISSION: Record<HealthRecommendation["domain"], string> = {
  INVENTORY: "inventory.manage / procurement.manage",
  SALES: "reports.view",
  RISK: "orders.manage / finance.manage",
  PRICING: "products.manage",
  CRM: "customers.view / customer_finance.manage",
};

function withAdvisoryContract(rec: HealthRecommendation): HealthRecommendation {
  return {
    ...rec,
    evidence: rec.evidence?.length ? rec.evidence : [rec.detail],
    limitations: rec.limitations ?? "This is a deterministic rule-based signal over recorded data, not a guarantee or an automated decision. Source records may be incomplete or late.",
    nextAuthorisedAction: rec.nextAuthorisedAction ?? `${rec.action} at ${rec.href}. Any change requires an authorised staff member (${CHANGE_PERMISSION[rec.domain]}) and is audited.`,
  };
}

/**
 * A deterministic executive health assessment. Every metric comes from the shared analytics,
 * ledger and inventory services; the score only prioritises attention and is never a financial
 * guarantee or an automated decision.
 */
export async function getBusinessHealth(range: AnalyticsRange, scope: BranchScope = UNRESTRICTED_SCOPE) {
  const branchId = range.branchId ?? (scope.unrestricted ? null : scope.branchIds[0] ?? null);
  // Restricted users only ever receive their scoped branch's commercial results. Inventory is a
  // shared catalogue in the current data model, while cash, payables and anomaly streams are global
  // and are suppressed entirely for restricted users below.
  const scopedRange: AnalyticsRange = { ...range, branchId };
  const [revenue, comparison, health, topProducts, receivables, payables, cash, anomalies, baseCurrency] = await Promise.all([
    getRevenueSummary(scopedRange),
    comparePeriods(scopedRange),
    getInventoryHealth(scope),
    getTopProducts(scopedRange, { limit: 5, sortBy: "profit" }),
    getReceivablesSummary(branchId),
    // Supplier balances and the consolidated bank ledger are not branch-partitioned in the
    // existing accounting model. Never expose those global figures to a branch-scoped user.
    scope.unrestricted ? getPayablesSummary() : Promise.resolve({ accounts: [], outstanding: 0, overdue: 0 }),
    scope.unrestricted ? getCashPosition() : Promise.resolve({ total: 0, accounts: [] }),
    scope.unrestricted ? listAnomalyFlags("OPEN", 25) : Promise.resolve([]),
    getBaseCurrency(),
  ]);
  const trend = comparison.deltas.revenue.changePercent;
  const highAnomalies = anomalies.filter((a) => a.severity === "HIGH").length;
  const stockRiskRatio = health.variantsTracked > 0 ? (health.outOfStock + health.lowStock) / health.variantsTracked : 0;
  const overdueReceivableRatio = receivables.outstanding > 0 ? receivables.overdue / receivables.outstanding : 0;

  const marginPoints = revenue.grossMarginBps >= 2500 ? 30 : revenue.grossMarginBps >= 1500 ? 24 : revenue.grossMarginBps >= 500 ? 15 : revenue.grossMarginBps > 0 ? 8 : 0;
  const trendPoints = trend === null ? 10 : trend >= 10 ? 20 : trend >= 0 ? 16 : trend >= -10 ? 10 : trend >= -25 ? 5 : 0;
  const stockPoints = Math.round(20 * (1 - clamp(stockRiskRatio, 0, 1)));
  const liquidityPoints = Math.round(15 * (1 - clamp(overdueReceivableRatio, 0, 1)));
  const anomalyPoints = Math.max(0, 15 - highAnomalies * 5);
  const score = clamp(marginPoints + trendPoints + stockPoints + liquidityPoints + anomalyPoints, 0, 100);
  const hasSales = revenue.orderCount > 0;
  const grade = !hasSales ? "INSUFFICIENT_DATA" : score >= 80 ? "STRONG" : score >= 60 ? "STABLE" : score >= 40 ? "WATCH" : "AT_RISK";

  const recommendations: HealthRecommendation[] = [];
  const add = (r: HealthRecommendation) => recommendations.push(r);
  if (!hasSales) {
    add({
      domain: "SALES",
      priority: "MEDIUM",
      title: "Not enough paid orders to assess trading health",
      detail: "Record at least one paid order in the selected period to calculate margin and trend signals. Inventory and ledger checks still run.",
      action: "Open sales analytics",
      href: "/admin/analytics",
      confidenceBps: 10000,
    });
  }
  if (health.outOfStock > 0) {
    add({
      domain: "INVENTORY",
      priority: "HIGH",
      title: `${health.outOfStock} product variant(s) are out of stock`,
      detail: "Lost sales and delayed orders are likely until stock is replenished. Review the reorder advisor before raising a purchase order.",
      action: "Review replenishment",
      href: "/admin/advisory",
      confidenceBps: 9000,
    });
  }
  if (health.lowStock > 0) {
    add({
      domain: "INVENTORY",
      priority: health.outOfStock > 0 ? "MEDIUM" : "HIGH",
      title: `${health.lowStock} variant(s) are at or below their reorder point`,
      detail: `${health.needRestock.slice(0, 5).map((item) => item.product).join(", ")}${health.needRestock.length > 5 ? "…" : ""}`,
      action: "Open inventory health",
      href: "/admin/inventory",
      confidenceBps: 8500,
    });
  }
  if (hasSales && revenue.grossMarginBps < 1200) {
    add({
      domain: "PRICING",
      priority: "HIGH",
      title: "Gross margin is below 12%",
      detail: `Current gross margin is ${(revenue.grossMarginBps / 100).toFixed(1)}% on ${revenue.orderCount} paid order(s), with ${formatMoney(revenue.grossProfit, baseCurrency.code)} gross profit. Review discounting and landed cost before changing any price.`,
      action: "Review pricing analysis",
      href: "/admin/insights",
      confidenceBps: 8000,
    });
  }
  if (trend !== null && trend < -5) {
    add({
      domain: "SALES",
      priority: "HIGH",
      title: `Revenue is down ${Math.abs(trend)}% against the previous period`,
      detail: `${comparison.deltas.orderCount.change < 0 ? `${Math.abs(comparison.deltas.orderCount.change)} fewer order(s)` : "Order count did not fall"} and average order value moved from ${comparison.deltas.averageOrderValue.previous} to ${comparison.deltas.averageOrderValue.current} (base minor units).`,
      action: "Compare period performance",
      href: "/admin/insights",
      confidenceBps: 7600,
    });
  }
  if (receivables.overdue > 0) {
    add({
      domain: "CRM",
      priority: "MEDIUM",
      title: "Customer balances are overdue",
      detail: `${formatMoney(receivables.overdue, baseCurrency.code)} is overdue across ${receivables.accounts.filter((a) => a.overdueDays > 0).length} account(s). Contact customers before extending more credit.`,
      action: "Review receivables",
      href: "/admin/receivables",
      confidenceBps: 8200,
    });
  }
  if (payables.overdue > 0) {
    add({
      domain: "CRM",
      priority: "MEDIUM",
      title: "Supplier invoices are overdue",
      detail: `${formatMoney(payables.overdue, baseCurrency.code)} is overdue across ${payables.accounts.filter((a) => a.overdue > 0).length} supplier account(s).`,
      action: "Review payables",
      href: "/admin/finance",
      confidenceBps: 8600,
    });
  }
  if (highAnomalies > 0) {
    add({
      domain: "RISK",
      priority: "HIGH",
      title: `${highAnomalies} high-severity pattern(s) need human review`,
      detail: "These are neutral observations, not accusations. Review the evidence and record an outcome.",
      action: "Open anomaly review",
      href: "/admin/insights",
      confidenceBps: 7200,
    });
  }
  if (!recommendations.length) {
    add({
      domain: "SALES",
      priority: "LOW",
      title: "No urgent exception detected",
      detail: "Revenue, margin, stock and outstanding balances are within the current review thresholds. Continue normal monitoring.",
      action: "Open business analytics",
      href: "/admin/analytics",
      confidenceBps: 6500,
    });
  }

  const generatedAt = new Date();
  const advisorRecommendations = recommendations.map(withAdvisoryContract);
  const evidence = {
    dataSources: ["orders", "order_items", "refunds", "inventory", "customer_ledger_entries", "supplier_invoices", "anomaly_flags"],
    freshness: generatedAt.toISOString(),
    observations: [
      `${revenue.orderCount} paid order(s) and ${formatMoney(revenue.revenue, baseCurrency.code)} revenue in ${revenue.period.from}–${revenue.period.to}.`,
      `${health.outOfStock} variant(s) out of stock and ${health.lowStock} at/below reorder point.`,
      `${formatMoney(receivables.overdue, baseCurrency.code)} overdue customer receivables; ${anomalies.length} open anomaly flag(s) in scope.`,
    ],
  };
  return {
    generatedAt,
    dataSources: evidence.dataSources,
    freshness: evidence.freshness,
    evidence,
    period: revenue.period,
    baseCurrency: baseCurrency.code,
    baseCurrencySymbol: baseCurrency.symbol,
    dataSufficiency: hasSales ? "SUFFICIENT_FOR_RULE_BASED_REVIEW" : "INSUFFICIENT_SALES_HISTORY",
    score,
    grade,
    scoreNote: "A prioritisation score from 0–100, not a credit rating or financial guarantee. INSUFFICIENT_DATA means the period has no paid orders; do not treat the score as a verdict.",
    metrics: {
      revenue: revenue.revenue,
      netSales: revenue.netSales,
      grossProfit: revenue.grossProfit,
      grossMarginBps: revenue.grossMarginBps,
      orderCount: revenue.orderCount,
      averageOrderValue: revenue.averageOrderValue,
      revenueChangePercent: trend,
      outOfStock: health.outOfStock,
      lowStock: health.lowStock,
      receivablesOutstanding: receivables.outstanding,
      receivablesOverdue: receivables.overdue,
      payablesOutstanding: payables.outstanding,
      payablesOverdue: payables.overdue,
      cashPosition: cash.total,
      openAnomalies: anomalies.length,
    },
    components: { marginPoints, trendPoints, stockPoints, liquidityPoints, anomalyPoints },
    topProducts: topProducts.products.map((p) => ({ productName: p.productName, units: p.units, revenue: p.revenue, profit: p.profit, marginBps: p.marginBps })),
    recommendations: advisorRecommendations,
    limitations: "The assessment uses recorded orders, stock and ledger data only. Missing costs, unrecorded expenses, seasonality, external market conditions and future FX moves can change the result. Recommendations require human review.",
  };
}

/** Persists a health report and creates de-duplicated, actionable recommendations. */
export async function generateBusinessHealthReport(raw: unknown, actor: SessionUser) {
  if (!hasPermission(actor, "ai.manage") && !hasPermission(actor, "ai.analyst") && !hasPermission(actor, "ai.view") && !hasPermission(actor, "finance.view")) throw new ForbiddenError();
  const input = businessHealthSchema.parse(raw ?? {});
  const scope = await getBranchScope(actor);
  const to = new Date();
  const from = new Date(to.getTime() - (input.days - 1) * DAY);
  const report = await getBusinessHealth({ from, to }, scope);
  const scopeKey = scope.unrestricted ? "global" : scope.branchIds.slice().sort().join(",") || "none";
  const money = (minor: number) => formatMoney(minor, report.baseCurrency);
  const summary = `Business health ${report.grade} (${report.score}/100): revenue ${money(report.metrics.revenue)}, ${(report.metrics.grossMarginBps / 100).toFixed(1)}% gross margin${report.metrics.revenueChangePercent === null ? "" : `, revenue ${report.metrics.revenueChangePercent >= 0 ? "up" : "down"} ${Math.abs(report.metrics.revenueChangePercent)}%`}. ${report.recommendations[0]?.title ?? "No urgent exception."}`;

  const [insight] = await db
    .insert(businessInsights)
    .values({
      kind: "CUSTOM",
      title: `Business health — ${report.grade} (${report.score}/100)`,
      summary,
      payload: { metrics: report.metrics, components: report.components, topProducts: report.topProducts, recommendations: report.recommendations, evidence: report.evidence, dataSources: report.dataSources, freshness: report.freshness, limitations: report.limitations, scoreNote: report.scoreNote },
      periodStart: from,
      periodEnd: to,
      branchId: scope.unrestricted ? null : scope.branchIds[0] ?? null,
      generatedBy: actor.id,
    })
    .returning();

  let created = 0;
  let updated = 0;
  for (const rec of report.recommendations) {
    const [existing] = await db
      .select({ id: aiRecommendations.id })
      .from(aiRecommendations)
      .where(and(eq(aiRecommendations.domain, rec.domain), eq(aiRecommendations.kind, "BUSINESS_HEALTH"), eq(aiRecommendations.entityType, "BUSINESS_HEALTH_SCOPE"), eq(aiRecommendations.entityId, scopeKey), eq(aiRecommendations.title, rec.title), eq(aiRecommendations.status, "PENDING")))
      .limit(1);
    if (existing) {
      await db.update(aiRecommendations).set({ summary: rec.detail, recommendation: { ...rec, insightId: insight!.id }, confidenceBps: rec.confidenceBps }).where(eq(aiRecommendations.id, existing.id));
      updated++;
    } else {
      await db.insert(aiRecommendations).values({
        domain: rec.domain,
        kind: "BUSINESS_HEALTH",
        entityType: "BUSINESS_HEALTH_SCOPE",
        entityId: scopeKey,
        title: rec.title,
        summary: rec.detail,
        recommendation: { ...rec, insightId: insight!.id },
        confidenceBps: rec.confidenceBps,
        status: "PENDING",
        createdBy: actor.id,
      });
      created++;
    }
  }
  const activeTitles = report.recommendations.map((rec) => rec.title);
  if (activeTitles.length) {
    await db
      .update(aiRecommendations)
      .set({ status: "EXPIRED", decidedAt: new Date() })
      .where(and(eq(aiRecommendations.kind, "BUSINESS_HEALTH"), eq(aiRecommendations.entityType, "BUSINESS_HEALTH_SCOPE"), eq(aiRecommendations.entityId, scopeKey), eq(aiRecommendations.status, "PENDING"), sql`${aiRecommendations.title} not in (${sql.join(activeTitles.map((title) => sql`${title}`), sql`, `)})`));
  }
  await audit({ actorId: actor.id, action: "ai.business_health_generated", entityType: "business_insight", entityId: insight!.id, metadata: { score: report.score, grade: report.grade, created, updated } });
  return { insight: insight!, report, recommendationsCreated: created, recommendationsUpdated: updated };
}

export const cashFlowForecastSchema = z.object({
  horizonDays: z.number().int().min(7).max(180).default(30),
  sampleDays: z.number().int().min(14).max(365).default(90),
});

/**
 * Statistical cash-flow outlook: historical verified receipts minus approved expenses, with an
 * uncertainty band. Outstanding receivables/payables are shown as context and are NOT added again
 * to the projection, which would double-count operating flows.
 */
export async function forecastCashFlow(raw: unknown, scope: BranchScope = UNRESTRICTED_SCOPE) {
  const input = cashFlowForecastSchema.parse(raw ?? {});
  const now = new Date();
  const since = new Date(now.getTime() - (input.sampleDays - 1) * DAY);
  const branchFilter = scope.unrestricted ? undefined : sql`(${orders.branchId} is null or ${orders.branchId} = any(${scope.branchIds}::uuid[]))`;
  const expenseBranchFilter = scope.unrestricted ? undefined : sql`(${financialTransactions.branchId} is null or ${financialTransactions.branchId} = any(${scope.branchIds}::uuid[]))`;
  const [receiptRows, expenseRows, cash, receivables, payables, baseCurrency] = await Promise.all([
    db
      .select({
        day: sql<string>`to_char(${payments.paidAt} at time zone 'Africa/Lagos', 'YYYY-MM-DD')`,
        amount: sql<number>`coalesce(sum(coalesce(
          ${payments.baseAmount},
          case when ${orders.total} > 0
            then round(${payments.amount}::numeric * coalesce(${orders.baseTotal}, ${orders.total})::numeric / ${orders.total})
            else ${payments.amount}
          end
        )), 0)::bigint`,
      })
      .from(payments)
      .innerJoin(orders, eq(orders.id, payments.orderId))
      .where(and(eq(payments.status, "SUCCESS"), gte(payments.paidAt, since), branchFilter))
      .groupBy(sql`to_char(${payments.paidAt} at time zone 'Africa/Lagos', 'YYYY-MM-DD')`),
    db
      .select({ day: sql<string>`to_char(${financialTransactions.occurredOn} at time zone 'Africa/Lagos', 'YYYY-MM-DD')`, amount: sql<number>`coalesce(sum(${financialTransactions.amount}), 0)::bigint` })
      .from(financialTransactions)
      .where(and(eq(financialTransactions.kind, "EXPENSE"), eq(financialTransactions.status, "APPROVED"), gte(financialTransactions.occurredOn, since), expenseBranchFilter))
      .groupBy(sql`to_char(${financialTransactions.occurredOn} at time zone 'Africa/Lagos', 'YYYY-MM-DD')`),
    scope.unrestricted ? getCashPosition() : Promise.resolve({ total: 0, accounts: [] }),
    getReceivablesSummary(scope.unrestricted ? null : scope.branchIds[0] ?? null),
    scope.unrestricted ? getPayablesSummary() : Promise.resolve({ accounts: [], outstanding: 0, overdue: 0 }),
    getBaseCurrency(),
  ]);
  const receipts = new Map(receiptRows.map((r) => [r.day, Number(r.amount)]));
  const expenses = new Map(expenseRows.map((r) => [r.day, Number(r.amount)]));
  const daily: { day: string; inflow: number; outflow: number; net: number }[] = [];
  for (let i = 0; i < input.sampleDays; i++) {
    const date = new Date(since.getTime() + i * DAY);
    const key = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
    const inflow = receipts.get(key) ?? 0;
    const outflow = expenses.get(key) ?? 0;
    daily.push({ day: key, inflow, outflow, net: inflow - outflow });
  }
  const activeDays = daily.filter((d) => d.inflow > 0 || d.outflow > 0).length;
  const average = (values: number[]) => values.reduce((a, b) => a + b, 0) / Math.max(1, values.length);
  const avgInflow = average(daily.map((d) => d.inflow));
  const avgOutflow = average(daily.map((d) => d.outflow));
  const netDaily = avgInflow - avgOutflow;
  const meanNet = average(daily.map((d) => d.net));
  const variance = average(daily.map((d) => (d.net - meanNet) ** 2));
  const uncertainty = Math.round(Math.sqrt(variance) * Math.sqrt(input.horizonDays) * 1.28);
  const expectedInflow = Math.round(avgInflow * input.horizonDays);
  const expectedOutflow = Math.round(avgOutflow * input.horizonDays);
  const projectedNet = expectedInflow - expectedOutflow;
  const projectedClosingCash = cash.total + projectedNet;
  const confidence = activeDays >= 60 ? "HIGH" : activeDays >= 21 ? "MEDIUM" : "LOW";
  return {
    generatedAt: now,
    baseCurrency: baseCurrency.code,
    baseCurrencySymbol: baseCurrency.symbol,
    horizonDays: input.horizonDays,
    sampleDays: input.sampleDays,
    confidence,
    currentCash: cash.total,
    expectedInflow,
    expectedOutflow,
    projectedNet,
    projectedClosingCash,
    uncertaintyBand: { low: projectedClosingCash - uncertainty, high: projectedClosingCash + uncertainty, basis: "Approximate 80% statistical band from daily net-cash variability; not a confidence interval for rare shocks." },
    obligations: {
      receivablesOutstanding: receivables.outstanding,
      receivablesOverdue: receivables.overdue,
      payablesOutstanding: payables.outstanding,
      payablesOverdue: payables.overdue,
      note: "Context only. These balances are not added again to the historical run-rate projection.",
    },
    history: daily,
    assumptions: `Verified payment receipts and approved expenses over a complete ${input.sampleDays}-day calendar (${activeDays} active day(s)); average net movement ${Math.round(netDaily)} base minor units/day.`,
    limitations: "Projection does not know future sales, seasonality, financing, tax payments, payroll timing or supplier payment schedules. It is not a liquidity guarantee. Review obligations and the ledger before making commitments.",
  };
}


/** Persists a labelled cash-flow outlook as a business insight for later review. */
export async function generateCashFlowForecast(raw: unknown, actor: SessionUser) {
  if (!hasPermission(actor, "ai.manage") && !hasPermission(actor, "ai.analyst") && !hasPermission(actor, "finance.view") && !hasPermission(actor, "finance.manage")) throw new ForbiddenError();
  const scope = await getBranchScope(actor);
  const forecast = await forecastCashFlow(raw, scope);
  const [insight] = await db
    .insert(businessInsights)
    .values({
      kind: "CUSTOM",
      title: `Cash-flow outlook — ${forecast.horizonDays} days`,
      summary: `Projected ${forecast.baseCurrency} net movement ${(forecast.projectedNet / 100).toFixed(2)} and closing cash ${(forecast.projectedClosingCash / 100).toFixed(2)} (${forecast.confidence} confidence).`,
      payload: { ...forecast, history: forecast.history.slice(-90) },
      periodStart: new Date(),
      periodEnd: new Date(Date.now() + forecast.horizonDays * DAY),
      branchId: scope.unrestricted ? null : scope.branchIds[0] ?? null,
      generatedBy: actor.id,
    })
    .returning();
  await audit({ actorId: actor.id, action: "ai.cash_flow_forecast_generated", entityType: "business_insight", entityId: insight!.id, metadata: { horizonDays: forecast.horizonDays, projectedNet: forecast.projectedNet, confidence: forecast.confidence } });
  return { insight: insight!, forecast };
}
