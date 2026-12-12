import type { Metadata } from "next";
import Link from "next/link";
import {
  detectAnomaliesAction,
  generateBusinessHealthAction,
  generateBusinessReportAction,
  generateCashFlowForecastAction,
  generateInventoryForecastsAction,
  generateSalesForecastAction,
  resolveAnomalyAction,
} from "@/actions/erp";
import { AdminHeader, Section, Stat } from "@/components/admin/bits";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { requireStaffPage } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/utils";
import {
  getInventoryHealth,
  getPricingAnalysis,
  getRestockRecommendations,
  listAnomalyFlags,
  listBusinessInsights,
  listInventoryForecasts,
  listSalesForecasts,
} from "@/services/analytics";
import { getBranchScope } from "@/services/locations";
import { forecastCashFlow, getBusinessHealth } from "@/services/ai/business-health";

export const metadata: Metadata = { title: "Business intelligence" };

const WINDOWS: [number, string][] = [
  [7, "Last 7 days"],
  [30, "Last 30 days"],
  [90, "Last 90 days"],
];

const SEVERITY_BADGE: Record<string, string> = { HIGH: "", MEDIUM: "badge-gold", LOW: "badge-green", INFO: "badge-green" };

/**
 * Business intelligence: forecasting, pricing analysis, anomaly review and generated reports.
 *
 * Everything on this page is either a query over posted records or a projection clearly labelled as
 * one. Nothing here changes a price, raises a purchase order or closes an alert on its own — each
 * recommendation links to the screen where an authorized employee takes the action.
 */
