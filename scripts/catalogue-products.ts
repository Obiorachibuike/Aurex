/**
 * Fills in complete product pages for the researched Power Flex catalogue.
 *
 * Usage:
 *   npx tsx scripts/catalogue-products.ts                  # dry run: prints the plan, writes nothing
 *   npx tsx scripts/catalogue-products.ts --apply          # creates/updates the products in DATABASE_URL
 *   npx tsx scripts/catalogue-products.ts --apply --fix-existing   # also repairs the 24 already-seeded products
 *   npx tsx scripts/catalogue-products.ts --csv            # writes data/catalogue-import/ CSVs for Admin › Products › Import
 *
 * Flags:
 *   --approve-images   publish each generated AVALON image through the staff review workflow (audited)
 *   --stock N          opening stock per product (default 20)
 *   --admin EMAIL      staff account recorded as approving the images (default: the first super_admin/admin)
 *
 * Everything written here is derived from data the repository already holds:
 *   - data/catalogue-research/picks.tsv   researched title, specs, source URL, verdict and note
 *   - data/avalon-powerflex-import.csv     retail price in Naira
 *   - data/catalogue-research/progress.csv the generated image for each SKU
 * See docs/PRODUCT_IMAGE_STANDARD.md.
 *
 * Brand comes from the researched title, never from the SKU prefix: the prefix is not a
 * brand code (AVL-PWR-OP-* holds OPPO, Tecno, Infinix, Redmi and itel parts).
 */
import "./load-env";
import fs from "node:fs";
import path from "node:path";
import { and, eq, isNull } from "drizzle-orm";
import { closeDb, db } from "../src/db";
import { brands, categories, deviceModels, inventory, productCompatibility, productVariants, products, users } from "../src/db/schema";
import { csvRecords, readPicks, readProgress, toCsv, type PhotoPick } from "../src/lib/catalogue-image/research";
import { parseMoney, slugify, titleCase } from "../src/lib/utils";
import { decideCatalogueImage } from "../src/services/catalogue-images";
import { seedOpeningMovementTx } from "../src/services/inventory-ledger";

/** Shop convention for this category — the same values the existing catalogue uses. Change here and re-run. */
const QUALITY_GRADE = "Original";
const WARRANTY_MONTHS = 3;

const PRICE_LIST = "data/avalon-powerflex-import.csv";
const CSV_OUT_DIR = "data/catalogue-import";

/**
 * The two catalogue rows whose researched title carries no brand. The brand is taken from the
 * research note recorded against that row, not guessed.
 */
const BRAND_FROM_NOTE: Record<string, { brand: string; device: string }> = {
  "AVL-PWR-CY-P33": { brand: "itel", device: "P33+" },
  "AVL-PWR-CY-X50P-5G": { brand: "Vivo", device: "X50 Pro 5G" },
};

/** Names that carry an obvious brand word, for the products seeded before this script existed. */
const NAME_BRAND_OVERRIDES: [RegExp, string][] = [
  [/^ITEL\b/i, "itel"],
  [/^RMI\b/i, "Redmi"],
  [/^REDMI\b/i, "Redmi"],
  [/^VIVO\b/i, "Vivo"],
  [/^HUAWEI\b/i, "Huawei"],
  [/^TECNO\b/i, "Tecno"],
  [/^INFINIX\b/i, "Infinix"],
  [/^OPPO\b/i, "OPPO"],
  [/^SAMSUNG\b/i, "Samsung"],
  [/^REALME\b/i, "Realme"],
  [/^XIAOMI\b/i, "Xiaomi"],
];

type Planned = {
  sku: string;
  name: string;
  brandName: string;
  deviceLabel: string;
  deviceName: string;
  modelCode: string | null;
  description: string;
  specs: Record<string, string>;
  priceKobo: number | null;
  verdict: "verified" | "uncertain";
  note: string;
  sourceUrl: string;
  imageUrl: string | null;
  warrantyInfo: string;
};

