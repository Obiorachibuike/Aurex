"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { runAction, str, type ActionState } from "@/lib/action";
import { requirePermission } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { enforceRateLimit } from "@/lib/rate-limit";
import { applyPriceList, parsePriceListSheet, previewPriceList } from "@/services/admin-catalog";

const applySchema = z.object({
  rows: z.array(z.object({
    variantId: z.string().uuid(),
    retail: z.number().int().positive().optional(),
    wholesale: z.number().int().nonnegative().nullable().optional(),
    cost: z.number().int().nonnegative().nullable().optional(),
  })).max(5000),
});

/**
 * Spreadsheet price update, step 1: read the uploaded (or pasted)
 * supplier price list, match SKUs and return the merged-price preview
 * as action data — nothing is written until staff apply.
 */
export async function previewPriceListAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await enforceRateLimit(`price-list-preview:${actor.id}`, 20, 600);
    const file = fd.get("priceFile");
    let text = "";
    if (file instanceof File && file.size > 0) {
      if (file.size > 2_000_000) throw new AppError("That sheet is over 2 MB — split it by category/brand and upload again.", "PRICE_LIST_TOO_LARGE", 400);
      text = await file.text();
    } else {
      text = str(fd, "priceText");
    }
    if (!text.trim()) throw new AppError("Upload the price-list sheet (or paste its rows) first.", "PRICE_LIST_EMPTY", 400);
    const parsed = parsePriceListSheet(text);
    if (!parsed.rows.length) throw new AppError("No SKU price rows found in that sheet.", "PRICE_LIST_NO_ROWS", 400);
    const preview = await previewPriceList(parsed.rows);
    const invalidNote = parsed.invalid.length ? ` ${parsed.invalid.length} row${parsed.invalid.length === 1 ? "" : "s"} had an unparseable amount and ${parsed.invalid.length === 1 ? "was" : "were"} ignored (${parsed.invalid.slice(0, 5).map((i) => i.sku).join(", ")}${parsed.invalid.length > 5 ? "…" : ""}).` : "";
    return {
      message: `Preview ready: ${preview.totals.rows} SKU${preview.totals.rows === 1 ? "" : "s"} — ${preview.totals.ready} to update${preview.totals.invalid ? `, ${preview.totals.invalid} invalid` : ""}${preview.totals.unknown ? `, ${preview.totals.unknown} unknown` : ""}.${invalidNote} Nothing is applied yet — review below, then apply.`,
      data: preview,
    };
  }, { scope: "product.price_list_preview", audience: "admin" });
}

/** Spreadsheet price update, step 2: apply the reviewed prices (with price history). */
export async function applyPriceListAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("products.manage");
    await enforceRateLimit(`price-list-apply:${actor.id}`, 10, 600);
    let raw: unknown;
    try {
      raw = JSON.parse(str(fd, "payload"));
    } catch {
      throw new AppError("The price preview could not be read. Preview the sheet again and apply from there.", "PRICE_LIST_PAYLOAD_INVALID", 400);
    }
    const parsed = applySchema.safeParse(raw);
    if (!parsed.success) throw new AppError("The price preview payload is invalid. Preview the sheet again and apply from there.", "PRICE_LIST_PAYLOAD_INVALID", 400);
    const res = await applyPriceList({ rows: parsed.data.rows, actorId: actor.id });
    revalidatePath("/", "layout");
    return {
      message: `Price list applied: ${res.updated} variant${res.updated === 1 ? "" : "s"} updated${res.unchanged ? `, ${res.unchanged} already matched` : ""}.`,
      data: res,
    };
  }, { scope: "product.price_list_apply", audience: "admin" });
}
