import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { categories, inventory, productVariants, products } from "@/db/schema";
import { AppError } from "@/lib/errors";
import { audit } from "./audit";
import { clearCatalogCache } from "./catalog";
import { adjustStock } from "./inventory";

/**
 * Spreadsheet stocktake: export the system's on-hand counts (optionally
 * for one category), count physically, upload the counted quantities,
 * preview the variances, then apply — the same preview-before-apply
 * discipline as the catalogue import. Applying sets each counted
 * variant's on-hand via adjustStock, so every change is a COUNT stock
 * movement with the stocktake date in its note.
 */

export type StocktakeSheetRow = {
  sku: string;
  productName: string;
  variantName: string;
  category: string;
  onHand: number;
  reserved: number;
};

export async function listStocktakeSheet(categoryId?: string | null): Promise<StocktakeSheetRow[]> {
  return db
    .select({
      sku: productVariants.sku,
      productName: products.name,
      variantName: productVariants.name,
      category: categories.name,
      onHand: inventory.onHand,
      reserved: inventory.reserved,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .innerJoin(categories, eq(categories.id, products.categoryId))
    .leftJoin(inventory, eq(inventory.variantId, productVariants.id))
    .where(and(
      isNull(productVariants.deletedAt),
      isNull(products.deletedAt),
      categoryId ? eq(products.categoryId, categoryId) : undefined,
    ))
    .orderBy(asc(categories.name), asc(products.name), asc(productVariants.sku))
    .then((rows) => rows.map((r) => ({ ...r, onHand: r.onHand ?? 0, reserved: r.reserved ?? 0 })));
}

/**
 * Minimal delimited-text reader: quoted fields (CSV mode), escaped
 * quotes, CRLF or LF. The delimiter auto-detects: a tab in the first
 * non-empty line means spreadsheet paste (TSV), otherwise comma CSV.
 */
export function parseCsv(text: string): string[][] {
  const firstLine = text.replace(/^\uFEFF/, "").split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  const delimiter = firstLine.includes("\t") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; }
        else quoted = false;
      } else field += ch;
    } else if (ch === '"' && (field === "" || delimiter === ",")) {
      quoted = true;
    } else if (ch === delimiter) {
      row.push(field); field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && src[i + 1] === "\n") i++;
      row.push(field); field = "";
      if (row.some((c) => c.trim() !== "")) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((c) => c.trim() !== "")) rows.push(row);
  return rows;
}

export type CountedStocktakeRow = { sku: string; quantity: number };

/**
 * Turns an uploaded counted sheet into SKU → counted-quantity rows.
 * The SKU column is found by header name (sku); the counted column by
 * count/quantity/qty/on-hand headers, falling back to the last column.
 * Blank quantities and non-numeric cells are reported as invalid rows
 * instead of failing the whole upload.
 */
export function parseCountedSheet(text: string): { rows: CountedStocktakeRow[]; invalid: { sku: string; raw: string }[] } {
  const grid = parseCsv(text);
  if (!grid.length) throw new AppError("That file is empty — upload the counted stocktake sheet (CSV).", "STOCKTAKE_FILE_EMPTY", 400);
  const header = grid[0]!.map((h) => h.trim().toLowerCase());
  const skuIdx = header.findIndex((h) => h === "sku" || h.includes("sku"));
  const qtyIdx = header.findIndex((h) => h.includes("count")) >= 0
    ? header.findIndex((h) => h.includes("count"))
    : header.findIndex((h) => h.includes("quantity") || h === "qty" || h.includes("on_hand") || h.includes("on hand"));
  if (skuIdx < 0) throw new AppError("No SKU column found in that sheet — the first row must be headers including “SKU”.", "STOCKTAKE_NO_SKU_COLUMN", 400);
  const qIdx = qtyIdx >= 0 ? qtyIdx : Math.max(0, header.length - 1);
  const rows: CountedStocktakeRow[] = [];
  const invalid: { sku: string; raw: string }[] = [];
  for (const cells of grid.slice(1)) {
    const sku = (cells[skuIdx] ?? "").trim().toUpperCase();
    if (!sku) continue;
    const raw = (cells[qIdx] ?? "").trim();
    if (raw === "") { invalid.push({ sku, raw: "(blank)" }); continue; }
    const qty = Number(raw.replace(/[, ]/g, ""));
    if (!Number.isInteger(qty) || qty < 0) { invalid.push({ sku, raw }); continue; }
    rows.push({ sku, quantity: qty });
  }
  if (rows.length > 5000) throw new AppError("That sheet has over 5,000 counted rows — split it by category and run again.", "STOCKTAKE_TOO_LARGE", 400);
  return { rows, invalid };
}