const BRAND_WORDS = new Map(
  [
    "Samsung", "Tecno", "Infinix", "itel", "OPPO", "Vivo", "Huawei", "Redmi", "Xiaomi", "Realme", "Honor", "Nokia", "Gionee", "Lenovo", "Motorola", "Sony", "TCL", "ZTE", "ASUS", "OnePlus", "Google Pixel", "Nothing", "POCO",
  ].map((b) => [b.toLowerCase(), b]),
);

/** "SAMSUNG GALAXY A01 POWER FLEX" → brand "Samsung", device "Galaxy A01". */
function readTitle(pick: PhotoPick): { brandName: string; device: string } {
  const override = BRAND_FROM_NOTE[pick.sku];
  if (override) return { brandName: override.brand, device: override.device };
  const words = pick.title.trim().split(/\s+/);
  const first = (words[0] ?? "").toLowerCase();
  const brandName = BRAND_WORDS.get(first);
  if (!brandName) throw new Error(`No brand in the researched title for ${pick.sku}: "${pick.title}"`);
  const device = words.slice(1).join(" ").replace(/\bPOWER\s+FLEX\b/i, "").replace(/\s+/g, " ").trim();
  return { brandName, device: device || (words[1] ?? "").trim() };
}

/** A token is treated as a manufacturer model code when it mixes letters and digits, e.g. SM-A015, BA2, X6532. */
const looksLikeCode = (t: string) => /[a-z]/i.test(t) && /\d/.test(t);

/**
 * "GALAXY A02S CORE" → "Galaxy A02S Core". Words made only of letters are title-cased.
 * Tokens containing digits keep their digits and any short code prefix exactly as the
 * catalogue writes them (BA2, KI5K, SM-A015, A02S, X6532 are never turned into Ba2 or
 * Ki5k), but a long leading word is still capitalised normally: RENO4 → Reno4.
 */
const smartCase = (s: string) =>
  s
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => {
      if (!/\d/.test(w)) return titleCase(w);
      const lead = /^[A-Za-z]+/.exec(w)?.[0] ?? "";
      return lead.length >= 3 ? titleCase(lead) + w.slice(lead.length) : w;
    })
    .join(" ");

function plan(pick: PhotoPick, priceBySku: Map<string, number | null>, imageBySku: Map<string, string>): Planned {
  const { brandName, device } = readTitle(pick);
  const tokens = pick.specs.split("|").map((s) => s.trim()).filter(Boolean);
  const codeToken = tokens.find(looksLikeCode) ?? null;
  const modelCode = codeToken ?? (looksLikeCode(device.split(/\s+/)[0] ?? "") && !/\s/.test(device) ? device : null);
  const hasVolume = tokens.some((t) => /volume/i.test(t)) || /power\s*&\s*volume/i.test(pick.specs);
  const functions = hasVolume ? "power and volume button" : "power button";
  const deviceLabel = `${brandName} ${smartCase(device)}`.replace(/\s+/g, " ").trim();
  const name = `${deviceLabel} Power Flex Cable`.replace(/\s+/g, " ").trim();

  const specs: Record<string, string> = {
    "Part Type": "Power Flex Cable",
    Fits: deviceLabel,
    ...(modelCode ? { Model: modelCode } : {}),
    Function: hasVolume ? "Power and volume buttons" : "Power button",
    Fitment: pick.verdict === "verified" ? "Confirmed from supplier listings" : "Not fully confirmed",
  };

  const description = [
    `Replacement ${functions} flex cable for the ${deviceLabel}.`,
    modelCode ? `Catalogue model code ${modelCode}.` : "",
    pick.verdict === "verified"
      ? "Fitment confirmed against supplier listings for this exact part."
      : `Fitment is not fully confirmed: ${pick.note.replace(/\.$/, "")}.`,
    "Check your exact model in Settings → About phone before ordering, and compare the connector and switch layout with your original part.",
  ]
    .filter(Boolean)
    .join(" ");

  return {
    sku: pick.sku,
    name,
    brandName,
    deviceLabel,
    deviceName: smartCase(device),
    modelCode,
    description,
    specs,
    priceKobo: priceBySku.get(pick.sku) ?? null,
    verdict: pick.verdict,
    note: pick.note,
    sourceUrl: pick.url,
    imageUrl: imageBySku.get(pick.sku) ?? null,
    warrantyInfo: `${WARRANTY_MONTHS}-month warranty against manufacturing defects. Physical and liquid damage are not covered.`,
  };
}

