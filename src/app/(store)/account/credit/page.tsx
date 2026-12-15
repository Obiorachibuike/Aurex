import Link from "next/link";
import { requireUser } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/utils";
import { getOwnCreditSummary } from "@/services/credit";

export default async function MyCreditPage() {
  const user = await requireUser("/account/credit");
  const data = await getOwnCreditSummary(user.id);
  return (
    <div className="space-y-6">
      <section className="panel p-5 sm:p-6">
        <h2 className="text-lg font-semibold">Credit facility</h2>
        {data.profile ? (
          <div className="mt-4 grid gap-4 sm:grid-cols-3">
            <Fact label="Status" value={data.profile.status} />
            <Fact label="Approved limit" value={formatMoney(data.profile.creditLimit, data.profile.currency)} />
            <Fact label="Payment terms" value={`${data.profile.paymentTermsDays} days`} />
            <Fact label="Outstanding" value={formatMoney(data.outstanding, data.profile.currency)} />
            <Fact label="Available" value={formatMoney(data.available, data.profile.currency)} />
            <Fact label="Approved" value={data.profile.approvedAt ? formatDate(data.profile.approvedAt) : "—"} />
          </div>
        ) : <p className="mt-3 text-sm text-muted">No credit facility is linked to your account. Contact AVALON if you need trade credit.</p>}
        {data.requests.length ? <div className="mt-5 border-t border-line pt-4"><h3 className="text-sm font-medium">Recent requests</h3><ul className="mt-2 space-y-2 text-sm text-muted">{data.requests.map((request) => <li key={request.id}>{formatMoney(request.requestedLimit, data.profile?.currency)} · {request.status} · {formatDate(request.createdAt)}</li>)}</ul></div> : null}
      </section>
      <section className="panel">
        <div className="border-b border-line px-5 py-4"><h2 className="text-lg font-semibold">Account ledger</h2></div>
        <div className="overflow-x-auto table-scroll" tabIndex={0}><table className="table"><thead><tr><th>Date</th><th>Entry</th><th>Description</th><th className="text-right">Debit</th><th className="text-right">Credit</th><th className="text-right">Balance</th></tr></thead><tbody>
          {data.ledger.map((entry) => <tr key={entry.id}><td className="text-muted whitespace-nowrap">{formatDate(entry.occurredAt)}</td><td className="font-mono text-xs">{entry.entryNumber}</td><td className="text-muted">{entry.description}</td><td className="text-right">{entry.debit ? formatMoney(entry.debit, entry.currency) : "—"}</td><td className="text-right">{entry.credit ? formatMoney(entry.credit, entry.currency) : "—"}</td><td className="text-right">{formatMoney(entry.balanceAfter, entry.currency)}</td></tr>)}
          {!data.ledger.length ? <tr><td colSpan={6} className="py-8 text-center text-muted">No ledger activity yet.</td></tr> : null}
        </tbody></table></div>
        <p className="border-t border-line px-5 py-4 text-xs text-faint">Need a statement for your records? Contact AVALON support and we can send a secure PDF link. <Link className="link" href="/account/orders">View orders</Link></p>
      </section>
    </div>
  );
}
function Fact({ label, value }: { label: string; value: string }) { return <div><p className="text-xs uppercase tracking-wide text-faint">{label}</p><p className="mt-1 font-medium">{value}</p></div>; }
