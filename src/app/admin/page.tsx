import Link from "next/link";
import { sendAttentionDigestAction } from "@/actions/admin";
import { BarList, DailyChart, Section, Stat } from "@/components/admin/bits";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { AdminHeader } from "@/components/admin/bits";
import { StatusBadge } from "@/components/ui/bits";
import { hasPermission } from "@/services/auth";
import { requireStaffPage } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/utils";
import { getOverview, parseOverviewRange } from "@/services/admin";
import { getAttentionCounts } from "@/services/admin-catalog";
import { ORDER_STATUS_LABELS } from "@/services/orders";

const RANGES: [string, string][] = [
  ["today", "Today"],
  ["yesterday", "Yesterday"],
  ["week", "This week"],
  ["month", "This month"],
  ["year", "This year"],
  ["all", "All time"],
];

function RangeFilter({ current, from, to }: { current: string; from?: string; to?: string }) {
  return (
    <div className="flex w-full min-w-0 max-w-full flex-wrap items-center gap-2">
      <nav aria-label="Date range" className="no-scrollbar flex w-full min-w-0 max-w-full gap-1 overflow-x-auto sm:w-auto">
        {RANGES.map(([key, label]) => (
          <Link
            key={key}
            href={key === "all" ? "/admin" : `/admin?range=${key}`}
            aria-current={current === key ? "page" : undefined}
            className={`shrink-0 rounded-full px-3 py-1.5 text-xs whitespace-nowrap ${current === key ? "bg-gold/15 font-medium text-gold-bright" : "text-muted hover:bg-card hover:text-ink"}`}
          >
            {label}
          </Link>
        ))}
        <Link
          href="/admin/analytics"
          className="shrink-0 rounded-full px-3 py-1.5 text-xs whitespace-nowrap text-muted hover:bg-card hover:text-ink"
        >
          Custom range →
        </Link>
      </nav>
      {current === "custom" && from && to ? <span className="text-xs text-faint">{from} → {to}</span> : null}
    </div>
  );
}