async function ensureBrand(name: string, cache: Map<string, string>): Promise<string> {
  const key = name.toLowerCase();
  const hit = cache.get(key);
  if (hit) return hit;
  const slug = slugify(name);
  const [existing] = await db.select({ id: brands.id }).from(brands).where(eq(brands.slug, slug)).limit(1);
  const id = existing?.id ?? (await db.insert(brands).values({ name, slug, isActive: true }).returning({ id: brands.id }))[0]!.id;
  cache.set(key, id);
  return id;
}

/** Canonical device model, created when the catalogue knows a phone the store has not listed yet. */
async function ensureDeviceModel(brandId: string, brandName: string, device: string, modelCode: string | null, cache: Map<string, string>): Promise<string> {
  const name = device.replace(new RegExp(`^${brandName}\\s+`, "i"), "").trim();
  const slug = slugify(`${brandName} ${name}`);
  const hit = cache.get(slug);
  if (hit) return hit;
  const [existing] = await db.select({ id: deviceModels.id, name: deviceModels.name, modelNumbers: deviceModels.modelNumbers }).from(deviceModels).where(eq(deviceModels.slug, slug)).limit(1);
  if (existing) {
    const set: Partial<typeof deviceModels.$inferInsert> = {};
    // A re-run repairs a name written in catalogue capitals (e.g. "GALAXY A01" → "Galaxy A01").
    if (existing.name !== name) set.name = name;
    if (modelCode && !existing.modelNumbers.includes(modelCode)) set.modelNumbers = [...existing.modelNumbers, modelCode];
    if (Object.keys(set).length) await db.update(deviceModels).set(set).where(eq(deviceModels.id, existing.id));
    cache.set(slug, existing.id);
    return existing.id;
  }
  const [created] = await db
    .insert(deviceModels)
    .values({ brandId, name, slug, modelNumbers: modelCode ? [modelCode] : [], aliases: [], isActive: true })
    .returning({ id: deviceModels.id });
  cache.set(slug, created!.id);
  return created!.id;
}

async function findAdmin(email?: string): Promise<{ id: string; email: string }> {
  const rows = await db.select({ id: users.id, email: users.email }).from(users).where(isNull(users.deletedAt));
  const wanted = email?.trim().toLowerCase();
  const match = wanted ? rows.find((u) => u.email.toLowerCase() === wanted) : rows.find((u) => /admin/i.test(u.email));
  if (!match) throw new Error(wanted ? `No account with email ${email}.` : "No admin account found; pass --admin EMAIL.");
  return match;
}

async function ensureCategoryId(): Promise<string> {
  const [cat] = await db.select({ id: categories.id }).from(categories).where(eq(categories.slug, "power-flex-cables")).limit(1);
  if (!cat) throw new Error('The "Power Flex Cables" category is missing. Run npm run db:seed first.');
  return cat.id;
}

