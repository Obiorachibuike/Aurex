import type { Metadata } from "next";
import { PosWorkspace } from "@/components/admin/pos-workspace";
import { AdminHeader } from "@/components/admin/bits";
import { requireStaffPage } from "@/lib/auth/session";
import { hasPermission } from "@/services/auth";
import { searchPosProducts } from "@/services/pos";

export const metadata: Metadata = { title: "Point of Sale" };
export const dynamic = "force-dynamic";

export default async function PosPage() {
  const user = await requireStaffPage("pos.access");
  const products = await searchPosProducts("");
  return <>
    <AdminHeader title="Point of Sale" description="Barcode and manual product selection share one cart. Cash sales create a central order, payment record, stock movement and audit event." />
    <PosWorkspace initialProducts={products} canViewOrders={hasPermission(user, "orders.view")} />
  </>;
}
