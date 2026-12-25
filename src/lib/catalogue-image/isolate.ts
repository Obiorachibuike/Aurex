import sharp from "sharp";
import { AppError } from "@/lib/errors";

/** A product cut out of its photograph: straight RGBA pixels cropped to the product's bounds. */
export type Cutout = { data: Buffer; width: number; height: number };

const MAX_WORKING_SIZE = 1800;
/** How far a pixel's hue may drift from the backdrop (shadows change brightness, not hue). */
const CHROMA_TOLERANCE = 24;
/** Largest brightness step between neighbours that still counts as smooth backdrop/shadow. */
const STEP_TOLERANCE = 6;
/** Largest brightness range within an edge window; anything steeper is treated as the product's outline. */
const EDGE_RANGE = 24;
const EDGE_RADIUS = 2;
/** Below this fraction of the backdrop's brightness a pixel may be a dark product surface, so edges block the fill. */
const DEEP_SHADOW = 0.55;
/** Nothing darker than this is ever treated as shadow. */
const DARKEST_SHADOW = 0.3;
const MIN_PLAIN_BORDER = 0.85;

export const PHOTO_BACKGROUND_CODE = "PHOTO_BACKGROUND_NOT_PLAIN";

const backgroundError = (message: string) =>
  new AppError(message, PHOTO_BACKGROUND_CODE, 422, undefined, {
    description: message,
    action: "Retake the photo with the complete part on a plain white or light surface, leaving clear space on every side.",
  });

/**
 * `lightPart` is for white or silver parts on a clean white backdrop: only pixels that match the
 * backdrop almost exactly are cleared, so pale surfaces of the part are not mistaken for it.
 */
export type IsolateOptions = { lightPart?: boolean };
const LIGHT_PART_TOLERANCE = 5;

const median = (values: number[]) => values.sort((a, b) => a - b)[values.length >> 1]!;

/**
 * Separates the product from a plain, light backdrop.
 *
 * This is pure segmentation: nothing is redrawn (at most an off-white backdrop's
 * slight tint is balanced out), so markings, connectors and component
 * layouts stay exactly as photographed. A photo that cannot be separated
 * reliably is rejected rather than guessed at.
 */
export async function isolateProduct(photo: Buffer, { lightPart = false }: IsolateOptions = {}): Promise<Cutout> {
  const { data, info } = await sharp(photo, { limitInputPixels: 60_000_000 })
    .rotate()
    .resize({ width: MAX_WORKING_SIZE, height: MAX_WORKING_SIZE, fit: "inside", withoutEnlargement: true })
    .toColourspace("srgb")
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const { width, height } = info;
  const total = width * height;

  // Already cut out (for example a transparent PNG): keep the supplied transparency.
  let transparent = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i]! < 16) transparent++;
  if (transparent > total * 0.02) return cropToProduct(data, width, height);

  // Classify on a lightly blurred copy so sensor noise and JPEG artefacts do not stop the fill.
  const soft = await sharp(data, { raw: { width, height, channels: 4 } }).removeAlpha().blur(1).raw().toBuffer();
  const ring = Math.max(2, Math.round(Math.min(width, height) * 0.015));
  const samples: number[] = [];
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      if (x < ring || y < ring || x >= width - ring || y >= height - ring) samples.push((y * width + x) * 3);
    }
  }
  const bg = [0, 1, 2].map((c) => median(samples.map((i) => soft[i + c]!))) as [number, number, number];
  const luma = (i: number) => (soft[i]! * 2 + soft[i + 1]! * 5 + soft[i + 2]!) / 8;
  const bgLuma = (bg[0] * 2 + bg[1] * 5 + bg[2]) / 8;
  const chroma = (i: number) => {
    const scale = luma(i) / Math.max(bgLuma, 1);
    return Math.max(Math.abs(soft[i]! - soft[i + 1]! - (bg[0] - bg[1]) * scale), Math.abs(soft[i + 1]! - soft[i + 2]! - (bg[1] - bg[2]) * scale));
  };
  if (bgLuma < 120) throw backgroundError("The photo background is too dark to separate the part accurately.");
  const plain = samples.filter((i) => chroma(i) < CHROMA_TOLERANCE && Math.abs(luma(i) - bgLuma) < 45).length / samples.length;
  if (plain < MIN_PLAIN_BORDER) throw backgroundError("The part touches the photo edge, or the background is not plain enough to separate it accurately.");

  // Flood the backdrop inwards from the edges, following smooth changes (including soft shadows)
  // and stopping at the product's outline. Around dark pixels the outline is measured over a small
  // window, giving a barrier several pixels thick, so the fill cannot seep through one faint spot
  // into a smooth dark housing.
  const edge = edgeMask(soft, width, height);
  const background = new Uint8Array(total);
  const queue = new Int32Array(total);
  let head = 0;
  let tail = 0;
  const visit = (p: number, from: number) => {
    if (background[p]) return;
    const i = p * 3;
    const level = luma(i) / bgLuma;
    if (lightPart && Math.max(Math.abs(soft[i]! - bg[0]), Math.abs(soft[i + 1]! - bg[1]), Math.abs(soft[i + 2]! - bg[2])) > LIGHT_PART_TOLERANCE) return;
    if (chroma(i) > CHROMA_TOLERANCE || level < DARKEST_SHADOW || (level < DEEP_SHADOW && edge[p])) return;
    if (from >= 0) {
      const f = from * 3;
      if (Math.max(Math.abs(soft[i]! - soft[f]!), Math.abs(soft[i + 1]! - soft[f + 1]!), Math.abs(soft[i + 2]! - soft[f + 2]!)) > STEP_TOLERANCE) return;
    } else if (Math.abs(luma(i) - bgLuma) > 45) return;
    background[p] = 1;
    queue[tail++] = p;
  };
  const drain = () => {
    while (head < tail) {
      const p = queue[head++]!;
      const x = p % width;
      if (x > 0) visit(p - 1, p);
      if (x < width - 1) visit(p + 1, p);
      if (p >= width) visit(p - width, p);
      if (p < total - width) visit(p + width, p);
    }
  };
  for (let x = 0; x < width; x++) { visit(x, -1); visit(total - 1 - x, -1); }
  for (let y = 0; y < height; y++) { visit(y * width, -1); visit(y * width + width - 1, -1); }
  drain();

  // On a tinted backdrop, also clear it from screw holes and enclosed loops. A near-white backdrop
  // needs no such step, and skipping it guarantees white parts of the product are never punched out.
  if (Math.min(...bg) < 238) {
    for (let p = 0; p < total; p++) {
      const i = p * 3;
      if (!background[p] && Math.abs(soft[i]! - bg[0]) < 7 && Math.abs(soft[i + 1]! - bg[1]) < 7 && Math.abs(soft[i + 2]! - bg[2]) < 7) visit(p, p);
    }
    drain();
  }

  // Balance an off-white backdrop to true white, so any of it still visible inside a coil or loop
  // matches the canvas instead of showing as a grey patch.
  if (Math.min(...bg) >= 238) {
    for (let p = 0; p < total; p++) for (let c = 0; c < 3; c++) data[p * 4 + c] = Math.min(255, Math.round((data[p * 4 + c]! * 255) / bg[c]!));
  }

  removeSpecks(background, width, height);
  const mask = Buffer.alloc(total);
  let kept = 0;
  for (let p = 0; p < total; p++) if (!background[p]) { mask[p] = 255; kept++; }
  if (kept < total * 0.002) throw backgroundError("No product could be found against the background.");

  // Pull the outline in slightly and feather it so no fringe of the old backdrop remains.
  const feathered = await sharp(mask, { raw: { width, height, channels: 1 } }).blur(1.1).toColourspace("b-w").raw().toBuffer();
  for (let p = 0; p < total; p++) data[p * 4 + 3] = background[p] ? 0 : Math.max(0, Math.min(255, Math.round((feathered[p]! - 110) * 1.9)));
  return cropToProduct(data, width, height);
}

