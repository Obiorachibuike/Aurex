import { NextRequest } from "next/server";
import { and, desc, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import { requirePermission } from "@/lib/auth/session";
import { jsonError } from "@/lib/http";
import { db } from "@/db";
import { inventoryMovements } from "@/db/schema";
import { getFinanceBranchScope } from "@/services/customer-finance";

function csvCell(value: unknown): string {
  const text = String(value ?? "");
  return /["\n,]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export async function GET(req: NextRequest) {
  try {
    const actor = await requirePermission("inventory.export");
    const scope = await getFinanceBranchScope(actor);
    const sp = req.nextUrl.searchParams;
    const conditions = [];
    const productId = sp.get("productId");
    const variantId = sp.get("variantId");
    const branchId = sp.get("branchId");
    const type = sp.get("type");
    const from = sp.get("from");
    const to = sp.get("to");
    if (productId && /^[0-9a-f-]{36}$/i.test(productId)) conditions.push(eq(inventoryMovements.productId, productId));
    if (variantId && /^[0-9a-f-]{36}$/i.test(variantId)) conditions.push(eq(inventoryMovements.variantId, variantId));
    if (branchId && /^[0-9a-f-]{36}$/i.test(branchId)) conditions.push(eq(inventoryMovements.branchId, branchId));
    if (type) conditions.push(eq(inventoryMovements.type, type as typeof inventoryMovements.$inferSelect.type));
    if (from) conditions.push(gte(inventoryMovements.createdAt, new Date(`${from}T00:00:00+01:00`)));
    if (to) conditions.push(lte(inventoryMovements.createdAt, new Date(`${to}T23:59:59+01:00`)));
    if (!scope.unrestricted) conditions.push(scope.branchIds.length ? or(inArray(inventoryMovements.branchId, scope.branchIds), isNull(inventoryMovements.branchId))! : isNull(inventoryMovements.branchId));
    const rows = await db.select().from(inventoryMovements).where(and(...conditions)).orderBy(desc(inventoryMovements.createdAt)).limit(5000);
    const columns = ["createdAt", "type", "sku", "productName", "variantName", "quantity", "physicalQuantity", "beforeQuantity", "afterQuantity", "warehouseId", "branchId", "orderId", "referenceType", "referenceId", "transactionRef", "actorId", "note"];
    const body = [columns.join(","), ...rows.map((row) => columns.map((c) => csvCell(c === "createdAt" ? row.createdAt.toISOString() : row[c as keyof typeof row])).join(","))].join("\n");
    return new Response(`\uFEFF${body}`, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="avalon-inventory-movements.csv"`, "Cache-Control": "no-store" } });
  } catch (e) {
    return jsonError(e, "inventory.export", { audience: "admin" });
  }
}
