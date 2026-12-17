import type { Metadata } from "next";
import { AdminShell } from "@/components/admin/admin-shell";
import { PERMISSIONS, type PermissionKey } from "@/lib/auth/permissions";
import { hasPermission } from "@/services/auth";
import { getAdminAlerts } from "@/services/admin";
import { requireStaffPage } from "@/lib/auth/session";
import { getSetting } from "@/services/settings";

export const metadata: Metadata = { title: { default: "Admin", template: "%s | AVALON Admin" }, robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

/** Every admin page is server-rendered behind this guard; non-staff receive a 404, and each page re-checks its own permission. */
export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = await requireStaffPage();
  const permissions = (Object.keys(PERMISSIONS) as PermissionKey[]).filter((p) => hasPermission(user, p));
  const [alerts, store] = await Promise.all([getAdminAlerts(), getSetting("store")]);
  return (
    <AdminShell
      user={{ name: user.name, roleName: user.roleName, isMainAdmin: user.isMainAdmin }}
      permissions={permissions}
      alerts={alerts}
      logoUrl={store.logoUrl}
    >
      {children}
    </AdminShell>
  );
}
