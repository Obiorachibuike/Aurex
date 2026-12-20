import type { Metadata } from "next";
import Link from "next/link";
import { AdminHeader, SearchForm } from "@/components/admin/bits";
import { Pagination, StatusBadge } from "@/components/ui/bits";
import { requireStaffPage } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/utils";
import type { OrderStatus, PaymentState } from "@/services/order-shared";
import { PAYMENT_STATE_LABELS } from "@/services/order-shared";
import { listOrdersAdmin, ORDER_STATUS_LABELS } from "@/services/orders";
import { listRequestTaxonomy } from "@/services/product-requests";

export const metadata: Metadata = { title: "Orders" };

export default async function OrdersAdmin({ searchParams }: { searchParams: Promise<{ q?: string; status?: string; payment?: string; categoryId?: string; brandId?: string; subBrandId?: string; page?: string }> }) {
  await requireStaffPage("orders.view");
  const sp = await searchParams;
  const status = sp.status && sp.status in ORDER_STATUS_LABELS ? (sp.status as OrderStatus) : undefined;
  const payment = sp.payment && sp.payment in PAYMENT_STATE_LABELS ? (sp.payment as PaymentState) : undefined;
  const taxonomy = await listRequestTaxonomy();
  const category = taxonomy.categories.find((c) => c.id === sp.categoryId);
  // Dependent options: a chosen category narrows brands; a chosen brand narrows sub-brands.
  const brands = taxonomy.brands.filter((b) => (category && category.brandIds.length ? category.brandIds.includes(b.id) : true));
  const subBrands = taxonomy.subBrands.filter((sb) => (!sp.brandId || sb.brandId === sp.brandId));
  const r = await listOrdersAdmin({ q: sp.q, status, paymentState: payment, categoryId: sp.categoryId, brandId: sp.brandId, subBrandId: sp.subBrandId, page: Number(sp.page) || 1 });
  return (
    <>
      <AdminHeader title="Orders" description={`${r.total} order(s)`} />
      <SearchForm action="/admin/orders" q={sp.q} placeholder="Order number, name, email or phone">
        <select name="status" defaultValue={status ?? ""} aria-label="Status" className="input w-auto"><option value="">All statuses</option>{Object.entries(ORDER_STATUS_LABELS).map(([k, l]) => (<option key={k} value={k}>{l}</option>))}</select>
        <select name="payment" defaultValue={payment ?? ""} aria-label="Payment status" className="input w-auto"><option value="">All payment states</option>{Object.entries(PAYMENT_STATE_LABELS).map(([k, l]) => (<option key={k} value={k}>{l}</option>))}</select>
        <select name="categoryId" defaultValue={sp.categoryId ?? ""} aria-label="Category" className="input w-auto" data-testid="filter-category"><option value="">All categories</option>{taxonomy.categories.map((c) => (<option key={c.id} value={c.id}>{c.name}</option>))}</select>
        <select name="brandId" defaultValue={sp.brandId ?? ""} aria-label="Brand" className="input w-auto" data-testid="filter-brand"><option value="">All brands</option>{brands.map((b) => (<option key={b.id} value={b.id}>{b.name}</option>))}</select>
        <select name="subBrandId" defaultValue={sp.subBrandId ?? ""} aria-label="Sub-brand" className="input w-auto" data-testid="filter-subbrand"><option value="">All sub-brands</option>{subBrands.map((sb) => (<option key={sb.id} value={sb.id}>{sb.name}</option>))}</select>
      </SearchForm>
      <div className="panel overflow-x-auto table-scroll" tabIndex={0}>
        <table className="table">
          <thead><tr><th>Order</th><th>Customer</th><th>Destination</th><th>Status</th><th>Type</th><th className="text-right">Total</th></tr></thead>
          <tbody>
            {r.rows.map((o) => (
              <tr key={o.id} data-testid="admin-order-row">
                <td><Link href={`/admin/orders/${o.id}`} className="link font-mono text-xs">{o.number}</Link><div className="text-[11px] text-faint">{formatDate(o.createdAt, true)}</div></td>
                <td>{o.customerName}<div className="text-xs text-faint">{o.email}</div></td>
                <td className="text-muted">{o.shippingAddress.city}, {o.shippingAddress.state}</td>
                <td><StatusBadge status={o.status} /><div className="mt-1"><StatusBadge status={o.paymentState} /></div></td>
                <td className="space-x-1">{o.pricingTier === "WHOLESALE" ? <span className="badge badge-gold">Wholesale</span> : null}{o.source === "AI" ? <span className="badge">AI</span> : null}{o.source === "POS" ? <span className="badge badge-gold">POS</span> : null}{o.source === "WHATSAPP" ? <span className="badge badge-green">WhatsApp</span> : null}{!o.userId ? <span className="badge">Guest</span> : null}</td>
                <td className="text-right tabular-nums">{formatMoney(o.total, o.currency)}</td>
              </tr>
            ))}
            {!r.rows.length ? <tr><td colSpan={6} className="py-10 text-center text-muted">No orders match.</td></tr> : null}
          </tbody>
        </table>
      </div>
      <div className="mt-5"><Pagination page={r.page} pageCount={r.pageCount} hrefFor={(p) => `/admin/orders?${new URLSearchParams({ ...(sp.q ? { q: sp.q } : {}), ...(status ? { status } : {}), ...(payment ? { payment } : {}), ...(sp.categoryId ? { categoryId: sp.categoryId } : {}), ...(sp.brandId ? { brandId: sp.brandId } : {}), ...(sp.subBrandId ? { subBrandId: sp.subBrandId } : {}), page: String(p) })}`} /></div>
    </>
  );
}
