import sharp from "sharp";
import { AppError } from "@/lib/errors";

type Region = [left: number, top: number, right: number, bottom: number];

const parseRegion = (value: string): Region => {
  const n = value.split(",").map(Number);
  if (n.length !== 4 || n.some((v) => !Number.isFinite(v) || v < 0 || v > 1) || n[0]! >= n[2]! || n[1]! >= n[3]!) {
    throw new AppError(`Invalid photo region "${value}". Use left,top,right,bottom as fractions from 0 to 1.`, "CATALOGUE_REGION_INVALID", 400);
  }
  return n as Region;
};

/**
 * Trims a supplier photo down to the part before it is cut out.
 *
 * `regions` is a `;`-separated list. `l,t,r,b` keeps only that area; `x:l,t,r,b`
 * covers an area (a seller's caption or a free tool) with the photo's own
 * backdrop colour. All values are fractions of the original photo. The part
 * itself is never altered.
 */
export async function trimSourcePhoto(photo: Buffer, regions = ""): Promise<Buffer> {
  const entries = regions.split(";").map((r) => r.trim()).filter(Boolean);
  if (!entries.length) return photo;
  const upright = await sharp(photo).rotate().toBuffer();
  const { width, height } = await sharp(upright).metadata();
  const box = ([l, t, r, b]: Region) => ({ left: Math.round(l * width), top: Math.round(t * height), width: Math.round((r - l) * width), height: Math.round((b - t) * height) });
  const covers = entries.filter((e) => e.startsWith("x:")).map((e) => box(parseRegion(e.slice(2))));
  const keep = entries.find((e) => !e.startsWith("x:"));

  let image = upright;
  if (covers.length) {
    const backdrop = await backdropColour(upright, keep ? box(parseRegion(keep)) : undefined);
    image = await sharp(upright)
      .composite(covers.map((c) => ({ input: { create: { width: c.width, height: c.height, channels: 3 as const, background: backdrop } }, left: c.left, top: c.top })))
      .png()
      .toBuffer();
  }
  if (keep) image = await sharp(image).extract(box(parseRegion(keep))).png().toBuffer();
  return image;
}

/** Median colour around the edge of the kept area. */
async function backdropColour(photo: Buffer, area?: { left: number; top: number; width: number; height: number }) {
  const base = sharp(photo).flatten({ background: "#ffffff" });
  const { data, info } = await (area ? base.extract(area) : base).toColourspace("srgb").removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const channels: number[][] = [[], [], []];
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x += y === 0 || y === info.height - 1 ? 1 : Math.max(1, info.width - 1)) {
      const i = (y * info.width + x) * 3;
      for (let c = 0; c < 3; c++) channels[c]!.push(data[i + c]!);
    }
  }
  const [r, g, b] = channels.map((v) => v.sort((a, z) => a - z)[v.length >> 1]!);
  return { r: r!, g: g!, b: b! };
}
