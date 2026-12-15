import type { Metadata } from "next";
import Link from "next/link";
import { requestCreditLimitAction, reviewCreditLimitAction, setCreditStatusAction, shareStatementAction } from "@/actions/credit-loyalty";
import { AdminHeader, Section, Stat } from "@/components/admin/bits";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { requireStaffPage } from "@/lib/auth/session";
import { permissionGranted } from "@/lib/auth/permissions";
import { formatDate, formatMoney } from "@/lib/utils";
import { listCreditEligibleCustomers, listCreditOverview } from "@/services/credit";

export const metadata: Metadata = { title: "Customer credit" };

export default async function CreditAdmin({ searchParams }: { searchParams: Promise<{ customer?: string }> }) {
  const user = await requireStaffPage("customer_finance.view");
  const sp = await searchParams;
  const [overview, customers] = await Promise.all([listCreditOverview(user), listCreditEligibleCustomers(user)]);
  const canRequest = permissionGranted(user.permissions, "customer_finance.manage") || permissionGranted(user.permissions, "customers.manage");
  const canManage = permissionGranted(user.permissions, "customer_finance.manage");
  const canExport = permissionGranted(user.permissions, "customer_finance.export");
  const requestedCustomer = customers.find((customer) => customer.id === sp.customer);
  const approved = overview.profiles.filter((row) => row.profile.status === "APPROVED");
  const totalOutstanding = overview.profiles.reduce((sum, row) => sum + row.outstanding, 0);
  return (
    <>
      <AdminHeader
        title="Customer credit"
        description="Approved limits, payment terms, approvals and account sharing. The customer ledger remains the balance authority; every credit sale checks the locked facility and current ledger balance in one transaction."
        actions={<Link className="btn btn-sm btn-ghost" href="/admin/finance/customers">Customer ledgers</Link>}
      />
      <div className="grid gap-4 sm:grid-cols-4 mb-6">
        <Stat label="Approved facilities" value={approved.length} hint={`${overview.profiles.length} total facilities`} />
        <Stat label="Pending approval" value={overview.pending.length} tone="gold" hint="Independent review required" />
        <Stat label="Credit outstanding" value={formatMoney(totalOutstanding)} hint="Across visible profiles" />
        <Stat label="Over limit" value={overview.profiles.filter((row) => row.profile.status === "APPROVED" && row.outstanding > row.profile.creditLimit).length} tone="warn" hint="Requires finance review" />
      </div>

      {canRequest ? (
        <Section title="Request a credit limit or terms" className="mb-6">
          <JsonForm action={requestCreditLimitAction} className="grid gap-3 p-5 sm:grid-cols-2" resetOnSuccess>
            <div className="sm:col-span-2"><label className="label" htmlFor="credit-customer">Customer *</label><select id="credit-customer" name="customerId" className="input" required defaultValue={requestedCustomer?.id ?? ""}><option value="">Select a customer</option>{customers.map((customer) => <option key={customer.id} value={customer.id}>{customer.name} — {customer.email}</option>)}</select></div>
            <div><label className="label" htmlFor="credit-limit">Requested limit (₦) *</label><input id="credit-limit" name="requestedLimit" type="number" min="0.01" step="0.01" className="input" required /></div>
            <div><label className="label" htmlFor="credit-terms">Payment terms (days)</label><input id="credit-terms" name="requestedTermsDays" type="number" min="0" max="180" defaultValue="30" className="input" /></div>
            <div className="sm:col-span-2"><label className="label" htmlFor="credit-reason">Credit assessment / reason *</label><textarea id="credit-reason" name="reason" rows={3} className="input" required minLength={5} placeholder="Trade history, references, expected monthly volume and why this limit is appropriate" /></div>
            <div className="sm:col-span-2"><Submit className="btn-sm">Submit for approval</Submit></div>
          </JsonForm>
        </Section>
      ) : null}

      {overview.pending.length ? (
        <Section title="Pending approvals" className="mb-6">
          <div className="divide-y divide-line">
            {overview.pending.map(({ request, customerName, email }) => (
              <div key={request.id} className="p-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div><p className="font-medium">{customerName} <span className="text-xs text-faint">{email}</span></p><p className="mt-1 text-sm">Current {formatMoney(request.currentLimit)} → requested <strong>{formatMoney(request.requestedLimit)}</strong> · {request.requestedTermsDays} days</p><p className="mt-1 text-sm text-muted">{request.reason}</p><p className="mt-1 text-xs text-faint">Requested {formatDate(request.createdAt)}</p></div>
                  {canRequest ? <JsonForm action={reviewCreditLimitAction} className="grid min-w-[min(100%,22rem)] gap-2"><input type="hidden" name="requestId" value={request.id} /><input name="note" className="input" placeholder="Decision note (required)" required minLength={3} /><div className="flex gap-2"><button type="submit" name="decision" value="reject" className="btn btn-sm btn-outline">Reject</button><button type="submit" name="decision" value="approve" className="btn btn-sm">Approve facility</button></div></JsonForm> : null}
                </div>
              </div>
            ))}
          </div>
        </Section>
      ) : null}

      <Section title="Credit facilities">
        <div className="overflow-x-auto table-scroll" tabIndex={0}><table className="table">
          <thead><tr><th>Customer</th><th>Status</th><th className="text-right">Limit</th><th className="text-right">Outstanding</th><th className="text-right">Available</th><th>Terms</th><th>Approved</th><th>Actions</th></tr></thead>
          <tbody>
            {overview.profiles.map((row) => <tr key={row.profile.customerId}>
              <td><Link className="font-medium hover:text-gold-bright" href={`/admin/crm/contacts?q=${encodeURIComponent(row.email)}`}>{row.customerName}</Link><div className="text-xs text-faint">{row.email}</div></td>
              <td><span className={`badge ${row.profile.status === "APPROVED" ? "badge-green" : row.profile.status === "SUSPENDED" ? "badge-red" : ""}`}>{row.profile.status}</span></td>
              <td className="text-right">{formatMoney(row.profile.creditLimit, row.profile.currency)}</td>
              <td className={`text-right ${row.outstanding > row.profile.creditLimit ? "text-danger" : ""}`}>{formatMoney(row.outstanding, row.profile.currency)}</td>
              <td className="text-right">{formatMoney(row.available, row.profile.currency)}</td>
              <td className="text-muted">{row.profile.paymentTermsDays} days</td>
              <td className="text-muted">{row.profile.approvedAt ? formatDate(row.profile.approvedAt) : "—"}</td>
              <td><div className="flex flex-wrap gap-2"><Link className="link text-xs" href={`/admin/finance/customers/${row.profile.customerId}`}>Ledger</Link>{canExport ? <JsonForm action={shareStatementAction}><input type="hidden" name="customerId" value={row.profile.customerId} /><button className="link text-xs" name="channel" value="EMAIL" type="submit">Email statement</button></JsonForm> : null}</div></td>
            </tr>)}
            {!overview.profiles.length ? <tr><td colSpan={8} className="py-8 text-center text-muted">No credit facilities yet. Submit a limit request above.</td></tr> : null}
          </tbody>
        </table></div>
      </Section>

      {canManage ? (
        <Section title="Suspend or reactivate a facility" className="mt-6">
          <JsonForm action={setCreditStatusAction} className="grid gap-3 p-5 sm:grid-cols-3">
            <div><label className="label" htmlFor="facility-customer">Customer</label><select id="facility-customer" name="customerId" className="input" required><option value="">Select facility</option>{overview.profiles.map((row) => <option key={row.profile.customerId} value={row.profile.customerId}>{row.customerName} · {row.profile.status}</option>)}</select></div>
            <div><label className="label" htmlFor="facility-status">New status</label><select id="facility-status" name="status" className="input"><option value="SUSPENDED">Suspend</option><option value="APPROVED">Reactivate approved</option><option value="DISABLED">Disable</option></select></div>
            <div><label className="label" htmlFor="facility-note">Reason *</label><input id="facility-note" name="note" className="input" required minLength={3} /></div>
            <div className="sm:col-span-3"><Submit className="btn-sm">Update facility</Submit></div>
          </JsonForm>
        </Section>
      ) : null}
    </>
  );
}
