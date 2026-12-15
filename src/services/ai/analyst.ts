import { asc, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { aiConversations, aiMessages, aiToolExecutions } from "@/db/schema";
import { AppError, ForbiddenError } from "@/lib/errors";
import { reportError } from "@/lib/monitoring";
import { formatMoney } from "@/lib/utils";
import { hasPermission, type SessionUser } from "../auth";
import { getSetting } from "../settings";
import { getBranchScope, type BranchScope } from "../locations";
import {
  comparePeriods,
  detectAnomalies,
  generateBusinessReport,
  generateInventoryForecasts,
  generateSalesForecast,
  getBranchPerformance,
  getEmployeeSales,
  getInventoryHealth,
  getLowMarginProducts,
  getOutstandingBalances,
  getPricingAnalysis,
  getRestockRecommendations,
  getRevenueSummary,
  getTopProducts,
  type AnalyticsRange,
  type ReportKind,
} from "../analytics";
import {
  balanceSheet,
  cashFlowSummary,
  getFinancialDashboard,
  getPayablesSummary,
  getReceivablesSummary,
  getTaxSummary,
  incomeStatement,
  trialBalance,
} from "../accounting";
import { getProcurementReport } from "../procurement";
import { forecastCashFlow, getBusinessHealth } from "./business-health";
import { getCreditExposure, getCustomerInsight, getPurchasingRecommendations } from "./intelligence";
import { resolveAiProvider, type AiProvider, type ProviderMessage } from "./provider";

/**
 * AI business analyst.
 *
 * The model can ONLY reach business data through the tools below. Each tool:
 *  - declares the permission it needs, checked against the signed-in user on the server;
 *  - receives the branch scope derived from that user's assignments, never from model arguments;
 *  - returns numbers produced by the shared analytics/accounting services, so an answer can always
 *    be traced back to a real query over real records.
 * The model never receives raw SQL, table names, or another tenant's data. There is no multi-tenant
 * table in AVALON — one deployment is one business — so tenant isolation is enforced by the session:
 * an unauthenticated caller cannot reach any of this.
 *
 * When no AI provider is configured, or the provider fails, the deterministic intent engine below
 * answers from the same tools. Numbers are therefore available either way.
 */

export type AnalystContext = { user: SessionUser; scope: BranchScope };

export type AnalystToolResult = { ok: boolean; data: unknown; status: "OK" | "DENIED" | "INVALID" | "ERROR" };

const rangeSchema = z.object({
  /** YYYY-MM-DD. Defaults to the last 30 days when omitted. */
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  branchId: z.string().uuid().optional(),
});

function resolveRange(args: { from?: string; to?: string; branchId?: string }, ctx: AnalystContext): AnalyticsRange {
  const to = args.to ? new Date(`${args.to}T23:59:59+01:00`) : new Date();
  const from = args.from ? new Date(`${args.from}T00:00:00+01:00`) : new Date(to.getTime() - 29 * 86_400_000);
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) throw new AppError("Dates must be YYYY-MM-DD.", "INVALID_DATE", 400);
  if (from > to) throw new AppError("The start date is after the end date.", "INVALID_DATE", 400);
  // Branch isolation: a scoped user cannot ask about a branch they are not assigned to.
  if (args.branchId && !ctx.scope.unrestricted && !ctx.scope.branchIds.includes(args.branchId)) {
    throw new ForbiddenError("You do not have access to that branch.", "BRANCH_ACCESS_DENIED");
  }
  // A scoped user always gets their own branches, even if they did not name one.
  const branchId = args.branchId ?? (ctx.scope.unrestricted ? null : ctx.scope.branchIds[0] ?? null);
  return { from, to, branchId };
}

function money(minor: number) {
  return `₦${(minor / 100).toLocaleString("en-NG", { maximumFractionDigits: 2 })}`;
}

type ToolDef<S extends z.ZodType> = {
  description: string;
  permission: Parameters<typeof hasPermission>[1];
  schema: S;
  /** Source records used by the tool; runtime results repeat this with a freshness timestamp. */
  dataSources?: string[];
  freshness?: "LIVE_QUERY";
  run(args: z.infer<S>, ctx: AnalystContext): Promise<unknown>;
  /** Renders the tool result as text for the deterministic fallback. */
  narrate?(data: unknown): string;
};

const tool = <S extends z.ZodType>(def: ToolDef<S>) => def;
const ok = (data: unknown): AnalystToolResult => ({ ok: true, data, status: "OK" });
const denied = (message: string): AnalystToolResult => ({ ok: false, data: { error: message }, status: "DENIED" });
const invalid = (message: string): AnalystToolResult => ({ ok: false, data: { error: message }, status: "INVALID" });

