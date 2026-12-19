import { and, eq, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db";
import { products } from "@/db/schema";
import { AppError } from "@/lib/errors";

/** Stable comparison key: canonical Unicode, trimmed and collapsed whitespace, case-insensitive. */
export function normalizeProductName(value: string) {
  return value.normalize("NFC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("en-US");
}

/** Call inside a transaction; advisory locking serializes same-category name claims. */
export async function reserveProductName(tx: DbOrTx, name: string, categoryId: string, brandId: string | null, exceptId?: string) {
  const key = normalizeProductName(name);
  const brandKey = brandId ?? "none";
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`product-name:${categoryId}:${brandKey}:${key}`}, 0))`);
  const candidates = await tx.select({ id: products.id, name: products.name }).from(products).where(and(eq(products.categoryId, categoryId), brandId ? eq(products.brandId, brandId) : sql`${products.brandId} is null`, isNull(products.deletedAt), exceptId ? sql`${products.id} <> ${exceptId}` : undefined));
  if (candidates.some((item) => normalizeProductName(item.name) === key)) {
    throw new AppError(`Product “${name.trim()}” already exists in this category and product type. Use the existing product or enter a different product name.`, "PRODUCT_NAME_DUPLICATE", 409, { action: "Review existing products under this category and product type before saving." });
  }
}
