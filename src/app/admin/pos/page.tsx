import type { Metadata } from "next";
import { AdminHeader } from "@/components/admin/bits";
import { PosWorkspace } from "@/components/admin/pos-workspace";
import { requireStaffPage } from "@/lib/auth/session";
import { hasPermission } from "@/services/auth";
import { getPosDailySummary, searchPosProducts } from "@/services/pos";

export const metadata: Metadata = { title: "Point of Sale" };
export const dynamic = "force-dynamic";

export default async function PosPage() {
  const user = await requireStaffPage("pos.access");
  const [products, dailySummary] = await Promise.all([
    searchPosProducts(""),
    getPosDailySummary(),
  ]);
  const canDiscount = hasPermission(user, "orders.manage") || hasPermission(user, "marketing.manage");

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
    </>
  );
}
