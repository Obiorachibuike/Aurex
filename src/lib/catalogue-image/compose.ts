import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse, type Font } from "opentype.js";
import sharp, { type OverlayOptions } from "sharp";
import { BRAND_COLORS } from "@/lib/brand";
import { AppError } from "@/lib/errors";
import { isolateProduct, type Cutout, type IsolateOptions } from "./isolate";
import { formatSpecs, formatTitle } from "./spec-line";

export const CATALOGUE_IMAGE_SIZE = 1600;

/**
 * The fixed AVALON catalogue layout on a 1024-unit square. Only the product,
 * heading and specification text vary; see docs/PRODUCT_IMAGE_STANDARD.md.
 */
export const LAYOUT = {
  canvas: 1024,
  title: { top: 34, bottom: 112, maxWidth: 900, maxSize: 58, minSize: 36, twoLineSize: 36 },
  separator: { x: 140, y: 125, width: 744, height: 2 },
  bar: { x: 78, y: 135, width: 868, height: 44, maxSize: 23, minSize: 13, tracking: 0.03 },
  product: { x: 72, y: 208, width: 880, height: 674 },
  watermark: { x: 880, y: 908, width: 112, height: 88 },
} as const;

/** Beyond this enlargement a photograph turns visibly soft, so small sources are shown smaller instead. */
const MAX_ENLARGEMENT = 2.4;

export type CatalogueImageInput = { photo: Buffer; title: string; specs?: string[]; size?: number; format?: "png" | "webp" | "jpeg" } & IsolateOptions;

type Assets = { heading: Font; label: Font; watermark: Buffer };
let assets: Promise<Assets> | null = null;

function loadAssets(): Promise<Assets> {
  assets ??= (async () => {
    const read = (name: string) => readFile(path.join(process.cwd(), "assets", "catalogue", name));
    const [heading, label, watermark] = await Promise.all([read("Montserrat-ExtraBold.woff"), read("Montserrat-Bold.woff"), read("avalon-watermark.png")]);
    const font = (b: Buffer) => parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    return { heading: font(heading), label: font(label), watermark };
  })().catch((e) => {
    assets = null;
    throw e;
  });
  return assets;
}

/** Text is drawn as outlines, so rendering never depends on fonts installed on the server. */
const printable = (font: Font, text: string) => [...text].filter((c) => c === " " || font.charToGlyphIndex(c) > 0).join("").replace(/\s+/g, " ").trim();

function centredText(font: Font, text: string, size: number, baseline: number, letterSpacing = 0): string {
  const options = { kerning: true, letterSpacing };
  const width = font.getAdvanceWidth(text, size, options) - letterSpacing * size;
  return font.getPath(text, (LAYOUT.canvas - width) / 2, baseline, size, options).toPathData(2);
}

const capHeight = (font: Font) => ((font.tables.os2?.sCapHeight as number | undefined) ?? font.unitsPerEm * 0.7) / font.unitsPerEm;

/** Largest size at which the text fits, never above `max`. */
const fitSize = (font: Font, text: string, maxWidth: number, max: number, letterSpacing = 0) =>
  Math.min(max, (maxWidth / font.getAdvanceWidth(text, 100, { kerning: true, letterSpacing })) * 100);

/** Splits at the space that gives the most even pair of lines. */
function balancedLines(font: Font, text: string): [string, string] | null {
  const words = text.split(" ");
  let best: [string, string] | null = null;
  let bestWidth = Infinity;
  for (let i = 1; i < words.length; i++) {
    const pair: [string, string] = [words.slice(0, i).join(" "), words.slice(i).join(" ")];
    const width = Math.max(...pair.map((l) => font.getAdvanceWidth(l, 100)));
    if (width < bestWidth) { best = pair; bestWidth = width; }
  }
  return best;
}

function titlePaths(font: Font, title: string): string[] {
  const t = LAYOUT.title;
  const cap = capHeight(font);
  const middle = (t.top + t.bottom) / 2;
  const single = fitSize(font, title, t.maxWidth, t.maxSize);
  const pair = single < t.minSize ? balancedLines(font, title) : null;
  if (!pair) return [centredText(font, title, single, middle + (single * cap) / 2)];
  const size = Math.min(...pair.map((l) => fitSize(font, l, t.maxWidth, t.twoLineSize)));
  const gap = size * 0.42;
  return [centredText(font, pair[0], size, middle - gap / 2), centredText(font, pair[1], size, middle + gap / 2 + size * cap)];
}

