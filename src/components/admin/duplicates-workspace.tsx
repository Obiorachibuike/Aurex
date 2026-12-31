"use client";

import {
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  ChevronsRight,
  Download,
  Eye,
  GitCompareArrows,
  Loader2,
  RefreshCw,
  SkipForward,
  Sparkles,
  X,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { DuplicateReview, DuplicateReviewRow } from "@/services/product-import";
import { cn } from "@/lib/utils";

type BatchOption = { id: string; fileName: string; status: string; errorCount: number; createdAt: string };

/** Builds the "updated file" CSV: one row per product with every tracked
 *  field's post-update value (file value where provided, Avalon value
 *  where the file was blank). */
function downloadUpdatedCsv(rowsToPreview: DuplicateReviewRow[], fileName: string) {
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const r of rowsToPreview) {
    for (const f of r.previewFields) {
      if (!seen.has(f.label)) {
        seen.add(f.label);
        labels.push(f.label);
      }
    }
  }
  const esc = (v: string) => `"${String(v).replace(/"/g, '""')}"`;
  const lines = [["Row", "SKU", "Product", ...labels].map(esc).join(",")];
  for (const r of rowsToPreview) {
    const finalByLabel = new Map(r.previewFields.map((f) => [f.label, f.finalValue]));
    lines.push(
      [
        String(r.rowNumber),
        r.existingProduct?.sku ?? r.sku ?? "",
        r.existingProduct?.name ?? r.productName ?? "",
        ...labels.map((l) => finalByLabel.get(l) ?? ""),
      ]
        .map(esc)
        .join(","),
    );
  }
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${fileName.replace(/\.[^.]+$/, "")}-updated.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function DuplicatesWorkspace({ batches, review }: { batches: BatchOption[]; review: DuplicateReview | null }) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [current, setCurrent] = useState(0);
  const [previewTargets, setPreviewTargets] = useState<number[] | null>(null);

  const rows = review?.rows ?? [];
  const changedRows = rows.filter((r) => r.differences.length > 0);
  const selectedRows = [...selected].filter((n) => rows.some((r) => r.rowNumber === n));
  const previewRows = previewTargets ? rows.filter((r) => previewTargets.includes(r.rowNumber)) : [];

  // Clamped cursor: stays valid as applied rows leave the list.
  const currentIdx = Math.min(current, Math.max(0, rows.length - 1));

  function goto(index: number) {
    if (rows.length === 0) return;
    const target = Math.min(Math.max(index, 0), rows.length - 1);
    setCurrent(target);
    const row = rows[target];
    if (!row) return;
    const el = document.getElementById(`dup-card-${row.rowNumber}`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
    el?.focus({ preventScroll: true });
  }

  function gotoNextChanged() {
    if (changedRows.length === 0) return;
    const nextIdx = rows.findIndex((r, i) => i > currentIdx && r.differences.length > 0);
    if (nextIdx >= 0) goto(nextIdx);
    else goto(rows.findIndex((r) => r.differences.length > 0));
  }

  // ← / → step through flagged items (ignored while typing or when the
  // preview dialog is open).
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (previewTargets) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      if (e.key === "ArrowRight" || e.key === "ArrowDown") {
        e.preventDefault();
        goto(currentIdx + 1);
      } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
        e.preventDefault();
        goto(currentIdx - 1);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentIdx, rows.length, previewTargets]);

  function toggle(rowNumber: number, checked: boolean) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(rowNumber);
      else next.delete(rowNumber);
      return next;
    });
  }

  /** Opens the updated-file preview for rows that can actually apply
   *  (matched to a live product and changed in the file). */
  function openPreview(rowNumbers: number[]) {
    const targets = rows
      .filter((r) => rowNumbers.includes(r.rowNumber) && r.existingProduct && r.differences.length > 0)
      .map((r) => r.rowNumber);
    if (targets.length === 0) {
      toast.info("Nothing to preview — selected rows have no applicable changes. Tick changed rows first.");
      return;
    }
    setPreviewTargets(targets);
  }

  async function act(action: "applyDuplicateUpdates" | "skipRows", rowNumbers: number[], label: string): Promise<boolean> {
    if (!review || rowNumbers.length === 0 || busy) return false;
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
        return false;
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
      return true;
    } catch {
      toast.error("Network error. Check this batch in Import History before retrying.");
      return false;
    } finally {
      setBusy(false);
    }
  }

  const downloadTargets = selectedRows.length > 0 ? [...selectedRows] : changedRows.map((r) => r.rowNumber);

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
        <p className="text-xs text-muted">
          Blank fields in your file keep their current Avalon values — a row can be updated even when some fields (like
          price) are empty in the file. Use the ← → keys or the navigation bar to step through flagged items.
        </p>
      </section>

      {review && rows.length > 0 ? (
        <>
          <section className="panel flex flex-wrap items-center gap-2 p-4" aria-label="Bulk duplicate actions">
            <span className="mr-1 text-sm font-medium">{selectedRows.length} selected</span>
            <button
              type="button"
              disabled={busy || changedRows.length === 0}
              onClick={() => openPreview(changedRows.map((r) => r.rowNumber))}
              className="btn btn-gold btn-sm"
              data-testid="dup-update-all-changed"
            >
              {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
              Preview &amp; update all changed ({changedRows.length})
            </button>
            <button
              type="button"
              disabled={busy || selectedRows.length === 0}
              onClick={() => openPreview(selectedRows)}
              className="btn btn-outline btn-sm"
            >
              <CheckCheck className="size-3.5" aria-hidden /> Preview selected
            </button>
            <button
              type="button"
              disabled={busy || downloadTargets.length === 0}
              onClick={() =>
                downloadUpdatedCsv(
                  rows.filter((r) => downloadTargets.includes(r.rowNumber) && r.existingProduct),
                  review.batch.fileName,
                )
              }
              className="btn btn-outline btn-sm"
              data-testid="dup-download-csv"
            >
              <Download className="size-3.5" aria-hidden /> Download updated CSV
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

          <nav
            className="panel sticky top-3 z-20 space-y-2 p-3 shadow-lg"
            aria-label="Step through flagged duplicate items"
            data-testid="dup-nav"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  disabled={currentIdx <= 0}
                  onClick={() => goto(currentIdx - 1)}
                  aria-label="Previous flagged item"
                >
                  <ChevronLeft className="size-4" aria-hidden /> Prev
                </button>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  disabled={currentIdx >= rows.length - 1}
                  onClick={() => goto(currentIdx + 1)}
                  aria-label="Next flagged item"
                >
                  Next <ChevronRight className="size-4" aria-hidden />
                </button>
                <button
                  type="button"
                  className="btn btn-outline btn-sm"
                  disabled={changedRows.length === 0}
                  onClick={gotoNextChanged}
                  aria-label="Jump to next changed item"
                >
                  Next changed <ChevronsRight className="size-4" aria-hidden />
                </button>
              </div>
              <p className="text-sm" aria-live="polite">
                Flagged item <strong>{Math.min(currentIdx + 1, rows.length)}</strong> of <strong>{rows.length}</strong>
                <span className="text-muted"> · {changedRows.length} changed · ← → keys work too</span>
              </p>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-line/40" aria-hidden>
              <div
                className="h-full bg-gold transition-all"
                style={{ width: `${rows.length ? ((currentIdx + 1) / rows.length) * 100 : 0}%` }}
              />
            </div>
          </nav>

          <section className="space-y-3" aria-label="Duplicate rows">
            {rows.map((r, idx) => (
              <article
                key={r.rowNumber}
                id={`dup-card-${r.rowNumber}`}
                tabIndex={-1}
                onClick={() => setCurrent(idx)}
                className={cn(
                  "panel space-y-3 p-4 outline-none",
                  r.differences.length > 0 && "border-gold/40",
                  idx === currentIdx && "ring-2 ring-gold",
                )}
                data-testid={`dup-row-${r.rowNumber}`}
              >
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
                        {idx === currentIdx ? <span className="ml-2 rounded-full bg-gold/15 px-2 py-0.5 text-xs font-semibold text-gold-bright">Current</span> : null}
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
                      title={r.differences.length === 0 ? "Nothing changed in the file for this row" : "Preview the updated values, then apply them"}
                      onClick={() => openPreview([r.rowNumber])}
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

      {previewTargets && review ? (
        <div
          className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/60 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Preview of the updated file"
          data-testid="dup-preview-modal"
          onClick={() => !busy && setPreviewTargets(null)}
        >
          <div className="panel my-8 w-full max-w-3xl space-y-4 p-5" onClick={(e) => e.stopPropagation()}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="flex items-center gap-2 text-lg font-semibold">
                  <Eye className="size-5 text-gold-bright" aria-hidden /> Preview of the updated file
                </h2>
                <p className="mt-1 text-sm text-muted">
                  {previewRows.length} item(s) from <strong className="text-ink">{review.batch.fileName}</strong> will be
                  updated to these values. Fields blank in the file keep their current Avalon values — nothing is cleared.
                </p>
              </div>
              <button
                type="button"
                className="btn btn-outline btn-sm"
                disabled={busy}
                onClick={() => setPreviewTargets(null)}
                aria-label="Close preview"
              >
                <X className="size-4" aria-hidden />
              </button>
            </div>

            <div className="max-h-[55vh] space-y-3 overflow-y-auto pr-1">
              {previewRows.map((r) => {
                const finalOf = (field: string) => r.previewFields.find((f) => f.field === field)?.finalValue ?? "—";
                return (
                  <article key={r.rowNumber} className="rounded-xl border border-line bg-card/40 p-3.5">
                    <p className="font-medium">
                      Row {r.rowNumber}: {r.existingProduct?.name ?? r.productName ?? "—"}
                      <span className="ml-2 font-mono text-xs text-muted">{r.existingProduct?.sku ?? r.sku ?? ""}</span>
                    </p>
                    <ul className="mt-2 space-y-1 text-sm">
                      {r.differences.map((d) => {
                        const finalValue = r.previewFields.find((f) => f.field === d.field)?.finalValue ?? d.fileValue;
                        return (
                          <li key={d.field} className="flex flex-wrap gap-x-2">
                            <span className="font-medium">{d.label}:</span>
                            <span className="text-muted line-through decoration-faint">{d.databaseValue}</span>
                            <span aria-hidden>→</span>
                            <span className="font-medium text-gold-bright break-words">{finalValue}</span>
                          </li>
                        );
                      })}
                    </ul>
                    <p className="mt-2 text-xs text-muted">
                      After update — Retail: <strong className="text-ink">{finalOf("retailPrice")}</strong> · Stock:{" "}
                      <strong className="text-ink">{finalOf("stock")}</strong> · Brand:{" "}
                      <strong className="text-ink">{finalOf("brand")}</strong> · Status:{" "}
                      <strong className="text-ink">{finalOf("status")}</strong>
                    </p>
                  </article>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line pt-4">
              <button
                type="button"
                disabled={busy}
                onClick={() => downloadUpdatedCsv(previewRows, review.batch.fileName)}
                className="btn btn-outline btn-sm"
              >
                <Download className="size-3.5" aria-hidden /> Download updated file (CSV)
              </button>
              <button type="button" disabled={busy} onClick={() => setPreviewTargets(null)} className="btn btn-outline btn-sm">
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                className="btn btn-gold btn-sm"
                data-testid="dup-preview-apply"
                onClick={async () => {
                  const ok = await act("applyDuplicateUpdates", previewTargets, "Update duplicates");
                  if (ok) setPreviewTargets(null);
                }}
              >
                {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : <GitCompareArrows className="size-3.5" aria-hidden />}
                Apply {previewRows.length} update(s)
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