export type StocktakePreviewRow = {
  sku: string;
  productName: string;
  variantName: string;
  variantId: string | null;
  systemOnHand: number | null;
  counted: number;
  variance: number | null;
  status: "changed" | "unchanged" | "unknown";
};

export type StocktakePreview = {
  rows: StocktakePreviewRow[];
  totals: { counted: number; matched: number; changed: number; unchanged: number; unknown: number; netUnits: number };
};

/**
 * Matches counted rows to variants by SKU (case-insensitive) and works
 * out the variance against the system's current on-hand. Unknown SKUs
 * surface as their own preview rows so staff can spot typos before
 * anything is applied. Duplicate SKUs in the sheet keep the first count.
 */
export async function previewStocktake(counted: CountedStocktakeRow[]): Promise<StocktakePreview> {
  const bySku = new Map<string, number>();
  for (const c of counted) {
    const sku = c.sku.trim().toUpperCase();
    if (sku && !bySku.has(sku)) bySku.set(sku, c.quantity);
  }
  const skus = [...bySku.keys()];
  const variants = skus.length
    ? await db
        .select({ sku: productVariants.sku, variantId: productVariants.id, productName: products.name, variantName: productVariants.name, onHand: inventory.onHand })
        .from(productVariants)
        .innerJoin(products, eq(products.id, productVariants.productId))
        .leftJoin(inventory, eq(inventory.variantId, productVariants.id))
        .where(and(isNull(productVariants.deletedAt), isNull(products.deletedAt), inArray(sql<string>`upper(${productVariants.sku})`, skus)))
    : [];
  const found = new Map(variants.map((v) => [v.sku.trim().toUpperCase(), v]));
  let changed = 0, unchanged = 0, unknown = 0, netUnits = 0;
  const rows: StocktakePreviewRow[] = skus.map((sku) => {
    const qty = bySku.get(sku)!;
    const hit = found.get(sku);
    if (!hit) {
      unknown += 1;
      return { sku, productName: "", variantName: "", variantId: null, systemOnHand: null, counted: qty, variance: null, status: "unknown" as const };
    }
    const onHand = hit.onHand ?? 0;
    const variance = qty - onHand;
    netUnits += variance;
    if (variance === 0) unchanged += 1; else changed += 1;
    return { sku: hit.sku, productName: hit.productName, variantName: hit.variantName, variantId: hit.variantId, systemOnHand: onHand, counted: qty, variance, status: (variance === 0 ? "unchanged" : "changed") as "unchanged" | "changed" };
  });
  return { rows, totals: { counted: skus.length, matched: changed + unchanged, changed, unchanged, unknown, netUnits } };
}

/**
 * Applies a previewed stocktake: sets on-hand to the counted quantity
 * for every matched variant (still honouring the reserved-stock floor
 * via adjustStock). Rows that cannot be applied are returned with the
 * reason named; the rest still go through.
 */
export async function applyStocktake(input: { rows: { variantId: string; sku: string; counted: number }[]; actorId: string }): Promise<{ applied: number; unchanged: number; failed: { sku: string; reason: string }[] }> {
  const rows = input.rows.slice(0, 5000);
  const day = new Date().toISOString().slice(0, 10);
  let applied = 0, unchanged = 0;
  const failed: { sku: string; reason: string }[] = [];
  for (const row of rows) {
    try {
      const [cur] = await db.select({ onHand: inventory.onHand }).from(inventory).where(eq(inventory.variantId, row.variantId)).limit(1);
      if ((cur?.onHand ?? 0) === row.counted) { unchanged += 1; continue; }
      await adjustStock({ variantId: row.variantId, mode: "SET", value: row.counted, note: `Stocktake count ${day}`, actorId: input.actorId });
      applied += 1;
    } catch (e) {
      failed.push({ sku: row.sku, reason: e instanceof Error ? e.message : "could not apply" });
    }
  }
  await audit({ actorId: input.actorId, action: "inventory.stocktake", entityType: "inventory", entityId: null, metadata: { applied, unchanged, failed: failed.length, day } });
  clearCatalogCache();
  return { applied, unchanged, failed };
}

