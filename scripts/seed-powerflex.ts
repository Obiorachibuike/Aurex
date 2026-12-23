/**
 * Seed Power Flex Cable products and all separate 1:1 product view images into Avalon.
 *
 * Usage (once images are ready in public/products/<SKU>/):
 *   npx tsx scripts/seed-powerflex.ts [path/to/Power_Price_List.csv]
 *
 * For every product in the CSV, this script:
 *   1. Ensures the "Power Flex Cables" category and brand rows exist.
 *   2. Upserts the product and its default variant (retailPrice from CSV).
 *   3. Scans public/products/<SKU>/ and inserts EVERY view image as its own
 *      separate product_images row (never collapsed), ordered by filename.
 */
import "./load-env";
import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { db } from "../src/db";
import { brands, categories, productImages, products, productVariants } from "../src/db/schema";

const DEFAULT_CSV_CANDIDATES = [
  process.argv[2],
  path.join(process.cwd(), "data", "Power_Price_List.csv"),
  "/tmp/arena-coding-uploads/Power_Price_List.csv",
].filter((p): p is string => Boolean(p));

const BRAND_MAP: Record<string, string> = {
  CY: "CY",
  HW: "Huawei",
  OP: "OPPO",
  RM: "Realme",
  S: "Samsung",
  VO: "Vivo",
  XM: "Xiaomi",
};

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      out.push(cur);
      cur = "";
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

async function ensureCategory() {
  const slug = "power-flex-cables";
  const [existing] = await db.select().from(categories).where(eq(categories.slug, slug)).limit(1);
  if (existing) return existing;
  const [created] = await db
    .insert(categories)
    .values({
      name: "Power Flex Cables",
      slug,
      description: "Replacement power and volume button flex cables.",
      keywords: ["power flex", "power button", "volume flex", "flex cable"],
      skuPrefix: "PWR",
      isActive: true,
    })
    .returning();
  if (!created) throw new Error("Insert returned no row");
  return created;
}

async function ensureBrand(name: string) {
  const slug = slugify(name);
  const [existing] = await db.select().from(brands).where(eq(brands.slug, slug)).limit(1);
  if (existing) return existing;
  const [created] = await db
    .insert(brands)
    .values({
      name,
      slug,
      isActive: true,
    })
    .returning();
  if (!created) throw new Error("Insert returned no row");
  return created;
}

function getProductViewImages(sku: string): string[] {
  const dir = path.join(process.cwd(), "public", "products", sku);
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => /\.(png|jpe?g|webp)$/i.test(f))
    .sort()
    .map((f) => `/products/${sku}/${f}`);
}

async function main() {
  const csvPath = DEFAULT_CSV_CANDIDATES.find((p) => fs.existsSync(p));
  if (!csvPath) {
    throw new Error(
      `Power_Price_List.csv not found. Pass it as an argument: npx tsx scripts/seed-powerflex.ts <path>`,
    );
  }

  console.log(`Reading products from: ${csvPath}`);
  const lines = fs.readFileSync(csvPath, "utf8").trim().split(/\r?\n/);
  const category = await ensureCategory();
  const brandCache = new Map<string, Awaited<ReturnType<typeof ensureBrand>>>();
  const seenSku = new Set<string>();

  let seededProducts = 0;
  let seededImages = 0;

  for (const line of lines.slice(1)) {
    if (!line.trim()) continue;
    const [brandCode = "", , model = "", network, note, priceRaw] = parseCsvLine(line);
    const cleanModel = model.replace(/\s+power$/i, "").trim();
    const brandName = BRAND_MAP[brandCode] || brandCode;
    const name = `${cleanModel} Power Flex Cable`;
    const price = Math.max(1, Math.round(Number(priceRaw) || 0));

    const slugPart = `${brandCode}-${cleanModel}`
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    let sku = `AVL-PWR-${slugPart}`;
    let n = 2;
    while (seenSku.has(sku)) {
      sku = `AVL-PWR-${slugPart}-${n++}`;
    }
    seenSku.add(sku);

    let brand = brandCache.get(brandName);
    if (!brand) {
      brand = await ensureBrand(brandName);
      brandCache.set(brandName, brand);
    }

    const specs: Record<string, string> = {
      "Part Type": "Power Flex Cable",
      Model: cleanModel,
      ...(network ? { Network: network } : {}),
      ...(note ? { Note: note } : {}),
    };

    const productSlug = slugify(sku);
    let [product] = await db.select().from(products).where(eq(products.slug, productSlug)).limit(1);

    if (!product) {
      [product] = await db
        .insert(products)
        .values({
          name,
          slug: productSlug,
          description: Object.entries(specs)
            .map(([k, v]) => `${k}: ${v}`)
            .join(" | "),
          categoryId: category.id,
          brandId: brand.id,
          specs,
          status: "ACTIVE",
          isUniversal: false,
          isDemo: false,
        })
        .returning();
    } else {
      [product] = await db
        .update(products)
        .set({ name, specs, brandId: brand.id, categoryId: category.id, status: "ACTIVE" })
        .where(eq(products.id, product.id))
        .returning();
    }
    if (!product) throw new Error(`Could not save product ${sku}`);

    const [existingVariant] = await db
      .select()
      .from(productVariants)
      .where(eq(productVariants.sku, sku))
      .limit(1);

    if (!existingVariant) {
      await db.insert(productVariants).values({
        productId: product.id,
        sku,
        name: "Standard",
        retailPrice: price,
        isDefault: true,
        isActive: true,
      });
    } else {
      await db
        .update(productVariants)
        .set({ retailPrice: price, isActive: true })
        .where(eq(productVariants.id, existingVariant.id));
    }

    const imageUrls = getProductViewImages(sku);
    if (imageUrls.length > 0) {
      await db.delete(productImages).where(eq(productImages.productId, product.id));
      await db.insert(productImages).values(
        imageUrls.map((url, idx) => ({
          productId: product.id,
          url,
          alt: `${name} - View ${idx + 1}`,
          sortOrder: idx,
        })),
      );
      seededImages += imageUrls.length;
    }

    seededProducts++;
  }

  console.log(`Seed complete: ${seededProducts} products, ${seededImages} separate view images.`);
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
