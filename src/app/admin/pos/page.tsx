import type { Metadata } from "next";
import { AdminHeader, Section } from "@/components/admin/bits";
import { PosOfflineRegister } from "@/components/admin/pos-offline-register";
import { PosWorkspace } from "@/components/admin/pos-workspace";
import { requireStaffPage } from "@/lib/auth/session";
import { hasPermission } from "@/services/auth";
import { getOfflineQueueSummary } from "@/services/pos-offline";
import { getPosDailySummary, searchPosProducts } from "@/services/pos";

export const metadata: Metadata = { title: "Point of Sale" };
export const dynamic = "force-dynamic";

export default async function PosPage() {
  const user = await requireStaffPage("pos.access");
  const [products, dailySummary, offlineQueue] = await Promise.all([
    searchPosProducts(""),
    getPosDailySummary(),
    getOfflineQueueSummary().catch(() => null),
  ]);
  const canDiscount = hasPermission(user, "orders.manage") || hasPermission(user, "marketing.manage");
  const canCheckout = hasPermission(user, "pos.checkout");

  return (
    <>
      <AdminHeader
        title="Point of Sale"
        description="Unified retail & wholesale counter register with USB/Bluetooth & camera barcode scanning, cash/terminal/transfer/split tender, stock deduction, and daily shift reconciliation."
      />
      <PosWorkspace
        initialProducts={products}
        dailySummary={dailySummary}
        canViewOrders={hasPermission(user, "orders.view")}
        canDiscount={canDiscount}
      />

      <Section
        className="mt-6"
        title="Offline selling"
        actions={
          offlineQueue ? (
            <span className="text-xs text-muted">
              Across all devices: {offlineQueue.syncedCount} posted · {offlineQueue.pendingCount} waiting
              {offlineQueue.conflictCount ? ` · ${offlineQueue.conflictCount} flagged for review` : ""}
            </span>
          ) : undefined
        }
      >
        <div className="p-4">
          {canCheckout ? (
            <PosOfflineRegister canDiscount={canDiscount} defaultDeviceName={`${user.name}'s till`} />
          ) : (
            <p className="text-sm text-muted">
              Your role can view the register but cannot complete sales, so offline capture is disabled. Ask an administrator for{" "}
              <code className="font-mono">pos.checkout</code>.
            </p>
          )}
        </div>
      </Section>
    </>
  );
}
