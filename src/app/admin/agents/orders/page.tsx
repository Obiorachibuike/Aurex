import type { Metadata } from "next";
import Link from "next/link";
import { AdminHeader, Section, Stat } from "@/components/admin/bits";
import { StatusBadge } from "@/components/ui/bits";
import { requireStaffPage } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/utils";
import { getOrderAgentQueue } from "@/services/agents";

export const metadata: Metadata = { title: "Order Agent" };

type QueueOrder = Awaited<ReturnType<typeof getOrderAgentQueue>>["fulfilNow"][number];

function OrderTable({ rows, showPayment = true }: { rows: QueueOrder[]; showPayment?: boolean }) {
  if (!rows.length) return <p className="p-5 text-sm text-faint">All clear — nothing waiting here.</p>;
  return (
    <div className="overflow-x-auto table-scroll" tabIndex={0}>
      <table className="table">
        <thead>
          <tr>
            <th>Order</th><th>Customer</th><th>Phone</th><th>Status</th>
            {showPayment ? <th>Payment</th> : null}
            <th>Source</th><th className="text-right">Total</th><th>Placed</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((o) => (
            <tr key={o.id}>
              <td><Link href={`/admin/orders/${o.id}`} className="font-medium hover:text-gold-bright">{o.number}</Link></td>
              <td>{o.customerName}</td>
              <td className="text-muted">{o.phone}</td>
              <td><StatusBadge status={o.status} /></td>
              {showPayment ? <td><StatusBadge status={o.paymentState} /></td> : null}
              <td className="text-muted">{o.source}</td>
              <td className="text-right tabular-nums">{formatMoney(o.total, o.currency)}</td>
              <td className="text-muted">{formatDate(o.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default async function OrderAgentPage() {
  await requireStaffPage("agents.orders");
  const q = await getOrderAgentQueue();
  return (
    <>
      <AdminHeader
        title="Order Agent"
        description="Paid orders to fulfil, payments to chase and orders needing attention — oldest first."
      />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-3 xl:grid-cols-5">
        <Stat label="To fulfil" value={q.toFulfil} hint="paid, awaiting fulfilment" href="/admin/orders" tone="gold" />
        <Stat label="Awaiting payment" value={q.awaitingPayment} hint="unpaid balances to chase" tone={q.awaitingPayment > 0 ? "warn" : undefined} />
        <Stat label="On hold" value={q.onHold} hint="orders paused" tone={q.onHold > 0 ? "warn" : undefined} />
        <Stat label="Refund requested" value={q.refundRequested} hint="customers waiting on refunds" href="/admin/payments" tone={q.refundRequested > 0 ? "warn" : undefined} />
        <Stat label="Stale reservations" value={q.staleReservations} hint="expired stock holds" tone={q.staleReservations > 0 ? "warn" : undefined} />
      </div>

      <Section
        title="To fulfil now"
        actions={<Link href="/admin/orders" className="text-sm font-medium text-gold-bright hover:text-gold">All orders →</Link>}
      >
        <OrderTable rows={q.fulfilNow} />
      </Section>

      <Section title="Awaiting payment">
        <OrderTable rows={q.awaitingPaymentList} />
      </Section>

      <Section title="Needs attention">
        <OrderTable rows={q.attention} />
      </Section>

      <Section title="Stale stock reservations">
        <OrderTable rows={q.staleList} showPayment={false} />
      </Section>
    </>
  );
}
