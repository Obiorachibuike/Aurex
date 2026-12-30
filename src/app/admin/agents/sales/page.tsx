import type { Metadata } from "next";
import Link from "next/link";
import { AdminHeader, Section, Stat } from "@/components/admin/bits";
import { StatusBadge } from "@/components/ui/bits";
import { requireStaffPage } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/utils";
import { getSalesAgentQueue } from "@/services/agents";

export const metadata: Metadata = { title: "Sales Agent" };

const excerpt = (text: string, max = 90) => (text.length > max ? `${text.slice(0, max).trimEnd()}…` : text);

export default async function SalesAgentPage() {
  await requireStaffPage("agents.sales");
  const q = await getSalesAgentQueue();
  return (
    <>
      <AdminHeader
        title="Sales Agent"
        description="Today's sales, quotations to chase, customer questions and stock to follow up."
      />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 xl:grid-cols-5">
        <Stat label="Today's sales" value={formatMoney(q.todaySalesMinor)} hint="Naira orders placed today" href="/admin/orders" tone="gold" />
        <Stat label="Orders today" value={q.todayOrders} hint="excluding cancelled & refunded" />
        <Stat label="Draft quotations" value={q.draftQuotations} hint={`${q.submittedQuotations} awaiting customer`} href="/admin/product-requests" tone={q.draftQuotations > 0 ? "warn" : undefined} />
        <Stat label="Unanswered questions" value={q.pendingQuestions} hint="product Q&A waiting" href="/admin/questions" tone={q.pendingQuestions > 0 ? "warn" : undefined} />
        <Stat label="Low stock" value={q.lowStockCount} hint={`${q.outOfStock} out of stock`} href="/admin/inventory?view=low" tone={q.lowStockCount > 0 || q.outOfStock > 0 ? "warn" : undefined} />
      </div>

      <Section
        title="Quotations needing attention"
        actions={<Link href="/admin/product-requests" className="text-sm font-medium text-gold-bright hover:text-gold">Product requests →</Link>}
      >
        {q.recentQuotations.length ? (
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead><tr><th>Customer</th><th>Requested product</th><th>Status</th><th className="text-right">Value</th><th>Updated</th></tr></thead>
              <tbody>
                {q.recentQuotations.map((row) => (
                  <tr key={row.id}>
                    <td className="font-medium">{row.customerName}</td>
                    <td>{row.productName}</td>
                    <td><StatusBadge status={row.status} /></td>
                    <td className="text-right tabular-nums">{formatMoney(row.totalMinor, row.currency)}</td>
                    <td className="text-muted">{formatDate(row.updatedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="p-5 text-sm text-faint">No quotations are waiting for attention.</p>
        )}
      </Section>

      <Section
        title="Unanswered product questions"
        actions={<Link href="/admin/questions" className="text-sm font-medium text-gold-bright hover:text-gold">Open Q&amp;A →</Link>}
      >
        {q.recentQuestions.length ? (
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead><tr><th>Customer</th><th>Product</th><th>Question</th><th>Asked</th></tr></thead>
              <tbody>
                {q.recentQuestions.map((row) => (
                  <tr key={row.id}>
                    <td><span className="font-medium">{row.authorName}</span>{row.email ? <div className="text-xs text-faint">{row.email}</div> : null}</td>
                    <td>{row.productName}</td>
                    <td className="text-muted">{excerpt(row.question)}</td>
                    <td className="text-muted">{formatDate(row.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="p-5 text-sm text-faint">Every customer question has been answered.</p>
        )}
      </Section>

      <Section
        title="Low stock to follow up"
        actions={<Link href="/admin/inventory?view=low" className="text-sm font-medium text-gold-bright hover:text-gold">Inventory →</Link>}
      >
        {q.lowStock.length ? (
          <div className="overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead><tr><th>Product</th><th>Variant</th><th>SKU</th><th className="text-right">Available</th><th className="text-right">Threshold</th></tr></thead>
              <tbody>
                {q.lowStock.map((row) => (
                  <tr key={`${row.productId}-${row.sku}`}>
                    <td className="font-medium">{row.productName}</td>
                    <td>{row.variantName}</td>
                    <td className="text-muted">{row.sku}</td>
                    <td className="text-right tabular-nums">{row.available}</td>
                    <td className="text-right tabular-nums text-faint">{row.threshold}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="p-5 text-sm text-faint">No low-stock items need follow-up right now.</p>
        )}
      </Section>
    </>
  );
}
