"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { runAction, str, type ActionState } from "@/lib/action";
import { requirePermission } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { enforceRateLimit } from "@/lib/rate-limit";
import { applyStocktake, parseCountedSheet, previewStocktake } from "@/services/stocktake";

const countedSchema = z.object({
  rows: z.array(z.object({ variantId: z.string().uuid(), sku: z.string().min(1).max(120), counted: z.number().int().min(0).max(1_000_000) })).max(5000),
});

/**
 * Stocktake step 1: read the uploaded (or pasted) counted sheet, match
 * SKUs and return the variance preview as action data — nothing is
 * written until staff review the preview and apply.
 */
export async function previewStocktakeAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("inventory.manage");
    await enforceRateLimit(`stocktake-preview:${actor.id}`, 20, 600);
    const file = fd.get("countedFile");
    let text = "";
    if (file instanceof File && file.size > 0) {
      if (file.size > 2_000_000) throw new AppError("That sheet is over 2 MB — split it by category and upload again.", "STOCKTAKE_FILE_TOO_LARGE", 400);
      text = await file.text();
    } else {
      text = str(fd, "countedText");
    }
    if (!text.trim()) throw new AppError("Upload the counted CSV sheet (or paste its rows) first.", "STOCKTAKE_FILE_EMPTY", 400);
    const parsed = parseCountedSheet(text);
    if (!parsed.rows.length) throw new AppError("No countable SKU rows found in that sheet.", "STOCKTAKE_NO_ROWS", 400);
    const preview = await previewStocktake(parsed.rows);
    const invalidNote = parsed.invalid.length ? ` ${parsed.invalid.length} row${parsed.invalid.length === 1 ? "" : "s"} had a blank/invalid count and ${parsed.invalid.length === 1 ? "was" : "were"} ignored (${parsed.invalid.slice(0, 5).map((i) => i.sku).join(", ")}${parsed.invalid.length > 5 ? "…" : ""}).` : "";
    return {
      message: `Preview ready: ${preview.totals.counted} SKU${preview.totals.counted === 1 ? "" : "s"} counted, ${preview.totals.changed} would change stock${preview.totals.unknown ? `, ${preview.totals.unknown} unknown SKU${preview.totals.unknown === 1 ? "" : "s"}` : ""}.${invalidNote} Nothing is applied yet — review below, then apply.`,
      data: preview,
    };
  }, { scope: "inventory.stocktake_preview", audience: "admin" });
}

/** Stocktake step 2: apply the reviewed variances as COUNT movements. */
export async function applyStocktakeAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("inventory.manage");
    await enforceRateLimit(`stocktake-apply:${actor.id}`, 10, 600);
    let raw: unknown;
    try {
      raw = JSON.parse(str(fd, "payload"));
    } catch {
      throw new AppError("The stocktake preview could not be read. Preview the sheet again and apply from there.", "STOCKTAKE_PAYLOAD_INVALID", 400);
    }
    const parsed = countedSchema.safeParse(raw);
    if (!parsed.success) throw new AppError("The stocktake preview payload is invalid. Preview the sheet again and apply from there.", "STOCKTAKE_PAYLOAD_INVALID", 400);
    const res = await applyStocktake({ rows: parsed.data.rows, actorId: actor.id });
    revalidatePath("/", "layout");
    return {
      message: `Stocktake applied: ${res.applied} variant${res.applied === 1 ? "" : "s"} updated${res.unchanged ? `, ${res.unchanged} already matched` : ""}.${res.failed.length ? ` ${res.failed.length} could not be applied (${res.failed.slice(0, 5).map((f) => `${f.sku}: ${f.reason}`).join("; ")}${res.failed.length > 5 ? "…" : ""}).` : ""}`,
      data: res,
    };
  }, { scope: "inventory.stocktake_apply", audience: "admin" });
}
