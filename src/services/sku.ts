import { sql } from "drizzle-orm";
import { db, type DbOrTx } from "@/db";
import { skuSequences } from "@/db/schema";
import { AppError } from "@/lib/errors";

/**
 * Automatic SKU generation.
 *
 * Format: AUR-{PREFIX}-{000001} — e.g. AUR-PHN-000001 (Phones),
 * AUR-ACC-000002 (Accessories), AUR-CHG-000003 (Chargers).
 *
 * The PREFIX comes from the category's configured `sku_prefix`, or is
 * derived from the category name/slug when none is configured. Numbers
 * come from the `sku_sequences` table: allocation is a single atomic
 * INSERT … ON CONFLICT DO UPDATE inside the caller's transaction, so
 * concurrent product creation can never produce a duplicate, and the
 * counter never moves backwards, so a deleted product's SKU is never
 * reused. SKUs live on product variants (the independently stocked /
 * sellable unit), which already carry a database unique constraint.
 */

export const SKU_PREFIX = "AUR";
export const SKU_SEQ_WIDTH = 6;
export const SKU_RE = /^[A-Z0-9][A-Z0-9._-]{1,63}$/;
export const AUTO_SKU_RE = /^AUR-[A-Z0-9]{2,5}-\d{6}$/;

/** Well-known category codes so seeded/known categories keep their familiar prefixes. */
const KNOWN_PREFIXES: [RegExp, string][] = [
  [/phone|mobile|handset/, "PHN"],
  [/accessor/, "ACC"],
  [/charg/, "CHG"],
  [/computer|component|motherboard/, "CMP"],
  [/screen|display/, "SCR"],
  [/batter/, "BAT"],
  [/camera/, "CAM"],
  [/speaker|audio|microphone/, "SPK"],
  [/housing|frame|cover/, "HSG"],
  [/protector|tempered/, "PRT"],
  [/tool/, "TLS"],
  [/flex|button/, "FLX"],
];

/** Normalises any admin-entered prefix to 2–5 uppercase alphanumerics. */
export function normalizeSkuPrefix(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 5);
  return clean.length >= 2 ? clean : null;
}

/** Derives a SKU prefix from a category name/slug when no explicit prefix is configured. */
export function deriveSkuPrefix(input: { name?: string | null; slug?: string | null; skuPrefix?: string | null }): string {
  const configured = normalizeSkuPrefix(input.skuPrefix);
  if (configured) return configured;
  const haystack = `${input.slug ?? ""} ${input.name ?? ""}`.toLowerCase();
  for (const [re, prefix] of KNOWN_PREFIXES) if (re.test(haystack)) return prefix;
  const words = (input.name ?? input.slug ?? "item").split(/[^a-z0-9]+/i).filter(Boolean);
  const fromWords = words.map((w) => w[0]!.toUpperCase()).join("").slice(0, 3);
  const fallback = (words[0] ?? "ITEM").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 3);
  const prefix = (fromWords.length >= 3 ? fromWords : fallback).padEnd(3, "X");
  return prefix.slice(0, 5);
}

export function formatSku(prefix: string, sequence: number): string {
  return `${SKU_PREFIX}-${prefix}-${String(sequence).padStart(SKU_SEQ_WIDTH, "0")}`;
}

export function isValidSku(sku: string): boolean {
  return SKU_RE.test(sku.trim().toUpperCase());
}

/** Validates a manually entered SKU, throwing a specific error when it is unusable. */
export function assertValidSku(sku: string): string {
  const clean = sku.trim().toUpperCase();
  if (!clean) throw new AppError("Enter a SKU, or leave it blank to generate one automatically.", "SKU_REQUIRED", 400);
  if (!isValidSku(clean)) {
    throw new AppError(
      `SKU "${clean}" is invalid — use 2–64 letters, numbers, dots, dashes or underscores (e.g. AUR-SCR-000123).`,
      "SKU_INVALID",
      400,
    );
  }
  return clean;
}

/** A database handle or an open transaction — allocation must run inside the caller's transaction. */
type Tx = DbOrTx;

/**
 * Allocates the next SKU for `prefix` inside an existing transaction.
 * Must be called within a transaction so the sequence bump and the
 * product insert commit or roll back together.
 */
export async function allocateSku(tx: Tx, prefix: string): Promise<string> {
  const clean = normalizeSkuPrefix(prefix) ?? "ITM";
  const [row] = await tx
    .insert(skuSequences)
    .values({ prefix: clean, lastValue: 1 })
    .onConflictDoUpdate({
      target: skuSequences.prefix,
      set: { lastValue: sql`${skuSequences.lastValue} + 1`, updatedAt: new Date() },
    })
    .returning({ lastValue: skuSequences.lastValue });
  return formatSku(clean, row!.lastValue);
}

/** Convenience wrapper for callers without an ambient transaction (e.g. import execution). */
export async function allocateSkuStandalone(prefix: string): Promise<string> {
  return db.transaction((tx) => allocateSku(tx, prefix));
}