/** Creates or updates one product, its variant, opening stock and device compatibility. */
async function applyProduct(p: Planned, categoryId: string, brandId: string, deviceModelId: string, openingStock: number, lowStockThreshold: number) {
  const slug = slugify(p.sku);
  const values = {
    name: p.name,
    description: p.description,
    categoryId,
    brandId,
    specs: p.specs,
    qualityGrade: QUALITY_GRADE,
    warrantyMonths: WARRANTY_MONTHS,
    warrantyInfo: p.warrantyInfo,
    status: "ACTIVE" as const,
    isUniversal: false,
    isDemo: false,
  };
  const [existing] = await db.select({ id: products.id }).from(products).where(eq(products.slug, slug)).limit(1);
  const productId = existing
    ? (await db.update(products).set(values).where(eq(products.id, existing.id)).returning({ id: products.id }))[0]!.id
    : (await db.insert(products).values({ ...values, slug }).returning({ id: products.id }))[0]!.id;

  if (!p.priceKobo || p.priceKobo <= 0) throw new Error(`No usable price for ${p.sku}.`);

  const [variant] = await db.select({ id: productVariants.id, retailPrice: productVariants.retailPrice }).from(productVariants).where(eq(productVariants.sku, p.sku)).limit(1);
  const variantId = variant
    ? (await db.update(productVariants).set({ retailPrice: p.priceKobo, isActive: true, deletedAt: null }).where(eq(productVariants.id, variant.id)).returning({ id: productVariants.id }))[0]!.id
    : (await db.insert(productVariants).values({ productId, sku: p.sku, name: "Standard", retailPrice: p.priceKobo, isDefault: true, isActive: true }).returning({ id: productVariants.id }))[0]!.id;

  await db.insert(productCompatibility).values({ productId, deviceModelId, confidence: p.verdict === "verified" ? "SELLER" : "UNCONFIRMED", source: p.sourceUrl, note: p.note }).onConflictDoNothing();

  const [stock] = await db.select({ onHand: inventory.onHand }).from(inventory).where(eq(inventory.variantId, variantId)).limit(1);
  if (!stock) {
    await db.insert(inventory).values({ variantId, onHand: openingStock, lowStockThreshold });
    await seedOpeningMovementTx(db, { variantId, quantity: openingStock, source: "CATALOGUE_IMPORT" });
  } else if (stock.onHand === 0 && openingStock > 0) {
    await db.update(inventory).set({ onHand: openingStock, lowStockThreshold }).where(eq(inventory.variantId, variantId));
    await seedOpeningMovementTx(db, { variantId, quantity: openingStock, source: "CATALOGUE_IMPORT" });
  }
  return { productId, variantId, priceWasWrong: Boolean(variant && variant.retailPrice !== p.priceKobo) };
}

