"use client";
import { useState } from "react";
import { Download, FileSpreadsheet } from "lucide-react";

export function ProductExport({ query }: { query: string }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [info, setInfo] = useState<{ count: number; bytes: number } | null>(null);
  const [error, setError] = useState("");
  const humanSize = (bytes: number) => bytes < 1024 ? `${bytes} bytes` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / 1024 / 1024).toFixed(2)} MB`;
  const openPreview = async () => {
    setOpen(true); setBusy(true); setInfo(null); setError("");
    try {
      const response = await fetch(`/api/admin/products/export?${query}&preview=1`, { cache: "no-store" });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error?.message || "Could not prepare the export. Please try again.");
      setInfo(data);
    } catch (e) { setError(e instanceof Error ? e.message : "Export preview failed."); }
    finally { setBusy(false); }
  };
  const download = async () => {
    setBusy(true); setError("");
    try {
      const response = await fetch(`/api/admin/products/export?${query}`, { cache: "no-store" });
      if (!response.ok) { const data = await response.json(); throw new Error(data.error?.message || "CSV generation failed."); }
      const blob = await response.blob();
      const actual = blob.size;
      const url = URL.createObjectURL(blob); const a = document.createElement("a");
      a.href = url; a.download = `avalon-products-${new Date().toISOString().slice(0, 10)}.csv`; a.click(); URL.revokeObjectURL(url);
      setInfo((old) => old ? { ...old, bytes: actual } : old);
      setError(`Download complete · ${response.headers.get("X-Export-Count") || info?.count || 0} products · ${humanSize(actual)}`);
    } catch (e) { setError(e instanceof Error ? e.message : "CSV generation failed. Please retry."); }
    finally { setBusy(false); }
  };
  return <>
    <button type="button" onClick={openPreview} className="btn btn-outline"><FileSpreadsheet className="size-4"/> Export CSV</button>
    {open ? <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) setOpen(false); }}>
      <section role="dialog" aria-modal="true" aria-labelledby="export-title" className="panel w-full max-w-lg p-6 shadow-2xl">
        <h2 id="export-title" className="text-lg font-semibold">Export products</h2><p className="mt-1 text-sm text-muted">Preview uses the current product search and status filters. The complete matching dataset is included.</p>
        {busy && !info ? <p className="py-8 text-center" aria-live="polite">Calculating matching products and CSV size…</p> : null}
        {info ? <dl className="my-5 grid grid-cols-2 gap-3 rounded-xl border border-line bg-card p-4 text-sm"><dt className="text-muted">Total products</dt><dd className="text-right font-semibold">{info.count.toLocaleString()} items</dd><dt className="text-muted">Estimated file size</dt><dd className="text-right font-semibold">{humanSize(info.bytes)}</dd><dt className="text-muted">Format</dt><dd className="text-right">CSV · UTF-8</dd><dt className="text-muted">Filters</dt><dd className="text-right">{query ? "Current list filters" : "All authorized products"}</dd></dl> : null}
        {error ? <p role="status" className={`mb-4 text-sm ${error.includes("complete") ? "text-green-700" : "text-red-600"}`}>{error}</p> : null}
        <div className="flex justify-end gap-2"><button type="button" className="btn btn-ghost" onClick={() => setOpen(false)}>Cancel</button><button type="button" className="btn btn-gold" disabled={busy || !info || info.count === 0} onClick={download}><Download className="size-4"/>{busy ? "Preparing…" : "Download CSV"}</button></div>
      </section>
    </div> : null}
  </>;
}
