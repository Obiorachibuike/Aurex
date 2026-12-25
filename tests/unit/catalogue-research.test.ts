import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { isolateProduct } from "@/lib/catalogue-image/isolate";
import { publishedImageUrls } from "@/lib/catalogue-image/published-views";
import { csvRecords, outputFileName, readPicks, readProgress, readSourcePhoto, toCsv } from "@/lib/catalogue-image/research";
import { trimSourcePhoto } from "@/lib/catalogue-image/source-photo";

const canvas = (background: string, parts: { color: string; left: number; top: number; width: number; height: number }[]) =>
  sharp({ create: { width: 400, height: 200, channels: 3, background } })
    .composite(parts.map((p) => ({ input: { create: { width: p.width, height: p.height, channels: 3 as const, background: p.color } }, left: p.left, top: p.top })))
    .png()
    .toBuffer();

describe("source photo trimming", () => {
  it("keeps the chosen area and covers others with the backdrop colour", async () => {
    const photo = await canvas("#fafafa", [{ color: "#b06010", left: 40, top: 80, width: 100, height: 40 }, { color: "#0000ff", left: 300, top: 20, width: 60, height: 60 }]);
    const kept = await sharp(await trimSourcePhoto(photo, "0,0,0.5,1")).metadata();
    expect([kept.width, kept.height]).toEqual([200, 200]);
    const { data } = await sharp(await trimSourcePhoto(photo, "x:0.7,0,1,0.5")).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const at = (x: number, y: number) => [...data.subarray((y * 400 + x) * 3, (y * 400 + x) * 3 + 3)];
    expect(at(330, 50)).toEqual([0xfa, 0xfa, 0xfa]);
    expect(at(90, 100)).toEqual([0xb0, 0x60, 0x10]);
  });
  it("rejects malformed areas and leaves photos alone when none are given", async () => {
    const photo = await canvas("#ffffff", []);
    expect(await trimSourcePhoto(photo, "")).toBe(photo);
    await expect(trimSourcePhoto(photo, "0.5,0,0.2,1")).rejects.toMatchObject({ code: "CATALOGUE_REGION_INVALID" });
  });
});

it("keeps pale parts whole when the photo is marked as a light part", async () => {
  const photo = await canvas("#ffffff", [{ color: "#303030", left: 60, top: 80, width: 40, height: 40 }, { color: "#f3f3f6", left: 100, top: 80, width: 220, height: 40 }]);
  expect((await isolateProduct(photo)).width).toBeLessThan(60);
  expect((await isolateProduct(photo, { lightPart: true })).width).toBeGreaterThan(250);
});

describe("researched image list", () => {
  it("names files safely and keeps a plus sign distinct", () => {
    expect(outputFileName("ITEL P40+ Power Flex Cable")).toBe("itel-p40-plus-power-flex-cable-AVALON.webp");
    expect(outputFileName("ITEL P40 Power Flex Cable")).toBe("itel-p40-power-flex-cable-AVALON.webp");
  });
  it("round-trips CSV cells with commas, quotes and line breaks", () => {
    const rows = [{ a: 'one, "two"', b: "x\ny" }, { a: "", b: "z" }];
    expect(csvRecords(toCsv(["a", "b"], rows))).toEqual(rows);
  });
  it("covers every product once, with a file and source behind each finished image", () => {
    const list = csvRecords(fs.readFileSync("data/avalon-powerflex-import.csv", "utf8"));
    const progress = readProgress();
    expect(progress.map((r) => r.sku)).toEqual(list.map((r) => r.sku));
    const made = progress.filter((r) => r.generation === "generated");
    expect(made.length).toBe(readPicks().length);
    for (const row of made) {
      expect(fs.existsSync(path.join("public", row.outputFile)), row.outputFile).toBe(true);
      expect(row.sourceUrl, row.sku).toMatch(/^https:\/\//);
      expect(readSourcePhoto(row.sourceFile), row.sku).not.toBeNull();
    }
    expect(new Set(made.map((r) => r.outputFile)).size).toBe(made.length);
  });
  it("never publishes an image that is waiting for approval, or reads outside the photo folder", () => {
    expect(publishedImageUrls("AVL-PWR-CY-BA2")).toEqual([]);
    expect(readSourcePhoto("../../package.json")).toBeNull();
  });
});
