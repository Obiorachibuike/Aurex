import type { Metadata } from "next";
import Link from "next/link";
import { Download } from "lucide-react";
import { AdminHeader } from "@/components/admin/bits";
import { PrintButton } from "@/components/admin/print-button";
import { requireStaffPage } from "@/lib/auth/session";
import { listCatalogueImages } from "@/services/catalogue-images";

export const metadata: Metadata = { title: "Photo pick-list" };

const csvCell = (input: unknown) => {
  let s = String(input ?? "");
  if (/^[=+@-]/.test(s.trim())) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

/**
 * Printable worklist of every catalogue item still needing a photo
 * (the Image Review "Needs a photo" queue): take it to the shelves,
 * photograph those exact parts, then approve them in Image Review.
 */
export default async function PhotoPickListPage() {
  await requireStaffPage("products.manage");
  const items = [];
  for (let page = 1; ; page++) {
    const res = await listCatalogueImages({ view: "no_photo", page });
    items.push(...res.items);
    if (page >= res.pageCount) break;
  }
  const csv = [
    ["reference", "sku", "product", "category"].join(","),
    ...items.map((i) => [i.reference, i.sku, i.name, i.category].map(csvCell).join(",")),
  ].join("\r\n");
  const csvHref = `data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`;
  return (
    <>
      <div className="print:hidden">
        <AdminHeader
          title="Photo pick-list"
          description={`${items.length} catalogue item(s) still need a photo. Print this list (or download the CSV) and take it to the shelves — photograph each exact part, then approve the photos in Image Review.`}
          actions={
            <div className="flex flex-wrap gap-2">
              <PrintButton />
              <a href={csvHref} download="photo-pick-list.csv" className="btn btn-outline" data-testid="pick-list-download">
                <Download className="size-4" aria-hidden /> Download CSV
              </a>
              <Link href="/admin/products/images?view=no_photo" className="btn btn-outline">
                Back to Image Review
              </Link>
            </div>
          }
        />
      </div>
      <div className="panel overflow-x-auto table-scroll" tabIndex={0}>
        <table className="table">
          <thead>
            <tr>
              <th className="w-10">#</th>
              <th>SKU</th>
              <th>Product</th>
              <th>Category</th>
              <th>Reference</th>
              <th className="print:hidden">In queue</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item, i) => (
              <tr key={item.sku} data-testid="pick-list-row">
                <td className="tabular-nums text-muted">{i + 1}</td>
                <td className="font-mono text-xs whitespace-nowrap">{item.sku}</td>
                <td className="font-medium">{item.name}</td>
                <td className="text-muted">{item.category}</td>
                <td className="text-xs text-muted">{item.reference}</td>
                <td className="print:hidden whitespace-nowrap">
                  <Link href={`/admin/products/images?view=no_photo&q=${encodeURIComponent(item.sku)}`} className="link">
                    Open card
                  </Link>
                </td>
              </tr>
            ))}
            {!items.length ? (
              <tr>
                <td colSpan={6} className="py-10 text-center text-muted">
                  Nothing is waiting for a photo.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </>
  );
}