export const ANALYST_TOOLS = {
  get_business_health: tool({
    description: "Deterministic executive business health score across revenue, margin, stock, receivables, payables and anomaly signals. Includes evidence, confidence, limitations and authorised next actions.",
    permission: "ai.analyst",
    dataSources: ["orders", "order_items", "refunds", "inventory", "customer_ledger_entries", "supplier_invoices", "anomaly_flags"],
    freshness: "LIVE_QUERY",
    schema: rangeSchema,
    async run(a, ctx) {
      const range = resolveRange(a, ctx);
      return getBusinessHealth(range, ctx.scope);
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof getBusinessHealth>>;
      const money = (minor: number) => formatMoney(minor, r.baseCurrency);
      const headline = r.grade === "INSUFFICIENT_DATA"
        ? `There are not enough paid orders in ${r.period.from}–${r.period.to} for a trading-health verdict.`
        : `Business health is ${r.grade} (${r.score}/100) for ${r.period.from}–${r.period.to}.`;
      return `${headline} Revenue ${money(r.metrics.revenue)}, gross margin ${(r.metrics.grossMarginBps / 100).toFixed(1)}%, ${r.metrics.outOfStock} variant(s) out of stock, ${money(r.metrics.receivablesOverdue)} overdue from customers. ${r.recommendations.slice(0, 3).map((rec) => `${rec.priority}: ${rec.title} (confidence ${(rec.confidenceBps / 100).toFixed(0)}%; evidence: ${(rec.evidence ?? [rec.detail]).join(" ")}; next: ${rec.nextAuthorisedAction ?? rec.action})`).join("; ")}. Evidence: ${r.evidence.observations.join(" ")} ${r.limitations} Sources: ${r.dataSources.join(" + ")}, fresh at ${r.freshness}. ${r.scoreNote}`;
    },
  }),

  forecast_cash_flow: tool({
    description: "Statistical cash-flow outlook from verified receipts and approved expenses, with a closing-cash projection, uncertainty band, confidence and outstanding-balance context.",
    permission: "finance.view",
    schema: z.object({
      horizonDays: z.number().int().min(7).max(180).default(30),
      sampleDays: z.number().int().min(14).max(365).default(90),
      branchId: z.string().uuid().optional(),
    }),
    async run(a, ctx) {
      let scope = ctx.scope;
      if (a.branchId) {
        if (!ctx.scope.unrestricted && !ctx.scope.branchIds.includes(a.branchId)) throw new ForbiddenError("You do not have access to that branch.", "BRANCH_ACCESS_DENIED");
        scope = { ...ctx.scope, unrestricted: false, branchIds: [a.branchId] };
      }
      return forecastCashFlow({ horizonDays: a.horizonDays, sampleDays: a.sampleDays }, scope);
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof forecastCashFlow>>;
      const money = (minor: number) => formatMoney(minor, r.baseCurrency);
      return `Cash-flow outlook for the next ${r.horizonDays} days (${r.confidence} confidence): expected in ${money(r.expectedInflow)}, out ${money(r.expectedOutflow)}, net ${money(r.projectedNet)}. Projected closing cash ${money(r.projectedClosingCash)}, indicative range ${money(r.uncertaintyBand.low)}–${money(r.uncertaintyBand.high)}. ${r.limitations}`;
    },
  }),

  get_revenue_summary: tool({
    description: "Actual revenue, net sales, refunds, tax collected, order count, cost of goods sold and gross profit for a period. Use this for any 'how much did I make/earn/sell' question.",
    permission: "finance.view",
    schema: rangeSchema,
    async run(a, ctx) {
      const range = resolveRange(a, ctx);
      const summary = await getRevenueSummary(range);
      return { ...summary, data_source: "orders + order_items + refunds (paid, non-cancelled)", freshness: new Date().toISOString() };
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof getRevenueSummary>>;
      return `From ${r.period.from} to ${r.period.to} (${r.period.days} days${r.period.branchId ? ", one branch" : ", all branches"}): revenue ${money(r.revenue)} across ${r.orderCount} order(s). Net sales ${money(r.netSales)} after ${money(r.refunds)} of refunds. Cost of goods sold ${money(r.costOfGoodsSold)}, so gross profit was ${money(r.grossProfit)} — a ${(r.grossMarginBps / 100).toFixed(1)}% margin. Average order value ${money(r.averageOrderValue)}. ${r.period.branchId ? "" : `Channel split: POS ${money(r.byChannel.pos)}, online ${money(r.byChannel.online)}.`}`;
    },
  }),

  compare_periods: tool({
    description: "Compares a period with the immediately preceding period of the same length. Use for 'compare this month with last month', 'is revenue up or down', 'why did revenue change'.",
    permission: "finance.view",
    schema: rangeSchema,
    async run(a, ctx) {
      const range = resolveRange(a, ctx);
      const c = await comparePeriods(range);
      return { ...c, data_source: "orders (paid, non-cancelled)" };
    },
    narrate: (d) => {
      const c = d as Awaited<ReturnType<typeof comparePeriods>>;
      const line = (label: string, x: { current: number; previous: number; change: number; changePercent: number | null }, fmt: (n: number) => string) =>
        `${label}: ${fmt(x.current)} now vs ${fmt(x.previous)} before${x.changePercent === null ? "" : ` (${x.changePercent > 0 ? "+" : ""}${x.changePercent}%)`}`;
      const reasons: string[] = [];
      const rev = c.deltas.revenue;
      if (rev.changePercent !== null && rev.changePercent < 0) {
        const orders = c.deltas.orderCount;
        const aov = c.deltas.averageOrderValue;
        if (orders.change < 0) reasons.push(`${Math.abs(orders.change)} fewer order(s) than the previous period`);
        if (aov.change < 0) reasons.push(`average order value fell by ${money(Math.abs(aov.change))}`);
        if (!reasons.length) reasons.push("the same number of orders at similar values, so the change is within normal variation");
      }
      return `${line("Revenue", c.deltas.revenue, money)}. ${line("Net sales", c.deltas.netSales, money)}. ${line("Gross profit", c.deltas.grossProfit, money)}. ${line("Orders", c.deltas.orderCount, (n) => String(n))}. ${reasons.length ? `Main driver: ${reasons.join(" and ")}.` : ""} Periods compared: ${c.current.period.from}–${c.current.period.to} against ${c.previous.period.from}–${c.previous.period.to}.`;
    },
  }),

  get_top_products: tool({
    description: "Best-selling products by revenue, units or profit for a period. Use for 'which products sold the most' and 'what should I promote'.",
    permission: "orders.view",
    schema: rangeSchema.extend({ sortBy: z.enum(["revenue", "units", "profit"]).optional(), limit: z.number().int().min(1).max(50).optional() }),
    async run(a, ctx) {
      const range = resolveRange(a, ctx);
      return getTopProducts(range, { sortBy: a.sortBy, limit: a.limit });
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof getTopProducts>>;
      if (!r.products.length) return `No product sales were recorded between ${r.period.from} and ${r.period.to}.`;
      return `Top products by ${r.sortBy} (${r.period.from} – ${r.period.to}): ${r.products.map((p, i) => `${i + 1}. ${p.productName} — ${p.units} unit(s), ${money(p.revenue)} revenue, ${money(p.profit)} profit`).join("; ")}.`;
    },
  }),

  get_low_margin_products: tool({
    description: "Products with the lowest profit margins in a period. Use for 'which products have the lowest margins'.",
    permission: "finance.view",
    schema: rangeSchema,
    async run(a, ctx) {
      const range = resolveRange(a, ctx);
      return getLowMarginProducts(range, 10);
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof getLowMarginProducts>>;
      if (!r.products.length) return "No products with a recorded cost price sold in this period, so margins cannot be calculated.";
      return `Lowest-margin products (${r.period.from} – ${r.period.to}): ${r.products.map((p) => `${p.productName} at ${(p.marginBps / 100).toFixed(1)}% margin (${money(p.profit)} profit on ${money(p.revenue)})`).join("; ")}. Margins use the weighted-average cost price on each variant.`;
    },
  }),

  get_branch_performance: tool({
    description: "Revenue, order count and refunds per branch, and which branch performs best. Use for 'which branch performs best'.",
    permission: "orders.view",
    schema: rangeSchema,
    async run(a, ctx) {
      const range = resolveRange(a, ctx);
      return getBranchPerformance(range, ctx.scope);
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof getBranchPerformance>>;
      if (!r.branches.length) return `No branch-attributed sales were recorded between ${r.period.from} and ${r.period.to}. Sales without a branch: ${money(r.unassigned.revenue)}.`;
      return `Branch performance (${r.period.from} – ${r.period.to}): ${r.branches.map((b) => `${b.name} ${money(b.revenue)} (${b.orderCount} orders)`).join("; ")}. Best performer: ${r.bestBranch?.name ?? "n/a"}.${r.unassigned.revenue ? ` ${money(r.unassigned.revenue)} of revenue is not attributed to a branch.` : ""}`;
    },
  }),

  get_employee_sales: tool({
    description: "Sales attributed to each cashier/employee for a period. Use for 'which employees generated the highest sales'.",
    permission: "orders.view",
    schema: rangeSchema,
    async run(a, ctx) {
      const range = resolveRange(a, ctx);
      return getEmployeeSales(range, ctx.scope);
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof getEmployeeSales>>;
      if (!r.employees.length) return "No staff-attributed sales were recorded in this period. Online orders without a cashier are not attributed to an employee.";
      return `Sales by employee (${r.period.from} – ${r.period.to}): ${r.employees.map((e) => `${e.name} ${money(e.revenue)} (${e.orderCount} orders, ${e.units} units)`).join("; ")}.`;
    },
  }),

  get_restock_candidates: tool({
    description: "Advisory reorder list from stock thresholds, sales velocity and supplier lead times. Use for 'what should I reorder' and 'which products need restocking'.",
    permission: "inventory.manage",
    schema: z.object({ days: z.number().int().min(7).max(180).optional() }),
    async run(a) {
      return getRestockRecommendations(a.days);
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof getRestockRecommendations>>;
      if (!r.suggestions.length) return "Nothing is below its reorder point right now, so no reorder is suggested.";
      return `Reorder suggestions (advisory, based on the last ${r.sampleDays} days): ${r.suggestions.slice(0, 8).map((s) => `${s.product} — ${s.available} available, suggest ${s.suggestedQuantity} unit(s)${s.supplierName ? ` from ${s.supplierName}` : " (no supplier linked)"}${s.coverDays != null ? `, ~${s.coverDays} day(s) of cover` : ""}`).join("; ")}. Estimated cost ${money(r.totalEstimatedCost)}. A purchase order must still be raised and approved by an authorized employee.`;
    },
  }),

  get_inventory_health: tool({
    description: "Stock health across the business: out of stock, below reorder point, overstock. Use for stock level questions.",
    permission: "inventory.manage",
    schema: z.object({}),
    async run(_a, ctx) {
      return getInventoryHealth(ctx.scope);
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof getInventoryHealth>>;
      return `Stock health right now: ${r.variantsTracked} active variant(s) tracked — ${r.outOfStock} out of stock, ${r.lowStock} below the reorder point, ${r.overstock} overstocked.${r.needRestock.length ? ` Most urgent: ${r.needRestock.slice(0, 6).map((x) => `${x.product} (${x.available} left)`).join(", ")}.` : ""}`;
    },
  }),

  get_stock_forecast: tool({
    description: "Estimated stockout dates, recommended reorder quantities and confidence for each product. Use for 'when will I run out' and stock forecasting.",
    permission: "inventory.manage",
    schema: z.object({ horizonDays: z.number().int().min(7).max(180).optional(), sampleDays: z.number().int().min(14).max(365).optional() }),
    async run(a, ctx) {
      return generateInventoryForecasts({ horizonDays: a.horizonDays ?? 30, sampleDays: a.sampleDays ?? 90 }, ctx.user.id);
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof generateInventoryForecasts>>;
      if (!r.forecasts.length) return "There is not enough sales history to forecast stockouts.";
      return `Stock forecast (next ${r.horizonDays} days, from ${r.sampleDays} days of history): ${r.atRiskCount} product(s) projected to run out. ${r.forecasts.slice(0, 6).map((f) => `${f.product} — ${f.available} available, ${f.confidence} confidence, ${f.estimatedStockoutAt ? `out around ${f.estimatedStockoutAt.toISOString().slice(0, 10)}` : "no stockout projected"}`).join("; ")}. ${r.limitations}`;
    },
  }),

  get_sales_forecast: tool({
    description: "Projected revenue and units for the next period, with confidence and assumptions. Use for 'how much will I sell next month'.",
    permission: "finance.view",
    schema: z.object({ horizonDays: z.number().int().min(7).max(180).optional(), sampleDays: z.number().int().min(14).max(365).optional() }),
    async run(a, ctx) {
      return generateSalesForecast({ horizonDays: a.horizonDays ?? 30, sampleDays: a.sampleDays ?? 90 }, ctx.user.id, ctx.scope);
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof generateSalesForecast>>;
      if (r.expectedRevenue === null) return `I cannot forecast sales yet — ${r.assumptions}`;
      return `Sales forecast for the next ${r.horizonDays} days: about ${money(r.expectedRevenue)} of revenue and ${r.expectedUnits} unit(s), ${r.confidence} confidence. ${r.assumptions} ${r.limitations}`;
    },
  }),

  get_pricing_analysis: tool({
    description: "Margin analysis per product with advisory price suggestions. Use for pricing questions. Never changes a price.",
    permission: "products.manage",
    schema: rangeSchema.extend({ limit: z.number().int().min(1).max(50).optional() }),
    async run(a, ctx) {
      const range = resolveRange(a, ctx);
      return getPricingAnalysis(range, a.limit);
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof getPricingAnalysis>>;
      if (!r.lines.length) return "No products with a recorded cost price sold in this period, so no pricing analysis is possible.";
      return `Pricing analysis (${r.period.from} – ${r.period.to}): ${r.lines.slice(0, 6).map((l) => `${l.product} — ${money(l.retailPrice)}, ${(l.marginBps / 100).toFixed(1)}% margin, ${l.suggestedAction.replace(/_/g, " ").toLowerCase()}`).join("; ")}. ${r.note}`;
    },
  }),

  get_outstanding_balances: tool({
    description: "How much customers owe and how much is owed to suppliers. Use for 'how much do customers owe' and 'how much do I owe suppliers'.",
    permission: "finance.view",
    schema: z.object({}),
    async run() {
      return getOutstandingBalances();
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof getOutstandingBalances>>;
      return `Customers currently owe ${money(r.customersOwe)}. You owe suppliers ${money(r.owedToSuppliers)}.`;
    },
  }),

  get_receivables: tool({
    description: "Customer accounts with outstanding balances, credit limits and overdue amounts.",
    permission: "customers.view",
    schema: z.object({}),
    async run() {
      return getReceivablesSummary();
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof getReceivablesSummary>>;
      if (!r.accounts.length) return "No customer has an outstanding balance.";
      return `${r.accounts.length} customer(s) owe money, totalling ${money(r.outstanding)} (${money(r.overdue)} overdue, ${r.overLimit} over their credit limit). Largest: ${r.accounts.slice(0, 5).map((a) => `${a.name} ${money(a.outstanding)}`).join(", ")}.`;
    },
  }),

  get_payables: tool({
    description: "Supplier accounts with outstanding balances and overdue invoices.",
    permission: "finance.view",
    schema: z.object({}),
    async run() {
      return getPayablesSummary();
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof getPayablesSummary>>;
      if (!r.accounts.length) return "No supplier invoices are outstanding.";
      return `${r.accounts.length} supplier(s) are owed money, totalling ${money(r.outstanding)} (${money(r.overdue)} overdue). Largest: ${r.accounts.slice(0, 5).map((a) => `${a.name} ${money(a.outstanding)}`).join(", ")}.`;
    },
  }),

  get_financial_dashboard: tool({
    description: "Full financial position for a period: revenue, cash received, profit, receivables, payables, cash position and payment breakdown.",
    permission: "finance.view",
    schema: rangeSchema,
    async run(a, ctx) {
      const range = resolveRange(a, ctx);
      return getFinancialDashboard(range);
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof getFinancialDashboard>>;
      return `Financial position ${r.range.from.toISOString().slice(0, 10)} to ${r.range.to.toISOString().slice(0, 10)}: revenue ${money(r.grossRevenue)}, cash actually received ${money(r.cashReceived)}, cost of goods sold ${money(r.costOfGoodsSold)}, operating expenses ${money(r.operatingExpenses)}, net profit ${money(r.netProfit)}. Outstanding: customers ${money(r.outstandingReceivables)}, suppliers ${money(r.outstandingPayables)}. Cash position ${money(r.cashPosition.total)}.`;
    },
  }),

  get_profit_and_loss: tool({
    description: "Income statement from posted journal entries: revenue, COGS, gross profit, operating expenses, net profit.",
    permission: "finance.view",
    schema: rangeSchema,
    async run(a, ctx) {
      const range = resolveRange(a, ctx);
      return incomeStatement(range);
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof incomeStatement>>;
      return `Profit and loss (${r.range.from.toISOString().slice(0, 10)} to ${r.range.to.toISOString().slice(0, 10)}), from posted journal entries: revenue ${money(r.grossRevenue)}, cost of goods sold ${money(r.costOfGoodsSold)}, gross profit ${money(r.grossProfit)} (${(r.grossMarginBps / 100).toFixed(1)}%), operating expenses ${money(r.operatingExpenses)}, net profit ${money(r.netProfit)}. VAT collected ${money(r.vatCollected)}. Ledger balanced: ${r.balanced}.`;
    },
  }),

  get_balance_sheet: tool({
    description: "Balance sheet at a date: assets, liabilities, equity and retained earnings.",
    permission: "finance.view",
    schema: rangeSchema,
    async run(a, ctx) {
      const range = resolveRange(a, ctx);
      return balanceSheet(range);
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof balanceSheet>>;
      return `Balance sheet to ${r.range.to.toISOString().slice(0, 10)}: assets ${money(r.assets)}, liabilities ${money(r.liabilities)}, equity ${money(r.equity)} (including retained earnings ${money(r.retainedEarnings)}). Assets = liabilities + equity: ${r.balanced}.`;
    },
  }),

  get_cash_flow: tool({
    description: "Cash movement in and out by cash and bank account for a period.",
    permission: "finance.view",
    schema: rangeSchema,
    async run(a, ctx) {
      const range = resolveRange(a, ctx);
      return cashFlowSummary(range);
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof cashFlowSummary>>;
      return `Cash flow: ${money(r.inflow)} in, ${money(r.outflow)} out, net ${money(r.netMovement)}. Closing cash and bank ${money(r.closingCash)}.`;
    },
  }),

  get_tax_summary: tool({
    description: "Output VAT, input VAT and the net amount payable for a period.",
    permission: "finance.view",
    schema: rangeSchema,
    async run(a, ctx) {
      const range = resolveRange(a, ctx);
      return getTaxSummary(range);
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof getTaxSummary>>;
      return `${r.label} summary: output ${money(r.outputVat)}, input ${money(r.inputVat)}, net payable ${money(r.netPayable)}. Withholding tax held ${money(r.withholdingTax)}. Configured rate ${r.ratePercent}%.`;
    },
  }),

  get_procurement_summary: tool({
    description: "Purchasing activity: total purchases, by supplier, pending/partially received/fully received orders, outstanding payables.",
    permission: "procurement.manage",
    schema: rangeSchema,
    async run(a, ctx) {
      const range = resolveRange(a, ctx);
      return getProcurementReport(range);
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof getProcurementReport>>;
      return `Procurement (${r.range.from.toISOString().slice(0, 10)} to ${r.range.to.toISOString().slice(0, 10)}): ${money(r.totals.totalPurchases)} across ${r.totals.orders} purchase order(s) — ${r.totals.pending} pending, ${r.totals.partiallyReceived} partially received, ${r.totals.fullyReceived} fully received. Outstanding payables ${money(r.outstandingPayables)} (${money(r.overduePayables)} overdue).${r.bySupplier.length ? ` Top supplier: ${r.bySupplier[0]!.supplierName} at ${money(r.bySupplier[0]!.total)}.` : ""}`;
    },
  }),

  detect_anomalies: tool({
    description: "Flags patterns needing human review: repeat refunds, unusual discounts, duplicate payment references, abnormal stock adjustments, drawer discrepancies. Never accuses anyone.",
    permission: "audit.view",
    schema: rangeSchema,
    async run(a, ctx) {
      const range = resolveRange(a, ctx);
      return detectAnomalies(range, ctx.user.id);
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof detectAnomalies>>;
      if (!r.findings.length) return "No unusual patterns were found in this period.";
      return `${r.findings.length} pattern(s) need a human look (${Object.entries(r.counts).map(([k, v]) => `${k.replace(/_/g, " ").toLowerCase()}: ${v}`).join(", ")}). ${r.findings.slice(0, 5).map((f) => f.title).join("; ")}. ${r.disclaimer}`;
    },
  }),

  get_customer_insight: tool({
    description: "Branch-scoped customer intelligence. With customer_id, returns one customer's real paid-order history, favourite products and recency. Without it, returns active/new/returning customers, repeat rate, channel mix and top customers. Includes evidence, confidence, sources and limitations.",
    permission: "customers.view",
    dataSources: ["orders", "order_items", "users"],
    freshness: "LIVE_QUERY",
    schema: z.object({
      customerId: z.string().uuid().optional().describe("Optional customer id; omit for a portfolio view"),
      from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
      branchId: z.string().uuid().optional(),
    }),
    async run(a, ctx) {
      return getCustomerInsight(a, ctx.user);
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof getCustomerInsight>>;
      const fmt = (minor: number) => formatMoney(minor, r.baseCurrency);
      if (r.mode === "CUSTOMER") {
        return `Customer insight for ${r.customer.name} (${r.period.from}–${r.period.to}): ${r.metrics.orderCount} paid order(s), ${fmt(r.metrics.revenue)} revenue, average order ${fmt(r.metrics.averageOrderValue)}. Last paid order: ${r.metrics.lastOrderAt ? new Date(r.metrics.lastOrderAt).toISOString().slice(0, 10) : "none in scope"}. ${r.favouriteProducts.length ? `Most-bought: ${r.favouriteProducts.slice(0, 3).map((p) => `${p.productName} (${p.units})`).join(", ")}.` : "No product history in this period."} Confidence ${r.confidence}; evidence: ${r.evidence.join(" ")} ${r.limitations} Sources: ${r.dataSource}, fresh at ${r.freshness}. Next: ${r.nextAuthorisedAction}`;
      }
      return `Customer insight (${r.period.from}–${r.period.to}): ${r.metrics.activeCustomers} active customer(s), ${r.metrics.newCustomers} new and ${r.metrics.returningCustomers} returning (${(r.metrics.repeatRateBps / 100).toFixed(1)}% repeat rate), ${r.metrics.orderCount} paid order(s), ${fmt(r.metrics.revenue)} revenue. ${r.topCustomers.length ? `Top: ${r.topCustomers.slice(0, 5).map((c) => `${c.name} ${fmt(c.revenue)}`).join(", ")}.` : "No paid customer activity."} Confidence ${r.confidence}; evidence: ${r.evidence.join(" ")} ${r.limitations} Sources: ${r.dataSource}, fresh at ${r.freshness}. Next: ${r.nextAuthorisedAction}`;
    },
  }),

  get_credit_exposure: tool({
    description: "Branch-safe customer credit exposure from the immutable ledger: outstanding and overdue balances, ageing buckets, credit-limit utilisation and accounts over limit. Read-only; never changes a facility or allocation.",
    permission: "customer_finance.view",
    dataSources: ["customer_ledger_entries", "customer_ledger_allocations", "customer_account_balances", "customer_credit_profiles"],
    freshness: "LIVE_QUERY",
    schema: z.object({ branchId: z.string().uuid().optional() }),
    async run(a, ctx) {
      return getCreditExposure(a, ctx.user);
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof getCreditExposure>>;
      const fmt = (minor: number) => formatMoney(minor, r.baseCurrency);
      const utilisation = r.metrics.utilisationBps == null ? "no approved-limit base" : `${(r.metrics.utilisationBps / 100).toFixed(1)}% of approved limits used`;
      return `Credit exposure: ${fmt(r.metrics.totalOutstanding)} outstanding across ${r.metrics.accountsWithExposure} account(s), ${fmt(r.metrics.totalOverdue)} overdue, ${r.metrics.overLimitAccounts} over limit; ${utilisation}. Ageing: current ${fmt(r.aging.current)}, 1–30 days ${fmt(r.aging.days1To30)}, 31–60 ${fmt(r.aging.days31To60)}, 61–90 ${fmt(r.aging.days61To90)}, over 90 ${fmt(r.aging.over90)}. ${r.accounts.length ? `Largest: ${r.accounts.slice(0, 5).map((a) => `${a.name} ${fmt(a.outstanding)}${a.overdue > 0 ? ` (${fmt(a.overdue)} overdue)` : ""}`).join(", ")}.` : "No open exposure."} Confidence ${r.confidence}; evidence: ${r.evidence.join(" ")} ${r.limitations} Sources: ${r.dataSource}, fresh at ${r.freshness}. Next: ${r.nextAuthorisedAction}`;
    },
  }),

  get_purchasing_recommendations: tool({
    description: "Read-only purchasing recommendations from branch-scoped demand, current stock, supplier lead times, reorder thresholds and open purchase orders. Explains quantity, supplier evidence, confidence and the human approval required; never creates spend.",
    permission: "procurement.manage",
    dataSources: ["orders", "order_items", "inventory", "product_variants", "supplier_products", "purchase_orders"],
    freshness: "LIVE_QUERY",
    schema: z.object({
      days: z.number().int().min(7).max(180).default(30),
      reviewDays: z.number().int().min(1).max(60).default(14),
      limit: z.number().int().min(1).max(50).default(12),
      branchId: z.string().uuid().optional(),
    }),
    async run(a, ctx) {
      return getPurchasingRecommendations(a, ctx.user);
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof getPurchasingRecommendations>>;
      const fmt = (minor: number) => formatMoney(minor, r.baseCurrency);
      if (!r.recommendations.length) {
        return `Purchasing review: no active variant met the reorder rule in the selected ${r.sampleDays}-day scope. ${r.evidence.join(" ")} ${r.limitations} Sources: ${r.dataSource}, fresh at ${r.freshness}. Next: ${r.nextAuthorisedAction}`;
      }
      return `Purchasing recommendations (${r.sampleDays}-day demand, ${r.recommendations.length} of ${r.metrics.candidates} candidate(s)): ${r.recommendations.slice(0, 6).map((p) => `${p.product} (${p.sku}) — buy ${p.suggestedQuantity} unit(s), ${p.available} available, ${p.soldInSample} sold, lead ${p.leadTimeDays} day(s), ${p.confidence} confidence${p.supplier ? `, supplier ${p.supplier.name}` : ", no linked supplier"}`).join("; ")}. Estimated recorded cost ${fmt(r.metrics.estimatedCostForReturned)} where currency matches. ${r.limitations} Sources: ${r.dataSource}, fresh at ${r.freshness}. Next: ${r.nextAuthorisedAction}`;
    },
  }),

  generate_report: tool({
    description: "Generates a saved business report: DAILY_SUMMARY, WEEKLY_REPORT, MONTHLY_SUMMARY, INVENTORY, PROCUREMENT or BRANCH_COMPARISON.",
    permission: "ai.analyst",
    schema: rangeSchema.extend({ kind: z.enum(["DAILY_SUMMARY", "WEEKLY_REPORT", "MONTHLY_SUMMARY", "INVENTORY", "PROCUREMENT", "BRANCH_COMPARISON"]).default("DAILY_SUMMARY") }),
    async run(a, ctx) {
      const range = resolveRange(a, ctx);
      return generateBusinessReport(a.kind as ReportKind, range, ctx.user.id, ctx.scope);
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof generateBusinessReport>>;
      return `${r.title}\n${r.sections.map((s) => `• ${s}`).join("\n")}`;
    },
  }),

  get_trial_balance: tool({
    description: "Trial balance by account for a period, proving total debits equal total credits.",
    permission: "finance.view",
    schema: rangeSchema,
    async run(a, ctx) {
      const range = resolveRange(a, ctx);
      return trialBalance(range);
    },
    narrate: (d) => {
      const r = d as Awaited<ReturnType<typeof trialBalance>>;
      return `Trial balance: total debits ${money(r.totals.debit)}, total credits ${money(r.totals.credit)} — balanced: ${r.totals.debit === r.totals.credit}. ${r.lines.length} account(s) had movement.`;
    },
  }),
} satisfies Record<string, ToolDef<z.ZodType>>;

