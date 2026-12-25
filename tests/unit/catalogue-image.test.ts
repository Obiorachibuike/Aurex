import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { createCatalogueImage, LAYOUT, placeProduct } from "@/lib/catalogue-image/compose";
import { isolateProduct, PHOTO_BACKGROUND_CODE } from "@/lib/catalogue-image/isolate";
import { publishedImageUrls, readPublishedImages } from "@/lib/catalogue-image/published-views";
import { formatSpecs, parseSpecLine, suggestSpecs } from "@/lib/catalogue-image/spec-line";

const photo = (background: string, product: string, box = { left: 200, top: 260, width: 400, height: 120 }) =>
  sharp({ create: { width: 800, height: 640, channels: 3, background } })
    .composite([{ input: { create: { width: box.width, height: box.height, channels: 3, background: product } }, left: box.left, top: box.top }])
    .png()
    .toBuffer();

describe("specification bar", () => {
  it("cleans, de-duplicates and caps details", () => {
    expect(parseSpecLine("A037F • with frame | Black; a037f • 4G • extra")).toEqual(["A037F", "WITH FRAME", "BLACK", "4G"]);
    expect(formatSpecs(["", "  "])).toEqual([]);
  });
  it("suggests only supplied identification details", () => {
    expect(suggestSpecs([{ key: "Colour", value: "Black" }, { key: "Frame", value: "No" }, { key: "Model number", value: "A037F" }, { key: "Box contents", value: "1 piece" }, { key: "Voltage", value: "" }])).toEqual(["A037F", "WITHOUT FRAME", "BLACK"]);
  });
});

describe("product isolation", () => {
  it("keeps the complete product and its proportions", async () => {
    const cut = await isolateProduct(await photo("#f4f4f4", "#b06010"));
    expect(Math.abs(cut.width - 400)).toBeLessThanOrEqual(4);
    expect(Math.abs(cut.height - 120)).toBeLessThanOrEqual(4);
  });
  it("rejects backgrounds it cannot separate reliably", async () => {
    await expect(isolateProduct(await photo("#101010", "#b06010"))).rejects.toMatchObject({ code: PHOTO_BACKGROUND_CODE });
    await expect(isolateProduct(await photo("#ffffff", "#ffffff"))).rejects.toMatchObject({ code: PHOTO_BACKGROUND_CODE });
  });
});

describe("catalogue layout", () => {
  it("never stretches the product or lets it leave its area", () => {
    for (const [w, h] of [[400, 120], [90, 900], [1800, 1800], [20, 20]] as const) {
      const at = placeProduct(w, h, 1024);
      expect(Math.abs(at.width / at.height - w / h) / (w / h)).toBeLessThan(0.03);
      expect(at.top).toBeGreaterThanOrEqual(LAYOUT.bar.y + LAYOUT.bar.height);
      expect(at.top + at.height).toBeLessThanOrEqual(LAYOUT.watermark.y);
    }
  });
  it("renders a square white image with the black bar, product and gold watermark", async () => {
    const out = await createCatalogueImage({ photo: await photo("#ffffff", "#b06010"), title: "Test part", specs: ["A037F"], size: 1024 });
    const { data, info } = await sharp(out).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    expect([info.width, info.height]).toEqual([1024, 1024]);
    const at = (x: number, y: number) => [...data.subarray((y * 1024 + x) * 3, (y * 1024 + x) * 3 + 3)];
    expect(at(4, 4)).toEqual([255, 255, 255]);
    expect(at(1019, 1019)).toEqual([255, 255, 255]);
    expect(at(120, 157)).toEqual([0, 0, 0]);
    expect(at(512, 545)).toEqual([0xb0, 0x60, 0x10]);
    let gold = 0;
    for (let y = LAYOUT.watermark.y; y < 996; y++) for (let x = LAYOUT.watermark.x; x < 992; x++) { const [r, , b] = at(x, y) as [number, number, number]; if (r - b > 80) gold++; }
    expect(gold).toBeGreaterThan(1000);
  });
  it("needs a product name and a readable bar", async () => {
    const source = await photo("#ffffff", "#b06010");
    await expect(createCatalogueImage({ photo: source, title: "  " })).rejects.toMatchObject({ code: "CATALOGUE_TITLE_REQUIRED" });
    await expect(createCatalogueImage({ photo: source, title: "Part", specs: ["W".repeat(40), "M".repeat(40), "Q".repeat(40)] })).rejects.toMatchObject({ code: "CATALOGUE_SPECS_TOO_LONG" });
  });
});

describe("published product images", () => {
  const reviewed = readPublishedImages();
  it("lists only existing square images in the standard size, main view first", async () => {
    for (const [sku, product] of Object.entries(reviewed)) {
      expect(product.views[0]!.file).toBe("view-1-full-front.png");
      for (const { file } of product.views) {
        const meta = await sharp(path.join("public", "products", sku, file)).metadata();
        expect([sku, file, meta.width, meta.height]).toEqual([sku, file, 1600, 1600]);
      }
      expect(publishedImageUrls(sku, reviewed)).toHaveLength(product.views.length);
    }
  });
  it("covers every bundled product folder, apart from images waiting for approval", () => {
    const published = fs.readdirSync("public/products").filter((sku) => fs.readdirSync(path.join("public", "products", sku)).some((f) => !f.endsWith("-AVALON.webp")));
    expect(published.sort()).toEqual(Object.keys(reviewed).sort());
  });
});
