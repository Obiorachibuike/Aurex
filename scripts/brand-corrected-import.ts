/**
 * Loads the brand-corrected board & power-flex price list into AVALON.
 *
 * Source: `data/brand-corrected-with-prices.csv` (the file received
 * 2026-12-27 as DOC-20261227-WA0022_brand-corrected_with-prices.csv).
 * Prices in the source are in MINOR units (kobo): a ₦200 power flex is
 * stored as retail_price_minor 20000 and supplier_price_naira 200.0.
 * `src/lib/brand-corrected.ts` converts exactly once (minor ÷ 100 must
 * equal the naira column) and holds back rows with no price.
 *
 * Usage:
 *   npx tsx scripts/brand-corrected-import.ts                     # dry run: report only, writes nothing
 *   npx tsx scripts/brand-corrected-import.ts path/to/list.csv    # dry run against another export
 *   npm run brand-corrected:import -- --csv                       # write Admin-Import split CSVs (see below)
 *   DATABASE_URL=… npm run brand-corrected:import -- --apply      # upsert products into the database
 *   DATABASE_URL=… npm run brand-corrected:import -- --apply --activate   # …and publish them (default: keep source DRAFT status)
 *
 * `--csv` writes `data/brand-corrected-import/`:
 *   - `<category>--<brand>.csv` — one file per category×brand (20 files for
 *     the current list), because Admin › Products › Import takes ONE
 *     selected category and ONE selected brand per upload. Upload each file
 *     with its category and brand selected; `manifest.csv` says which.
 *   - `needs-price.csv` — rows held back for a missing price. Currently:
 *     Realme A32 power (AUR-PWR-000581). Add its price to the source file
 *     and re-run; never guess it.
 *   - `manifest.csv` — file, category/brand to select in the importer, row
 *     count and naira price range per file.
 *
 * `--apply` is idempotent and database-safe:
 *   - categories are looked up by the seeded slugs (`charging-ports`,
 *     `button-flex` — run `npm run db:seed` first if they are missing);
 *     missing brands are created, preserving the corrected brand spelling.
 *   - products are upserted by SKU-derived slug, variants by SKU, with
 *     retailPrice AND costPrice stored in kobo (minor units, as received).
 *   - existing stock counts are never overwritten; a new variant starts at
 *     the file's available_quantity (0 for this list) and its low-stock
 *     threshold at the file's reorder_level.
 *   - status follows the source file (DRAFT) unless `--activate` is passed,
 *     so nothing goes on sale before staff review stock, images and the
 *     device-compatibility links this file does not carry.
 */
import fs from "node:fs";
import path from "node:path";
import {
  ADMIN_IMPORT_COLUMNS,
  groupAdminImportRows,
  planBrandCorrectedText,
  toAdminImportRow,
  toCsv,
  type BrandCorrectedRow,
} from "../src/lib/brand-corrected";
import { formatMoney, slugify } from "../src/lib/utils";

const DEFAULT_SOURCE = path.join("data", "brand-corrected-with-prices.csv");
const CSV_OUT_DIR = path.join("data", "brand-corrected-import");

const NEEDS_PRICE_COLUMNS = ["name", "sku", "category", "brand", "status", "priceMatchStatus", "note"] as const;
const MANIFEST_COLUMNS = [
  "file",
  "categoryToSelect",
  "categorySlug",
  "brandToSelect",
  "rows",
  "minRetailPriceNaira",
  "maxRetailPriceNaira",
] as const;

function printReport(plan: ReturnType<typeof planBrandCorrectedText>, sourcePath: string) {
  const { planned, needsPrice, errors, totalRows } = plan;
  console.log(`Source: ${sourcePath} (${totalRows} rows)`);
  console.log(`Importable: ${planned.length} · held back (no price): ${needsPrice.length} · validation errors: ${errors.length}`);

  const byCategory = new Map<string, BrandCorrectedRow[]>();
  for (const r of planned) byCategory.set(r.category, [...(byCategory.get(r.category) ?? []), r]);
  for (const [category, rows] of [...byCategory.entries()].sort()) {
    const prices = rows.map((r) => r.retailPriceMinor);
    console.log(
      `  ${category}: ${rows.length} rows · ${formatMoney(Math.min(...prices))}–${formatMoney(Math.max(...prices))} · statuses ${[...new Set(rows.map((r) => r.status))].join("/")}`,
    );
  }
  const byBrand = new Map<string, number>();
  for (const r of planned) byBrand.set(r.brand, (byBrand.get(r.brand) ?? 0) + 1);
  console.log(`  Brands (corrected spellings preserved): ${[...byBrand.entries()].sort((a, b) => b[1] - a[1]).map(([b, n]) => `${b} ${n}`).join(", ")}`);

  for (const r of needsPrice) console.log(`  ⚠ needs price — row ${r.rowNumber} ${r.sku} "${r.name}" [${r.brand}]: ${r.problem}`);
  for (const e of errors.slice(0, 25)) console.log(`  ✗ row ${e.rowNumber} ${e.sku}: ${e.problem}`);
  if (errors.length > 25) console.log(`  ✗ …and ${errors.length - 25} more errors`);
}

