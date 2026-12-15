import { requirePermission } from "@/lib/auth/session";
import { jsonError } from "@/lib/http";
import { exportCustomerContactsCsv } from "@/services/crm-directory";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const actor = await requirePermission("customers.view");
    const csv = await exportCustomerContactsCsv(actor);
    return new Response(`\uFEFF${csv}`, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="avalon-customers-${new Date().toISOString().slice(0, 10)}.csv"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    return jsonError(e, "crm.contacts.export", { audience: "admin" });
  }
}
