import type { Metadata } from "next";
import Link from "next/link";
import {
  assignStaffAction,
  createBranchAction,
  createWarehouseAction,
  setBranchActiveAction,
  setWarehouseActiveAction,
  unassignStaffAction,
  updateBranchAction,
} from "@/actions/erp";
import { AdminHeader, Section } from "@/components/admin/bits";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { requireStaffPage } from "@/lib/auth/session";
import { formatDate } from "@/lib/utils";
import { getBranchScope, listBranches, listBranchStaff, listWarehousesDetailed } from "@/services/locations";
import { listStaffUsers } from "@/services/admin";

export const metadata: Metadata = { title: "Branches & warehouses" };

export default async function BranchesAdmin() {
  const user = await requireStaffPage("branches.manage");
  const [branches, warehouses, scope, staff] = await Promise.all([listBranches(), listWarehousesDetailed(), getBranchScope(user), listStaffUsers()]);

  const detail = await Promise.all(branches.map(async (b) => ({ branch: b, staff: await listBranchStaff(b.id) })));

  return (
    <>
      <AdminHeader
        title="Branches & warehouses"
        description="Physical locations. A branch owns warehouses; warehouses hold the stock you count. The network-wide sellable figure is the sum of every warehouse's on-hand stock."
        actions={<Link className="btn btn-ghost" href="/admin/transfers">Stock transfers</Link>}
      />

      {!scope.unrestricted ? (
        <p className="mb-4 rounded-lg border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-sm text-warning-ink">
          You are scoped to {scope.branchIds.length} branch(es) — {branches.filter((b) => scope.branchIds.includes(b.id)).map((b) => b.name).join(", ") || "none"}. You can see all branches on this page, but sales and stock reports only cover yours.
        </p>
      ) : null}

      {detail.map(({ branch, staff: assigned }) => (
        <Section key={branch.id} title={`${branch.name} (${branch.code})`} className="mb-6">
          <div className="grid gap-6 p-4 xl:grid-cols-3">
            <div className="xl:col-span-2">
              <h3 className="text-sm font-semibold text-muted mb-2">Warehouses</h3>
              <div className="overflow-x-auto table-scroll" tabIndex={0}>
                <table className="table">
                  <thead><tr><th>Warehouse</th><th>Units</th><th>Reserved</th><th>Damaged</th><th>Cost value</th><th>Status</th></tr></thead>
                  <tbody>
                    {warehouses.filter((w) => w.branchId === branch.id).map((w) => (
                      <tr key={w.id}>
                        <td><div className="font-medium">{w.name}</div><div className="text-xs text-faint">{w.code}{w.isDefault ? " · default" : ""}</div></td>
                        <td className="text-muted">{w.units.toLocaleString("en-NG")}</td>
                        <td className="text-muted">{w.reservedUnits}</td>
                        <td className="text-muted">{w.damagedUnits}</td>
                        <td className="text-muted">₦{(w.costValue / 100).toLocaleString("en-NG")}</td>
                        <td>
                          <JsonForm action={setWarehouseActiveAction}>
                            <input type="hidden" name="id" value={w.id} />
                            <input type="hidden" name="isActive" value={String(!w.isActive)} />
                            <button type="submit" className={`badge cursor-pointer ${w.isActive ? "badge-green" : ""}`}>{w.isActive ? "Active" : "Inactive"}</button>
                          </JsonForm>
                        </td>
                      </tr>
                    ))}
                    {!warehouses.some((w) => w.branchId === branch.id) ? (
                      <tr><td colSpan={6} className="py-6 text-center text-muted">No warehouses for this branch.</td></tr>
                    ) : null}
                  </tbody>
                </table>
              </div>
            </div>

            <div>
              <h3 className="text-sm font-semibold text-muted mb-2">Staff assigned</h3>
              <ul className="space-y-1.5">
                {assigned.map((s) => (
                  <li key={s.userId} className="flex items-center justify-between gap-2 rounded-lg border border-line px-3 py-2 text-sm">
                    <span>{s.name}<span className="ml-1 text-xs text-faint">{s.scope === "MANAGER" ? "manager" : "staff"}</span></span>
                    <JsonForm action={unassignStaffAction}>
                      <input type="hidden" name="branchId" value={branch.id} />
                      <input type="hidden" name="userId" value={s.userId} />
                      <button type="submit" className="link text-xs">Remove</button>
                    </JsonForm>
                  </li>
                ))}
                {!assigned.length ? <li className="text-sm text-muted">No staff assigned — everyone can see this branch.</li> : null}
              </ul>

              <JsonForm action={assignStaffAction} className="mt-3 grid gap-2">
                <input type="hidden" name="branchId" value={branch.id} />
                <select name="userId" className="input" required aria-label="Staff member">
                  <option value="">Select staff…</option>
                  {staff.filter((u) => !assigned.some((a) => a.userId === u.id)).map((u) => (
                    <option key={u.id} value={u.id}>{u.name} ({u.roleName})</option>
                  ))}
                </select>
                <select name="scope" className="input" aria-label="Scope">
                  <option value="LOCAL">Staff</option>
                  <option value="MANAGER">Manager</option>
                </select>
                <Submit className="btn-sm">Assign</Submit>
              </JsonForm>
            </div>
          </div>

          <details className="border-t border-line p-4">
            <summary className="link cursor-pointer text-sm">Edit branch</summary>
            <JsonForm action={updateBranchAction} className="mt-3 grid gap-3 sm:grid-cols-2">
              <input type="hidden" name="id" value={branch.id} />
              <div><label className="label" htmlFor={`b-name-${branch.id}`}>Name</label><input id={`b-name-${branch.id}`} name="name" defaultValue={branch.name} className="input" /></div>
              <div><label className="label" htmlFor={`b-city-${branch.id}`}>City</label><input id={`b-city-${branch.id}`} name="city" defaultValue={branch.city ?? ""} className="input" /></div>
              <div><label className="label" htmlFor={`b-state-${branch.id}`}>State</label><input id={`b-state-${branch.id}`} name="state" defaultValue={branch.state ?? ""} className="input" /></div>
              <div><label className="label" htmlFor={`b-phone-${branch.id}`}>Phone</label><input id={`b-phone-${branch.id}`} name="phone" defaultValue={branch.phone ?? ""} className="input" /></div>
              <div className="sm:col-span-2"><label className="label" htmlFor={`b-addr-${branch.id}`}>Address</label><input id={`b-addr-${branch.id}`} name="address" defaultValue={branch.address ?? ""} className="input" /></div>
              <div><Submit className="btn-sm">Save changes</Submit></div>
              <JsonForm action={setBranchActiveAction} className="flex items-end">
                <input type="hidden" name="id" value={branch.id} />
                <input type="hidden" name="isActive" value={String(!branch.isActive)} />
                <Submit className="btn-sm btn-outline">{branch.isActive ? "Deactivate branch" : "Reactivate branch"}</Submit>
              </JsonForm>
            </JsonForm>
          </details>
        </Section>
      ))}

      <div className="grid gap-6 xl:grid-cols-2">
        <Section title="Add branch">
          <p className="px-4 pt-3 text-xs text-muted">A branch is created with one default warehouse. Stock transfers move units between warehouses, never the network sellable figure.</p>
          <JsonForm action={createBranchAction} className="p-4 grid gap-3 sm:grid-cols-2" resetOnSuccess>
            <div><label className="label" htmlFor="nb-name">Branch name *</label><input id="nb-name" name="name" required className="input" /></div>
            <div><label className="label" htmlFor="nb-code">Code *</label><input id="nb-code" name="code" required className="input" placeholder="e.g. IKEJA-01" /></div>
            <div><label className="label" htmlFor="nb-city">City</label><input id="nb-city" name="city" className="input" /></div>
            <div><label className="label" htmlFor="nb-state">State</label><input id="nb-state" name="state" className="input" /></div>
            <div><label className="label" htmlFor="nb-phone">Phone</label><input id="nb-phone" name="phone" className="input" /></div>
            <div><label className="label" htmlFor="nb-email">Email</label><input id="nb-email" name="email" type="email" className="input" /></div>
            <div className="sm:col-span-2"><label className="label" htmlFor="nb-addr">Address</label><input id="nb-addr" name="address" className="input" /></div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="nb-mgr">Branch manager</label>
              <select id="nb-mgr" name="managerId" className="input">
                <option value="">Unassigned</option>
                {staff.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.roleName})</option>)}
              </select>
            </div>
            <label className="flex items-center gap-2 text-sm sm:col-span-2"><input type="checkbox" name="isDefault" value="true" className="check" /> Set as the default branch</label>
            <div className="sm:col-span-2"><Submit>Create branch</Submit></div>
          </JsonForm>
        </Section>

        <Section title="Add warehouse">
          <p className="px-4 pt-3 text-xs text-muted">Use separate warehouses for a shop floor, a back room, or a different branch. Available stock at a location is on-hand minus reserved minus damaged.</p>
          <JsonForm action={createWarehouseAction} className="p-4 grid gap-3 sm:grid-cols-2" resetOnSuccess>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="nw-branch">Branch *</label>
              <select id="nw-branch" name="branchId" required className="input">
                <option value="">Select a branch</option>
                {branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </div>
            <div><label className="label" htmlFor="nw-name">Name *</label><input id="nw-name" name="name" required className="input" /></div>
            <div><label className="label" htmlFor="nw-code">Code *</label><input id="nw-code" name="code" required className="input" placeholder="e.g. IKEJA-STORE" /></div>
            <div><label className="label" htmlFor="nw-city">City</label><input id="nw-city" name="city" className="input" /></div>
            <div><label className="label" htmlFor="nw-state">State</label><input id="nw-state" name="state" className="input" /></div>
            <div className="sm:col-span-2"><label className="label" htmlFor="nw-addr">Address</label><input id="nw-addr" name="address" className="input" /></div>
            <div className="sm:col-span-2">
              <label className="label" htmlFor="nw-mgr">Warehouse manager</label>
              <select id="nw-mgr" name="managerId" className="input">
                <option value="">Unassigned</option>
                {staff.map((u) => <option key={u.id} value={u.id}>{u.name} ({u.roleName})</option>)}
              </select>
            </div>
            <div className="sm:col-span-2"><Submit>Create warehouse</Submit></div>
          </JsonForm>
        </Section>
      </div>

      <Section title="Branch scoping rules" className="mt-6">
        <ul className="list-disc space-y-1.5 px-8 py-4 text-sm text-muted">
          <li>Holders of <code className="font-mono text-xs">branches.manage</code> and the main administrator see every branch.</li>
          <li>Any other staff member with at least one assignment is restricted to those branches in sales, stock and POS reports.</li>
          <li>Staff with no assignment stay unrestricted, so a single-location install behaves exactly as before.</li>
          <li>Records with no branch — online orders, head-office expenses — remain visible to everyone.</li>
        </ul>
      </Section>

      <p className="mt-6 text-xs text-faint">Last loaded {formatDate(new Date(), true)}.</p>
    </>
  );
}