/** Repairs the products seeded before this script: wrong-by-100 prices, wrong brands, empty fields, zero stock. */
async function fixExisting(categoryId: string, priceBySku: Map<string, number | null>, openingStock: number, lowStockThreshold: number, dryRun: boolean) {
  const rows = await db
    .select({ id: products.id, name: products.name, slug: products.slug, description: products.description, specs: products.specs, brandId: products.brandId, warrantyMonths: products.warrantyMonths, qualityGrade: products.qualityGrade })
    .from(products)
    .where(and(eq(products.categoryId, categoryId), eq(products.isDemo, false), isNull(products.deletedAt)));
  const report: string[] = [];
  const brandCache = new Map<string, string>();
  const deviceCache = new Map<string, string>();

  for (const row of rows) {
    const variants = await db.select({ id: productVariants.id, sku: productVariants.sku, retailPrice: productVariants.retailPrice }).from(productVariants).where(eq(productVariants.productId, row.id));
    const variant = variants[0];
    if (!variant) continue;
    const problems: string[] = [];
    const set: Partial<typeof products.$inferInsert> = {};

    const wantedPrice = priceBySku.get(variant.sku) ?? null;
    if (wantedPrice && wantedPrice > 0 && variant.retailPrice !== wantedPrice) {
      problems.push(`price ${variant.retailPrice} → ${wantedPrice} kobo`);
      if (!dryRun) await db.update(productVariants).set({ retailPrice: wantedPrice }).where(eq(productVariants.id, variant.id));
    }
    const brandName = NAME_BRAND_OVERRIDES.find(([re]) => re.test(row.name))?.[1] ?? null;
    if (brandName) {
      const wantedBrandId = await ensureBrand(brandName, brandCache);
      if (wantedBrandId !== row.brandId) {
        problems.push(`brand → ${brandName}`);
        set.brandId = wantedBrandId;
      }
    }
    if (!row.qualityGrade) { problems.push(`grade → ${QUALITY_GRADE}`); set.qualityGrade = QUALITY_GRADE; }
    if (!row.warrantyMonths) { problems.push(`warranty → ${WARRANTY_MONTHS} months`); set.warrantyMonths = WARRANTY_MONTHS; set.warrantyInfo = `${WARRANTY_MONTHS}-month warranty against manufacturing defects. Physical and liquid damage are not covered.`; }
    if (/^\s*Part Type:/.test(row.description) || !row.description) {
      const model = row.specs?.Model ?? null;
      const device = row.name.replace(/\s*Power Flex Cable\s*$/i, "").trim();
      set.description = [
        `Replacement power and volume button flex cable for the ${device}.`,
        model ? `Catalogue model code ${model}.` : "",
        "Check your exact model in Settings → About phone before ordering, and compare the connector and switch layout with your original part.",
      ].filter(Boolean).join(" ");
      problems.push("description rewritten");
    }
    const specs = row.specs ?? {};
    if (!specs.Fits || !specs.Function) {
      const device = row.name.replace(/\s*Power Flex Cable\s*$/i, "").trim();
      set.specs = { ...specs, Fits: device, Function: "Power and volume buttons", Fitment: "Confirm your model code before ordering" };
      problems.push("specs completed");
    }
    if (!dryRun && Object.keys(set).length) await db.update(products).set(set).where(eq(products.id, row.id));

    // Compatibility row from the product's own model token.
    const device = row.name.replace(/\s*Power Flex Cable\s*$/i, "").trim();
    const resolvedBrand = brandName ?? (await db.select({ name: brands.name }).from(brands).where(eq(brands.id, row.brandId ?? "")).limit(1))[0]?.name ?? null;
    if (resolvedBrand && device) {
      const brandId = await ensureBrand(resolvedBrand, brandCache);
      const deviceModelId = await ensureDeviceModel(brandId, resolvedBrand, device, specs.Model ?? null, deviceCache);
      const existingCompat = await db.select({ id: productCompatibility.deviceModelId }).from(productCompatibility).where(eq(productCompatibility.productId, row.id)).limit(1);
      if (!existingCompat.length) {
        problems.push(`compatibility → ${resolvedBrand} ${device}`);
        if (!dryRun) await db.insert(productCompatibility).values({ productId: row.id, deviceModelId, confidence: "UNCONFIRMED", source: PRICE_LIST, note: "Model taken from the product name in the existing catalogue." }).onConflictDoNothing();
      }
    }
    const [stock] = await db.select({ onHand: inventory.onHand }).from(inventory).where(eq(inventory.variantId, variant.id)).limit(1);
    if (!stock) {
      problems.push(`stock → ${openingStock}`);
      if (!dryRun) {
        await db.insert(inventory).values({ variantId: variant.id, onHand: openingStock, lowStockThreshold });
        await seedOpeningMovementTx(db, { variantId: variant.id, quantity: openingStock, source: "CATALOGUE_IMPORT" });
      }
    } else if (stock.onHand === 0 && openingStock > 0) {
      problems.push(`stock 0 → ${openingStock}`);
      if (!dryRun) {
        await db.update(inventory).set({ onHand: openingStock }).where(eq(inventory.variantId, variant.id));
        await seedOpeningMovementTx(db, { variantId: variant.id, quantity: openingStock, source: "CATALOGUE_IMPORT" });
      }
    }
    if (problems.length) report.push(`${row.name} (${variant.sku}): ${problems.join(", ")}`);
  }
  return report;
}

