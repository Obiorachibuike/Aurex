import fs from "node:fs";
import path from "node:path";
import { createCatalogueImage } from "./compose";
import { trimSourcePhoto } from "./source-photo";
import { parseSpecLine } from "./spec-line";

/**
 * Researched product photos for the imported price list, and the progress of
 * turning each one into an AVALON catalogue image. See docs/PRODUCT_IMAGE_STANDARD.md.
 */
export const RESEARCH_FILES = {
  picks: "data/catalogue-research/picks.tsv",
  missing: "data/catalogue-research/no-photo-notes.tsv",
  progress: "data/catalogue-research/progress.csv",
  sources: "data/catalogue-sources",
} as const;

export type PhotoPick = { sku: string; photo: string; url: string; title: string; specs: string; regions: string; verdict: "verified" | "uncertain"; note: string };

const tsvRows = (file: string) =>
  fs.readFileSync(/* turbopackIgnore: true */ file, "utf8").split("\n").filter((l) => l.trim() && !l.startsWith("#")).map((l) => l.split("\t"));

export function readPicks(root = process.cwd()): PhotoPick[] {
  return tsvRows(path.join(/* turbopackIgnore: true */ root, RESEARCH_FILES.picks)).map((f) => {
    if (f.length !== 8 || (f[6] !== "verified" && f[6] !== "uncertain")) throw new Error(`Invalid row in ${RESEARCH_FILES.picks}: ${f[0]}`);
    return { sku: f[0]!, photo: f[1]!, url: f[2]!, title: f[3]!, specs: f[4]!, regions: f[5]!, verdict: f[6], note: f[7]! };
  });
}

export const readMissingNotes = (root = process.cwd()) => new Map(tsvRows(path.join(/* turbopackIgnore: true */ root, RESEARCH_FILES.missing)).map((f) => [f[0]!, f[1] ?? ""] as const));

export const PROGRESS_COLUMNS = ["reference", "sku", "name", "category", "searchQuery", "sourceUrl", "sourceFile", "title", "specs", "outputFile", "generation", "verification", "notes", "fingerprint"] as const;
/**
 * generation: `existing` rows already had reviewed images and are left alone; `no_photo` rows have nothing to render.
 * verification: how well the photo is confirmed to show this exact part. Staff approval is separate and lives in the database.
 */
export type ProgressRow = Omit<Record<(typeof PROGRESS_COLUMNS)[number], string>, "generation" | "verification"> & {
  generation: "pending" | "generated" | "failed" | "no_photo" | "existing";
  verification: "verified" | "uncertain" | "no_photo" | "existing";
};

export function readProgress(root = process.cwd()): ProgressRow[] {
  const file = path.join(/* turbopackIgnore: true */ root, RESEARCH_FILES.progress);
  if (!fs.existsSync(/* turbopackIgnore: true */ file)) return [];
  return csvRecords(fs.readFileSync(/* turbopackIgnore: true */ file, "utf8")) as ProgressRow[];
}

/** Quoted-field CSV reader for the files this module writes and the price list. */
export function csvRecords(text: string): Record<string, string>[] {
  const rows: string[][] = [[]];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "," || c === "\n") {
      rows.at(-1)!.push(cell);
      cell = "";
      if (c === "\n") rows.push([]);
    } else if (c !== "\r") cell += c;
  }
  if (cell || rows.at(-1)!.length) rows.at(-1)!.push(cell);
  const [header = [], ...body] = rows.filter((r) => r.some(Boolean));
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ""])));
}

export function toCsv(columns: readonly string[], rows: Record<string, string>[]): string {
  const cell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
  return [columns.join(","), ...rows.map((r) => columns.map((c) => cell(r[c] ?? "")).join(","))].join("\n") + "\n";
}

/** `ITEL P40+ Power Flex Cable` → `itel-p40-plus-power-flex-cable-AVALON.webp` */
export const outputFileName = (productName: string) =>
  `${productName.toLowerCase().replaceAll("+", " plus ").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}-AVALON.webp`;

/** Renders a photo. `regions` may include `light` for white or silver parts (see `isolateProduct`). */
export async function renderPhoto(photo: Buffer, input: { title: string; specs: string; regions?: string }): Promise<Buffer> {
  const entries = (input.regions ?? "").split(";").map((e) => e.trim()).filter(Boolean);
  const trimmed = await trimSourcePhoto(photo, entries.filter((e) => e !== "light").join(";"));
  return createCatalogueImage({ photo: trimmed, lightPart: entries.includes("light"), title: input.title, specs: parseSpecLine(input.specs), format: "webp" });
}

/** The saved supplier photo for a file name listed in the research; never a path outside that folder. */
export function readSourcePhoto(file: string, root = process.cwd()): Buffer | null {
  if (!file || path.basename(file) !== file) return null;
  const full = path.join(/* turbopackIgnore: true */ root, RESEARCH_FILES.sources, file);
  return fs.existsSync(/* turbopackIgnore: true */ full) ? fs.readFileSync(/* turbopackIgnore: true */ full) : null;
}