export default async function AdminOverview({ searchParams }: { searchParams: Promise<{ range?: string; from?: string; to?: string }> }) {
  const user = await requireStaffPage();
  const sp = await searchParams;
  const range = parseOverviewRange(sp);
  const o = await getOverview(range);
  const money = hasPermission(user, "payments.manage");
  const canProducts = hasPermission(user, "products.manage");
  const canInventory = hasPermission(user, "inventory.manage");
  const attention = canProducts ? await getAttentionCounts() : null;
  const attentionCards = attention
    ? [
        { label: "₦1 placeholder drafts", value: attention.placeholderDrafts, hint: "Imported drafts at ₦1 — price + publish", href: "/admin/products?needsPrice=1" },
        { label: "Without an image", value: attention.withoutImage, hint: "Products still needing a photo", href: "/admin/products?noImage=1" },
        { label: "Dead stock", value: attention.deadStock, hint: "In stock but never sold", href: "/admin/products?deadStock=1" },
        { label: "Live but unbuyable", value: attention.liveUnbuyable, hint: "On sale with 0 available — restock or archive", href: "/admin/products?status=ACTIVE&outOfStock=1&sort=stock&dir=asc" },
        { label: "No description (live)", value: attention.noDescriptionLive, hint: "Bulk-write from the products table", href: "/admin/products?status=ACTIVE&noDescription=1" },
        { label: "No device compatibility", value: attention.missingCompat, hint: "Live parts with no device fit listed", href: "/admin/products?status=ACTIVE&noCompat=1" },
        { label: "No wholesale price", value: attention.noWholesaleLive, hint: "Priced live, wholesale tier missing", href: "/admin/products?status=ACTIVE&noWholesale=1" },
        { label: "Stale prices (90d+)", value: attention.stalePrices, hint: "Live prices untouched for 90+ days", href: "/admin/products?status=ACTIVE&stalePrice=1" },
        { label: "Low stock (live)", value: attention.lowStock, hint: "At or below reorder threshold", href: "/admin/products?status=ACTIVE&sort=stock&dir=asc" },
        { label: "Pending product requests", value: attention.pendingRequests, hint: "Customer requests awaiting review", href: "/admin/product-requests?status=REQUESTED" },
      ].filter((c) => c.value > 0)
    : [];
  return (
    <>
      <AdminHeader
        title="Overview"
        description={`Revenue includes confirmed gateway payments and completed in-store cash sales, excluding refunded and cancelled orders. Showing: ${range.label.toLowerCase()}.`}
        actions={<RangeFilter current={range.key} from={range.from} to={range.to} />}
      />
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {money ? <Stat label={`Revenue (${range.label.toLowerCase()})`} value={formatMoney(o.rangeRevenue)} tone="gold" metallic metallicVariant="metallic-pulse" hint={`${o.rangePaidOrders} paid orders in range`} /> : null}
        {money ? <Stat label="All-time revenue" value={formatMoney(o.revenue)} hint={`${o.paidOrders} paid orders`} /> : null}
        <Stat label={`Orders (${range.label.toLowerCase()})`} value={o.rangeOrders} hint={`${o.totalOrders} orders in total`} href="/admin/orders" />
        <Stat label="To fulfil" value={o.toFulfil} hint="Paid, processing or ready" href="/admin/orders?status=PAID" tone={o.toFulfil ? "gold" : undefined} />
        <Stat label="Awaiting payment" value={o.pending} href="/admin/orders?status=AWAITING_PAYMENT" />
        <Stat label="Delivered" value={o.completed} href="/admin/orders?status=DELIVERED" />
        {canProducts ? <Stat label="Products on sale" value={o.activeProducts} hint={`${o.totalProducts} in catalogue`} href="/admin/products" /> : null}
        <Stat label="Customers" value={o.customers} hint={`${o.newCustomers} new this month · ${o.wholesaleCustomers} wholesale`} href="/admin/customers" />
        {canInventory ? <Stat label="Inventory value (retail)" value={formatMoney(o.inventoryRetailValue)} hint={`Cost value ${formatMoney(o.inventoryCostValue)}`} href="/admin/inventory" /> : null}
        {canInventory ? <Stat label="Low stock" value={o.lowStockCount} href="/admin/inventory?view=low" tone={o.lowStockCount ? "warn" : undefined} /> : null}
        {canInventory ? <Stat label="Out of stock" value={o.outOfStockCount} href="/admin/inventory?view=out" tone={o.outOfStockCount ? "warn" : undefined} /> : null}
        {money ? <Stat label="Wholesale revenue" value={formatMoney(o.wholesaleRevenue)} hint={`${o.wholesaleOrders} orders`} /> : null}
        <Stat label="Orders via AI assistant" value={o.aiOrders} href="/admin/ai" />
        <Stat label="Wholesale applications" value={o.wholesalePending} href="/admin/wholesale" tone={o.wholesalePending ? "warn" : undefined} />
        <Stat label="Refund requests" value={o.refundsOpen} href="/admin/payments" tone={o.refundsOpen ? "warn" : undefined} />
        <Stat label="Open support tickets" value={o.openTickets} href="/admin/support" tone={o.openTickets ? "warn" : undefined} />
      </div>

      {attention ? (
        <Section title="Needs attention" className="mt-6" actions={(
          <span className="flex items-center gap-3">
            <ActionForm action={sendAttentionDigestAction} className="inline">
              <SubmitButton className="btn-outline btn-sm" confirm="Email this backlog summary to all staff who can manage products (once per person today)?" pendingLabel="Sending…">Email digest</SubmitButton>
            </ActionForm>
            <Link href="/admin/products/health" className="link text-sm">Catalogue health</Link>
          </span>
        )}>
          {attentionCards.length ? (
            <div className="grid grid-cols-2 gap-3 p-4 md:grid-cols-3 xl:grid-cols-5">
              {attentionCards.map((c) => (
                <Stat key={c.label} label={c.label} value={c.value.toLocaleString()} hint={c.hint} href={c.href} tone="warn" />
              ))}
            </div>
          ) : (
            <p className="p-5 text-sm text-muted">Nothing needs attention — every catalogue backlog count is clear.</p>
          )}
        </Section>
      ) : null}

      <div className="mt-6 grid gap-6 xl:grid-cols-2">
        {money ? <Section title={`Revenue — ${range.label.toLowerCase()}`} actions={<Link href="/admin/analytics" className="link text-sm">Analytics</Link>}><DailyChart days={o.series.map((d) => ({ day: d.day, value: d.revenue }))} format={formatMoney} /></Section> : null}
        <Section title="Orders by status"><BarList rows={Object.entries(o.byStatus).map(([s, c]) => ({ label: ORDER_STATUS_LABELS[s as keyof typeof ORDER_STATUS_LABELS] ?? s, value: c }))} /></Section>
        <Section title="Best-selling products"><BarList rows={o.bestSellers.map((b) => ({ label: b.name, sub: b.sku, value: b.units }))} format={(n) => `${n} sold`} /></Section>
        <Section title="Orders by state"><BarList rows={o.byState.map((s) => ({ label: s.state, value: s.count }))} format={(n) => `${n} orders`} /></Section>
        {canInventory ? (
          <Section title="Low stock" actions={<Link href="/admin/inventory?view=low" className="link text-sm">View all</Link>}>
            {o.lowStock.length ? (
              <div className="overflow-x-auto table-scroll" tabIndex={0}><table className="table"><thead><tr><th>Product</th><th>SKU</th><th className="text-right">Available</th></tr></thead><tbody>
                {o.lowStock.map((r) => (<tr key={r.variantId}><td><Link href={`/admin/products/${r.productId}`} className="hover:text-gold-bright">{r.productName}</Link></td><td className="font-mono text-xs text-muted">{r.sku}</td><td className="text-right"><span className={`badge ${r.available <= 0 ? "badge-red" : "badge-amber"}`}>{r.available}</span></td></tr>))}
              </tbody></table></div>
            ) : <p className="p-5 text-sm text-muted">Every active product is above its low-stock threshold.</p>}
          </Section>
        ) : null}
        <Section title="Recent orders" actions={<Link href="/admin/orders" className="link text-sm">View all</Link>}>
          {o.recentOrders.length ? (
            <div className="overflow-x-auto table-scroll" tabIndex={0}><table className="table"><thead><tr><th>Order</th><th>Customer</th><th>Status</th><th className="text-right">Total</th></tr></thead><tbody>
              {o.recentOrders.map((r) => (<tr key={r.id}><td><Link href={`/admin/orders/${r.id}`} className="link font-mono text-xs">{r.number}</Link><div className="text-[11px] text-faint">{formatDate(r.createdAt, true)}</div></td><td>{r.customerName}</td><td><StatusBadge status={r.status} /></td><td className="text-right tabular-nums">{formatMoney(r.total)}</td></tr>))}
            </tbody></table></div>
          ) : <p className="p-5 text-sm text-muted">No orders yet.</p>}
        </Section>
        {money ? (
          <Section title="Recent payments" actions={<Link href="/admin/payments" className="link text-sm">View all</Link>}>
            {o.recentPayments.length ? (
              <div className="overflow-x-auto table-scroll" tabIndex={0}><table className="table"><thead><tr><th>Order</th><th>Customer</th><th>Status</th><th className="text-right">Amount</th></tr></thead><tbody>
                {o.recentPayments.map((p) => (<tr key={p.id}><td><Link href={`/admin/orders?q=${p.orderNumber}`} className="link font-mono text-xs">{p.orderNumber}</Link><div className="text-[11px] text-faint">{formatDate(p.createdAt, true)}</div></td><td>{p.customer}</td><td><StatusBadge status={p.status} /></td><td className="text-right tabular-nums">{formatMoney(p.amount)}</td></tr>))}
              </tbody></table></div>
            ) : <p className="p-5 text-sm text-muted">No payments yet.</p>}
          </Section>
        ) : null}
      </div>
    </>
  );
}
