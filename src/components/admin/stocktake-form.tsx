"use client";

import { useActionState } from "react";
import { applyStocktakeAction, previewStocktakeAction } from "@/actions/stocktake";
import type { StocktakePreview } from "@/services/stocktake";

/**
 * Two-step stocktake: upload (or paste) the counted sheet → variance
 * preview → apply. Nothing changes stock until the preview has been
 * reviewed and the apply step submitted.
 */
export function StocktakeForm() {
  const [previewState, previewAction] = useActionState(previewStocktakeAction, null);
  const [applyState, applyAction] = useActionState(applyStocktakeAction, null);
  const preview: StocktakePreview | null = previewState?.ok && previewState.data ? (previewState.data as StocktakePreview) : null;
  const actionable = preview ? preview.rows.filter((r) => r.variantId && r.status === "changed").map((r) => ({ variantId: r.variantId!, sku: r.sku, counted: r.counted })) : [];
  const shown = preview ? preview.rows.slice(0, 500) : [];

  return (
    <div data-testid="stocktake-form">
      <form action={previewAction} className="space-y-3" data-testid="stocktake-upload-form">
        <div>
          <label className="label" htmlFor="stocktake-file">Counted sheet (CSV)</label>
          <input id="stocktake-file" type="file" name="countedFile" accept=".csv,text/csv" className="input" />
          <p className="mt-1 text-sm text-muted">Use the downloaded sheet: fill the “counted_quantity” column with what you physically counted. The SKU and counted columns are found by header name — CSV uploads and rows pasted straight from Excel (tabs) both work.</p>
        </div>
        <div>
          <label className="label" htmlFor="stocktake-text">…or paste counted rows</label>
          <textarea id="stocktake-text" name="countedText" rows={4} className="input font-mono text-xs" placeholder={"sku,counted_quantity\nAUR-BAT-000123,14\nAUR-SCR-000045,0"} />
        </div>
        <button type="submit" className="btn btn-gold" data-testid="stocktake-preview-btn">Preview variances</button>
      </form>
      {previewState && !previewState.ok && previewState.error ? (
        <p role="alert" className="mt-3 rounded-lg border border-error/40 bg-error/10 px-3.5 py-2.5 text-sm text-error-ink">{previewState.error}</p>
      ) : null}
      {previewState?.ok && previewState.message ? (
        <p role="status" className="mt-3 rounded-lg border border-success/40 bg-success/10 px-3.5 py-2.5 text-sm text-success-ink">{previewState.message}</p>
      ) : null}

      {preview ? (
        <div className="mt-5" data-testid="stocktake-preview">
          <p className="mb-2 text-sm text-muted">
            {preview.totals.counted} counted · {preview.totals.changed} to change · {preview.totals.unchanged} already correct · {preview.totals.unknown} unknown SKU · net {preview.totals.netUnits > 0 ? `+${preview.totals.netUnits}` : preview.totals.netUnits} units
            {preview.rows.length > shown.length ? ` — showing first ${shown.length} rows` : ""}
          </p>
          <div className="panel max-h-96 overflow-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead><tr><th>SKU</th><th>Product</th><th className="text-right">System</th><th className="text-right">Counted</th><th className="text-right">Variance</th></tr></thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.sku} className={r.status === "unknown" ? "text-red-600" : undefined}>
                    <td className="font-mono text-xs">{r.sku}</td>
                    <td>{r.status === "unknown" ? "SKU not found — check for typos" : `${r.productName}${r.variantName && r.variantName !== "Standard" ? ` · ${r.variantName}` : ""}`}</td>
                    <td className="text-right tabular-nums">{r.systemOnHand ?? "—"}</td>
                    <td className="text-right tabular-nums">{r.counted}</td>
                    <td className="text-right tabular-nums">{r.variance == null ? "—" : r.variance > 0 ? `+${r.variance}` : r.variance}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <form action={applyAction} className="mt-3">
            <input type="hidden" name="payload" value={JSON.stringify(actionable)} />
            <button type="submit" className="btn btn-gold" disabled={!actionable.length} data-testid="stocktake-apply-btn">
              Apply stocktake ({actionable.length} change{actionable.length === 1 ? "" : "s"})
            </button>
            {!actionable.length ? <span className="ml-2 text-sm text-muted">Nothing to apply — counts already match (unknown SKUs are never applied).</span> : null}
          </form>
        </div>
      ) : null}
      {applyState && !applyState.ok && applyState.error ? (
        <p role="alert" className="mt-3 rounded-lg border border-error/40 bg-error/10 px-3.5 py-2.5 text-sm text-error-ink">{applyState.error}</p>
      ) : null}
      {applyState?.ok && applyState.message ? (
        <p role="status" className="mt-3 rounded-lg border border-success/40 bg-success/10 px-3.5 py-2.5 text-sm text-success-ink">{applyState.message}</p>
      ) : null}
    </div>
  );
}
