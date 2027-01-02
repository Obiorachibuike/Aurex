import type { Metadata } from "next";
import Link from "next/link";
import { AdminHeader } from "@/components/admin/bits";
import { requireStaffPage } from "@/lib/auth/session";
import { formatMoney } from "@/lib/utils";
import { listCategoryHealth, listCategoryMargins } from "@/services/admin-catalog";

export const metadata: Metadata = { title: "Catalogue health" };

const pct = (n: number, total: number) => (total ? Math.round((n / total) * 100) : 0);

function ShareCell({ value, total, href }: { value: number; total: number; href?: string }) {
  const text = (
    <>
      <span className="flex items-center gap-2">
        <span className="h-2 w-24 overflow-hidden rounded-full bg-surface" role="progressbar" aria-valuenow={pct(value, total)} aria-valuemin={0} aria-valuemax={100}>
          <span className="block h-full bg-gold" style={{ width: `${pct(value, total)}%` }} />
        </span>
        <span className="tabular-nums text-muted">{pct(value, total)}%</span>
        <span className="text-xs text-faint">({value.toLocaleString()}/{total.toLocaleString()})</span>
      </span>
    </>
  );
  return href ? (
    <Link href={href} className="hover:text-gold-bright" title="Open these products">
      {text}
    </Link>
  ) : (
    text
  );
}

export default async function CatalogueHealthPage() {
  await requireStaffPage("products.manage");
  const [rows, margins] = await Promise.all([listCategoryHealth(), listCategoryMargins()]);
  const totals = rows.reduce(
    (a, r) => ({ total: a.total + r.total, active: a.active + r.active, priced: a.priced + r.priced, withImage: a.withImage + r.withImage, complete: a.complete + r.complete }),
    { total: 0, active: 0, priced: 0, withImage: 0, complete: 0 },
  );
  const byCategory = (extra: Record<string, string>) => `/admin/products?${new URLSearchParams(extra)}`;
  return (
    <>
      <AdminHeader
        title="Catalogue health"
        description={`${totals.total.toLocaleString()} products across ${rows.length} categories · ${totals.complete.toLocaleString()} (${pct(totals.complete, totals.total)}%) are fully complete — active, priced above the ₦1 placeholder, and photographed`}
        actions={
          <Link href="/admin/products" className="btn btn-outline">
            All products
          </Link>
        }
      />
      <p className="mb-4 max-w-3xl text-sm text-muted">
        “Priced” means a live variant retails above ₦1 (the import placeholder for blank prices). “Complete” is all
        three at once. Click a figure to open that slice of the products table — e.g. a category’s missing-photo
        count jumps straight to its products without an image.
      </p>
      <div className="panel overflow-x-auto table-scroll" tabIndex={0}>
        <table className="table">
          <thead>
            <tr>
              <th>Category</th>
              <th className="text-right">Products</th>
              <th>Active</th>
              <th>Priced</th>
              <th>With image</th>
              <th>Complete</th>
              <th className="text-right">Still needs photos</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} data-testid="health-row">
                <td>
                  <Link href={byCategory({ categoryId: r.id })} className="font-medium hover:text-gold-bright">
                    {r.name}
                  </Link>
                </td>
                <td className="text-right tabular-nums">{r.total.toLocaleString()}</td>
                <td>
                  <ShareCell value={r.active} total={r.total} href={byCategory({ categoryId: r.id, status: "ACTIVE" })} />
                </td>
                <td>
                  <ShareCell value={r.priced} total={r.total} href={byCategory({ categoryId: r.id })} />
                </td>
                <td>
                  <ShareCell value={r.withImage} total={r.total} href={byCategory({ categoryId: r.id })} />
                </td>
                <td>
                  <ShareCell value={r.complete} total={r.total} href={byCategory({ categoryId: r.id })} />
                </td>
                <td className="text-right">
                  {r.total - r.withImage > 0 ? (
                    <Link href={byCategory({ categoryId: r.id, noImage: "1" })} className="font-medium text-amber-600 hover:text-gold-bright">
                      {(r.total - r.withImage).toLocaleString()}
                    </Link>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </td>
              </tr>
            ))}
            {!rows.length ? (
              <tr>
                <td colSpan={7} className="py-10 text-center text-muted">
                  No categories yet.
                </td>
              </tr>
            ) : null}
          </tbody>
          {rows.length ? (
            <tfoot>
              <tr className="font-medium">
                <td>All categories</td>
                <td className="text-right tabular-nums">{totals.total.toLocaleString()}</td>
                <td>
                  <ShareCell value={totals.active} total={totals.total} />
                </td>
                <td>
                  <ShareCell value={totals.priced} total={totals.total} />
                </td>
                <td>
                  <ShareCell value={totals.withImage} total={totals.total} />
                </td>
                <td>
                  <ShareCell value={totals.complete} total={totals.total} />
                </td>
                <td className="text-right tabular-nums">{(totals.total - totals.withImage).toLocaleString()}</td>
              </tr>
            </tfoot>
          ) : null}
        </table>
      </div>

      <h2 id="margins" className="mt-8 mb-2 text-lg font-semibold">Margin by category</h2>
      <p className="mb-4 max-w-3xl text-sm text-muted">
        Average (retail − cost) / retail across priced variants that carry a cost price. Categories with no cost
        data yet show “—” instead of a misleading 0% — add cost prices (single product edit, or the import) and
        they appear here. Use the wholesale tool on the products page to price wholesale tiers from the same costs.
      </p>
      <div className="panel overflow-x-auto table-scroll" tabIndex={0}>
        <table className="table">
          <thead>
            <tr>
              <th>Category</th>
              <th className="text-right">Products</th>
              <th className="text-right">Costed variants</th>
              <th className="text-right">Avg retail</th>
              <th className="text-right">Avg cost</th>
              <th>Avg margin</th>
            </tr>
          </thead>
          <tbody>
            {margins.map((m) => (
              <tr key={m.id} data-testid="margin-row">
                <td>
                  <Link href={byCategory({ categoryId: m.id })} className="font-medium hover:text-gold-bright">
                    {m.name}
                  </Link>
                </td>
                <td className="text-right tabular-nums">{m.products.toLocaleString()}</td>
                <td className="text-right tabular-nums">
                  {m.withCost.toLocaleString()}
                  {m.variants > m.withCost ? <span className="text-faint"> / {m.variants.toLocaleString()}</span> : null}
                </td>
                <td className="text-right tabular-nums">{m.withCost ? formatMoney(m.avgRetail) : "—"}</td>
                <td className="text-right tabular-nums">{m.withCost ? formatMoney(m.avgCost) : "—"}</td>
                <td>
                  {m.withCost ? (
                    <span className="flex items-center gap-2">
                      <span className="h-2 w-24 overflow-hidden rounded-full bg-surface" role="progressbar" aria-valuenow={Math.round(Math.max(0, Math.min(100, m.avgMarginPct)))} aria-valuemin={0} aria-valuemax={100}>
                        <span className={`block h-full ${m.avgMarginPct < 0 ? "bg-red-500" : "bg-gold"}`} style={{ width: `${Math.max(0, Math.min(100, m.avgMarginPct))}%` }} />
                      </span>
                      <span className={`tabular-nums ${m.avgMarginPct < 0 ? "font-medium text-red-600" : "text-muted"}`}>{m.avgMarginPct}%</span>
                    </span>
                  ) : (
                    <span className="text-muted">— no cost data</span>
                  )}
                </td>
              </tr>
            ))}
            {!margins.length ? (
              <tr>
                <td colSpan={6} className="py-10 text-center text-muted">
                  No categories yet.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </>
  );
}