export type AnalystToolName = keyof typeof ANALYST_TOOLS;

export function analystToolSpecs(): { type: "function"; function: { name: string; description: string; parameters: Record<string, unknown> } }[] {
  return Object.entries(ANALYST_TOOLS)
    .filter(([name]) => name !== "generate_report" || true)
    .map(([name, def]) => ({
      type: "function" as const,
      function: {
        name,
        description: def.description,
        parameters: { type: "object", properties: zodToJsonSchemaLite(def.schema), required: requiredKeys(def.schema) },
      },
    }));
}

function zodToJsonSchemaLite(schema: z.ZodType): Record<string, unknown> {
  const shape = (schema as unknown as { shape?: Record<string, z.ZodType> }).shape;
  if (!shape) return {};
  const props: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(shape)) {
    const d = (value as unknown as { description?: string }).description;
    const t = zodTypeName(value);
    if (t === "ZodOptional" || t === "ZodDefault") {
      const inner = (value as unknown as { _zod: { def: { innerType?: z.ZodType } } })._zod.def.innerType;
      props[key] = { ...describeType(inner), ...(d ? { description: d } : {}) };
    } else {
      props[key] = { ...describeType(value), ...(d ? { description: d } : {}) };
    }
  }
  return props;
}

function zodTypeName(value: z.ZodType | undefined): string | undefined {
  return (value as unknown as { _zod?: { def: { typeName?: string } } })?._zod?.def.typeName;
}

