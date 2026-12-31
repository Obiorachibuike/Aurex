"use client";

import { CheckCheck, GitCompareArrows, Loader2, RefreshCw, SkipForward, Sparkles } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import type { DuplicateReview } from "@/services/product-import";
import { cn } from "@/lib/utils";

type BatchOption = { id: string; fileName: string; status: string; errorCount: number; createdAt: string };

export function DuplicatesWorkspace({ batches, review }: { batches: BatchOption[]; review: DuplicateReview | null }) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);

  const rows = review?.rows ?? [];
  const changedRows = rows.filter((r) => r.differences.length > 0);
  const selectedRows = [...selected].filter((n) => rows.some((r) => r.rowNumber === n));

  function toggle(rowNumber: number, checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(rowNumber);
      else next.delete(rowNumber);
      return next;
    });
  }

  async function act(action: "applyDuplicateUpdates" | "skipRows", rowNumbers: number[], label: string) {
    if (!review || rowNumbers.length === 0 || busy) return;
    setBusy(true);
    try {
      const res = await fetch("/api/admin/imports", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, batchId: review.batch.id, rowNumbers }),
      });
      const data = (await res.json().catch(() => ({}))) as {
        updatedCount?: number;
        failedRows?: { rowNumber: number; error: string }[];
        updatedRows?: { rowNumber: number }[];
        error?: { message?: string };
      };
      if (!res.ok) {
        toast.error(data.error?.message ?? `${label} failed.`);
        return;
      }
      if (action === "applyDuplicateUpdates") {
        const updated = data.updatedCount ?? data.updatedRows?.length ?? 0;
        const failed = data.failedRows ?? [];
        if (updated > 0) toast.success(`${updated} duplicate(s) updated from the file.`);
        if (failed.length > 0) toast.error(`${failed.length} row(s) could not be updated — first: ${failed[0]!.error}`);
      } else {
        toast.success(`${data.updatedRows?.length ?? rowNumbers.length} item(s) marked to skip.`);
      }
      setSelected(new Set());
      router.refresh();
    } catch {
      toast.error("Network error. Check this batch in Import History before retrying.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5" data-testid="duplicates-workspace">
      <section className="panel space-y-4 p-5">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold">1. Choose an import batch</h2>
            <p className="mt-1 max-w-2xl text-sm text-muted">
              Every row in the batch is looped against the live catalog (by SKU, then by product name). Rows that already
              exist — and have changed in the file — are listed below with the exact differences, ready to update or skip.
            </p>
          </div>
          <form method="get" action="/admin/products/import/duplicates" className="flex flex-wrap items-end gap-2">
            <div>
              <label htmlFor="dup-batch" className="label">Import batch</label>
              <select id="dup-batch" name="batchId" defaultValue={review?.batch.id ?? ""} className="input min-w-64">
                {batches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.fileName} — {b.status} ({new Date(b.createdAt).toLocaleString("en-GB")})
                  </option>
                ))}
              </select>
            </div>
            <button type="submit" className="btn btn-outline btn-sm">
              <RefreshCw className="size-3.5" aria-hidden /> Re-check batch
            </button>
          </form>
        </div>
        {review ? (
          <p className="text-sm text-muted">
            Loop result for <strong className="text-ink">{review.batch.fileName}</strong> ({review.batch.status}):{" "}
            <strong className="text-ink">{review.summary.duplicates}</strong> duplicate row(s) found, of which{" "}
            <strong className="text-gold-bright">{review.summary.changed}</strong> changed in the file vs Avalon,{" "}
            {review.summary.unchanged} unchanged, {review.summary.unmatched} without a live match.
          </p>
        ) : (
          <p className="text-sm text-muted">No batches yet — upload a file in Bulk import first, then come back here.</p>
        )}
      </section>

      {review && rows.length > 0 ? (
        <>
          <section className="panel flex flex-wrap items-center gap-2 p-4" aria-label="Bulk duplicate actions">
            <span className="mr-1 text-sm font-medium">{selectedRows.length} selected</span>
            <button
              type="button"
              disabled={busy || changedRows.length === 0}
              onClick={() => void act("applyDuplicateUpdates", changedRows.map((r) => r.rowNumber), "Update all changed duplicates")}
              className="btn btn-gold btn-sm"
              data-testid="dup-update-all-changed"
            >
              {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <GitCompareArrows className="size-3.5" aria-hidden />}
              Update all changed ({changedRows.length})
            </button>
            <button
              type="button"
              disabled={busy || selectedRows.length === 0}
              onClick={() => void act("applyDuplicateUpdates", selectedRows, "Update selected duplicates")}
              className="btn btn-outline btn-sm"
            >
              <CheckCheck className="size-3.5" aria-hidden /> Update selected
            </button>
            <button
              type="button"
              disabled={busy || selectedRows.length === 0}
              onClick={() => void act("skipRows", selectedRows, "Skip selected duplicates")}
              className="btn btn-outline btn-sm"
            >
              <SkipForward className="size-3.5" aria-hidden /> Skip selected
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void act("skipRows", rows.map((r) => r.rowNumber), "Skip all duplicates")}
              className="btn btn-outline btn-sm"
            >
              Skip all duplicates ({rows.length})
            </button>
          </section>

          <section className="space-y-3" aria-label="Duplicate rows">
            {rows.map((r) => (
              <article key={r.rowNumber} className={cn("panel space-y-3 p-4", r.differences.length > 0 && "border-gold/40")} data-testid={`dup-row-${r.rowNumber}`}>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="flex items-start gap-3">
                    <input
                      type="checkbox"
                      className="check mt-1"
                      checked={selected.has(r.rowNumber)}
                      onChange={(e) => toggle(r.rowNumber, e.target.checked)}
                      aria-label={`Select row ${r.rowNumber}`}
                    />
                    <div>
                      <p className="font-medium">
                        Row {r.rowNumber}: {r.productName ?? "—"}
                        {r.sku ? <span className="ml-2 font-mono text-xs text-muted">{r.sku}</span> : null}
                      </p>
                      <p className="mt-0.5 text-xs text-muted">
                        {r.existingProduct
                          ? `Already in Avalon: “${r.existingProduct.name}”${r.existingProduct.sku ? ` (${r.existingProduct.sku})` : ""} — matched by ${r.matchedBy === "sku" ? "SKU" : "product name"}`
                          : "Flagged duplicate, but no live matching product found now"}
                        {" · "}
                        {r.differences.length > 0 ? (
                          <span className="text-gold-bright">{r.differences.length} change(s) in the file</span>
                        ) : (
                          <span className="text-success">No changes vs Avalon</span>
                        )}
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={busy || r.differences.length === 0 || !r.existingProduct}
                      title={r.differences.length === 0 ? "Nothing changed in the file for this row" : "Apply the file values to the existing product"}
                      onClick={() => void act("applyDuplicateUpdates", [r.rowNumber], "Update duplicate")}
                      className="btn btn-gold btn-sm"
                      data-testid={`dup-update-${r.rowNumber}`}
                    >
                      <Sparkles className="size-3.5" aria-hidden /> Update from file
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void act("skipRows", [r.rowNumber], "Skip duplicate")}
                      className="btn btn-outline btn-sm"
                    >
                      <SkipForward className="size-3.5" aria-hidden /> Skip item
                    </button>
                  </div>
                </div>

                {r.differences.length > 0 ? (
                  <div className="overflow-x-auto table-scroll" tabIndex={0}>
                    <table className="table text-sm">
                      <thead>
                        <tr>
                          <th>Field</th>
                          <th>In Avalon now</th>
                          <th>In the file</th>
                        </tr>
                      </thead>
                      <tbody>
                        {r.differences.map((d) => (
                          <tr key={d.field}>
                            <td className="font-medium">{d.label}</td>
                            <td className="text-muted">{d.databaseValue}</td>
                            <td className="text-gold-bright">{d.fileValue}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}

                {r.issues.length > 0 ? (
                  <ul className="space-y-1 text-xs">
                    {r.issues.map((iss, i) => (
                      <li key={i} className="text-danger-ink">
                        <strong className="font-mono">[{iss.field}]</strong> {iss.problem}
                      </li>
                    ))}
                  </ul>
                ) : null}
              </article>
            ))}
          </section>
        </>
      ) : review ? (
        <section className="panel p-8 text-center">
          <p className="font-semibold text-success-ink">All caught up 🎉</p>
          <p className="mt-1 text-sm text-muted">
            No duplicate rows found in this batch right now — every remaining row is new or already handled. Re-check after
            editing the file or uploading a new batch.
          </p>
        </section>
      ) : null}
    </div>
  );
}
