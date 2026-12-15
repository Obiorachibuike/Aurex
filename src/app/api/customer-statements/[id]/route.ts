import { NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { AppError } from "@/lib/errors";
import { jsonError } from "@/lib/http";
import { formatDate, formatMoney } from "@/lib/utils";
import { createPdf, type PdfTextLine } from "@/services/documents/pdf";
import { statementForShare } from "@/services/credit";

export const dynamic = "force-dynamic";

/** Token-authorised read-only statement. The signed token is the credential; no account data is exposed without it. */
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const token = req.nextUrl.searchParams.get("token") ?? "";
    if (!/^[0-9a-f-]{36}$/i.test(id) || !token) throw new AppError("This statement link is invalid.", "STATEMENT_LINK_INVALID", 403);
    const [customer, statement] = await Promise.all([
      db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, id)).limit(1),
      statementForShare(id, token),
    ]);
    if (!customer[0]) throw new AppError("Customer not found.", "CUSTOMER_NOT_FOUND", 404);
    const lines: PdfTextLine[] = [
      { text: "AVALON — Customer statement", size: 16, bold: true, gap: 8 },
      { text: `${customer[0].name} · ${customer[0].email}` },
      { text: `Account ${statement.account.accountNumber} · ${statement.currency}` },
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
    return new NextResponse(new Uint8Array(createPdf(lines, { title: `Statement ${statement.account.accountNumber}`, author: "AVALON" })), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="statement-${statement.account.accountNumber}.pdf"`,
        "Cache-Control": "private, no-store",
        "X-Robots-Tag": "noindex, nofollow",
      },
    });
  } catch (e) {
    return jsonError(e, "customer-statements.share", { req, audience: "customer" });
  }
}
