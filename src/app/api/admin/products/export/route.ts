import { NextRequest } from "next/server";
import { and, asc, desc, eq, ilike, isNull, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { brands, categories, inventory, productCompatibility, productImages, productVariants, products, subBrands } from "@/db/schema";
import { requirePermission } from "@/lib/auth/session";
import { hasPermission } from "@/services/auth";
import { jsonError } from "@/lib/http";
import { getFinanceBranchScope } from "@/services/customer-finance";

const cell = (input: unknown) => {
  let s = String(input ?? "");
  // Spreadsheet formula injection protection, including leading whitespace/control chars.
  if (/^[\s\u0000-\u001f]*[=+\-@]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};
const csv = (rows: Array<Record<string, unknown>>) => {
  const keys = ["product", "sku", "barcode", "category", "brand", "sub_brand", "description", "retail_price_minor", "cost_price_minor", "available_quantity", "reserved_quantity", "reorder_level", "status", "created_at", "updated_at"];
  return `\uFEFF${[keys.map(cell).join(","), ...rows.map((r) => keys.map((k) => cell(r[k])).join(","))].join("\r\n")}`;
};
export async function GET(req: NextRequest) {
  try {
    const actor = await requirePermission("products.manage");
    const scope = await getFinanceBranchScope(actor);
    const sp = req.nextUrl.searchParams;
    const q = sp.get("q")?.trim();
    const status = sp.get("status");
    const categoryId = sp.get("categoryId");
    const brandId = sp.get("brandId");
    const subBrandId = sp.get("subBrandId");
    const noImage = sp.get("noImage") === "1";
    const quality = sp.get("quality");
    const noDescription = sp.get("noDescription") === "1" || quality === "noDescription";
    const outOfStock = sp.get("outOfStock") === "1" || quality === "outOfStock";
    const noCompat = sp.get("noCompat") === "1" || quality === "noCompat";
    const noWholesale = sp.get("noWholesale") === "1" || quality === "noWholesale";
    const stalePrice = sp.get("stalePrice") === "1" || quality === "stalePrice";
    const sort = (["name", "status", "price", "stock", "sales", "newest"] as const).find((s) => s === sp.get("sort"));
    const dirFn = (c: Parameters<typeof asc>[0]) => (sp.get("dir") === "asc" ? asc(c) : desc(c));
    const priceExpr = sql<number | null>`(select min(v.retail_price) from ${productVariants} v where v.product_id = ${products.id} and v.deleted_at is null)`;
    const stockExpr = sql<number>`coalesce((select sum(greatest(i.on_hand - i.reserved, 0)) from ${inventory} i join ${productVariants} v on v.id = i.variant_id where v.product_id = ${products.id} and v.deleted_at is null), 0)`;
    const primarySort =
      sort === "name" ? dirFn(sql`lower(${products.name})`)
      : sort === "status" ? dirFn(sql`${products.status}::text`)
      : sort === "sales" ? dirFn(products.soldCount)
      : sort === "price" ? dirFn(sql`coalesce(${priceExpr}, 0)`)
      : sort === "stock" ? dirFn(stockExpr)
      : sort === "newest" ? dirFn(products.createdAt)
      : null;
    const orderBy = primarySort ? [primarySort, ...(sort === "name" ? [] : [asc(sql`lower(${products.name})`)]), asc(products.id)] : [desc(products.createdAt)];
    const conditions = [isNull(products.deletedAt), status && ["ACTIVE", "DRAFT", "ARCHIVED"].includes(status) ? eq(products.status, status as "ACTIVE" | "DRAFT" | "ARCHIVED") : undefined, categoryId ? eq(products.categoryId, categoryId) : undefined,
      brandId ? eq(products.brandId, brandId) : undefined,
      subBrandId ? eq(products.subBrandId, subBrandId) : undefined,
      noImage ? sql`not exists (select 1 from ${productImages} i where i.product_id = ${products.id})` : undefined,
      noDescription ? sql`btrim(${products.description}) = ''` : undefined,
      outOfStock ? sql`${stockExpr} <= 0` : undefined,
      noCompat ? and(eq(products.isUniversal, false), sql`not exists (select 1 from ${productCompatibility} c where c.product_id = ${products.id})`) : undefined,
      noWholesale ? sql`exists (select 1 from ${productVariants} v where v.product_id = ${products.id} and v.deleted_at is null and v.retail_price > 100 and coalesce(v.wholesale_price, 0) <= 0)` : undefined,
      stalePrice ? sql`exists (select 1 from ${productVariants} v where v.product_id = ${products.id} and v.deleted_at is null and v.retail_price > 100 and v.updated_at < now() - interval '90 days')` : undefined,
      q ? or(ilike(products.name, `%${q.replace(/[\\%_]/g, "\\$&")}%`), sql`exists(select 1 from ${productVariants} v where v.product_id=${products.id} and (v.sku ilike ${`%${q}%`} or v.barcode ilike ${`%${q}%`}))`) : undefined];
    // Branch-scoped roles only see products with stock in an authorized branch.
    if (!scope.unrestricted) conditions.push(scope.branchIds.length ? sql`exists(select 1 from inventory_movements m where m.product_id=${products.id} and m.branch_id = any(${scope.branchIds}::uuid[]))` : sql`false`);
    const rows = await db.select({ product: products.name, description: products.description, status: products.status, created_at: products.createdAt, updated_at: products.updatedAt, category: categories.name, brand: brands.name, sub_brand: subBrands.name,
      sku: sql<string>`(select string_agg(v.sku, '; ' order by v.is_default desc) from ${productVariants} v where v.product_id=${products.id} and v.deleted_at is null)`,
      barcode: sql<string>`(select string_agg(v.barcode, '; ' order by v.is_default desc) from ${productVariants} v where v.product_id=${products.id} and v.deleted_at is null and v.barcode is not null)`,
      retail_price_minor: sql<number>`coalesce(${priceExpr},0)`, cost_price_minor: hasPermission(actor, "procurement.manage") ? sql<number | null>`(select min(v.cost_price) from ${productVariants} v where v.product_id=${products.id} and v.deleted_at is null)` : sql<number | null>`null`,
      available_quantity: sql<number>`coalesce(${stockExpr},0)`, reserved_quantity: sql<number>`coalesce((select sum(i.reserved) from ${inventory} i join ${productVariants} v on v.id=i.variant_id where v.product_id=${products.id} and v.deleted_at is null),0)`,
      reorder_level: sql<number>`coalesce((select max(i.low_stock_threshold) from ${inventory} i join ${productVariants} v on v.id=i.variant_id where v.product_id=${products.id} and v.deleted_at is null),0)` }).from(products).innerJoin(categories, eq(categories.id, products.categoryId)).leftJoin(brands, eq(brands.id, products.brandId)).leftJoin(subBrands, eq(subBrands.id, products.subBrandId)).where(and(...conditions)).orderBy(...orderBy);
    const body = csv(rows as unknown as Array<Record<string, unknown>>);
    if (sp.get("preview") === "1") return Response.json({ count: rows.length, bytes: Buffer.byteLength(body, "utf8"), filters: { q: q || null, status: status || null, categoryId: categoryId || null, brandId: brandId || null, subBrandId: subBrandId || null, noImage: noImage || null, sort: sort ?? null, dir: sort ? (sp.get("dir") === "asc" ? "asc" : "desc") : null } }, { headers: { "Cache-Control": "no-store" } });
    const day = new Date().toISOString().slice(0, 10);
    return new Response(body, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="avalon-products-${day}.csv"`, "Cache-Control": "no-store", "X-Export-Count": String(rows.length), "X-Export-Bytes": String(Buffer.byteLength(body, "utf8")) } });
  } catch (error) { return jsonError(error, "products.export", { audience: "admin" }); }
}