function writeCsvs(plan: ReturnType<typeof planBrandCorrectedText>) {
  fs.mkdirSync(CSV_OUT_DIR, { recursive: true });
  // Remove previously generated group files so a regrouped source cannot
  // leave stale uploads behind. Hand-written files in this folder are untouched.
  for (const entry of fs.readdirSync(CSV_OUT_DIR)) {
    if (/--.*\.csv$/.test(entry) || entry === "manifest.csv" || entry === "needs-price.csv") {
      fs.rmSync(path.join(CSV_OUT_DIR, entry));
    }
  }

  const groups = groupAdminImportRows(plan.planned);
  const manifest: Record<string, string>[] = [];
  for (const group of groups) {
    const file = path.join(CSV_OUT_DIR, group.fileName);
    fs.writeFileSync(file, toCsv(ADMIN_IMPORT_COLUMNS, group.rows.map(toAdminImportRow)), "utf8");
    const prices = group.rows.map((r) => r.retailPriceMinor / 100);
    manifest.push({
      file: group.fileName,
      categoryToSelect: group.category,
      categorySlug: group.categorySlug,
      brandToSelect: group.brand,
      rows: String(group.rows.length),
      minRetailPriceNaira: String(Math.min(...prices)),
      maxRetailPriceNaira: String(Math.max(...prices)),
    });
    console.log(`  wrote ${file} (${group.rows.length} products) — select category "${group.category}"${group.brand ? `, brand "${group.brand}"` : ""} in Admin › Products › Import`);
  }

  const needsPrice = path.join(CSV_OUT_DIR, "needs-price.csv");
  fs.writeFileSync(
    needsPrice,
    toCsv(
      NEEDS_PRICE_COLUMNS,
      plan.needsPrice.map((r) => ({
        name: r.name,
        sku: r.sku,
        category: r.category,
        brand: r.brand,
        status: "DRAFT",
        priceMatchStatus: r.priceMatchStatus,
        note: `${r.problem} Add the price to the source CSV, then re-run — do not import without one.`,
      })),
    ),
    "utf8",
  );
  console.log(`  wrote ${needsPrice} (${plan.needsPrice.length} held back)`);

  const manifestPath = path.join(CSV_OUT_DIR, "manifest.csv");
  fs.writeFileSync(manifestPath, toCsv(MANIFEST_COLUMNS, manifest), "utf8");
  console.log(`  wrote ${manifestPath} (${manifest.length} import files)`);
  console.log("  Note: if a brand is missing from the importer's brand dropdown, create it first in Admin › Categories & brands (or use --apply, which creates missing brands).");
}

