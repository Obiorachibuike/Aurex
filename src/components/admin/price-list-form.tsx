"use client";

import { useActionState } from "react";
import { applyPriceListAction, previewPriceListAction } from "@/actions/price-list";
import { formatMoney } from "@/lib/utils";
import type { PriceListPreview } from "@/services/admin-catalog";

const money = (v: number | null) => (v == null ? "—" : formatMoney(v));

/**
 * Two-step spreadsheet price update: upload (or paste) the supplier
 * price list → merged-price preview → apply. Nothing changes until
 * the preview is reviewed and applied.
 */
export function PriceListForm() {
  const [previewState, previewAction] = useActionState(previewPriceListAction, null);
  const [applyState, applyAction] = useActionState(applyPriceListAction, null);
  const preview: PriceListPreview | null = previewState?.ok && previewState.data ? (previewState.data as PriceListPreview) : null;
  const actionable = preview
    ? preview.rows
        .filter((r) => r.variantId && r.status === "ready" && r.next)
        .map((r) => ({
          variantId: r.variantId!,
          ...(r.next!.retail !== r.current.retail ? { retail: r.next!.retail } : {}),
          ...(r.next!.wholesale !== r.current.wholesale ? { wholesale: r.next!.wholesale } : {}),
          ...(r.next!.cost !== r.current.cost ? { cost: r.next!.cost } : {}),
        }))
    : [];
  const shown = preview ? preview.rows.slice(0, 500) : [];

  return (
    <div data-testid="price-list-form">
      <form action={previewAction} className="space-y-3" data-testid="price-list-upload-form">
        <div>
          <label className="label" htmlFor="price-file">Price-list sheet (CSV)</label>
          <input id="price-file" type="file" name="priceFile" accept=".csv,text/csv" className="input" />
          <p className="mt-1 text-sm text-muted">Use the downloaded template: edit retail_price / wholesale_price / cost_price (in Naira). Blank cells leave that price unchanged; 0 clears wholesale or cost. Rows copied from Excel (tabs) work too.</p>
        </div>
        <div>
          <label className="label" htmlFor="price-text">…or paste sheet rows</label>
          <textarea id="price-text" name="priceText" rows={4} className="input font-mono text-xs" placeholder={"sku,retail_price,wholesale_price,cost_price\nAUR-BAT-000123,12500,10000,8000"} />
        </div>
        <button type="submit" className="btn btn-gold" data-testid="price-list-preview-btn">Preview prices</button>
      </form>
      {previewState && !previewState.ok && previewState.error ? (
        <p role="alert" className="mt-3 rounded-lg border border-error/40 bg-error/10 px-3.5 py-2.5 text-sm text-error-ink">{previewState.error}</p>
      ) : null}
      {previewState?.ok && previewState.message ? (
        <p role="status" className="mt-3 rounded-lg border border-success/40 bg-success/10 px-3.5 py-2.5 text-sm text-success-ink">{previewState.message}</p>
      ) : null}

      {preview ? (
        <div className="mt-5" data-testid="price-list-preview">
          <p className="mb-2 text-sm text-muted">
            {preview.totals.rows} SKU{preview.totals.rows === 1 ? "" : "s"} · {preview.totals.ready} to update · {preview.totals.unchanged} unchanged · {preview.totals.invalid} invalid · {preview.totals.unknown} unknown
            {preview.rows.length > shown.length ? ` — showing first ${shown.length} rows` : ""}
          </p>
          <div className="panel max-h-96 overflow-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead><tr><th>SKU</th><th>Product</th><th className="text-right">Retail: current → new</th><th className="text-right">Wholesale: current → new</th><th className="text-right">Cost: current → new</th></tr></thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={r.sku} className={r.status === "unknown" || r.status === "invalid" ? "text-red-600" : undefined}>
                    <td className="font-mono text-xs">{r.sku}</td>
                    <td>
                      {r.status === "unknown" ? "SKU not found — check for typos" : r.productName}
                      {r.errors.length ? <span className="block text-xs font-medium">{r.errors.join("; ")}</span> : null}
                    </td>
                    <td className="text-right tabular-nums">{r.next ? `${money(r.current.retail)} → ${money(r.next.retail)}` : money(r.current.retail)}</td>
                    <td className="text-right tabular-nums">{r.next ? `${money(r.current.wholesale)} → ${money(r.next.wholesale)}` : money(r.current.wholesale)}</td>
                    <td className="text-right tabular-nums">{r.next ? `${money(r.current.cost)} → ${money(r.next.cost)}` : money(r.current.cost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <form action={applyAction} className="mt-3">
            <input type="hidden" name="payload" value={JSON.stringify(actionable)} />
            <button type="submit" className="btn btn-gold" disabled={!actionable.length} data-testid="price-list-apply-btn">
              Apply prices ({actionable.length} variant{actionable.length === 1 ? "" : "s"})
            </button>
            {!actionable.length ? <span className="ml-2 text-sm text-muted">Nothing to apply — prices already match (unknown/invalid rows are never applied).</span> : null}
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
