import { NextRequest } from "next/server";
import { requirePermission } from "@/lib/auth/session";
import { getFinanceBranchScope, getStatement } from "@/services/customer-finance";
import { jsonError } from "@/lib/http";
import { createPdf, type PdfTextLine } from "@/services/documents/pdf";
import { formatDate, formatMoney } from "@/lib/utils";
import { db } from "@/db";
import { users } from "@/db/schema";
import { eq } from "drizzle-orm";
import { AppError } from "@/lib/errors";

function csvCell(value: unknown): string {
  const text = String(value ?? "");
  return /"|\n|,/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const actor = await requirePermission("customer_finance.export");
    const scope = await getFinanceBranchScope(actor);
    const { id } = await params;
    if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError("Customer not found.", "CUSTOMER_NOT_FOUND", 404);
    const sp = req.nextUrl.searchParams;
    const from = sp.get("from") ? new Date(`${sp.get("from")}T00:00:00+01:00`) : undefined;
    const to = sp.get("to") ? new Date(`${sp.get("to")}T23:59:59+01:00`) : undefined;
    if ((from && Number.isNaN(from.getTime())) || (to && Number.isNaN(to.getTime()))) throw new AppError("Use valid statement dates.", "STATEMENT_DATE_INVALID", 400);
    const [customer, statement] = await Promise.all([
      db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, id)).limit(1),
      getStatement(id, { from, to, scope }),
    ]);
    if (!customer[0]) throw new AppError("Customer not found.", "CUSTOMER_NOT_FOUND", 404);
    if (sp.get("format") === "csv") {
      const columns = ["entryNumber", "occurredAt", "type", "description", "debit", "credit", "balanceAfter", "currency", "transactionRef", "reason"];
      const body = [columns.join(","), ...statement.entries.map((e) => columns.map((c) => csvCell(c === "occurredAt" ? e.occurredAt.toISOString() : e[c as keyof typeof e])).join(","))].join("\n");
      return new Response(`\uFEFF${body}`, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="statement-${statement.account.accountNumber}.csv"`, "Cache-Control": "no-store" } });
    }
    const lines: PdfTextLine[] = [
      { text: "AVALON — Customer statement", size: 16, bold: true, gap: 8 },
      { text: `${customer[0].name} · ${customer[0].email}` },
      { text: `Account ${statement.account.accountNumber} · ${statement.currency}${statement.scoped ? " · branch-scoped" : ""}` },
      { text: `Period ${formatDate(statement.from)} to ${formatDate(statement.to)}`, gap: 10 },
      { text: `Opening balance: ${formatMoney(statement.opening, statement.currency)}`, bold: true },
      ...statement.entries.flatMap((entry) => [
        { text: `${formatDate(entry.occurredAt)}  ${entry.entryNumber}  ${entry.type}`, size: 9, bold: true, gap: 1 },
        { text: `${entry.description}${entry.reason ? ` — ${entry.reason}` : ""}`, size: 9, gap: 1 },
        { text: `Debit ${formatMoney(entry.debit, entry.currency)}  Credit ${formatMoney(entry.credit, entry.currency)}  Balance ${formatMoney(entry.balanceAfter, entry.currency)}`, size: 9, gap: 6 },
      ]),
      { text: `Closing balance: ${formatMoney(statement.closing, statement.currency)}`, size: 12, bold: true, gap: 8 },
      { text: "Generated from immutable ledger entries. Reversals are separate linked rows.", size: 8 },
    ];
    return new Response(new Uint8Array(createPdf(lines, { title: `Statement ${statement.account.accountNumber}`, author: "AVALON" })), {
      headers: { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="statement-${statement.account.accountNumber}.pdf"`, "Cache-Control": "no-store" },
    });
  } catch (e) {
    return jsonError(e, "customer-finance.statement", { audience: "admin" });
  }
}