/**
 * Parses a goods-receiving paste: one “SKU, quantity” per line
 * (comma/tab/space separated, header row optional) — the quick way to
 * book in a delivery that arrived without a purchase order.
 */
export function parseSkuQtyLines(text: string): { rows: { sku: string; quantity: number }[]; invalid: { sku: string; raw: string }[] } {
  const rows: { sku: string; quantity: number }[] = [];
  const invalid: { sku: string; raw: string }[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const parts = trimmed.split(/[,\t]+|\s+/).map((x) => x.trim()).filter(Boolean);
    if (parts.length < 2) continue;
    const [skuRaw, qtyRaw] = parts as [string, string];
    if (skuRaw.toUpperCase() === "SKU") continue; // pasted header row
    const sku = skuRaw.toUpperCase();
    const qty = Number(qtyRaw.replace(/[, ]/g, ""));
    if (!Number.isInteger(qty) || qty <= 0) { invalid.push({ sku, raw: qtyRaw }); continue; }
    rows.push({ sku, quantity: qty });
  }
  if (rows.length > 1000) throw new AppError("That list has over 1,000 rows — split the delivery and run again.", "RECEIVE_TOO_LARGE", 400);
  return { rows, invalid };
}

/** Books a received list into stock as DELTA (+quantity) COUNT-style movements, per SKU. */
export async function receiveStockBySku(input: { rows: { sku: string; quantity: number }[]; actorId: string }): Promise<{ received: number; units: number; failed: { sku: string; reason: string }[] }> {
  const bySku = new Map<string, number>();
  for (const r of input.rows) {
    const sku = r.sku.trim().toUpperCase();
    if (sku) bySku.set(sku, (bySku.get(sku) ?? 0) + r.quantity);
  }
  const skus = [...bySku.keys()].slice(0, 1000);
  const variants = skus.length
    ? await db
        .select({ sku: productVariants.sku, variantId: productVariants.id })
        .from(productVariants)
        .innerJoin(products, eq(products.id, productVariants.productId))
        .where(and(isNull(productVariants.deletedAt), isNull(products.deletedAt), inArray(sql<string>`upper(${productVariants.sku})`, skus)))
    : [];
  const found = new Map(variants.map((v) => [v.sku.trim().toUpperCase(), v.variantId]));
  const day = new Date().toISOString().slice(0, 10);
  let received = 0, units = 0;
  const failed: { sku: string; reason: string }[] = [];
  for (const sku of skus) {
    const variantId = found.get(sku);
    const quantity = bySku.get(sku)!;
    if (!variantId) { failed.push({ sku, reason: "SKU not found" }); continue; }
    try {
      await adjustStock({ variantId, mode: "DELTA", value: quantity, note: `Goods received ${day} (paste list, no PO)`, actorId: input.actorId });
      received += 1;
      units += quantity;
    } catch (e) {
      failed.push({ sku, reason: e instanceof Error ? e.message : "could not receive" });
    }
  }
  if (received) await audit({ actorId: input.actorId, action: "inventory.receive_paste", entityType: "inventory", entityId: null, metadata: { received, units, failed: failed.length, day } });
  clearCatalogCache();
  return { received, units, failed };
}

/** Finds one variant by SKU or barcode (case-insensitive SKU) — the stocktake scanner's lookup. */
export async function findVariantByCode(codeRaw: string) {
  const code = codeRaw.trim();
  if (!code || code.length > 120) return null;
  const [row] = await db
    .select({ variantId: productVariants.id, sku: productVariants.sku, productName: products.name, variantName: productVariants.name, onHand: inventory.onHand, reserved: inventory.reserved })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .leftJoin(inventory, eq(inventory.variantId, productVariants.id))
    .where(and(
      isNull(productVariants.deletedAt),
      isNull(products.deletedAt),
      sql`(upper(${productVariants.sku}) = upper(${code}) or ${productVariants.barcode} = ${code})`,
    ))
    .limit(1);
  if (!row) return null;
  return { ...row, onHand: row.onHand ?? 0, reserved: row.reserved ?? 0 };
}