function describeType(value: z.ZodType | undefined): Record<string, unknown> {
  const t = zodTypeName(value);
  switch (t) {
    case "ZodNumber":
      return { type: "number" };
    case "ZodBoolean":
      return { type: "boolean" };
    case "ZodEnum":
      return { type: "string", enum: (value as unknown as { _zod: { def: { entries: string[] } } })._zod.def.entries };
    default:
      return { type: "string" };
  }
}

function requiredKeys(schema: z.ZodType): string[] {
  const shape = (schema as unknown as { shape?: Record<string, z.ZodType> }).shape;
  if (!shape) return [];
  return Object.entries(shape)
    .filter(([, v]) => {
      const t = zodTypeName(v);
      return t !== "ZodOptional" && t !== "ZodDefault";
    })
    .map(([k]) => k);
}

/** Executes one tool call with a server-side permission check and an audit row. */
export async function executeAnalystTool(name: string, rawArgs: unknown, ctx: AnalystContext, conversationId: string | null): Promise<AnalystToolResult> {
  const started = Date.now();
  const def = (ANALYST_TOOLS as Record<string, ToolDef<z.ZodType> | undefined>)[name];
  if (!def) return invalid(`There is no tool called "${name}". Use one of the documented tools.`);
  if (!hasPermission(ctx.user, def.permission)) {
    const result = denied(`Your role (${ctx.user.roleName}) does not include the "${def.permission}" permission needed for this data.`);
    await logTool(conversationId, name, rawArgs, result, Date.now() - started);
    return result;
  }
  const parsed = def.schema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    const result = invalid(`Arguments for ${name} were invalid: ${parsed.error.issues[0]?.message ?? "check the schema"}`);
    await logTool(conversationId, name, rawArgs, result, Date.now() - started);
    return result;
  }
  try {
    const data = await def.run(parsed.data, ctx);
    const result = ok(data);
    await logTool(conversationId, name, rawArgs, result, Date.now() - started);
    return result;
  } catch (e) {
    if (e instanceof ForbiddenError) {
      const result = denied(e.message);
      await logTool(conversationId, name, rawArgs, result, Date.now() - started);
      return result;
    }
    reportError(e, { scope: "ai.analyst_tool", tool: name });
    const message = e instanceof AppError ? e.message : "That question could not be answered from the business records right now.";
    const result: AnalystToolResult = { ok: false, data: { error: message }, status: "ERROR" };
    await logTool(conversationId, name, rawArgs, result, Date.now() - started);
    return result;
  }
}