async function applyToDatabase(planned: BrandCorrectedRow[], activate: boolean, adminEmail?: string) {
  const { eq, isNull } = await import("drizzle-orm");
  const { closeDb, db } = await import("../src/db");
  const { brands, categories, inventory, priceHistory, productVariants, products, users } = await import("../src/db/schema");
  const { seedOpeningMovementTx } = await import("../src/services/inventory-ledger");

  const categoryBySlug = new Map<string, string>();
  for (const slug of [...new Set(planned.map((r) => r.categorySlug))]) {
    const [cat] = await db.select({ id: categories.id, name: categories.name }).from(categories).where(eq(categories.slug, slug)).limit(1);
    if (!cat) throw new Error(`Category "${slug}" is missing. Run npm run db:seed first, then re-run --apply.`);
    categoryBySlug.set(slug, cat.id);
  }

  const brandCache = new Map<string, string>();
  const ensureBrand = async (name: string): Promise<string> => {
    const slug = slugify(name);
    const cached = brandCache.get(slug);
    if (cached) return cached;
    const [existing] = await db.select({ id: brands.id }).from(brands).where(eq(brands.slug, slug)).limit(1);
    const id =
      existing?.id ??
      (await db.insert(brands).values({ name, slug, isActive: true }).returning({ id: brands.id }))[0]!.id;
    brandCache.set(slug, id);
    return id;
  };

  // Price-history rows need a real actor when one is available (mirrors catalogue-products.ts).
  let actorId: string | null = null;
  const adminRows = await db.select({ id: users.id, email: users.email }).from(users).where(isNull(users.deletedAt));
  const wanted = adminEmail?.trim().toLowerCase();
  const admin = wanted ? adminRows.find((u) => u.email.toLowerCase() === wanted) : adminRows.find((u) => /admin/i.test(u.email));
  if (admin) actorId = admin.id;
  else if (wanted) throw new Error(`No account with email ${adminEmail}.`);

  let created = 0;
  let updated = 0;
  let repriced = 0;
  const failures: string[] = [];

  for (const row of planned) {
    try {
      const brandId = await ensureBrand(row.brand);
      const categoryId = categoryBySlug.get(row.categorySlug)!;
      const status = activate ? ("ACTIVE" as const) : row.status;
      const slug = slugify(row.sku);
      const values = {
        name: row.name,
        description: row.description,
        categoryId,
        brandId,
        specs: {
          Brand: row.brand,
          Category: row.category,
          "Source product": row.name,
          ...(row.compatibleDevices ? { "Compatible models": row.compatibleDevices } : {}),
        },
        status,
        isUniversal: false,
        isDemo: false,
      };

      const [existingProduct] = await db.select({ id: products.id }).from(products).where(eq(products.slug, slug)).limit(1);
      const productId = existingProduct
        ? (await db.update(products).set(values).where(eq(products.id, existingProduct.id)).returning({ id: products.id }))[0]!.id
        : (await db.insert(products).values({ ...values, slug }).returning({ id: products.id }))[0]!.id;

      const [variant] = await db
        .select({ id: productVariants.id, retailPrice: productVariants.retailPrice, wholesalePrice: productVariants.wholesalePrice })
        .from(productVariants)
        .where(eq(productVariants.sku, row.sku))
        .limit(1);
      const barcode = row.barcode || null;
      const variantId = variant
        ? (await db
            .update(productVariants)
            .set({ retailPrice: row.retailPriceMinor, costPrice: row.costPriceMinor, ...(barcode ? { barcode } : {}), isActive: true, deletedAt: null })
            .where(eq(productVariants.id, variant.id))
            .returning({ id: productVariants.id }))[0]!.id
        : (await db
            .insert(productVariants)
            .values({ productId, sku: row.sku, barcode, name: "Standard", retailPrice: row.retailPriceMinor, costPrice: row.costPriceMinor, isDefault: true, isActive: true })
            .returning({ id: productVariants.id }))[0]!.id;

      if (variant && variant.retailPrice !== row.retailPriceMinor) {
        repriced++;
        await db.insert(priceHistory).values({ variantId, retailPrice: row.retailPriceMinor, wholesalePrice: variant.wholesalePrice, changedBy: actorId });
      }

      const [stock] = await db.select({ onHand: inventory.onHand }).from(inventory).where(eq(inventory.variantId, variantId)).limit(1);
      if (!stock) {
        await db.insert(inventory).values({ variantId, onHand: row.stock, lowStockThreshold: row.reorderLevel });
        if (row.stock > 0) await seedOpeningMovementTx(db, { variantId, quantity: row.stock, source: "CATALOGUE_IMPORT", actorId });
      } else {
        // Never overwrite a live stock count on re-run; only the threshold follows the file.
        await db.update(inventory).set({ lowStockThreshold: row.reorderLevel }).where(eq(inventory.variantId, variantId));
      }

      if (variant) updated++;
      else created++;
    } catch (e) {
      failures.push(`${row.sku}: ${(e as Error).message}`);
    }
  }

  console.log(`\nProducts created: ${created} · updated: ${updated} · prices corrected: ${repriced}${activate ? " · published ACTIVE" : ` · status from source (${[...new Set(planned.map((r) => r.status))].join(", ")})`}`);
  if (failures.length) {
    console.log(`\n${failures.length} row(s) failed:`);
    for (const f of failures.slice(0, 25)) console.log(`  ${f}`);
  }
  await closeDb();
  return failures.length;
}

async function main() {
  const args = process.argv.slice(2);
  const positional = args.find((a) => !a.startsWith("--"));
  const sourcePath = positional ?? DEFAULT_SOURCE;
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Source CSV not found: ${sourcePath}. Pass a path: npx tsx scripts/brand-corrected-import.ts <path-to-csv>`);
  }

  const plan = planBrandCorrectedText(fs.readFileSync(sourcePath, "utf8"));
  printReport(plan, sourcePath);

  if (args.includes("--csv")) {
    console.log("\nWriting Admin-Import split CSVs:");
    writeCsvs(plan);
  }

  let applyFailures = 0;
  if (args.includes("--apply")) {
    const adminIdx = args.indexOf("--admin");
    applyFailures = await applyToDatabase(plan.planned, args.includes("--activate"), adminIdx >= 0 ? args[adminIdx + 1] : undefined);
  } else if (!args.includes("--csv")) {
    console.log("\nSample of what would be imported:");
    for (const r of plan.planned.slice(0, 3)) {
      console.log(`  ${r.name} [${r.sku}] ${r.brand} · ${r.category} · ${formatMoney(r.retailPriceMinor)} · stock ${r.stock} · ${r.status}`);
    }
    console.log("\nDry run only. Re-run with --csv for Admin › Products › Import files, or --apply to write to DATABASE_URL.");
  }

  if (plan.errors.length || applyFailures) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
