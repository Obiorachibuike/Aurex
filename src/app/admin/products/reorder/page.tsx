import type { Metadata } from "next";
import Link from "next/link";
import { Download } from "lucide-react";
import { AdminHeader } from "@/components/admin/bits";
import { requireStaffPage } from "@/lib/auth/session";
import { listReorderReport } from "@/services/admin-catalog";

export const metadata: Metadata = { title: "Reorder list" };

const csvCell = (input: unknown) => {
  let s = String(input ?? "");
  if (/^[=+@-]/.test(s.trim())) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};

export default async function ReorderReportPage() {
  await requireStaffPage("products.manage");
  const rows = await listReorderReport();
  const csv = [
    ["product", "category", "brand", "variant_sku", "variant", "available", "on_hand", "reserved", "reorder_level", "order_quantity"].join(","),
    ...rows.map((r) => [r.productName, r.category, r.brand ?? "", r.sku, r.variantName, r.available, r.onHand, r.reserved, r.lowStockThreshold, r.reorderQuantity].map(csvCell).join(",")),
  ].join("\r\n");
  const csvHref = `data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`;
  return (
    <>
      <AdminHeader
        title="Reorder list"
        description={`${rows.length} variant(s) at or below their reorder level, lowest availability first. Order quantity is the variant's configured reorder quantity.`}
        actions={
          <div className="flex flex-wrap gap-2">
            <a href={csvHref} download="reorder-list.csv" className="btn btn-outline" data-testid="reorder-download">
              <Download className="size-4" aria-hidden /> Download CSV
            </a>
            <Link href="/admin/products" className="btn btn-outline">
              All products
            </Link>
          </div>
        }
      />
      <div className="panel overflow-x-auto table-scroll" tabIndex={0}>
        <table className="table">
          <thead>
            <tr>
              <th>Product</th>
              <th>Variant SKU</th>
              <th className="text-right">Available</th>
              <th className="text-right">On hand</th>
              <th className="text-right">Reserved</th>
              <th className="text-right">Reorder level</th>
              <th className="text-right">Order quantity</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.variantId} data-testid="reorder-row">
                <td>
                  <Link href={`/admin/products/${r.productId}`} className="hover:text-gold-bright">
                    <span className="block max-w-xs truncate font-medium">{r.productName}</span>
                    <span className="block text-xs text-faint">
                      {r.category}
                      {r.brand ? ` · ${r.brand}` : ""}
                      {r.variantName ? ` · ${r.variantName}` : ""}
                    </span>
                  </Link>
                </td>
                <td className="font-mono text-xs">{r.sku}</td>
                <td className="text-right">
                  <span className={`badge ${r.available <= 0 ? "badge-red" : "badge-amber"}`}>{r.available}</span>
                </td>
                <td className="text-right tabular-nums text-muted">{r.onHand}</td>
                <td className="text-right tabular-nums text-muted">{r.reserved}</td>
                <td className="text-right tabular-nums text-muted">{r.lowStockThreshold}</td>
                <td className="text-right tabular-nums font-medium">{r.reorderQuantity}</td>
              </tr>
            ))}
            {!rows.length ? (
              <tr>
                <td colSpan={7} className="py-10 text-center text-muted">
                  Nothing needs reordering.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </>
  );
}
