import { and, eq, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db";
import { products } from "@/db/schema";
import { AppError } from "@/lib/errors";

/** Stable comparison key: canonical Unicode, trimmed and collapsed whitespace, case-insensitive. */
export function normalizeProductName(value: string) {
  return value.normalize("NFC").trim().replace(/\s+/gu, " ").toLocaleLowerCase("en-US");
}

/** Call inside a transaction; advisory locking serializes same-category name claims. */
export async function reserveProductName(tx: DbOrTx, name: string, categoryId: string, exceptId?: string) {
  const key = normalizeProductName(name);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`product-name:${categoryId}:${key}`}, 0))`);
  const candidates = await tx.select({ id: products.id, name: products.name }).from(products).where(and(eq(products.categoryId, categoryId), isNull(products.deletedAt), exceptId ? sql`${products.id} <> ${exceptId}` : undefined));
  if (candidates.some((item) => normalizeProductName(item.name) === key)) {
    throw new AppError(`A product named “${name.trim()}” already exists in this category. Change the name or choose the existing product.`, "PRODUCT_NAME_DUPLICATE", 409, { action: "Review the existing product in this category before saving." });
  }
}
