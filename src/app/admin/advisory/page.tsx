import type { Metadata } from "next";
import {
  assessOrderRiskAction,
  decideAiRecommendationAction,
  decidePricingAction,
  generateInventoryAdviceAction,
  generatePricingAdviceAction,
  generateSalesForecastAction,
  publishPricingAction,
  reviewRiskAction,
} from "@/actions/advisory";
import { AdminHeader, Section, Stat } from "@/components/admin/bits";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { requireStaffPage } from "@/lib/auth/session";
import { permissionGranted } from "@/lib/auth/permissions";
import { formatMoney } from "@/lib/utils";
import { listAiRecommendations, listPricingRecommendations, listRiskAssessments } from "@/services/ai/advisory";
import { listOrdersAdmin } from "@/services/orders";

export const metadata: Metadata = { title: "AI advisory & risk" };

export default async function AdvisoryAdmin() {
  const user = await requireStaffPage("ai.view");
  const [inventory, forecasts, risk, pricing, recentOrders] = await Promise.all([
    listAiRecommendations({ domain: "INVENTORY", limit: 60 } as { domain?: string; status?: string }),
    listAiRecommendations({ domain: "SALES" }),
    listRiskAssessments(40),
    listPricingRecommendations(100),
    listOrdersAdmin({ pageSize: 30 }),
  ]);
  const has = (permission: string) => permissionGranted(user.permissions, permission);
  const canManage = has("ai.manage") || has("ai.analyst") || has("inventory.manage");
  const canAnalyse = canManage || has("ai.view");
  const canPrice = has("products.edit") || has("products.manage");
  const canRisk = has("orders.view") || has("orders.manage");
  const canReviewRisk = has("orders.manage") || has("finance.manage") || has("ai.manage");
  const pending = inventory.filter((r) => r.status === "PENDING").length;

  return (
    <>
      <AdminHeader
        title="AI advisory & risk"
        description="Decision-support only. Recommendations expose assumptions, confidence, evidence and limitations. Nothing is purchased, published or blocked without explicit human approval."
      />
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Pending inventory advice" value={pending} tone={pending ? "warn" : "gold"} />
        <Stat label="Sales forecasts" value={forecasts.length} />
        <Stat label="High risk" value={risk.filter((r) => r.level === "HIGH").length} tone="warn" />
        <Stat label="Pricing recommendations" value={pricing.filter((r) => r.status === "PENDING").length} />
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-3">
        <Section title="Inventory advice">
          <div className="space-y-3 p-5">
            <p className="text-sm text-muted">120 days of sales, weekday seasonality, trend, lead time, safety stock and open purchase orders. Draft POs are created only when you explicitly request them.</p>
            {canAnalyse ? <JsonForm action={generateInventoryAdviceAction}><Submit className="btn-sm">Generate recommendations</Submit></JsonForm> : null}
          </div>
        </Section>
        <Section title="Sales forecast">
          <div className="space-y-3 p-5">
            <p className="text-sm text-muted">Horizon: 30 days from 120 days of paid orders. Uncertainty widens with zero-sales periods and inconsistent daily volume.</p>
            {canAnalyse ? <JsonForm action={generateSalesForecastAction}><Submit className="btn-sm">Generate forecast</Submit></JsonForm> : null}
          </div>
        </Section>
        {canRisk ? <Section title="Order risk review">
          <JsonForm action={assessOrderRiskAction} className="grid gap-2 p-5">
            <div><label className="label">Order</label><select name="orderId" className="input" required><option value="">Select…</option>{recentOrders.rows.map((o) => <option key={o.id} value={o.id}>{o.number} — {o.customerName} — {formatMoney(o.total)}</option>)}</select></div>
            <p className="text-xs text-faint">Rules detect unusual value, cancellation history, contact quality and payment velocity. Human review only — the order is not blocked.</p>
            <Submit className="btn-sm">Assess risk</Submit>
          </JsonForm>
        </Section> : null}
      </div>

      <Section title="Inventory recommendations" className="mt-6">
        <div className="divide-y divide-line">
          {inventory.map((r) => {
            const data = r.recommendation as Record<string, number | string | string[] | null>;
            return (
              <div key={r.id} className="grid gap-3 px-5 py-4 lg:grid-cols-[1fr_auto]">
                <div>
                  <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{r.title}</span><span className={`badge ${r.status === "PENDING" ? "badge-amber" : r.status === "ACCEPTED" || r.status === "EDITED" ? "badge-green" : ""}`}>{r.status}</span><span className="text-xs text-faint">confidence {(r.confidenceBps / 100).toFixed(0)}%</span></div>
                  <p className="mt-1 text-sm text-muted">{r.summary}</p>
                  <p className="mt-1 text-xs text-faint">Recommended qty {String(data.recommendedQuantity ?? "—")} · daily demand {String(data.averageDailyDemand ?? "—")} · lead {String(data.leadTimeDays ?? "—")}d · safety stock {String(data.safetyStock ?? "—")}</p>
                  {Array.isArray(data.limitations) ? <ul className="mt-2 list-disc pl-5 text-xs text-muted">{data.limitations.map((x) => <li key={String(x)}>{String(x)}</li>)}</ul> : null}
                </div>
                {r.status === "PENDING" && canManage ? (
                  <JsonForm action={decideAiRecommendationAction} className="flex flex-wrap items-start gap-2">
                    <input type="hidden" name="recommendationId" value={r.id} />
                    <input name="editedQuantity" type="number" min="0" className="input h-8 w-24 text-xs" placeholder="Edit qty" />
                    <select name="decision" className="input h-8 w-28 text-xs"><option value="ACCEPTED">Accept</option><option value="EDITED">Edit</option><option value="REJECTED">Reject</option></select>
                    <input name="note" className="input h-8 w-40 text-xs" placeholder="Note" />
                    <label className="flex items-center gap-1 text-xs"><input type="checkbox" name="createDraftPurchase" value="true" className="check" /> Draft PO</label>
                    <Submit className="btn-sm">Save decision</Submit>
                  </JsonForm>
                ) : <p className="text-xs text-faint">{r.decisionNote ?? "Decided"}</p>}
              </div>
            );
          })}
          {!inventory.length ? <p className="p-6 text-center text-sm text-muted">No inventory advice generated yet.</p> : null}
        </div>
      </Section>

      <Section title="Sales forecast recommendations" className="mt-6">
        <div className="grid gap-4 p-5 md:grid-cols-2 xl:grid-cols-3">
          {forecasts.slice(0, 12).map((r) => {
            const data = r.recommendation as Record<string, number | string | string[]>;
            return <div key={r.id} className="rounded-xl border border-line p-4"><div className="flex justify-between gap-2"><p className="font-medium">{r.title}</p><span className="badge">{r.status}</span></div><p className="mt-1 text-sm text-muted">{r.summary}</p><p className="mt-2 text-xs text-faint">Expected units {String(data.expectedUnits ?? "—")} · confidence {(r.confidenceBps / 100).toFixed(0)}%</p>{Array.isArray(data.assumptions) ? <ul className="mt-2 list-disc pl-4 text-xs text-muted">{data.assumptions.map((x) => <li key={String(x)}>{String(x)}</li>)}</ul> : null}</div>;
          })}
          {!forecasts.length ? <p className="text-sm text-muted">No forecasts yet.</p> : null}
        </div>
      </Section>

      <Section title="Risk reviews" className="mt-6">
        <div className="divide-y divide-line">
          {risk.map((r) => (
            <div key={r.id} className="grid gap-3 px-5 py-4 lg:grid-cols-[1fr_auto]">
              <div><div className="flex flex-wrap items-center gap-2"><span className="font-medium">{r.subjectType} {r.subjectId.slice(0, 8)}…</span><span className={`badge ${r.level === "HIGH" ? "badge-red" : r.level === "MEDIUM" ? "badge-amber" : "badge-green"}`}>{r.level}</span><span className="text-xs text-faint">score {(r.scoreBps / 100).toFixed(0)}%</span></div><p className="mt-1 text-sm text-muted">{r.explanation}</p></div>
              {r.requiresHumanReview && !r.reviewedAt && canReviewRisk ? (
                <JsonForm action={reviewRiskAction} className="flex flex-wrap items-start gap-2"><input type="hidden" name="assessmentId" value={r.id} /><select name="outcome" className="input h-8 w-32 text-xs"><option value="CLEARED">Cleared</option><option value="ESCALATED">Escalated</option></select><input name="note" className="input h-8 w-56 text-xs" placeholder="Review note (min 5 chars)" required /><Submit className="btn-sm">Record review</Submit></JsonForm>
              ) : <p className="text-xs text-faint">{r.outcome ?? "No review required"}</p>}
            </div>
          ))}
          {!risk.length ? <p className="p-5 text-sm text-muted">No risk assessments yet.</p> : null}
        </div>
      </Section>

      <Section title="Pricing advisor" className="mt-6">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line p-5">
          <p className="max-w-3xl text-sm text-muted">Suggestions are advisory. Accept or edit first; then explicitly publish with the confirmation word. Publishing below cost is blocked, and every live change writes price history.</p>
          {canPrice ? <JsonForm action={generatePricingAdviceAction}><Submit className="btn-sm">Generate pricing advice</Submit></JsonForm> : null}
        </div>
        <div className="overflow-x-auto table-scroll" tabIndex={0}><table className="table"><thead><tr><th>Product</th><th>Current</th><th>Suggested</th><th>Margin</th><th>Reason</th><th>Decision</th></tr></thead>
          <tbody>{pricing.map((r) => <tr key={r.id}><td><span className="font-medium">{String((r.evidence as Record<string, unknown>).product ?? "Variant")}</span><span className="ml-2 font-mono text-xs text-faint">{String((r.evidence as Record<string, unknown>).sku ?? "")}</span></td><td>{formatMoney(r.currentPrice)}</td><td>{r.suggestedPrice ? formatMoney(r.suggestedPrice) : "—"}</td><td className="text-muted">{r.suggestedMarginBps != null ? `${(r.suggestedMarginBps / 100).toFixed(1)}%` : "—"}</td><td className="max-w-md text-xs text-muted">{r.reason}</td><td>{r.status === "PENDING" && canPrice ? <div className="flex flex-wrap gap-1"><JsonForm action={decidePricingAction}><input type="hidden" name="recommendationId" value={r.id} /><input type="hidden" name="decision" value="ACCEPTED" /><Submit className="btn-sm btn-outline">Accept</Submit></JsonForm><JsonForm action={decidePricingAction}><input type="hidden" name="recommendationId" value={r.id} /><input type="hidden" name="decision" value="REJECTED" /><Submit className="btn-sm btn-outline">Reject</Submit></JsonForm></div> : (r.status === "ACCEPTED" || r.status === "EDITED") && canPrice ? <JsonForm action={publishPricingAction}><input type="hidden" name="recommendationId" value={r.id} /><input type="hidden" name="confirmation" value="PUBLISH" /><Submit className="btn-sm" confirm="Publish this price to the live catalogue?">Publish</Submit></JsonForm> : <span className="badge">{r.status}</span>}</td></tr>)}</tbody>
        </table>{!pricing.length ? <p className="p-5 text-sm text-muted">No pricing recommendations yet.</p> : null}</div>
      </Section>
    </>
  );
}