async function logTool(conversationId: string | null, name: string, input: unknown, result: AnalystToolResult, durationMs: number) {
  if (!conversationId) return;
  try {
    await db.insert(aiToolExecutions).values({
      conversationId,
      toolName: `analyst.${name}`,
      input: (input ?? {}) as Record<string, unknown>,
      output: result.data as Record<string, unknown>,
      status: result.status,
      durationMs,
    });
  } catch (e) {
    reportError(e, { scope: "ai.analyst_tool_log", tool: name });
  }
}

/* ─────────────────────────── Deterministic fallback engine ─────────────────────────── */

type Intent = { tool: AnalystToolName; args?: Record<string, unknown>; test: RegExp };

const INTENTS: Intent[] = [
  { tool: "get_business_health", test: /\b(business health|health score|business score|how healthy|business overview)\b/i },
  { tool: "forecast_cash_flow", test: /\b(cash flow|cashflow|cash)\b.*\b(forecast|projection|predict|outlook|next month)\b|\bcash runway\b/i },
  { tool: "get_revenue_summary", test: /\b(revenue|sales|sold|earned|made|turnover|income)\b.*\b(today|yesterday|this week|this month|last month|week|month|day)\b|\bhow much\b.*\b(revenue|sales|money)\b/i },
  { tool: "compare_periods", test: /\b(compare|versus|vs\.?|up or down|increase|decrease|dropped|declined|why did)\b/i },
  { tool: "get_top_products", test: /\b(best sell|top sell|most sold|sells the most|best seller|popular)\b/i },
  { tool: "get_low_margin_products", test: /\b(lowest margin|low margin|least profitable|margin)\b/i },
  { tool: "get_branch_performance", test: /\b(branch|store|outlet|location)\b.*\b(best|perform|compare|revenue)\b/i },
  { tool: "get_employee_sales", test: /\b(employee|staff|cashier|salesperson|sales rep)\b.*\b(sales|sold|performance|best)\b/i },
  { tool: "get_restock_candidates", test: /\b(reorder|restock|re-order|buy more|order more stock|purchase)\b/i },
  { tool: "get_stock_forecast", test: /\b(stockout|run out|out of stock when|stock forecast|forecast stock)\b/i },
  { tool: "get_sales_forecast", test: /\b(forecast|predict|projection|expected revenue|next month)\b/i },
  { tool: "get_inventory_health", test: /\b(stock|inventory)\b.*\b(level|health|status|low|overview)\b/i },
  { tool: "get_pricing_analysis", test: /\b(pric(e|ing)|margin analysis|should i charge)\b/i },
  { tool: "get_outstanding_balances", test: /\b(owe|owed|outstanding|receivable|payable|debt)\b/i },
  { tool: "get_receivables", test: /\bcustomer\b.*\b(owe|balance|credit)\b/i },
  { tool: "get_payables", test: /\bsupplier\b.*\b(owe|balance|pay)\b/i },
  { tool: "get_profit_and_loss", test: /\b(profit|p&l|p and l|income statement|net profit|gross profit)\b/i },
  { tool: "get_balance_sheet", test: /\b(balance sheet|assets|liabilit|equity)\b/i },
  { tool: "get_cash_flow", test: /\b(cash flow|cash position|cash in|cash out)\b/i },
  { tool: "get_tax_summary", test: /\b(vat|tax|firs|withholding)\b/i },
  { tool: "get_procurement_summary", test: /\b(procurement|purchase order|purchasing|supplier performance)\b/i },
  { tool: "detect_anomalies", test: /\b(fraud|suspicious|anomal|unusual|discrepanc|abnormal)\b/i },
  { tool: "generate_report", test: /\b(report|summary|digest)\b/i },
  { tool: "get_financial_dashboard", test: /\b(financial|dashboard|financial position|overview)\b/i },
];

