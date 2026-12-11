import { NextRequest } from "next/server";
import { requirePermission } from "@/lib/auth/session";
import { getFinanceBranchScope, listCustomerDebts, type CustomerAccountStatus } from "@/services/customer-finance";
import { jsonError } from "@/lib/http";

function csvCell(value: unknown): string {
  const text = String(value ?? "");
  return /["\n,]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function spreadsheet(rows: Record<string, unknown>[], columns: string[]) {
  const cell = (value: unknown) => {
    const text = String(value ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    return `<Cell><Data ss:Type="String">${text}</Data></Cell>`;
  };
  return `<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="Customer finance"><Table><Row>${columns.map((c) => cell(c)).join("")}</Row>${rows.map((row) => `<Row>${columns.map((c) => cell(row[c])).join("")}</Row>`).join("")}</Table></Worksheet></Workbook>`;
}

export async function GET(req: NextRequest) {
  try {
    const actor = await requirePermission("customer_finance.export");
    const scope = await getFinanceBranchScope(actor);
    const sp = req.nextUrl.searchParams;
    const filters = {
      q: sp.get("q") ?? undefined,
      status: (sp.get("status") as CustomerAccountStatus | "ALL" | null) ?? "ALL",
      branchId: sp.get("branchId") ?? undefined,
      overdueOnly: sp.get("overdue") === "1",
      sort: (sp.get("sort") as "balance_desc" | "balance_asc" | "name_asc" | "name_desc" | "last_activity" | null) ?? "balance_desc",
      page: 1,
      pageSize: 100,
    };
    const first = await listCustomerDebts(filters, scope);
    const rows = [...first.rows];
    for (let page = 2; page <= first.pageCount; page++) rows.push(...(await listCustomerDebts({ ...filters, page }, scope)).rows);
    const columns = ["accountNumber", "name", "email", "phone", "businessName", "status", "balance", "credit", "unallocated", "totalCharges", "totalPayments", "currency", "lastEntryAt"];
    const data = rows.map((r) => ({ ...r, lastEntryAt: r.lastEntryAt?.toISOString() ?? "" }));
    const format = sp.get("format") === "xls" ? "xls" : "csv";
    if (format === "xls") {
      return new Response(spreadsheet(data, columns), {
        headers: { "Content-Type": "application/vnd.ms-excel; charset=utf-8", "Content-Disposition": `attachment; filename="avalon-customer-finance.xls"`, "Cache-Control": "no-store" },
      });
    }
    const body = [columns.join(","), ...data.map((row) => columns.map((c) => csvCell(row[c as keyof typeof row])).join(","))].join("\n");
    return new Response(`\uFEFF${body}`, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="avalon-customer-finance.csv"`, "Cache-Control": "no-store" } });
  } catch (e) {
    return jsonError(e, "customer-finance.export", { audience: "admin" });
  }
}
