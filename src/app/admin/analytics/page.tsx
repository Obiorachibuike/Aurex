import type { Metadata } from "next";
import Link from "next/link";
import { BarList, DailyChart, Section, Stat } from "@/components/admin/bits";
import { AdminHeader } from "@/components/admin/bits";
import { requireStaffPage } from "@/lib/auth/session";
import { formatMoney } from "@/lib/utils";
import { getOverview, parseOverviewRange } from "@/services/admin";
import { ORDER_STATUS_LABELS } from "@/services/orders";

export const metadata: Metadata = { title: "Analytics" };

const RANGES: [string, string][] = [
  ["today", "Today"],
  ["yesterday", "Yesterday"],
  ["week", "This week"],
  ["month", "This month"],
  ["year", "This year"],
  ["all", "All time"],
];

export default async function AnalyticsPage({ searchParams }: { searchParams: Promise<{ range?: string; from?: string; to?: string }> }) {
  await requireStaffPage();
  const sp = await searchParams;
  const range = parseOverviewRange(sp);
  const o = await getOverview(range);
  const qs = (extra: Record<string, string>) => `/admin/analytics?${new URLSearchParams(extra)}`;
  return (
    <>
      <AdminHeader
        title="Analytics"
        description={`All figures come from live order, payment and inventory data for ${range.label.toLowerCase()} (Africa/Lagos).`}
        actions={<Link href="/admin" className="btn btn-outline">Back to dashboard</Link>}
      />
      <div className="mb-5 flex w-full min-w-0 max-w-full flex-wrap items-center gap-2">
        <nav aria-label="Date range" className="no-scrollbar flex w-full min-w-0 max-w-full gap-1 overflow-x-auto sm:w-auto">
          {RANGES.map(([key, label]) => (
            <Link
              key={key}
              href={qs({ range: key })}
              aria-current={range.key === key ? "page" : undefined}
              className={`shrink-0 rounded-full px-3 py-1.5 text-xs whitespace-nowrap ${range.key === key ? "bg-gold/15 font-medium text-gold-bright" : "text-muted hover:bg-card hover:text-ink"}`}
            >
              {label}
            </Link>
          ))}
        </nav>
        <form action="/admin/analytics" className="flex w-full min-w-0 max-w-full flex-wrap items-end gap-2 sm:w-auto">
          <input type="hidden" name="range" value="custom" />
          <div>
            <label className="label" htmlFor="from">From</label>
            <input id="from" name="from" type="date" required defaultValue={range.from ?? ""} className="input w-auto" />
          </div>
          <div>
            <label className="label" htmlFor="to">To</label>
            <input id="to" name="to" type="date" required defaultValue={range.to ?? ""} className="input w-auto" />
          </div>
          <button className="btn btn-outline btn-sm">Apply</button>
        </form>
        {range.key === "custom" ? <span className="text-xs text-faint">{range.from} → {range.to}</span> : null}
      </div>

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <Stat label={`Revenue (${range.label.toLowerCase()})`} value={formatMoney(o.rangeRevenue)} tone="gold" hint={`${o.rangePaidOrders} paid orders`} />
        <Stat label={`Orders (${range.label.toLowerCase()})`} value={o.rangeOrders} />
        <Stat label="Average order value" value={o.rangePaidOrders ? formatMoney(Math.round(o.rangeRevenue / o.rangePaidOrders)) : formatMoney(0)} hint="Paid orders in range" />
        <Stat label="All-time revenue" value={formatMoney(o.revenue)} hint={`${o.paidOrders} paid orders`} />
        <Stat label="Wholesale revenue" value={formatMoney(o.wholesaleRevenue)} hint={`${o.wholesaleOrders} orders`} />
        <Stat label="AI assistant orders" value={o.aiOrders} />
        <Stat label="Inventory value (retail)" value={formatMoney(o.inventoryRetailValue)} hint={`Cost ${formatMoney(o.inventoryCostValue)}`} href="/admin/inventory" />
        <Stat label="Products on sale" value={o.activeProducts} hint={`${o.totalProducts} in catalogue`} href="/admin/products" />
      </div>

      <div className="mt-6 grid gap-6 xl:grid-cols-2">
        <Section title={`Revenue — ${range.label.toLowerCase()}`}>
          <DailyChart days={o.series.map((d) => ({ day: d.day, value: d.revenue }))} format={formatMoney} />
          <div className="border-t border-line px-5 py-3 text-sm text-muted">
            Orders in range: <span className="font-medium text-ink tabular-nums">{o.series.reduce((s, d) => s + d.orders, 0)}</span>
          </div>
        </Section>
        <Section title="Orders by status"><BarList rows={Object.entries(o.byStatus).map(([s, c]) => ({ label: ORDER_STATUS_LABELS[s as keyof typeof ORDER_STATUS_LABELS] ?? s, value: c }))} /></Section>
        <Section title="Best-selling products"><BarList rows={o.bestSellers.map((b) => ({ label: b.name, sub: b.sku, value: b.units }))} format={(n) => `${n} sold`} /></Section>
        <Section title="Orders by state"><BarList rows={o.byState.map((s) => ({ label: s.state, value: s.count, sub: formatMoney(s.revenue) }))} format={(n) => `${n} orders`} /></Section>
      </div>
    </>
  );
}