function relativeRangeFromText(text: string): { from?: string; to?: string } {
  const t = text.toLowerCase();
  const now = new Date();
  const iso = (d: Date) => new Date(d.getTime() - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  if (/\btoday\b/.test(t)) return { from: iso(startOfDay(now)), to: iso(now) };
  if (/\byesterday\b/.test(t)) {
    const y = new Date(now.getTime() - 86_400_000);
    return { from: iso(startOfDay(y)), to: iso(new Date(y.getTime() + 86_399_000)) };
  }
  if (/\bthis week\b/.test(t)) {
    const day = (now.getDay() + 6) % 7;
    return { from: iso(startOfDay(new Date(now.getTime() - day * 86_400_000))), to: iso(now) };
  }
  if (/\blast week\b/.test(t)) {
    const day = (now.getDay() + 6) % 7;
    const monday = startOfDay(new Date(now.getTime() - day * 86_400_000));
    return { from: iso(new Date(monday.getTime() - 7 * 86_400_000)), to: iso(new Date(monday.getTime() - 1000)) };
  }
  if (/\bthis month\b/.test(t)) return { from: iso(new Date(now.getFullYear(), now.getMonth(), 1)), to: iso(now) };
  if (/\blast month\b/.test(t)) {
    const first = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const last = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59);
    return { from: iso(first), to: iso(last) };
  }
  return {};
}

