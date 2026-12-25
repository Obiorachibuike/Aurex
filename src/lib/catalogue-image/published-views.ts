import fs from "node:fs";
import path from "node:path";

export type PublishedProductImages = { title: string; views: { file: string; specs: string[] }[] };

/** Reviewed catalogue views, keyed by SKU. See docs/PRODUCT_IMAGE_STANDARD.md. */
export function readPublishedImages(root = process.cwd()): Record<string, PublishedProductImages> {
  return JSON.parse(fs.readFileSync(path.join(root, "data", "catalogue-images.json"), "utf8")) as Record<string, PublishedProductImages>;
}

/**
 * Public URLs to show for a SKU. A reviewed SKU shows only its approved views,
 * so an image of a different-looking part is never published; a SKU that has
 * not been reviewed keeps every image in its folder, except images still waiting
 * for approval (`…-AVALON.webp`, see /admin/products/images).
 */
export function publishedImageUrls(sku: string, reviewed = readPublishedImages(), root = process.cwd()): string[] {
  const dir = path.join(root, "public", "products", sku);
  if (!fs.existsSync(dir)) return [];
  const available = fs.readdirSync(dir).filter((f) => /\.(png|jpe?g|webp)$/i.test(f)).sort();
  const files = reviewed[sku] ? reviewed[sku].views.map((v) => v.file).filter((f) => available.includes(f)) : available.filter((f) => !f.endsWith("-AVALON.webp"));
  return files.map((f) => `/products/${sku}/${f}`);
}