/** Marks pixels whose neighbourhood spans more brightness than a smooth backdrop would (separable min/max filter). */
function edgeMask(soft: Buffer, width: number, height: number): Uint8Array {
  const total = width * height;
  const level = new Uint8Array(total);
  for (let p = 0; p < total; p++) level[p] = (soft[p * 3]! * 2 + soft[p * 3 + 1]! * 5 + soft[p * 3 + 2]!) >> 3;
  const low = new Uint8Array(total);
  const high = new Uint8Array(total);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let lo = 255, hi = 0;
      for (let k = Math.max(0, x - EDGE_RADIUS); k <= Math.min(width - 1, x + EDGE_RADIUS); k++) {
        const v = level[y * width + k]!;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      low[y * width + x] = lo;
      high[y * width + x] = hi;
    }
  }
  const edge = new Uint8Array(total);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let lo = 255, hi = 0;
      for (let k = Math.max(0, y - EDGE_RADIUS); k <= Math.min(height - 1, y + EDGE_RADIUS); k++) {
        const p = k * width + x;
        if (low[p]! < lo) lo = low[p]!;
        if (high[p]! > hi) hi = high[p]!;
      }
      if (hi - lo > EDGE_RANGE) edge[y * width + x] = 1;
    }
  }
  return edge;
}

/** Drops dust and stray noise; genuinely separate pieces of a multi-part product are far larger and stay. */
function removeSpecks(background: Uint8Array, width: number, height: number) {
  const total = width * height;
  const minimum = Math.max(24, total * 0.00025);
  const seen = new Uint8Array(total);
  const stack: number[] = [];
  for (let start = 0; start < total; start++) {
    if (background[start] || seen[start]) continue;
    const members: number[] = [];
    seen[start] = 1;
    stack.push(start);
    while (stack.length) {
      const p = stack.pop()!;
      members.push(p);
      const x = p % width;
      for (const n of [x > 0 ? p - 1 : -1, x < width - 1 ? p + 1 : -1, p - width, p + width]) {
        if (n >= 0 && n < total && !background[n] && !seen[n]) { seen[n] = 1; stack.push(n); }
      }
    }
    if (members.length < minimum) for (const p of members) background[p] = 1;
  }
}

async function cropToProduct(data: Buffer, width: number, height: number): Promise<Cutout> {
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3]! < 16) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  if (right < left) throw backgroundError("No product could be found in the photo.");
  const region = { left, top, width: right - left + 1, height: bottom - top + 1 };
  const out = await sharp(data, { raw: { width, height, channels: 4 } }).extract(region).raw().toBuffer();
  return { data: out, width: region.width, height: region.height };
}