function reportKindFromText(text: string): ReportKind {
  const t = text.toLowerCase();
  if (/\bweekly\b/.test(t)) return "WEEKLY_REPORT";
  if (/\bmonthly\b/.test(t)) return "MONTHLY_SUMMARY";
  if (/\binventory\b|\bstock\b/.test(t)) return "INVENTORY";
  if (/\bprocurement\b|\bpurchase\b|\bsupplier\b/.test(t)) return "PROCUREMENT";
  if (/\bbranch\b/.test(t)) return "BRANCH_COMPARISON";
  return "DAILY_SUMMARY";
}

/** Answers from the same tools without an LLM, so the analyst works with no AI key configured. */
export async function builtinAnalystTurn(text: string, ctx: AnalystContext, conversationId: string | null): Promise<{ text: string; unresolved: boolean }> {
  const intent = INTENTS.find((i) => i.test.test(text));
  if (!intent) {
    return {
      text:
        "I can answer questions about your actual AVALON data — business health, revenue, profit, cash-flow outlook, products, stock, branches, employees, suppliers, payables, receivables, tax, forecasts and unusual activity. " +
        "Try: \"How healthy is the business?\", \"What is our cash-flow outlook?\", \"How much revenue did I make this month?\", \"Which products sold the most?\", \"What should I reorder?\".",
      unresolved: true,
    };
  }
  const args: Record<string, unknown> = { ...relativeRangeFromText(text), ...(intent.args ?? {}) };
  if (intent.tool === "generate_report") args.kind = reportKindFromText(text);
  const result = await executeAnalystTool(intent.tool, args, ctx, conversationId);
  if (!result.ok) {
    const message = (result.data as { error?: string }).error ?? "That could not be answered.";
    return { text: `I could not answer that: ${message}`, unresolved: true };
  }
  const def = ANALYST_TOOLS[intent.tool];
  const narrated = def.narrate ? def.narrate(result.data) : JSON.stringify(result.data);
  return { text: narrated, unresolved: false };
}

/* ─────────────────────────── Conversation entry point ─────────────────────────── */

export const MAX_ANALYST_MESSAGE = 1500;
const MAX_TOOL_ROUNDS = 5;
const HISTORY_LIMIT = 20;

