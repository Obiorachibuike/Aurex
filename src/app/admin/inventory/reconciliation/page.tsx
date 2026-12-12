import type { Metadata } from "next";
import Link from "next/link";
import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { reconcileInventoryAction } from "@/actions/customer-finance";
import { AdminHeader, Section, Stat } from "@/components/admin/bits";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { requireStaffPage } from "@/lib/auth/session";
import { formatDate } from "@/lib/utils";
import { db } from "@/db";
import { inventoryReconciliationItems, inventoryReconciliationRuns } from "@/db/schema";
import { getFinanceBranchScope } from "@/services/customer-finance";

export const metadata: Metadata = { title: "Inventory reconciliation" };

export default async function InventoryReconciliationPage() {
  const actor = await requireStaffPage("inventory.reconcile");
  const scope = await getFinanceBranchScope(actor);
  const branchVisible = scope.unrestricted
    ? undefined
    : scope.branchIds.length
      ? or(inArray(inventoryReconciliationRuns.branchId, scope.branchIds), isNull(inventoryReconciliationRuns.branchId))
      : isNull(inventoryReconciliationRuns.branchId);
  const [runs, latestItems] = await Promise.all([
    db.select().from(inventoryReconciliationRuns).where(branchVisible).orderBy(desc(inventoryReconciliationRuns.createdAt)).limit(10),
    db
      .select({ item: inventoryReconciliationItems })
      .from(inventoryReconciliationItems)
      .innerJoin(inventoryReconciliationRuns, and(eq(inventoryReconciliationRuns.id, inventoryReconciliationItems.runId), branchVisible))
      .orderBy(desc(inventoryReconciliationItems.createdAt))
      .limit(250),
  ]);
  const latest = runs[0];
  const itemRows = latestItems.map((row) => row.item);
  return (
    <>
      <AdminHeader title="Inventory reconciliation" description="Compares on-hand counters with opening snapshots plus immutable movements. Corrections are new rows — history is never rewritten." actions={<Link className="btn btn-outline" href="/admin/inventory">Stock overview</Link>} />
      {latest ? <div className="mb-6 grid gap-4 sm:grid-cols-4"><Stat label="Last run" value={latest.status.replace(/_/g, " ").toLowerCase()} hint={formatDate(latest.createdAt)} /><Stat label="Variants checked" value={latest.variantsChecked} /><Stat label="Discrepancies" value={latest.discrepancyCount} tone={latest.discrepancyCount ? "warn" : undefined} /><Stat label="Incomplete history" value={latest.incompleteCount} /></div> : null}
      <div className="mb-6 grid gap-6 xl:grid-cols-2">
        <Section title="Run reconciliation">
          <ActionForm action={reconcileInventoryAction} className="space-y-4 p-5">
            <p className="text-sm text-muted">Safe mode reports differences. Repair posts a CORRECTION movement for each discrepancy; it never edits or deletes a movement.</p>
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" name="repair" /> Repair cached stock from the immutable ledger</label>
            <SubmitButton confirm="Run reconciliation? Repair mode will post correction movements for discrepancies.">Run reconciliation</SubmitButton>
          </ActionForm>
        </Section>
        <Section title="Recent runs">
          <ul className="divide-y divide-line">{runs.map((run) => <li key={run.id} className="flex items-center justify-between gap-3 px-5 py-3 text-sm"><span>{formatDate(run.createdAt)} · {run.scope}</span><span className={run.status === "MATCH" ? "text-success-ink" : "text-warning"}>{run.status.replace(/_/g, " ").toLowerCase()} ({run.discrepancyCount})</span></li>)}{!runs.length ? <li className="p-5 text-sm text-muted">No reconciliation runs yet.</li> : null}</ul>
        </Section>
      </div>
      <Section title="Latest reconciliation items">
        <div className="overflow-x-auto table-scroll" tabIndex={0}><table className="table"><thead><tr><th>Variant</th><th className="text-right">Opening</th><th className="text-right">Movements</th><th className="text-right">Expected</th><th className="text-right">Actual</th><th className="text-right">Difference</th><th>Status</th></tr></thead><tbody>
          {itemRows.map((item) => <tr key={item.id}><td className="font-mono text-xs">{item.variantId}</td><td className="text-right tabular-nums">{item.openingQuantity}</td><td className="text-right tabular-nums">{item.movementQuantity}</td><td className="text-right tabular-nums">{item.expectedQuantity}</td><td className="text-right tabular-nums">{item.actualQuantity}</td><td className="text-right tabular-nums">{item.difference}</td><td><span className={`badge ${item.status === "MATCH" ? "badge-green" : item.status === "DISCREPANCY" ? "badge-red" : "badge-amber"}`}>{item.status.replace(/_/g, " ").toLowerCase()}</span></td></tr>)}
          {!itemRows.length ? <tr><td colSpan={7} className="py-10 text-center text-muted">Run reconciliation to see item-level results.</td></tr> : null}
        </tbody></table></div>
      </Section>
      <p className="mt-4 text-xs text-faint">Signed in as {actor.name}. Items labelled “incomplete history” need a verified opening snapshot before any correction should be considered.</p>
    </>
  );
}
