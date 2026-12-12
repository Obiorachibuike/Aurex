import type { Metadata } from "next";
import Link from "next/link";
import { AnalystChat } from "@/components/admin/analyst-chat";
import { AdminHeader, Section } from "@/components/admin/bits";
import { requireStaffPage } from "@/lib/auth/session";
import { formatDate } from "@/lib/utils";
import { ANALYST_TOOLS } from "@/services/ai/analyst";
import { listAnomalyFlags, listBusinessInsights } from "@/services/analytics";
import { getSetting } from "@/services/settings";

export const metadata: Metadata = { title: "AI business analyst" };

export default async function AnalystAdmin() {
  await requireStaffPage("ai.analyst");
  const [ai, insights, anomalies] = await Promise.all([getSetting("ai"), listBusinessInsights(20), listAnomalyFlags("OPEN", 25)]);

  return (
    <>
      <AdminHeader
        title="AI business analyst"
        description="Ask questions about your own AVALON data. The assistant can only reach figures through permission-checked tools that query real records — it never sees raw tables, and it cannot reach data your role cannot."
        actions={<Link className="btn btn-ghost" href="/admin/finance">Finance</Link>}
      />

      {!ai.enabled ? (
        <p className="mb-4 rounded-lg border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-sm text-warning-ink">
          AI is switched off in settings. Enable it and add a provider key for model-driven answers — until then the analyst answers from your records using the deterministic engine.
        </p>
      ) : null}

      <AnalystChat providerConfigured={ai.provider !== "builtin"} provider={ai.provider} />

      <div className="grid gap-6 xl:grid-cols-2 mt-6">
        <Section title="What it can answer">
          <ul className="divide-y divide-line">
            {Object.entries(ANALYST_TOOLS).map(([name, def]) => (
              <li key={name} className="px-5 py-3">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="font-mono text-xs text-gold-bright">{name}</span>
                  <span className="text-xs text-faint">needs <code className="font-mono">{def.permission}</code></span>
                </div>
                <p className="mt-1 text-sm text-muted">{def.description}</p>
              </li>
            ))}
          </ul>
        </Section>

        <div className="space-y-6">
          <Section title="Saved reports">
            <div className="overflow-x-auto table-scroll" tabIndex={0}>
              <table className="table">
                <thead><tr><th>Report</th><th>Period</th><th>Generated</th><th>By</th></tr></thead>
                <tbody>
                  {insights.map((i) => (
                    <tr key={i.id}>
                      <td><div className="font-medium">{i.title}</div><div className="text-xs text-faint line-clamp-2">{i.summary}</div></td>
                      <td className="text-muted whitespace-nowrap">{i.periodStart ? formatDate(i.periodStart) : "—"} – {i.periodEnd ? formatDate(i.periodEnd) : "—"}</td>
                      <td className="text-muted whitespace-nowrap">{formatDate(i.createdAt, true)}</td>
                      <td className="text-muted">{i.generatedByName ?? "System"}</td>
                    </tr>
                  ))}
                  {!insights.length ? <tr><td colSpan={4} className="py-8 text-center text-muted">No saved reports yet. Ask for a daily summary, weekly report or monthly summary.</td></tr> : null}
                </tbody>
              </table>
            </div>
          </Section>

          <Section title="Patterns needing a human look">
            <p className="px-5 pt-3 text-xs text-muted">
              These are neutral observations, not accusations. Review each one before drawing any conclusion.
            </p>
            <ul className="divide-y divide-line">
              {anomalies.map((a) => (
                <li key={a.id} className="px-5 py-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="text-sm font-medium">{a.title}</span>
                    <span className="badge">{a.severity}</span>
                  </div>
                  <p className="mt-1 text-xs text-muted">{a.detail}</p>
                  <p className="mt-1 text-xs text-faint">{a.kind.replace(/_/g, " ").toLowerCase()} · {formatDate(a.detectedAt, true)}</p>
                </li>
              ))}
              {!anomalies.length ? <li className="px-5 py-8 text-center text-sm text-muted">Nothing flagged right now. Ask “show me anything unusual” to run a fresh check.</li> : null}
            </ul>
          </Section>
        </div>
      </div>

      <Section title="How answers are produced" className="mt-6">
        <ul className="list-disc space-y-1.5 px-8 py-4 text-sm text-muted">
          <li>Every figure comes from a tool call against real records — orders, payments, refunds, stock, the ledger. Nothing is estimated from memory.</li>
          <li>Each tool declares the permission it needs. The check happens on the server against your signed-in role, never from the model&apos;s arguments.</li>
          <li>Branch scope is derived from your staff assignment, not from the question. You cannot ask your way into another branch.</li>
          <li>Forecasts carry a confidence level and their assumptions. Pricing and reorder output is advisory and never changes anything by itself.</li>
          <li>Anomaly output is for review. It flags patterns; it does not accuse anyone.</li>
          <li>If the AI provider is unavailable, the deterministic engine answers from the same tools, so the numbers stay available.</li>
        </ul>
      </Section>
    </>
  );
}