function systemPrompt(user: SessionUser, scope: BranchScope) {
  return `You are the AVALON business analyst for ${user.name} (${user.roleName}).

You answer ONLY from the tools provided. Every number you state must come from a tool result in this conversation. Never invent, estimate from memory, or extrapolate a figure that a tool did not return. If a tool says there is not enough data, say exactly that.

Rules:
- Amounts are returned in base-currency minor units. Use the tool's baseCurrency field and format in that currency; never assume NGN or mix currencies.
- Always state the reporting period and, where relevant, the branch or scope a figure came from.
- Clearly separate ACTUAL results from FORECASTS and from RECOMMENDATIONS. Forecasts carry a confidence level — repeat it.
- Never claim a payment succeeded that a tool has not confirmed.
- Anomaly output is for human review. Do not accuse an employee or customer of wrongdoing.
- Pricing and reorder output is advisory. State that a human must approve any change.
- If a tool returns a permission error, tell the user which permission is missing and stop. Do not try to work around it.
${scope.unrestricted ? "- You can see every branch." : `- You are restricted to these branch ids: ${scope.branchIds.join(", ")}. Do not request or infer data from other branches.`}

Be concise. Lead with the answer, then the supporting figures.`;
}

export type AnalystTurnResult = { conversationId: string; reply: string; provider: string; toolsUsed: string[] };

export async function runAnalystTurn(input: { user: SessionUser; text: string; conversationId?: string | null; provider?: AiProvider | null }): Promise<AnalystTurnResult> {
  const text = input.text.replace(/\u0000/g, "").trim().slice(0, MAX_ANALYST_MESSAGE);
  if (!text) throw new AppError("Type a question first.", "AI_EMPTY_QUESTION", 400);
  if (!hasPermission(input.user, "ai.analyst")) {
    throw new ForbiddenError("Your role does not include access to the AI business analyst.", "AI_ANALYST_FORBIDDEN", {
      description: `The "${input.user.roleName}" role does not include the "ai.analyst" permission.`,
      action: "Ask a super administrator to grant the AI analyst permission.",
    });
  }
  const settings = await getSetting("ai");
  const scope = await getBranchScope(input.user);
  const ctx: AnalystContext = { user: input.user, scope };

  const [existing] = input.conversationId ? await db.select().from(aiConversations).where(eq(aiConversations.id, input.conversationId)).limit(1) : [];
  let conversationId: string;
  if (existing && existing.channel === "BUSINESS" && existing.userId === input.user.id) {
    conversationId = existing.id;
  } else {
    const [created] = await db.insert(aiConversations).values({ userId: input.user.id, sessionHash: `business:${input.user.id}`, channel: "BUSINESS", title: text.slice(0, 80) }).returning();
    conversationId = created!.id;
  }

  await db.insert(aiMessages).values({ conversationId, role: "user", content: text });

  const provider = input.provider !== undefined ? input.provider : resolveAiProvider(settings);
  const toolsUsed: string[] = [];
  let reply = "";
  let usedProvider = "builtin";

  if (provider) {
    try {
      const messages: ProviderMessage[] = [{ role: "system", content: systemPrompt(input.user, scope) }, ...(await loadAnalystHistory(conversationId)), { role: "user", content: text }];
      const specs = analystToolSpecs();
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        const res = await provider.chat({ messages, tools: specs, temperature: 0.1, maxTokens: 900 });
        if (!res.toolCalls.length) {
          reply = res.content.trim() || "I could not form an answer from the available data.";
          break;
        }
        const calls = res.toolCalls.slice(0, 6);
        messages.push({ role: "assistant", content: res.content, tool_calls: calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } })) });
        for (const call of calls) {
          toolsUsed.push(call.name);
          let args: unknown = {};
          try {
            args = call.arguments ? JSON.parse(call.arguments) : {};
          } catch {
            args = {};
          }
          const result = await executeAnalystTool(call.name, args, ctx, conversationId);
          messages.push({ role: "tool", content: JSON.stringify(result.data).slice(0, 8000), tool_call_id: call.id });
          await db.insert(aiMessages).values({ conversationId, role: "tool", content: JSON.stringify(result.data).slice(0, 8000), toolCallId: call.id });
        }
        if (round === MAX_TOOL_ROUNDS - 1) {
          const last = await provider.chat({ messages, tools: [], temperature: 0.1, maxTokens: 900 });
          reply = last.content.trim() || "I gathered the data but could not summarise it. Please ask a narrower question.";
        }
      }
      usedProvider = provider.key;
    } catch (e) {
      reportError(e, { scope: "ai.analyst_provider", provider: provider.key });
      const fallback = await builtinAnalystTurn(text, ctx, conversationId);
      reply = `${fallback.text}\n\n_(The AI provider was unavailable, so this answer came from the deterministic engine using the same business data.)_`;
    }
  } else {
    const fallback = await builtinAnalystTurn(text, ctx, conversationId);
    reply = fallback.text;
  }

  await db.insert(aiMessages).values({ conversationId, role: "assistant", content: reply, provider: usedProvider, model: provider?.model ?? null });
  await db.update(aiConversations).set({ updatedAt: new Date(), hasUnresolved: false }).where(eq(aiConversations.id, conversationId));

  return { conversationId, reply, provider: usedProvider, toolsUsed };
}

async function loadAnalystHistory(conversationId: string): Promise<ProviderMessage[]> {
  const rows = (await db.select().from(aiMessages).where(eq(aiMessages.conversationId, conversationId)).orderBy(desc(aiMessages.createdAt)).limit(HISTORY_LIMIT)).reverse();
  const out: ProviderMessage[] = [];
  for (const r of rows) {
    if (r.role === "user") out.push({ role: "user", content: r.content });
    else if (r.role === "assistant" && r.content) out.push({ role: "assistant", content: r.content });
    else if (r.role === "tool" && r.toolCallId) out.push({ role: "tool", content: r.content, tool_call_id: r.toolCallId });
  }
  return out;
}

export async function listAnalystConversations(userId: string, limit = 30) {
  return db
    .select({ id: aiConversations.id, title: aiConversations.title, createdAt: aiConversations.createdAt, updatedAt: aiConversations.updatedAt })
    .from(aiConversations)
    .where(eq(aiConversations.userId, userId))
    .orderBy(desc(aiConversations.updatedAt))
    .limit(limit);
}

export async function getAnalystMessages(conversationId: string, userId: string) {
  const [conversation] = await db.select().from(aiConversations).where(eq(aiConversations.id, conversationId)).limit(1);
  if (!conversation || conversation.channel !== "BUSINESS") throw new AppError("That conversation does not exist.", "CONVERSATION_NOT_FOUND", 404);
  if (conversation.userId !== userId) throw new ForbiddenError("That conversation belongs to another account.", "CONVERSATION_FORBIDDEN");
  const rows = await db.select().from(aiMessages).where(eq(aiMessages.conversationId, conversationId)).orderBy(asc(aiMessages.createdAt));
  return rows.filter((r) => r.role === "user" || (r.role === "assistant" && r.content)).map((r) => ({ id: r.id, role: r.role, content: r.content, createdAt: r.createdAt }));
}

