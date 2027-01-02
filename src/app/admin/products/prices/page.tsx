import type { Metadata } from "next";
import Link from "next/link";
import { AdminHeader, Section } from "@/components/admin/bits";
import { PriceListForm } from "@/components/admin/price-list-form";
import { requireStaffPage } from "@/lib/auth/session";
import { listPriceListSheet, listTaxonomy } from "@/services/admin-catalog";

export const metadata: Metadata = { title: "Price list sheet" };

const cell = (input: unknown) => {
  let s = String(input ?? "");
  if (/^[\s\u0000-\u001f]*[=+\-@]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

export default async function PriceListPage({ searchParams }: { searchParams: Promise<{ categoryId?: string }> }) {
  await requireStaffPage("products.manage");
  const sp = await searchParams;
  const [sheet, taxonomy] = await Promise.all([listPriceListSheet(sp.categoryId), listTaxonomy()]);
  const categories = taxonomy.categories.filter((c) => c.isActive);
  const category = categories.find((c) => c.id === sp.categoryId);
  const csv = `\uFEFF${[
    ["sku", "product", "variant", "category", "retail_price", "wholesale_price", "cost_price"].map(cell).join(","),
    ...sheet.map((r) => [r.sku, r.productName, r.variantName, r.category, r.retail / 100, r.wholesale != null ? r.wholesale / 100 : "", r.cost != null ? r.cost / 100 : ""].map(cell).join(",")),
  ].join("\r\n")}`;

  return (
    <>
      <AdminHeader
        title="Price list sheet"
        description="Update many prices from a spreadsheet: download the current prices, edit them (Naira), upload, preview the changes, then apply."
        actions={<Link href="/admin/products" className="btn btn-outline">All products</Link>}
      />
      <div className="grid gap-6 xl:grid-cols-2">
        <Section title="1 · Download the price template">
          <div className="space-y-4 p-5">
            <p className="text-sm text-muted">
              The template carries every variant’s current <span className="font-mono">retail_price</span>,{" "}
              <span className="font-mono">wholesale_price</span> and <span className="font-mono">cost_price</span> in
              Naira. Edit the amounts you want changed — blank cells are left unchanged when you upload, and 0
              clears a wholesale or cost price.
            </p>
            <form className="flex flex-wrap items-end gap-2" action="/admin/products/prices">
              <div>
                <label className="label" htmlFor="price-category">Category</label>
                <select id="price-category" name="categoryId" defaultValue={sp.categoryId ?? ""} className="input" data-testid="price-list-category">
                  <option value="">All categories</option>
                  {categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
              <button type="submit" className="btn btn-outline">Show category</button>
            </form>
            <p className="text-sm">
              {sheet.length.toLocaleString()} variant{sheet.length === 1 ? "" : "s"}
              {category ? ` in ${category.name}` : " in the catalogue"} on this template.{" "}
              <a className="btn btn-gold btn-sm" href={`data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`} download="avalon-price-list.csv" data-testid="price-list-download">
                Download price template (CSV)
              </a>
            </p>
            <div className="panel max-h-80 overflow-auto table-scroll" tabIndex={0}>
              <table className="table">
                <thead><tr><th>SKU</th><th>Product</th><th className="text-right">Retail</th><th className="text-right">Wholesale</th><th className="text-right">Cost</th></tr></thead>
                <tbody>
                  {sheet.slice(0, 200).map((r) => (
                    <tr key={r.sku}>
                      <td className="font-mono text-xs">{r.sku}</td>
                      <td>{r.productName}<div className="text-xs text-faint">{r.variantName} · {r.category}</div></td>
                      <td className="text-right tabular-nums">₦{(r.retail / 100).toLocaleString()}</td>
                      <td className="text-right tabular-nums text-muted">{r.wholesale != null ? `₦${(r.wholesale / 100).toLocaleString()}` : "—"}</td>
                      <td className="text-right tabular-nums text-muted">{r.cost != null ? `₦${(r.cost / 100).toLocaleString()}` : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {sheet.length > 200 ? <p className="p-3 text-xs text-muted">Showing the first 200 of {sheet.length.toLocaleString()} — the download contains every row.</p> : null}
            </div>
          </div>
        </Section>

        <Section title="2 · Upload edited prices, preview, apply">
          <div className="p-5">
            <PriceListForm />
            <p className="mt-4 text-sm text-muted">
              Applying updates each changed variant and records the move in its price history. Wholesale prices at
              or above the (new) retail price are flagged in the preview and never applied — fix those rows in the
              sheet and preview again.
            </p>
          </div>
        </Section>
      </div>
    </>
  );
}