export default async function InsightsAdmin({ searchParams }: { searchParams: Promise<{ days?: string }> }) {
  const user = await requireStaffPage("ai.analyst");
  const sp = await searchParams;
  const daysParam = Number(sp.days);
  const days = [7, 30, 90].includes(daysParam) ? daysParam : 30;
  const to = new Date();
  const from = new Date(to.getTime() - days * 86_400_000);
  const range = { from, to, branchId: null };

  const scope = await getBranchScope(user);
  const [health, restock, pricing, forecasts, salesForecasts, anomalies, insights, businessHealth, cashFlow] = await Promise.all([
    getInventoryHealth(scope),
    getRestockRecommendations(days),
    getPricingAnalysis(range, 25),
    listInventoryForecasts(40),
    listSalesForecasts(5),
    listAnomalyFlags("OPEN", 40),
    listBusinessInsights(12),
    getBusinessHealth(range, scope),
    forecastCashFlow({ horizonDays: days, sampleDays: Math.max(30, days) }, scope),
  ]);
  const baseMoney = (minor: number) => formatMoney(minor, businessHealth.baseCurrency);
  const healthTone = businessHealth.grade === "STRONG" ? "badge-green" : businessHealth.grade === "STABLE" ? "badge-gold" : businessHealth.grade === "INSUFFICIENT_DATA" ? "" : "badge-amber";

  const href = (d: number) => `/admin/insights?days=${d}`;
  const atRisk = forecasts.filter((f) => f.estimatedStockoutAt !== null);

  return (
    <>
      <AdminHeader
        title="Business intelligence"
        description="Forecasts, pricing analysis, anomaly review and reports — every figure computed from your orders, stock and ledger. Recommendations are advisory until an authorized employee acts on them."
        actions={
          <>
            <Link className="btn btn-ghost" href="/admin/analyst">Ask the analyst</Link>
            <Link className="btn btn-ghost" href="/admin/analytics">Sales analytics</Link>
          </>
        }
      />

      <div className="mb-5 flex flex-wrap items-center gap-2">
        {WINDOWS.map(([window, label]) => (
          <Link key={window} className={`btn btn-sm ${days === window ? "btn-gold" : "btn-outline"}`} href={href(window)}>
            {label}
          </Link>
        ))}
        <span className="text-xs text-faint">
          {formatDate(from)} – {formatDate(to)} · {scope.unrestricted ? "all branches" : `${scope.branchIds.length} assigned branch(es)`}
        </span>
      </div>

      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <Stat label="Out of stock" value={String(health.outOfStock)} hint={`${health.variantsTracked} variants tracked`} tone={health.outOfStock ? "warn" : undefined} />
        <Stat label="Below reorder point" value={String(health.lowStock)} hint="Sellable units, reserved excluded" tone={health.lowStock ? "warn" : undefined} />
        <Stat label="Overstocked" value={String(health.overstock)} hint="Above the overstock threshold" />
        <Stat label="Stockout risk" value={String(atRisk.length)} hint={`within ${forecasts[0]?.horizonDays ?? 30} days`} tone={atRisk.length ? "warn" : undefined} />
        <Stat label="Open alerts" value={String(anomalies.length)} hint="Patterns awaiting a human look" tone={anomalies.length ? "warn" : undefined} />
      </div>

      <div className="mb-6 grid gap-6 xl:grid-cols-2">
        <Section
          title="Executive business health"
          actions={
            <JsonForm action={generateBusinessHealthAction} className="flex items-end gap-2">
              <div>
                <label className="label" htmlFor="bh-days">Window</label>
                <select id="bh-days" name="days" defaultValue={days} className="input w-28">
                  {WINDOWS.map(([window, label]) => <option key={window} value={window}>{label}</option>)}
                </select>
              </div>
              <Submit className="btn-sm">Save assessment</Submit>
            </JsonForm>
          }
        >
          <div className="p-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <span className={`badge ${healthTone}`}>{businessHealth.grade.replace(/_/g, " ")}</span>
                <p className="mt-2 text-3xl font-semibold tabular-nums">{businessHealth.score}<span className="text-base font-normal text-muted">/100</span></p>
                <p className="mt-1 text-xs text-faint">{businessHealth.dataSufficiency === "INSUFFICIENT_SALES_HISTORY" ? "Not enough paid orders for a trading verdict" : "Rule-based prioritisation score"}</p>
              </div>
              <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-xs">
                <dt className="text-muted">Revenue</dt><dd className="text-right font-medium">{baseMoney(businessHealth.metrics.revenue)}</dd>
                <dt className="text-muted">Gross margin</dt><dd className="text-right font-medium">{(businessHealth.metrics.grossMarginBps / 100).toFixed(1)}%</dd>
                <dt className="text-muted">Receivables overdue</dt><dd className="text-right font-medium">{baseMoney(businessHealth.metrics.receivablesOverdue)}</dd>
                <dt className="text-muted">Open anomalies</dt><dd className="text-right font-medium">{businessHealth.metrics.openAnomalies}</dd>
              </dl>
            </div>
            <p className="mt-3 text-xs text-faint">{businessHealth.scoreNote}</p>
            <ul className="mt-4 space-y-3">
              {businessHealth.recommendations.slice(0, 5).map((r) => (
                <li key={`${r.domain}:${r.title}`} className="rounded-lg border border-line bg-surface p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-medium">{r.title}</span>
                    <span className={`badge ${r.priority === "HIGH" ? "" : r.priority === "MEDIUM" ? "badge-gold" : "badge-green"}`}>{r.priority}</span>
                  </div>
                  <p className="mt-1 text-xs leading-relaxed text-muted">{r.detail}</p>
                  <Link href={r.href} className="link mt-2 inline-block text-xs">{r.action} →</Link>
                </li>
              ))}
            </ul>
          </div>
        </Section>

        <Section
          title="Cash-flow outlook"
          actions={
            <JsonForm action={generateCashFlowForecastAction} className="flex items-end gap-2">
              <div>
                <label className="label" htmlFor="cf-horizon">Horizon</label>
                <input id="cf-horizon" name="horizonDays" type="number" min={7} max={180} defaultValue={days} className="input w-20" />
              </div>
              <div>
                <label className="label" htmlFor="cf-sample">Sample</label>
                <input id="cf-sample" name="sampleDays" type="number" min={14} max={365} defaultValue={90} className="input w-20" />
              </div>
              <Submit className="btn-sm">Save outlook</Submit>
            </JsonForm>
          }
        >
          <div className="p-5">
            <div className="mb-4 flex items-center justify-between">
              <span className={`badge ${cashFlow.confidence === "HIGH" ? "badge-green" : cashFlow.confidence === "MEDIUM" ? "badge-gold" : ""}`}>{cashFlow.confidence} confidence</span>
              <span className="text-xs text-faint">next {cashFlow.horizonDays} days · {cashFlow.baseCurrency}</span>
            </div>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div className="rounded-lg border border-line bg-surface p-3"><dt className="text-xs text-muted">Expected in</dt><dd className="mt-1 font-semibold">{baseMoney(cashFlow.expectedInflow)}</dd></div>
              <div className="rounded-lg border border-line bg-surface p-3"><dt className="text-xs text-muted">Expected out</dt><dd className="mt-1 font-semibold">{baseMoney(cashFlow.expectedOutflow)}</dd></div>
              <div className="rounded-lg border border-line bg-surface p-3"><dt className="text-xs text-muted">Projected net</dt><dd className={`mt-1 font-semibold ${cashFlow.projectedNet < 0 ? "text-danger" : "text-success"}`}>{baseMoney(cashFlow.projectedNet)}</dd></div>
              <div className="rounded-lg border border-line bg-surface p-3"><dt className="text-xs text-muted">Closing cash</dt><dd className="mt-1 font-semibold text-gold-bright">{baseMoney(cashFlow.projectedClosingCash)}</dd></div>
            </dl>
            <p className="mt-3 text-xs text-muted">Indicative closing-cash range: {baseMoney(cashFlow.uncertaintyBand.low)} – {baseMoney(cashFlow.uncertaintyBand.high)}.</p>
            <p className="mt-2 text-xs text-faint">Receivables {baseMoney(cashFlow.obligations.receivablesOutstanding)} and payables {baseMoney(cashFlow.obligations.payablesOutstanding)} are context only, not double-counted in the run-rate.</p>
            <p className="mt-3 border-t border-line pt-3 text-xs leading-relaxed text-faint">{cashFlow.assumptions} {cashFlow.limitations}</p>
          </div>
        </Section>
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        <Section
          title="Stockout forecast"
          actions={
            <JsonForm action={generateInventoryForecastsAction} className="flex items-end gap-2">
              <div>
                <label className="label" htmlFor="fc-horizon">Horizon (days)</label>
                <input id="fc-horizon" name="horizonDays" type="number" min={7} max={180} defaultValue={30} className="input w-24" />
              </div>
              <div>
                <label className="label" htmlFor="fc-sample">Sample (days)</label>
                <input id="fc-sample" name="sampleDays" type="number" min={14} max={365} defaultValue={90} className="input w-24" />
              </div>
              <Submit className="btn-sm">Run</Submit>
            </JsonForm>
          }
        >
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Available</th>
                  <th>Sold</th>
                  <th>Stockout</th>
                  <th>Suggest</th>
                  <th>Confidence</th>
                </tr>
              </thead>
              <tbody>
                {forecasts.map((f) => (
                  <tr key={f.id}>
                    <td>
                      <div className="font-medium">{f.productName ?? f.sku}</div>
                      <div className="text-xs text-faint">{f.sku}</div>
                    </td>
                    <td className={f.available === 0 ? "text-danger" : "text-muted"}>{f.available}</td>
                    <td className="text-muted">
                      {f.unitsSold} in {f.sampleDays}d
                      <div className="text-xs text-faint">{(f.avgDailyUnitsX100 / 100).toFixed(2)}/day</div>
                    </td>
                    <td className="whitespace-nowrap text-muted">{f.estimatedStockoutAt ? formatDate(f.estimatedStockoutAt) : "beyond horizon"}</td>
                    <td className="font-medium">{f.recommendedQuantity || "—"}</td>
                    <td>
                      <span className={`badge ${f.confidence === "HIGH" ? "badge-green" : f.confidence === "MEDIUM" ? "badge-gold" : ""}`}>{f.confidence}</span>
                    </td>
                  </tr>
                ))}
                {!forecasts.length ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-muted">
                      No forecast has been run yet. Press <strong>Run</strong> to project stockouts from real sales history.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          <p className="border-t border-line px-4 py-3 text-xs text-faint">
            {forecasts[0]?.explanation ?? "Demand is averaged across the sample window. Products with fewer than 7 selling days are labelled LOW confidence — a projection on thin data is not a reliable prediction."}
          </p>
        </Section>

        <Section
          title="Sales forecast"
          actions={
            <JsonForm action={generateSalesForecastAction} className="flex items-end gap-2">
              <div>
                <label className="label" htmlFor="sf-horizon">Horizon (days)</label>
                <input id="sf-horizon" name="horizonDays" type="number" min={7} max={180} defaultValue={30} className="input w-24" />
              </div>
              <div>
                <label className="label" htmlFor="sf-sample">Sample (days)</label>
                <input id="sf-sample" name="sampleDays" type="number" min={14} max={365} defaultValue={90} className="input w-24" />
              </div>
              <Submit className="btn-sm">Project</Submit>
            </JsonForm>
          }
        >
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead>
                <tr>
                  <th>Generated</th>
                  <th>Scope</th>
                  <th>Period</th>
                  <th>Expected revenue</th>
                  <th>Units</th>
                  <th>Confidence</th>
                </tr>
              </thead>
              <tbody>
                {salesForecasts.map((f) => (
                  <tr key={f.id}>
                    <td className="whitespace-nowrap text-muted">
                      {formatDate(f.createdAt, true)}
                      <div className="text-xs text-faint">{f.generatedByName ?? "System"}</div>
                    </td>
                    <td className="text-muted">{f.scopeType === "GLOBAL" ? "All branches" : "Assigned branches"}</td>
                    <td className="whitespace-nowrap text-muted">
                      {formatDate(f.periodStart)} – {formatDate(f.periodEnd)}
                    </td>
                    <td className="font-medium">{formatMoney(Number(f.expectedRevenue ?? 0))}</td>
                    <td className="text-muted">{f.expectedUnits}</td>
                    <td>
                      <span className={`badge ${f.confidence === "HIGH" ? "badge-green" : f.confidence === "MEDIUM" ? "badge-gold" : ""}`}>{f.confidence}</span>
                    </td>
                  </tr>
                ))}
                {!salesForecasts.length ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-muted">
                      No projection yet. Press <strong>Project</strong> to build one from paid orders.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          <p className="border-t border-line px-4 py-3 text-xs text-faint">
            {salesForecasts[0]?.assumptions ?? "Weekday-weighted moving average of paid orders."} A projection is not a commitment: promotions, stockouts and holidays are not modelled.
          </p>
        </Section>
      </div>

      <Section
        className="mt-6"
        title={`Reorder suggestions — last ${days} days`}
        actions={
          <span className="text-xs text-muted">
            {restock.advisory ? "Advisory only" : ""} · estimated {formatMoney(restock.totalEstimatedCost)} ·{" "}
            <Link className="link" href="/admin/purchase-orders">
              raise a purchase order
            </Link>
          </span>
        }
      >
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table">
            <thead>
              <tr>
                <th>Product</th>
                <th>Available</th>
                <th>Sold</th>
                <th>Cover</th>
                <th>Lead time</th>
                <th>Suggested qty</th>
                <th>Supplier</th>
                <th>Est. cost</th>
                <th>Urgency</th>
              </tr>
            </thead>
            <tbody>
              {restock.suggestions.map((s) => (
                <tr key={s.variantId}>
                  <td>
                    <div className="font-medium">{s.product}</div>
                    <div className="text-xs text-faint">{s.sku}</div>
                  </td>
                  <td className={s.available === 0 ? "text-danger" : "text-muted"}>{s.available}</td>
                  <td className="text-muted">{s.soldRecently}</td>
                  <td className="text-muted">{s.coverDays === null ? "—" : `${s.coverDays}d`}</td>
                  <td className="text-muted">{s.leadTimeDays}d</td>
                  <td className="font-medium">{s.suggestedQuantity}</td>
                  <td className="text-muted">{s.supplierName ?? "—"}</td>
                  <td className="whitespace-nowrap text-muted">{formatMoney(s.estimatedCost)}</td>
                  <td>
                    <span className={`badge ${s.urgency === "OUT_OF_STOCK" ? "" : s.urgency === "BELOW_LEAD_TIME" ? "badge-gold" : "badge-green"}`}>
                      {s.urgency.replace(/_/g, " ")}
                    </span>
                  </td>
                </tr>
              ))}
              {!restock.suggestions.length ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-muted">
                    Nothing needs reordering on the last {days} days of sales.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <p className="border-t border-line px-4 py-3 text-xs text-faint">{restock.note}</p>
      </Section>

      <Section className="mt-6" title={`Pricing intelligence — last ${days} days`} actions={<span className="badge badge-gold">Advisory</span>}>
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table">
            <thead>
              <tr>
                <th>Product</th>
                <th>Price</th>
                <th>Unit cost</th>
                <th>Units</th>
                <th>Revenue</th>
                <th>Profit</th>
                <th>Margin</th>
                <th>Suggestion</th>
              </tr>
            </thead>
            <tbody>
              {pricing.lines.map((l) => (
                <tr key={l.variantId}>
                  <td>
                    <div className="font-medium">{l.product}</div>
                    <div className="text-xs text-faint">{l.sku}</div>
                  </td>
                  <td className="whitespace-nowrap">{formatMoney(l.retailPrice)}</td>
                  <td className="whitespace-nowrap text-muted">{formatMoney(l.unitCost ?? 0)}</td>
                  <td className="text-muted">{l.units}</td>
                  <td className="whitespace-nowrap text-muted">{formatMoney(l.revenue)}</td>
                  <td className={`whitespace-nowrap ${l.profit < 0 ? "text-danger" : ""}`}>{formatMoney(l.profit)}</td>
                  <td className={l.marginBps < 500 ? "text-danger" : ""}>{(l.marginBps / 100).toFixed(1)}%</td>
                  <td className="max-w-sm text-xs">
                    <span className={`badge ${l.suggestedAction === "HOLD" ? "badge-green" : "badge-gold"}`}>{l.suggestedAction.replace(/_/g, " ")}</span>
                    <span className="ml-2 text-muted">{l.note}</span>
                  </td>
                </tr>
              ))}
              {!pricing.lines.length ? (
                <tr>
                  <td colSpan={8} className="py-8 text-center text-muted">
                    No priced sales with a recorded cost in this period.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
        <p className="border-t border-line px-4 py-3 text-xs text-faint">{pricing.note}</p>
      </Section>

      <Section
        className="mt-6"
        title="Patterns for review"
        actions={
          <JsonForm action={detectAnomaliesAction} className="flex items-end gap-2">
            <div>
              <label className="label" htmlFor="an-days">Look back (days)</label>
              <input id="an-days" name="days" type="number" min={1} max={365} defaultValue={days} className="input w-24" />
            </div>
            <Submit className="btn-sm">Scan</Submit>
          </JsonForm>
        }
      >
        <p className="px-4 pt-3 text-xs text-muted">
          These are patterns in the records that deserve a human look — repeated refunds, unusual discounts, stock adjustments, duplicate payment references, drawer
          variances. They are not findings of wrongdoing, and nobody should be treated as at fault without an investigation.
        </p>
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table">
            <thead>
              <tr>
                <th>Detected</th>
                <th>Severity</th>
                <th>Pattern</th>
                <th>What the records show</th>
                <th><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {anomalies.map((a) => (
                <tr key={a.id}>
                  <td className="whitespace-nowrap text-muted">{formatDate(a.detectedAt, true)}</td>
                  <td>
                    <span className={`badge ${SEVERITY_BADGE[a.severity] ?? ""}`}>{a.severity}</span>
                  </td>
                  <td className="font-medium">{a.title}</td>
                  <td className="max-w-xl text-xs text-muted">{a.detail}</td>
                  <td>
                    <div className="flex gap-2">
                      <JsonForm action={resolveAnomalyAction}>
                        <input type="hidden" name="id" value={a.id} />
                        <input type="hidden" name="status" value="REVIEWED" />
                        <Submit className="btn-sm btn-outline">Reviewed</Submit>
                      </JsonForm>
                      <JsonForm action={resolveAnomalyAction}>
                        <input type="hidden" name="id" value={a.id} />
                        <input type="hidden" name="status" value="DISMISSED" />
                        <Submit className="btn-sm btn-ghost" confirm="Dismiss this alert? It will no longer appear in the open list.">
                          Dismiss
                        </Submit>
                      </JsonForm>
                    </div>
                  </td>
                </tr>
              ))}
              {!anomalies.length ? (
                <tr>
                  <td colSpan={5} className="py-8 text-center text-muted">
                    No open alerts. Run a scan to check the last few weeks of activity.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </Section>

      <Section
        className="mt-6"
        title="Generated reports"
        actions={
          <JsonForm action={generateBusinessReportAction} className="flex w-full min-w-0 flex-wrap items-end gap-2 sm:w-auto">
            <div className="min-w-0 flex-1 sm:flex-none">
              <label className="label" htmlFor="rp-kind">Report</label>
              <select id="rp-kind" name="kind" className="input w-full min-w-0 sm:w-60">
                <option value="DAILY_SUMMARY">Daily business summary</option>
                <option value="WEEKLY_REPORT">Weekly performance report</option>
                <option value="MONTHLY_SUMMARY">Monthly financial summary</option>
                <option value="INVENTORY">Inventory intelligence</option>
                <option value="PROCUREMENT">Procurement recommendations</option>
                <option value="BRANCH_COMPARISON">Branch comparison</option>
              </select>
            </div>
            <div>
              <label className="label" htmlFor="rp-days">Period (days)</label>
              <input id="rp-days" name="days" type="number" min={1} max={365} defaultValue={days} className="input w-24" />
            </div>
            <Submit className="btn-sm">Generate</Submit>
          </JsonForm>
        }
      >
        <ul className="divide-y divide-line">
          {insights.map((r) => (
            <li key={r.id} className="px-4 py-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <span className="text-sm font-medium">{r.title}</span>
                <span className="text-xs text-faint">
                  {formatDate(r.createdAt, true)} · {r.generatedByName ?? "System"}
                </span>
              </div>
              <p className="mt-1 text-xs text-muted">{r.summary}</p>
            </li>
          ))}
          {!insights.length ? <li className="px-4 py-8 text-center text-sm text-muted">No reports generated yet.</li> : null}
        </ul>
        <p className="border-t border-line px-4 py-3 text-xs text-faint">
          Reports are assembled from posted orders, payments, stock and ledger records. Where a figure is a projection it is labelled as one.
        </p>
      </Section>
    </>
  );
}
