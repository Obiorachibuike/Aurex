import type { Metadata } from "next";
import { assignWarehouseScopeAction, saveCustomRoleAction, updateStaffRoleAction } from "@/actions/rbac-admin";
import { AdminHeader, Section } from "@/components/admin/bits";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { requireStaffPage } from "@/lib/auth/session";
import { PERMISSIONS } from "@/lib/auth/permissions";
import { getActiveWarehouses } from "@/services/locations";
import { listStaffUsers } from "@/services/admin";
import { listPermissionChanges, listRolesWithPermissions } from "@/services/rbac";

export const metadata: Metadata = { title: "Roles & permissions" };

export default async function RolesAdmin() {
  await requireStaffPage("staff.manage");
  const [roles, staff, warehouses, changes] = await Promise.all([listRolesWithPermissions(), listStaffUsers(), getActiveWarehouses(), listPermissionChanges(20)]);
  const permGroups = new Map<string, [string, string][]>();
  for (const [key, description] of Object.entries(PERMISSIONS)) {
    const group = key.split(".")[0]!;
    permGroups.set(group, [...(permGroups.get(group) ?? []), [key, description as string]]);
  }

  return (
    <>
      <AdminHeader title="Roles & permissions" description="Custom roles use the same server-side permission map as the app. Limits can cap refunds, discounts and price overrides; sensitive changes are logged with before/after values." />
      <div className="grid gap-6 xl:grid-cols-2">
        <Section title="Create custom role">
          <JsonForm action={saveCustomRoleAction} className="space-y-3 p-5">
            <div><label className="label">Role name</label><input name="name" className="input" required /></div>
            <div><label className="label">Description</label><input name="description" className="input" /></div>
            <div><label className="label">Optional key</label><input name="key" className="input font-mono" placeholder="auto-generated" /></div>
            <div className="grid max-h-80 gap-2 overflow-y-auto rounded-xl border border-line p-3 sm:grid-cols-2">
              {[...permGroups.entries()].map(([group, perms]) => (
                <fieldset key={group}><legend className="label uppercase tracking-wider">{group}</legend>
                  <div className="space-y-1">{perms.map(([key, description]) => <label key={key} className="flex items-start gap-2 text-xs"><input type="checkbox" name="permissions" value={key} className="check mt-0.5" /><span><span className="font-mono">{key}</span><span className="block text-faint">{description}</span></span></label>)}</div>
                </fieldset>
              ))}
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              <div><label className="label">Max refund (minor)</label><input name="maxRefundAmount" type="number" className="input" /></div>
              <div><label className="label">Max discount (bps)</label><input name="maxDiscountBps" type="number" className="input" /></div>
              <div><label className="label">Max price override (bps)</label><input name="maxPriceOverrideBps" type="number" className="input" /></div>
            </div>
            <Submit className="btn-sm">Create role</Submit>
          </JsonForm>
        </Section>

        <Section title="Staff role assignment">
          <div className="divide-y divide-line">
            {staff.map((u) => (
              <div key={u.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
                <div><p className="text-sm font-medium">{u.name}</p><p className="text-xs text-faint">{u.email} · {u.roleName}</p></div>
                <JsonForm action={updateStaffRoleAction} className="flex gap-2"><input type="hidden" name="userId" value={u.id} /><select name="roleId" className="input h-8 w-44 text-xs" defaultValue={roles.find((r) => r.key === u.roleKey)?.id}>{roles.filter((r) => r.isStaff).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select><Submit className="btn-sm btn-outline">Assign</Submit></JsonForm>
              </div>
            ))}
          </div>
          <JsonForm action={assignWarehouseScopeAction} className="grid gap-2 border-t border-line p-5 sm:grid-cols-4">
            <select name="userId" className="input" required><option value="">Staff…</option>{staff.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
            <select name="warehouseId" className="input" required><option value="">Warehouse…</option>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</select>
            <select name="scope" className="input"><option value="LOCAL">Warehouse staff</option><option value="MANAGER">Warehouse manager</option></select>
            <div className="flex gap-2"><Submit className="btn-sm">Assign scope</Submit></div>
          </JsonForm>
        </Section>
      </div>

      <Section title="Role catalogue" className="mt-6">
        <div className="overflow-x-auto table-scroll" tabIndex={0}><table className="table"><thead><tr><th>Role</th><th>Type</th><th>Users</th><th>Permissions</th><th>Limits</th></tr></thead>
          <tbody>{roles.map((r) => <tr key={r.id}><td><span className="font-medium">{r.name}</span><span className="ml-2 font-mono text-xs text-faint">{r.key}</span>{r.description ? <p className="text-xs text-muted">{r.description}</p> : null}</td><td>{r.isSystem ? <span className="badge">System</span> : <span className="badge badge-green">Custom</span>}</td><td>{r.userCount}</td><td className="max-w-md"><details><summary className="link cursor-pointer text-xs">{r.permissions.length} permissions</summary><p className="mt-1 font-mono text-[11px] leading-5 text-faint">{r.permissions.join(", ") || "None"}</p></details></td><td className="text-xs text-muted">{r.restrictions ? `refund ${r.restrictions.maxRefundAmount ?? "∞"} · discount ${r.restrictions.maxDiscountBps ?? "∞"} bps · price ${r.restrictions.maxPriceOverrideBps ?? "∞"} bps` : "No limits"}</td></tr>)}</tbody>
        </table></div>
      </Section>

      <Section title="Permission change audit" className="mt-6">
        <div className="divide-y divide-line">{changes.map((c) => <div key={c.id} className="px-5 py-3 text-sm"><div className="flex justify-between gap-2"><span className="font-medium">{c.action} — {c.roleName ?? "Scope"}</span><span className="text-xs text-faint">{new Date(c.createdAt).toLocaleString("en-NG")}</span></div><p className="text-xs text-muted">by {c.actorName ?? "system"}{c.reason ? ` · ${c.reason}` : ""}</p><p className="mt-1 font-mono text-[11px] text-faint">{JSON.stringify(c.after)}</p></div>)}{!changes.length ? <p className="p-5 text-sm text-muted">No permission changes logged yet.</p> : null}</div>
      </Section>
    </>
  );
}
