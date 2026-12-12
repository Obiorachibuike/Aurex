import type { Metadata } from "next";
import Link from "next/link";
import { AdminHeader, Stat } from "@/components/admin/bits";
import { Pagination } from "@/components/ui/bits";
import { requireStaffPage } from "@/lib/auth/session";
import { formatDate, formatMoney } from "@/lib/utils";
import { getFinanceBranchScope, listCustomerDebts, type CustomerAccountStatus } from "@/services/customer-finance";
import { getBranchOptions } from "@/services/locations";

export const metadata: Metadata = { title: "Customer finance" };
const STATUSES: (CustomerAccountStatus | "ALL")[] = ["ALL", "OVERDUE", "OUTSTANDING", "IN_CREDIT", "CLEAR", "WRITTEN_OFF", "NO_ACTIVITY"];
const SORTS = ["balance_desc", "balance_asc", "name_asc", "name_desc", "last_activity"] as const;

export default async function CustomerFinancePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const actor = await requireStaffPage("customer_finance.view");
  const sp = await searchParams;
  const scope = await getFinanceBranchScope(actor);
  const page = Math.max(1, Number(sp.page) || 1);
  const filters = {
    q: sp.q,
    status: (STATUSES.includes(sp.status as CustomerAccountStatus) ? sp.status : "ALL") as CustomerAccountStatus | "ALL",
    branchId: sp.branchId && /^[0-9a-f-]{36}$/i.test(sp.branchId) ? sp.branchId : undefined,
    overdueOnly: sp.overdue === "1",
    sort: SORTS.includes(sp.sort as (typeof SORTS)[number]) ? (sp.sort as (typeof SORTS)[number]) : "balance_desc",
    page,
    pageSize: 25,
  };
  const [result, branches] = await Promise.all([listCustomerDebts(filters, scope), getBranchOptions(scope)]);
  const query = (patch: Record<string, string | number | undefined>) => {
    const params = new URLSearchParams();
    const merged = { ...sp, ...patch };
    for (const [key, value] of Object.entries(merged)) if (value !== undefined && value !== "" && value !== "ALL") params.set(key, String(value));
    return `/admin/finance/customers?${params}`;
  };
  const exportHref = `/api/admin/customer-finance/export?${new URLSearchParams(Object.entries(sp).filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[0] !== "page"))}`;
  return (
    <>
      <AdminHeader
        title="Customer financial management"
        description="Immutable customer receivables ledger: charges, payments, allocations, credits, refunds and write-offs. Stock is accounted for separately."
        actions={<><Link className="btn btn-outline" href="/admin/receivables">Legacy receivables</Link><a className="btn btn-outline" href={exportHref}>Export</a></>}
      />
      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Stat label="Outstanding" value={formatMoney(result.totals.balance)} hint={`${result.total} account(s) in view`} metallic />
        <Stat label="Overdue" value={formatMoney(result.totals.overdue)} tone="warn" hint="Past due invoices" />
        <Stat label="Customer credit" value={formatMoney(result.totals.credit)} hint="Credit notes available" />
        <Stat label="Unallocated payments" value={formatMoney(result.totals.unallocated)} hint="Money received, not yet applied" />
      </div>
      <form className="panel mb-5 grid gap-3 p-4 md:grid-cols-2 xl:grid-cols-6" method="get">
        <div className="xl:col-span-2"><label className="label" htmlFor="q">Search</label><input id="q" name="q" defaultValue={sp.q} className="input" placeholder="Name, email, phone, account" /></div>
        <div><label className="label" htmlFor="status">Status</label><select id="status" name="status" defaultValue={filters.status} className="input">{STATUSES.map((s) => <option key={s} value={s}>{s === "ALL" ? "All statuses" : s.replace(/_/g, " ").toLowerCase()}</option>)}</select></div>
        <div><label className="label" htmlFor="branchId">Branch</label><select id="branchId" name="branchId" defaultValue={filters.branchId ?? ""} className="input"><option value="">All my branches</option>{branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}</select></div>
        <div><label className="label" htmlFor="sort">Sort</label><select id="sort" name="sort" defaultValue={filters.sort} className="input">{SORTS.map((s) => <option key={s} value={s}>{s.replace(/_/g, " ")}</option>)}</select></div>
        <div className="flex items-end gap-2"><label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" name="overdue" value="1" defaultChecked={filters.overdueOnly} /> Overdue only</label><button className="btn btn-gold">Apply</button></div>
      </form>
      <div className="panel overflow-x-auto table-scroll" tabIndex={0}>
        <table className="table">
          <thead><tr><th>Customer</th><th>Account</th><th>Status</th><th className="text-right">Balance</th><th className="text-right">Credit</th><th className="text-right">Unallocated</th><th>Last activity</th></tr></thead>
          <tbody>
            {result.rows.map((row) => (
              <tr key={row.customerId}>
                <td><Link className="font-medium hover:text-gold-bright" href={`/admin/finance/customers/${row.customerId}`}>{row.name}</Link><div className="text-xs text-faint">{row.email}{row.businessName ? ` · ${row.businessName}` : ""}</div></td>
                <td className="font-mono text-xs">{row.accountNumber}</td>
                <td><span className={`badge ${row.status === "OVERDUE" ? "badge-red" : row.status === "IN_CREDIT" ? "badge-green" : row.status === "OUTSTANDING" ? "badge-amber" : ""}`}>{row.status.replace(/_/g, " ").toLowerCase()}</span></td>
                <td className={`text-right tabular-nums ${row.balance > 0 ? "text-warning" : ""}`}>{formatMoney(row.balance, row.currency)}</td>
                <td className="text-right tabular-nums">{formatMoney(row.credit, row.currency)}</td>
                <td className="text-right tabular-nums">{formatMoney(row.unallocated, row.currency)}</td>
                <td className="text-muted">{row.lastEntryAt ? formatDate(row.lastEntryAt) : "—"}</td>
              </tr>
            ))}
            {!result.rows.length ? <tr><td colSpan={7} className="py-12 text-center text-muted">No customer accounts match these filters.</td></tr> : null}
          </tbody>
        </table>
      </div>
      <div className="mt-5"><Pagination page={result.page} pageCount={result.pageCount} hrefFor={(p) => query({ page: p })} /></div>
      <p className="mt-4 text-xs text-faint">Exports are permission-checked and branch-scoped. Currency amounts are integer minor units in the ledger; reports display major units.</p>
    </>
  );
}