function writeImportCsvs(planned: Planned[], openingStock: number, lowStockThreshold: number) {
  const columns = ["name", "sku", "category", "brand", "retailPrice", "stock", "lowStockThreshold", "qualityGrade", "warrantyMonths", "status", "compatibleDevices", "description", "imageUrl"] as const;
  fs.mkdirSync(CSV_OUT_DIR, { recursive: true });
  const byBrand = new Map<string, Record<string, string>[]>();
  for (const p of planned) {
    const row: Record<string, string> = {
      name: p.name,
      sku: p.sku,
      category: "Power Flex Cables",
      brand: p.brandName,
      retailPrice: p.priceKobo ? String(Math.round(p.priceKobo / 100)) : "",
      stock: String(openingStock),
      lowStockThreshold: String(lowStockThreshold),
      qualityGrade: QUALITY_GRADE,
      warrantyMonths: String(WARRANTY_MONTHS),
      status: "ACTIVE",
      compatibleDevices: p.deviceLabel,
      description: p.description,
      imageUrl: p.imageUrl ?? "",
    };
    const list = byBrand.get(p.brandName) ?? [];
    list.push(row);
    byBrand.set(p.brandName, list);
  }
  const written: string[] = [];
  for (const [brandName, rows] of [...byBrand.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const file = path.join(CSV_OUT_DIR, `${slugify(brandName)}.csv`);
    fs.writeFileSync(file, toCsv(columns, rows), "utf8");
    written.push(`${file} (${rows.length} products)`);
  }
  const all = path.join(CSV_OUT_DIR, "all-power-flex.csv");
  fs.writeFileSync(all, toCsv(columns, planned.map((p) => ({
    name: p.name, sku: p.sku, category: "Power Flex Cables", brand: p.brandName, retailPrice: p.priceKobo ? String(Math.round(p.priceKobo / 100)) : "",
    stock: String(openingStock), lowStockThreshold: String(lowStockThreshold), qualityGrade: QUALITY_GRADE, warrantyMonths: String(WARRANTY_MONTHS),
    status: "ACTIVE", compatibleDevices: p.deviceLabel, description: p.description, imageUrl: p.imageUrl ?? "",
  }))), "utf8");
  written.push(`${all} (${planned.length} products, all brands)`);
  return written;
}

async function main() {
  const args = process.argv.slice(2);
  const has = (f: string) => args.includes(f);
  const valueOf = (f: string) => { const i = args.indexOf(f); return i >= 0 ? args[i + 1] : undefined; };
  const apply = has("--apply");
  const fixExistingToo = has("--fix-existing");
  const approveImages = has("--approve-images");
  const openingStock = Number(valueOf("--stock") ?? 20);
  const lowStockThreshold = 5;
  if (!Number.isInteger(openingStock) || openingStock < 0) throw new Error("--stock must be a whole number.");

  const picks = readPicks();
  const progress = readProgress();
  const priceRows = csvRecords(fs.readFileSync(PRICE_LIST, "utf8"));
  const priceBySku = new Map<string, number | null>(priceRows.map((r) => [r.sku!, parseMoney(r.retailPrice)]));
  const imageBySku = new Map(progress.filter((r) => r.generation === "generated" && r.outputFile).map((r) => [r.sku, r.outputFile]));
  // Only the SKUs that actually have a generated image on disk are imported.
  const planned = picks.filter((p) => imageBySku.has(p.sku)).map((p) => plan(p, priceBySku, imageBySku));
  const noPrice = planned.filter((p) => !p.priceKobo);

  console.log(`Researched picks: ${picks.length} · generated images: ${imageBySku.size} · planned products: ${planned.length}`);
  console.log(`Verified fitment: ${planned.filter((p) => p.verdict === "verified").length} · uncertain: ${planned.filter((p) => p.verdict === "uncertain").length}`);
  console.log(`Opening stock per product: ${openingStock} · low-stock threshold: ${lowStockThreshold}`);
  console.log(`Grade "${QUALITY_GRADE}", ${WARRANTY_MONTHS}-month warranty (shop convention for this category)`);
  if (noPrice.length) console.log(`⚠ ${noPrice.length} SKU(s) have no price in ${PRICE_LIST}: ${noPrice.slice(0, 5).map((p) => p.sku).join(", ")}`);

  if (has("--report")) {
    const byBrand = new Map<string, number>();
    const byDevice = new Map<string, number>();
    const names = new Map<string, string[]>();
    for (const p of planned) {
      byBrand.set(p.brandName, (byBrand.get(p.brandName) ?? 0) + 1);
      byDevice.set(p.deviceLabel, (byDevice.get(p.deviceLabel) ?? 0) + 1);
      names.set(p.name, [...(names.get(p.name) ?? []), p.sku]);
    }
    console.log("\nBrand distribution (from the researched titles):");
    for (const [b, n] of [...byBrand.entries()].sort((a, b) => b[1] - a[1])) console.log(`  ${b}: ${n}`);
    console.log(`\nDistinct device models to create: ${byDevice.size}`);
    const dupes = [...names.entries()].filter(([, skus]) => skus.length > 1);
    console.log(`Duplicate product names: ${dupes.length}`);
    for (const [name, skus] of dupes.slice(0, 10)) console.log(`  "${name}" ← ${skus.join(", ")}`);
    const noModel = planned.filter((p) => !p.modelCode);
    console.log(`Products without a catalogue model code: ${noModel.length}`);
    console.log(`Price range: ₦${Math.min(...planned.map((p) => (p.priceKobo ?? 0) / 100)).toFixed(2)} – ₦${Math.max(...planned.map((p) => (p.priceKobo ?? 0) / 100)).toFixed(2)}`);
    console.log(`Products without a usable image file: ${planned.filter((p) => p.imageUrl && !fs.existsSync(path.join("public", p.imageUrl))).length}`);
    console.log("\nTwo brandless catalogue rows (brand taken from the research note):");
    for (const sku of Object.keys(BRAND_FROM_NOTE)) {
      const p = planned.find((x) => x.sku === sku);
      if (p) console.log(`  ${sku} → ${p.name} [${p.brandName}] — ${p.note}`);
    }
    await closeDb();
    return;
  }

  if (has("--csv")) {
    for (const line of writeImportCsvs(planned, openingStock, lowStockThreshold)) console.log(`  wrote ${line}`);
    await closeDb();
    return;
  }

  if (!apply) {
    console.log("\nSample of what would be created:");
    for (const p of planned.slice(0, 3)) {
      console.log(`\n  ${p.name}  [${p.sku}]`);
      console.log(`    brand=${p.brandName}  device=${p.deviceLabel}  model=${p.modelCode ?? "-"}  price=₦${p.priceKobo ? (p.priceKobo / 100).toFixed(2) : "?"}  image=${p.imageUrl}`);
      console.log(`    specs=${JSON.stringify(p.specs)}`);
      console.log(`    description=${p.description}`);
    }
    console.log("\nDry run only. Re-run with --apply to write, --apply --fix-existing to also repair the seeded products.");
    await closeDb();
    return;
  }

  const admin = await findAdmin(valueOf("--admin"));
  const categoryId = await ensureCategoryId();
  console.log(`\nApplying to ${process.env.DATABASE_URL ? new URL(process.env.DATABASE_URL).host : "(default)"} as ${admin.email}`);

  const brandCache = new Map<string, string>();
  const deviceCache = new Map<string, string>();
  let created = 0, updated = 0, priced = 0, images = 0;
  const errors: string[] = [];

  for (const p of planned) {
    try {
      const brandId = await ensureBrand(p.brandName, brandCache);
      const deviceModelId = await ensureDeviceModel(brandId, p.brandName, p.deviceName, p.modelCode, deviceCache);
      const before = await db.select({ id: products.id }).from(products).where(eq(products.slug, slugify(p.sku))).limit(1);
      const r = await applyProduct(p, categoryId, brandId, deviceModelId, openingStock, lowStockThreshold);
      if (before.length) updated++;
      else created++;
      if (r.priceWasWrong) priced++;
    } catch (e) {
      errors.push(`${p.sku}: ${(e as Error).message}`);
    }
  }

  if (approveImages) {
    const note = "Filled from the researched Power Flex catalogue (data/catalogue-research/picks.tsv).";
    for (const p of planned) {
      if (!p.imageUrl) continue;
      try {
        const r = await decideCatalogueImage(p.sku, "APPROVED", admin.id, note);
        if (r.onProduct) images++;
      } catch (e) {
        errors.push(`image ${p.sku}: ${(e as Error).message}`);
      }
    }
  }

  console.log(`\nProducts created: ${created} · updated: ${updated} · prices corrected: ${priced}`);
  if (approveImages) console.log(`Images published through the review workflow: ${images}`);

  if (fixExistingToo) {
    console.log("\nRepaired existing products:");
    const report = await fixExisting(categoryId, priceBySku, openingStock, lowStockThreshold, false);
    for (const line of report) console.log(`  ${line}`);
    console.log(`  (${report.length} product(s) changed)`);
  }

  if (errors.length) {
    console.log(`\n${errors.length} problem(s):`);
    for (const e of errors.slice(0, 25)) console.log(`  ${e}`);
  }
  await closeDb();
}

main().catch(async (e) => {
  console.error(e);
  await closeDb();
  process.exit(1);
});