function frameSvg(size: number, a: Assets, title: string, specs: string[]): Buffer {
  const { separator: s, bar: b } = LAYOUT;
  let bar = "";
  if (specs.length) {
    const text = specs.join(" • ");
    const fontSize = fitSize(a.label, text, b.width - 56, b.maxSize, b.tracking);
    if (fontSize < b.minSize) throw new AppError("The specification bar has too much text to stay readable. Keep only the key identification details.", "CATALOGUE_SPECS_TOO_LONG", 400);
    bar = `<rect x="${b.x}" y="${b.y}" width="${b.width}" height="${b.height}" rx="${b.height / 2}" fill="${BRAND_COLORS.black}"/>
      <path d="${centredText(a.label, text, fontSize, b.y + b.height / 2 + (fontSize * capHeight(a.label)) / 2, b.tracking)}" fill="${BRAND_COLORS.metallicGold}"/>`;
  }
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${LAYOUT.canvas} ${LAYOUT.canvas}">
    <defs><linearGradient id="rule"><stop offset="0" stop-color="${BRAND_COLORS.bronze}"/><stop offset=".25" stop-color="${BRAND_COLORS.metallicGold}"/><stop offset=".5" stop-color="#F6E3A1"/><stop offset=".75" stop-color="${BRAND_COLORS.metallicGold}"/><stop offset="1" stop-color="${BRAND_COLORS.bronze}"/></linearGradient></defs>
    ${titlePaths(a.heading, title).map((d) => `<path d="${d}" fill="${BRAND_COLORS.black}"/>`).join("")}
    <rect x="${s.x}" y="${s.y}" width="${s.width}" height="${s.height}" fill="url(#rule)"/>
    ${bar}
  </svg>`);
}

/** A soft studio shadow cast by the product's own outline. */
async function shadowLayer(alpha: Buffer, width: number, height: number, at: { left: number; top: number }, canvas: number, blur: number, drop: number, strength: number): Promise<OverlayOptions> {
  const plane = Buffer.alloc(canvas * canvas);
  for (let y = 0; y < height; y++) {
    const row = y + at.top + drop;
    if (row >= canvas) break;
    for (let x = 0; x < width; x++) plane[row * canvas + x + at.left] = Math.round(alpha[y * width + x]! * strength);
  }
  const soft = await sharp(plane, { raw: { width: canvas, height: canvas, channels: 1 } }).blur(blur).toColourspace("b-w").raw().toBuffer();
  const rgba = Buffer.alloc(canvas * canvas * 4);
  for (let i = 0; i < soft.length; i++) rgba[i * 4 + 3] = soft[i]!;
  return { input: rgba, raw: { width: canvas, height: canvas, channels: 4 } };
}

/** Where a product of the given size sits: centred, as large as the product area allows, proportions untouched. */
export function placeProduct(width: number, height: number, size = CATALOGUE_IMAGE_SIZE) {
  const unit = size / LAYOUT.canvas;
  const area = LAYOUT.product;
  const scale = Math.min((area.width * unit) / width, (area.height * unit) / height, MAX_ENLARGEMENT);
  const w = Math.max(1, Math.floor(width * scale));
  const h = Math.max(1, Math.floor(height * scale));
  return { width: w, height: h, left: Math.round((area.x + area.width / 2) * unit - w / 2), top: Math.round((area.y + area.height / 2) * unit - h / 2) };
}

/** Lays a cut-out product into the AVALON catalogue template. */
export async function renderCatalogueImage(product: Cutout, input: Omit<CatalogueImageInput, "photo" | "lightPart">): Promise<Buffer> {
  const size = input.size ?? CATALOGUE_IMAGE_SIZE;
  const unit = size / LAYOUT.canvas;
  const a = await loadAssets();
  const title = printable(a.heading, formatTitle(input.title));
  if (!title) throw new AppError("Enter the product name before creating its catalogue image.", "CATALOGUE_TITLE_REQUIRED", 400);
  const specs = formatSpecs((input.specs ?? []).map((s) => printable(a.label, s.toUpperCase())));

  const at = placeProduct(product.width, product.height, size);
  const scaled = await sharp(product.data, { raw: { width: product.width, height: product.height, channels: 4 } }).resize(at.width, at.height, { kernel: "lanczos3", fit: "fill" }).raw().toBuffer();
  const alpha = Buffer.alloc(at.width * at.height);
  for (let i = 0; i < alpha.length; i++) alpha[i] = scaled[i * 4 + 3]!;

  const w = LAYOUT.watermark;
  const watermark = await sharp(a.watermark).resize(Math.round(w.width * unit), Math.round(w.height * unit), { fit: "inside", kernel: "lanczos3" }).png().toBuffer();

  const image = sharp({ create: { width: size, height: size, channels: 3, background: BRAND_COLORS.white } })
    .composite([
      await shadowLayer(alpha, at.width, at.height, at, size, 13 * unit, Math.round(13 * unit), 0.3),
      await shadowLayer(alpha, at.width, at.height, at, size, 2.5 * unit, Math.round(3 * unit), 0.2),
      { input: scaled, raw: { width: at.width, height: at.height, channels: 4 }, left: at.left, top: at.top },
      { input: frameSvg(size, a, title, specs), left: 0, top: 0 },
      { input: watermark, left: Math.round(w.x * unit), top: Math.round(w.y * unit) },
    ]);
  if (input.format === "webp") return image.webp({ quality: 92, smartSubsample: true }).toBuffer();
  if (input.format === "jpeg") return image.jpeg({ quality: 92, chromaSubsampling: "4:4:4" }).toBuffer();
  return image.png({ compressionLevel: 9 }).toBuffer();
}

/** Turns one product photograph into one finished, square AVALON catalogue image. */
export async function createCatalogueImage({ photo, lightPart, ...input }: CatalogueImageInput): Promise<Buffer> {
  return renderCatalogueImage(await isolateProduct(photo, { lightPart }), input);
}
