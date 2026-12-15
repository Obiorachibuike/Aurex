import type { Metadata } from "next";
import Link from "next/link";
import { linkVerifiedOrdersAction } from "@/actions/crm-directory";
import { AdminHeader, Section } from "@/components/admin/bits";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { StatusBadge } from "@/components/ui/bits";
import { requireStaffPage } from "@/lib/auth/session";
import { permissionGranted } from "@/lib/auth/permissions";
import { formatDate, formatMoney } from "@/lib/utils";
import { getCreditProfile } from "@/services/credit";
import { getCustomerContact } from "@/services/crm-directory";

export const metadata: Metadata = { title: "Customer timeline" };

export default async function CustomerContactDetail({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireStaffPage("customers.view");
  const { id } = await params;
  const detail = await getCustomerContact(id);
  const credit = detail.contact.userId ? await getCreditProfile(detail.contact.userId, user).catch(() => null) : null;
  const canManage = permissionGranted(user.permissions, "customers.manage");
  const canCredit = permissionGranted(user.permissions, "customer_finance.view") && detail.contact.userId;
  return (
    <>
      <AdminHeader
        title={detail.contact.name}
        description={`${detail.contact.source.replace("_", " ")} contact · first seen ${formatDate(detail.contact.firstSeenAt)} · last seen ${formatDate(detail.contact.lastSeenAt)}`}
        actions={<div className="flex flex-wrap gap-2">
          <Link className="btn btn-sm btn-ghost" href="/admin/crm/contacts">Directory</Link>
          {canCredit ? <Link className="btn btn-sm btn-ghost" href={`/admin/finance/customers/${detail.contact.userId}`}>Ledger & payments</Link> : null}
          {canCredit ? <Link className="btn btn-sm" href={`/admin/credit?customer=${detail.contact.userId}`}>Credit facility</Link> : null}
        </div>}
      />
      <div className="grid gap-4 sm:grid-cols-4 mb-6">
        <Metric label="Lifetime value" value={formatMoney(detail.lifetimeValue)} hint="Paid, non-refunded orders" />
        <Metric label="Orders" value={String(detail.orders.length)} hint="Account + matching guest history" />
        <Metric label="Credit outstanding" value={credit ? formatMoney(credit.outstanding) : "—"} hint={credit?.profile?.status ?? "No facility"} />
        <Metric label="Available credit" value={credit ? formatMoney(credit.available) : "—"} hint={credit?.profile ? `${credit.profile.paymentTermsDays} day terms` : "Not approved"} />
      </div>

      <div className="grid gap-6 xl:grid-cols-[1fr_22rem]">
        <div className="space-y-6">
          <Section title="Purchase history — POS, online and WhatsApp">
            <div className="overflow-x-auto table-scroll" tabIndex={0}>
              <table className="table">
                <thead><tr><th>Order</th><th>Source</th><th>Status</th><th>Date</th><th className="text-right">Total</th></tr></thead>
                <tbody>
                  {detail.orders.map((order) => (
                    <tr key={order.id}>
                      <td><Link className="link font-mono text-xs" href={`/admin/orders/${order.id}`}>{order.number}</Link></td>
                      <td>{order.source}</td>
                      <td><StatusBadge status={order.status} /></td>
                      <td className="text-muted whitespace-nowrap">{formatDate(order.createdAt)}</td>
                      <td className="text-right whitespace-nowrap">{formatMoney(order.total, order.currency)}</td>
                    </tr>
                  ))}
                  {!detail.orders.length ? <tr><td colSpan={5} className="py-8 text-center text-muted">No orders linked to this contact yet.</td></tr> : null}
                </tbody>
              </table>
            </div>
          </Section>
          <Section title="Activity timeline">
            <ol className="divide-y divide-line">
              {detail.timeline.map((event) => (
                <li key={event.id} className="px-5 py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm font-medium">{event.title}</p><time className="text-xs text-faint">{formatDate(event.occurredAt)}</time></div>
                  <p className="text-xs uppercase tracking-wide text-faint">{event.type.replace("_", " ")}{event.entityType ? ` · ${event.entityType}` : ""}</p>
                  {event.description ? <p className="mt-1 text-sm text-muted">{event.description}</p> : null}
                </li>
              ))}
              {!detail.timeline.length ? <li className="p-5 text-sm text-muted">No CRM activity has been recorded for this contact yet.</li> : null}
            </ol>
          </Section>
        </div>
        <div className="space-y-6">
          <Section title="Contact details">
            <dl className="space-y-3 p-5 text-sm">
              <Fact label="Email" value={detail.contact.email ?? "—"} />
              <Fact label="Phone" value={detail.contact.phone ?? "—"} />
              <Fact label="WhatsApp" value={detail.contact.whatsappPhone ?? "—"} />
              <Fact label="Email verified" value={detail.contact.emailVerifiedAt ? formatDate(detail.contact.emailVerifiedAt) : "Not verified"} />
              <Fact label="Email consent" value={detail.contact.marketingOptIn ? "Granted" : "Not granted"} />
              <Fact label="WhatsApp consent" value={detail.contact.whatsappOptIn ? "Granted" : "Not granted"} />
              <Fact label="Tags" value={detail.contact.tags.join(", ") || "—"} />
              {detail.contact.notes ? <Fact label="Notes" value={detail.contact.notes} /> : null}
            </dl>
          </Section>
          {canManage && detail.contact.userId ? (
            <Section title="Guest order linkage">
              <div className="space-y-3 p-5">
                <p className="text-sm text-muted">Links only historical guest orders whose email exactly matches this account&apos;s verified email. Unverified phone or email matches remain separate.</p>
                <JsonForm action={linkVerifiedOrdersAction}><input type="hidden" name="userId" value={detail.contact.userId} /><Submit className="btn-sm">Link verified guest orders</Submit></JsonForm>
              </div>
            </Section>
          ) : null}
          <Section title="Identity evidence">
            <div className="space-y-3 p-5 text-sm">
              {detail.identityLinks.map((link) => <div key={link.id} className="rounded-lg border border-line p-3"><p className="font-medium">{link.status} · {(link.confidenceBps / 100).toFixed(0)}%</p><p className="text-xs text-muted">{link.reason}</p>{link.decisionNote ? <p className="mt-1 text-xs text-faint">Decision: {link.decisionNote}</p> : null}</div>)}
              {!detail.identityLinks.length ? <p className="text-muted">No duplicate review history for this contact.</p> : null}
            </div>
          </Section>
        </div>
      </div>
    </>
  );
}

function Metric({ label, value, hint }: { label: string; value: string; hint: string }) {
  return <div className="rounded-xl border border-line bg-card p-4"><div className="text-xs uppercase tracking-wide text-faint">{label}</div><div className="mt-1 text-2xl font-semibold">{value}</div><div className="mt-1 text-xs text-muted">{hint}</div></div>;
}
function Fact({ label, value }: { label: string; value: string }) { return <div><dt className="text-xs uppercase tracking-wide text-faint">{label}</dt><dd className="mt-0.5 break-words font-medium">{value}</dd></div>; }
