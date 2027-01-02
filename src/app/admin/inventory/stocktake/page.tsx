import type { Metadata } from "next";
import Link from "next/link";
import { AdminHeader, Section } from "@/components/admin/bits";
import { BarcodeStocktake } from "@/components/admin/barcode-stocktake";
import { StocktakeForm } from "@/components/admin/stocktake-form";
import { requireStaffPage } from "@/lib/auth/session";
import { listRequestTaxonomy } from "@/services/product-requests";
import { listStocktakeSheet } from "@/services/stocktake";

export const metadata: Metadata = { title: "Stocktake" };

const cell = (input: unknown) => {
  let s = String(input ?? "");
  if (/^[\s\u0000-\u001f]*[=+\-@]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

export default async function StocktakePage({ searchParams }: { searchParams: Promise<{ categoryId?: string }> }) {
  await requireStaffPage("inventory.manage");
  const sp = await searchParams;
  const [sheet, taxonomy] = await Promise.all([listStocktakeSheet(sp.categoryId), listRequestTaxonomy()]);
  const category = taxonomy.categories.find((c) => c.id === sp.categoryId);
  const csv = `\uFEFF${[
    ["sku", "product", "variant", "category", "system_on_hand", "reserved", "counted_quantity"].map(cell).join(","),
    ...sheet.map((r) => [r.sku, r.productName, r.variantName, r.category, r.onHand, r.reserved, ""].map(cell).join(",")),
  ].join("\r\n")}`;

  return (
    <>
      <AdminHeader
        title="Stocktake"
        description="Count stock physically, then upload the counted sheet to reconcile it against the system — with a variance preview before anything is applied."
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href="/admin/inventory" className="btn btn-outline">Stock overview</Link>
            <Link href="/admin/inventory/reconciliation" className="btn btn-outline">Ledger reconciliation</Link>
          </div>
        }
      />
      <div className="grid gap-6 xl:grid-cols-2">
        <Section title="1 · Download the count sheet">
          <div className="space-y-4 p-5">
            <p className="text-sm text-muted">
              Export the system’s on-hand counts (all variants, or one category), print or take the list to the
              shelves, and fill <span className="font-mono">counted_quantity</span> with what you actually find.
              Leave a row’s count blank to skip that variant in this run.
            </p>
            <form className="flex flex-wrap items-end gap-2" action="/admin/inventory/stocktake">
              <div>
                <label className="label" htmlFor="stocktake-category">Category</label>
                <select id="stocktake-category" name="categoryId" defaultValue={sp.categoryId ?? ""} className="input" data-testid="stocktake-category">
                  <option value="">All categories</option>
                  {taxonomy.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              <button type="submit" className="btn btn-outline">Show category</button>
            </form>
            <p className="text-sm">
              {sheet.length.toLocaleString()} variant{sheet.length === 1 ? "" : "s"}
              {category ? ` in ${category.name}` : " in the whole catalogue"} on this sheet.{" "}
              <a className="btn btn-gold btn-sm" href={`data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`} download="avalon-stocktake-sheet.csv" data-testid="stocktake-download">
                Download count sheet (CSV)
              </a>
            </p>
            <div className="panel max-h-80 overflow-auto table-scroll" tabIndex={0}>
              <table className="table">
                <thead><tr><th>SKU</th><th>Product</th><th className="text-right">On hand</th><th className="text-right">Reserved</th></tr></thead>
                <tbody>
                  {sheet.slice(0, 200).map((r) => (
                    <tr key={r.sku}>
                      <td className="font-mono text-xs">{r.sku}</td>
                      <td>{r.productName}<div className="text-xs text-faint">{r.variantName} · {r.category}</div></td>
                      <td className="text-right tabular-nums">{r.onHand}</td>
                      <td className="text-right tabular-nums text-muted">{r.reserved}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {sheet.length > 200 ? <p className="p-3 text-xs text-muted">Showing the first 200 of {sheet.length.toLocaleString()} — the download contains every row.</p> : null}
            </div>
          </div>
        </Section>

        <Section title="2 · Upload counts, preview, apply">
          <div className="p-5">
            <StocktakeForm />
            <p className="mt-4 text-sm text-muted">
              Applying sets each counted variant’s on-hand to your count as a COUNT stock movement dated today, so
              the movement history shows exactly what the stocktake changed. A count below the units reserved by
              unpaid orders is refused for that row and reported — release or fulfil those orders first.
            </p>
          </div>
        </Section>

        <Section title="3 · Or count at the shelves with a phone camera" className="xl:col-span-2">
          <div className="p-5">
            <p className="mb-3 max-w-3xl text-sm text-muted">
              Scan a barcode (or type the SKU), enter what you counted, and queue it — the queue is kept on this
              device until you apply, so a dropped connection mid-count loses nothing. Applying uses the same
              counted-quantity path as the spreadsheet above.
            </p>
            <BarcodeStocktake />
          </div>
        </Section>
      </div>
    </>
  );
}
