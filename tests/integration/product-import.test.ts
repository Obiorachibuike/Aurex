import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db";
import { brands, categories, inventoryMovements, priceHistory, productImportBatches, productImportRows, productVariants, products } from "@/db/schema";
import {
  IMPORT_EXECUTION_CHUNK_SIZE,
  applyDuplicateRowUpdates,
  executeProductImport,
  getDuplicateReview,
  previewProductImport,
  rollbackImportBatch,
  skipImportPreviewRows,
  updateImportPreviewRow,
} from "@/services/product-import";
import { makeProduct, makeUser, stockOf, uniq } from "../helpers/fixtures";

afterAll(async () => closeDb());

const categoryBySlug = async (slug: string) => {
  const [cat] = await db.select().from(categories).where(eq(categories.slug, slug));
  return cat!;
};

const brandBySlug = async (slug: string) => {
  const [brand] = await db.select().from(brands).where(eq(brands.slug, slug));
  return brand!;
};

describe("bulk product import: preview, atomic vs partial execution, duplicate modes & rollback", () => {
  it("blocks ATOMIC execution when any row has validation errors without mutating catalog", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const category = await categoryBySlug("screens");
    const skuOk = `AUR-IMP-${uniq("ok").toUpperCase()}`;
    const skuBad = `AUR-IMP-${uniq("bad").toUpperCase()}`;
    const csv = [
      "name,sku,category,retailPrice,stock",
      `"Samsung A25 OLED Screen",${skuOk},"Screens & Displays",34000,10`,
      `"Broken Row",${skuBad},"Screens & Displays",-500,5`,
    ].join("\n");

    const preview = await previewProductImport({
      fileName: "atomic-check.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: category.id,
      executionMode: "ATOMIC",
      duplicateMode: "FAIL",
    });

    expect(preview.totalRows).toBe(2);
    expect(preview.validRows).toBe(1);
    expect(preview.errorCount).toBe(1);
    expect(preview.rows[1]!.issues[0]!.code).toBe("IMPORT_PRICE_INVALID");

    await expect(executeProductImport(preview.batchId, admin.id)).rejects.toMatchObject({
      code: "IMPORT_ATOMIC_HAS_ERRORS",
    });

    const [created] = await db.select().from(productVariants).where(eq(productVariants.sku, skuOk));
    expect(created).toBeUndefined();
  });

  it("imports valid rows in PARTIAL mode while recording structured row errors", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const existing = await makeProduct({ stock: 5, retail: 1_500_000 });
    const conflictBarcode = `BC${uniq("b").toUpperCase().replace(/[^A-Z0-9]/g, "")}`;
    await db.update(productVariants).set({ barcode: conflictBarcode }).where(eq(productVariants.id, existing.variant.id));
    const [category] = await db
      .insert(categories)
      .values({ name: `Bulk Screens ${uniq("cat")}`, slug: uniq("bulk-screens") })
      .returning();

    const skuGood = `AUR-PRT-${uniq("g").toUpperCase()}`;
    const skuConflict = `AUR-PRT-${uniq("c").toUpperCase()}`;
    const json = JSON.stringify([
      {
        name: "Redmi Note 13 Display",
        sku: skuGood,
        category: category!.name,
        brand: "Xiaomi",
        retailPrice: 29500,
        wholesalePrice: 26000,
        minWholesaleQty: 3,
        stock: 14,
      },
      {
        name: "Conflicting Barcode Item",
        sku: skuConflict,
        barcode: conflictBarcode,
        category: category!.name,
        retailPrice: 12000,
        stock: 4,
      },
    ]);

    const preview = await previewProductImport({
      fileName: "partial.json",
      buffer: Buffer.from(json, "utf8"),
      actorId: admin.id,
      categoryId: category!.id,
      executionMode: "PARTIAL",
      duplicateMode: "FAIL",
    });

    expect(preview.validRows).toBe(1);
    expect(preview.errorCount).toBe(1);
    expect(preview.rows[1]!.issues[0]!.code).toBe("IMPORT_BARCODE_CONFLICT");

    const completed = await executeProductImport(preview.batchId, admin.id);
    expect(completed).toMatchObject({
      status: "COMPLETED",
      createdCount: 1,
      errorCount: 1,
    });

    const [v] = await db.select().from(productVariants).where(eq(productVariants.sku, skuGood));
    expect(v).toMatchObject({ retailPrice: 2_950_000, wholesalePrice: 2_600_000, minWholesaleQty: 3 });
    expect(await stockOf(v!.id)).toEqual({ onHand: 14, reserved: 0, available: 14 });
  });

  it("supports UPDATE duplicate mode with price history & stock movement, then cleanly rolls back both created and updated items", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const category = await categoryBySlug("tools");
    const existing = await makeProduct({ stock: 6, retail: 2_000_000, wholesale: 1_700_000 });
    const newSku = `AUR-RB-${uniq("n").toUpperCase()}`;

    const csv = [
      "name,sku,category,retailPrice,wholesalePrice,stock",
      `"${existing.product.name}",${existing.variant.sku},tools,25000,21000,16`,
      `"Brand New Flex Cable",${newSku},tools,7500,6000,22`,
    ].join("\n");

    const preview = await previewProductImport({
      fileName: "update-and-rollback.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: category.id,
      executionMode: "ATOMIC",
      duplicateMode: "UPDATE",
    });

    expect(preview).toMatchObject({
      plannedCreates: 1,
      plannedUpdates: 1,
      errorCount: 0,
    });

    const executed = await executeProductImport(preview.batchId, admin.id);
    expect(executed).toMatchObject({ status: "COMPLETED", createdCount: 1, updatedCount: 1 });

    // Verify existing item updated to ₦25,000 (2,500,000 kobo) and stock 16 (+10 RECEIVE movement)
    const [updatedVar] = await db.select().from(productVariants).where(eq(productVariants.id, existing.variant.id));
    expect(updatedVar!.retailPrice).toBe(2_500_000);
    expect(await stockOf(existing.variant.id)).toEqual({ onHand: 16, reserved: 0, available: 16 });
    const ph = await db.select().from(priceHistory).where(eq(priceHistory.variantId, existing.variant.id));
    expect(ph.length).toBeGreaterThanOrEqual(1);

    // Verify newly created item has stock 22
    const [createdVar] = await db.select().from(productVariants).where(eq(productVariants.sku, newSku));
    expect(await stockOf(createdVar!.id)).toEqual({ onHand: 22, reserved: 0, available: 22 });

    // Now roll back the batch!
    const rolledBack = await rollbackImportBatch(preview.batchId, admin.id);
    expect(rolledBack?.status).toBe("ROLLED_BACK");

    // Existing variant restored to original price (2,000,000) and stock (6)
    const [restoredVar] = await db.select().from(productVariants).where(eq(productVariants.id, existing.variant.id));
    expect(restoredVar!.retailPrice).toBe(2_000_000);
    expect(restoredVar!.wholesalePrice).toBe(1_700_000);
    expect(await stockOf(existing.variant.id)).toEqual({ onHand: 6, reserved: 0, available: 6 });

    // Newly created variant soft-deleted, stock zeroed with reversal movement, parent product archived
    const [deletedVar] = await db.select().from(productVariants).where(eq(productVariants.id, createdVar!.id));
    expect(deletedVar!.isActive).toBe(false);
    expect(deletedVar!.deletedAt).toBeInstanceOf(Date);
    expect(await stockOf(createdVar!.id)).toEqual({ onHand: 0, reserved: 0, available: 0 });
    const [parentProd] = await db.select().from(products).where(eq(products.id, createdVar!.productId));
    expect(parentProd!.status).toBe("ARCHIVED");

    const rollbackMovements = await db.select().from(inventoryMovements).where(eq(inventoryMovements.variantId, createdVar!.id));
    expect(rollbackMovements.map((m) => m.quantity)).toEqual([22, -22]);
  });

  it("imports a minimal name-and-price sheet into the selected category with no brand", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const category = await categoryBySlug("tools");
    const csv = ["name,retailPrice,stock", "Compact Wireless Charger,12500,7"].join("\n");

    const preview = await previewProductImport({
      fileName: "minimal.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: category.id,
    });

    expect(preview.errorCount).toBe(0);
    expect(preview.validRows).toBe(1);
    expect(preview.categoryId).toBe(category.id);
    expect(preview.brandId).toBeNull();

    const completed = await executeProductImport(preview.batchId, admin.id);
    expect(completed).toMatchObject({ status: "COMPLETED", createdCount: 1, errorCount: 0 });

    const [importRow] = await db.select().from(productImportRows).where(eq(productImportRows.batchId, preview.batchId));
    expect(importRow?.sku).toMatch(/^AUR-TLS-\d{6}$/);
    const [product] = await db.select().from(products).where(eq(products.id, importRow!.productId!));
    const [variant] = await db.select().from(productVariants).where(eq(productVariants.id, importRow!.variantId!));
    expect(product?.categoryId).toBe(category.id);
    expect(product?.brandId).toBeNull();
    expect(variant?.sku).toBe(importRow?.sku);
    expect(variant?.retailPrice).toBe(1_250_000);
  });

  it("imports without a category into the Uncategorised fallback", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const csv = ["name,retailPrice", "No Category Item,5000"].join("\n");

    const preview = await previewProductImport({
      fileName: "no-category.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: "",
    });

    expect(preview.errorCount).toBe(0);
    expect(preview.validRows).toBe(1);
    expect(preview.rows[0]!.normalizedData?.categoryId).toBe("");
    expect(preview.rows[0]!.normalizedData?.categoryName).toBe("Uncategorised");

    const completed = await executeProductImport(preview.batchId, admin.id);
    expect(completed).toMatchObject({ status: "COMPLETED", createdCount: 1, errorCount: 0 });

    const fallback = await categoryBySlug("uncategorised");
    const [importRow] = await db.select().from(productImportRows).where(eq(productImportRows.batchId, preview.batchId));
    const [product] = await db.select().from(products).where(eq(products.id, importRow!.productId!));
    expect(product?.categoryId).toBe(fallback.id);
  });

  it("rejects an invalid category ID", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const csv = ["name,retailPrice", "Bad Category Item,5000"].join("\n");

    await expect(
      previewProductImport({
        fileName: "bad-category.csv",
        buffer: Buffer.from(csv, "utf8"),
        actorId: admin.id,
        categoryId: "00000000-0000-0000-0000-000000000000",
      }),
    ).rejects.toMatchObject({ code: "INVALID_CATEGORY" });

    await expect(
      previewProductImport({
        fileName: "bad-category.csv",
        buffer: Buffer.from(csv, "utf8"),
        actorId: admin.id,
        categoryId: "not-a-uuid",
      }),
    ).rejects.toMatchObject({ code: "INVALID_CATEGORY" });
  });

  it("rejects an invalid brand ID", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const category = await categoryBySlug("batteries");
    const csv = ["name,retailPrice", "Bad Brand Item,5000"].join("\n");

    await expect(
      previewProductImport({
        fileName: "bad-brand.csv",
        buffer: Buffer.from(csv, "utf8"),
        actorId: admin.id,
        categoryId: category.id,
        brandId: "00000000-0000-0000-0000-000000000000",
      }),
    ).rejects.toMatchObject({ code: "INVALID_BRAND" });
  });

  it("assigns the file brand when no brand is selected (selected-category mode)", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const category = await categoryBySlug("accessories");
    const brand = await brandBySlug("apple");
    const sku = `AUR-NBR-${uniq("n").toUpperCase()}`;
    const csv = [
      "name,sku,category,brand,retailPrice,stock",
      `"No Brand Item",${sku},"${category.name}",Apple,4500,2`,
    ].join("\n");

    const preview = await previewProductImport({
      fileName: "no-brand.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: category.id,
    });
    expect(preview.errorCount).toBe(0);

    await executeProductImport(preview.batchId, admin.id);
    const [variant] = await db.select().from(productVariants).where(eq(productVariants.sku, sku));
    const [product] = await db.select().from(products).where(eq(products.id, variant!.productId));
    expect(product?.categoryId).toBe(category.id);
    // No brand selected: the file's Brand column (Apple) fills the field.
    expect(product?.brandId).toBe(brand.id);
  });

  it("assigns the selected category and brand to every imported product", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const category = await categoryBySlug("accessories");
    const brand = await brandBySlug("samsung");
    const sku = `AUR-BRD-${uniq("s").toUpperCase()}`;
    const csv = [
      "name,sku,category,brand,retailPrice,stock",
      `"Selected Brand Item",${sku},"${category.name}","Apple",9000,3`,
    ].join("\n");

    const preview = await previewProductImport({
      fileName: "selected-brand.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: category.id,
      brandId: brand.id,
    });

    expect(preview.errorCount).toBe(0);
    expect(preview.brandId).toBe(brand.id);
    // The file's brand is only a hint; the explicit selection wins.
    expect(preview.warnings.some((w) => w.includes("selected brand"))).toBe(true);

    const completed = await executeProductImport(preview.batchId, admin.id);
    expect(completed).toMatchObject({ status: "COMPLETED", createdCount: 1 });

    const [variant] = await db.select().from(productVariants).where(eq(productVariants.sku, sku));
    const [product] = await db.select().from(products).where(eq(products.id, variant!.productId));
    expect(product?.categoryId).toBe(category.id);
    expect(product?.brandId).toBe(brand.id);
  });

  it("preserves a brand on UPDATE when no brand is selected and restores it on rollback", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const category = await categoryBySlug("tools");
    const brand = await brandBySlug("samsung");
    const existing = await makeProduct({ stock: 4, retail: 1_000_000 });
    await db.update(products).set({ brandId: brand.id }).where(eq(products.id, existing.product.id));

    const csv = [
      "name,sku,category,retailPrice,stock",
      `"${existing.product.name}",${existing.variant.sku},tools,12000,4`,
    ].join("\n");
    const preview = await previewProductImport({
      fileName: "preserve-brand.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: category.id,
      duplicateMode: "UPDATE",
    });
    expect(preview.errorCount).toBe(0);

    await executeProductImport(preview.batchId, admin.id);
    const [updated] = await db.select().from(products).where(eq(products.id, existing.product.id));
    // No brand selected and none in the file: the existing brand is
    // preserved, never cleared by a re-upload.
    expect(updated?.brandId).toBe(brand.id);
    expect(updated?.categoryId).toBe(category.id);

    await rollbackImportBatch(preview.batchId, admin.id);
    const [restored] = await db.select().from(products).where(eq(products.id, existing.product.id));
    expect(restored?.brandId).toBe(brand.id);
  });

  it("flags file category values that do not match the selected category", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const category = await categoryBySlug("batteries");
    const other = await categoryBySlug("screens");
    const csv = [
      "name,category,retailPrice",
      `"Mismatched Category Item","${other.name}",5000`,
    ].join("\n");

    const preview = await previewProductImport({
      fileName: "mismatch.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: category.id,
    });

    expect(preview.errorCount).toBe(1);
    expect(preview.rows[0]!.issues.some((i) => i.code === "IMPORT_CATEGORY_MISMATCH")).toBe(true);

    await expect(executeProductImport(preview.batchId, admin.id)).rejects.toMatchObject({
      code: "IMPORT_ATOMIC_HAS_ERRORS",
    });
    const [created] = await db.select().from(products).where(eq(products.name, "Mismatched Category Item"));
    expect(created).toBeUndefined();
  });

  it("reads *_minor price columns as kobo instead of multiplying them by 100 again", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const category = await categoryBySlug("charging-ports");
    const sku = `AUR-BRD-${uniq("minor").toUpperCase()}`;
    // Shape of data/brand-corrected-with-prices.csv: retail_price_minor holds
    // kobo ("50,000" = ₦500), supplier_price_naira holds the same amount in
    // naira. category/brand columns still describe the row, but the selected
    // category above remains authoritative for where the product lands.
    const csv = [
      "product,sku,category,brand,description,retail_price_minor,cost_price_minor,available_quantity,reorder_level,status,supplier_price_naira,price_match_status",
      `"Huawei GR3 board",${sku},"Charging Ports & Flex",Huawei,"Source: Huawei GR3 board | Brand: Huawei","50,000",50000.0,7,5,DRAFT,500.0,matched`,
    ].join("\n");

    const preview = await previewProductImport({
      fileName: "brand-corrected-minor.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: category.id,
    });

    expect(preview.errorCount).toBe(0);
    expect(preview.rows[0]!.normalizedData).toMatchObject({
      name: "Huawei GR3 board",
      sku,
      retailPrice: 50000, // ₦500 in kobo — NOT 5,000,000
      stock: 7,
      lowStockThreshold: 5,
      status: "DRAFT",
    });
  });
});

describe("bulk product import: CSV columns mode (taxonomy from file) + naira-only prices", () => {
  it("files each row under the category/brand in its own columns and rejects foreign-currency prices", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const screensCat = await categoryBySlug("screens");
    const [colCat] = await db
      .insert(categories)
      .values({ name: `CSV Columns Cat ${uniq("cat")}`, slug: uniq("csv-columns-cat") })
      .returning();
    const [colBrand] = await db
      .insert(brands)
      .values({ name: `CsvBrand ${uniq("brand")}`, slug: uniq("csv-brand") })
      .returning();

    const skuA = `AUR-CSV-${uniq("a").toUpperCase()}`;
    const skuB = `AUR-CSV-${uniq("b").toUpperCase()}`;
    const skuBadBrand = `AUR-CSV-${uniq("x").toUpperCase()}`;
    const skuBadPrice = `AUR-CSV-${uniq("y").toUpperCase()}`;
    const csv = [
      "name,sku,category,brand,retailPrice,stock",
      `"Columns Row A",${skuA},"${colCat!.name}","${colBrand!.name}","₦42,500",7`,
      `"Columns Row B",${skuB},"${screensCat.name}",,15000,3`,
      `"Columns Row C",${skuBadBrand},"${colCat!.name}","NoSuchBrandXYZ",9000,1`,
      `"Columns Row D",${skuBadPrice},"${colCat!.name}","${colBrand!.name}","$120",1`,
    ].join("\n");

    const preview = await previewProductImport({
      fileName: "columns-mode.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      taxonomyFromColumns: true,
      executionMode: "PARTIAL",
      duplicateMode: "FAIL",
    });

    expect(preview.totalRows).toBe(4);
    expect(preview.validRows).toBe(3);
    expect(preview.errorCount).toBe(1);
    // Brand is optional: an unknown brand name no longer blocks the row —
    // it is created on import and assigned (with a preview warning; the
    // $ price still errors).
    expect(preview.rows[2]!.issues).toEqual([]);
    expect(preview.rows[2]!.normalizedData?.brandId).toBeNull();
    expect(preview.warnings.some((w) => w.includes("NoSuchBrandXYZ"))).toBe(true);
    expect(preview.rows[3]!.issues[0]!.code).toBe("IMPORT_PRICE_NOT_NAIRA");
    expect(preview.rows[0]!.normalizedData?.categoryId).toBe(colCat!.id);
    expect(preview.rows[0]!.normalizedData?.brandId).toBe(colBrand!.id);
    expect(preview.rows[0]!.normalizedData?.retailPrice).toBe(4_250_000);
    expect(preview.rows[1]!.normalizedData?.categoryId).toBe(screensCat.id);
    expect(preview.rows[1]!.normalizedData?.brandId).toBeNull();

    const executed = await executeProductImport(preview.batchId, admin.id);
    expect(executed!.createdCount).toBe(3);

    const [variantA] = await db.select().from(productVariants).where(eq(productVariants.sku, skuA));
    const [productA] = await db.select().from(products).where(eq(products.id, variantA!.productId));
    expect(productA!.categoryId).toBe(colCat!.id);
    expect(productA!.brandId).toBe(colBrand!.id);
    expect(variantA!.retailPrice).toBe(4_250_000);

    const [variantB] = await db.select().from(productVariants).where(eq(productVariants.sku, skuB));
    const [productB] = await db.select().from(products).where(eq(products.id, variantB!.productId));
    expect(productB!.categoryId).toBe(screensCat.id);
    expect(productB!.brandId).toBeNull();

    const [variantC] = await db.select().from(productVariants).where(eq(productVariants.sku, skuBadBrand));
    const [productC] = await db.select().from(products).where(eq(products.id, variantC!.productId));
    expect(productC!.categoryId).toBe(colCat!.id);
    // The unknown file brand was created on import and assigned.
    expect(productC!.brandId).toBeTruthy();
    const [createdBrand] = await db.select().from(brands).where(eq(brands.id, productC!.brandId!));
    expect(createdBrand?.name).toBe("NoSuchBrandXYZ");
  });

  it("files blank-category rows under Uncategorised in columns mode", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const sku = `AUR-CSV-${uniq("n").toUpperCase()}`;
    const csv = ["name,sku,retailPrice", `"No Category Row",${sku},5000`].join("\n");

    const preview = await previewProductImport({
      fileName: "columns-mode-nocat.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      taxonomyFromColumns: true,
      executionMode: "PARTIAL",
      duplicateMode: "FAIL",
    });

    expect(preview.errorCount).toBe(0);
    expect(preview.validRows).toBe(1);
    expect(preview.rows[0]!.normalizedData?.categoryName).toBe("Uncategorised");

    const completed = await executeProductImport(preview.batchId, admin.id);
    expect(completed).toMatchObject({ status: "COMPLETED", createdCount: 1 });

    const fallback = await categoryBySlug("uncategorised");
    const [variant] = await db.select().from(productVariants).where(eq(productVariants.sku, sku));
    const [product] = await db.select().from(products).where(eq(products.id, variant!.productId));
    expect(product?.categoryId).toBe(fallback.id);
  });

  it("files rows with an unknown category under Uncategorised with a warning in columns mode", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const sku = `AUR-CSV-${uniq("u").toUpperCase()}`;
    const csv = ["name,sku,category,retailPrice", `"Unknown Category Row",${sku},"NoSuchCategoryXYZ",5000`].join("\n");

    const preview = await previewProductImport({
      fileName: "columns-mode-badcat.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      taxonomyFromColumns: true,
      executionMode: "PARTIAL",
      duplicateMode: "FAIL",
    });

    // Category is optional: an unknown name falls back instead of blocking.
    expect(preview.errorCount).toBe(0);
    expect(preview.validRows).toBe(1);
    expect(preview.rows[0]!.normalizedData?.categoryName).toBe("Uncategorised");
    expect(preview.warnings.some((w) => w.includes("NoSuchCategoryXYZ"))).toBe(true);

    const completed = await executeProductImport(preview.batchId, admin.id);
    expect(completed).toMatchObject({ status: "COMPLETED", createdCount: 1 });

    const fallback = await categoryBySlug("uncategorised");
    const [variant] = await db.select().from(productVariants).where(eq(productVariants.sku, sku));
    const [product] = await db.select().from(products).where(eq(products.id, variant!.productId));
    expect(product?.categoryId).toBe(fallback.id);
  });

  it("files rows from the file's own category/brand when no category is selected (just-upload path)", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const screensCat = await categoryBySlug("screens");
    const samsungBrand = await brandBySlug("samsung");
    const sku = `AUR-JUP-${uniq("j").toUpperCase()}`;
    const csv = [
      "name,sku,category,brand,retailPrice,stock",
      `"Just Upload Row",${sku},"${screensCat.name}","${samsungBrand.name}",25000,50`,
    ].join("\n");

    // No categoryId and no taxonomy flag: the shop uploaded the sheet as-is,
    // so the file's own Category/Brand columns file the row.
    const preview = await previewProductImport({
      fileName: "just-upload.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      executionMode: "PARTIAL",
      duplicateMode: "FAIL",
    });

    expect(preview.errorCount).toBe(0);
    expect(preview.rows[0]!.normalizedData?.categoryId).toBe(screensCat.id);
    expect(preview.rows[0]!.normalizedData?.brandId).toBe(samsungBrand.id);

    const completed = await executeProductImport(preview.batchId, admin.id);
    expect(completed).toMatchObject({ status: "COMPLETED", createdCount: 1 });

    const [variant] = await db.select().from(productVariants).where(eq(productVariants.sku, sku));
    const [product] = await db.select().from(products).where(eq(products.id, variant!.productId));
    expect(product?.categoryId).toBe(screensCat.id);
    expect(product?.brandId).toBe(samsungBrand.id);
    expect(product?.status).toBe("ACTIVE");
  });

  it("categoryMode 'fromFile' overrides a selected default category per row", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const screensCat = await categoryBySlug("screens");
    const [colCat] = await db
      .insert(categories)
      .values({ name: `FromFile Cat ${uniq("cat")}`, slug: uniq("fromfile-cat") })
      .returning();
    const sku = `AUR-JUP-${uniq("f").toUpperCase()}`;
    const csv = [
      "name,sku,category,brand,retailPrice,stock",
      `"From File Row",${sku},"${colCat!.name}",,18000,2`,
    ].join("\n");

    const preview = await previewProductImport({
      fileName: "fromfile-mode.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: screensCat.id,
      categoryMode: "fromFile",
      executionMode: "PARTIAL",
      duplicateMode: "FAIL",
    });

    expect(preview.errorCount).toBe(0);
    // The file's category wins over the selected default, and the preview
    // header no longer presents the default as applying to every row.
    expect(preview.rows[0]!.normalizedData?.categoryId).toBe(colCat!.id);
    expect(preview.categoryName).toBeNull();

    const completed = await executeProductImport(preview.batchId, admin.id);
    expect(completed).toMatchObject({ status: "COMPLETED", createdCount: 1 });

    const [variant] = await db.select().from(productVariants).where(eq(productVariants.sku, sku));
    const [product] = await db.select().from(products).where(eq(products.id, variant!.productId));
    expect(product?.categoryId).toBe(colCat!.id);
  });

  it("imports a sheet with no price column as Draft at the placeholder price", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const category = await categoryBySlug("tools");
    const csv = ["name,stock,status", `"Unpriced Gadget ${uniq("gad")}",4,ACTIVE`].join("\n");

    const preview = await previewProductImport({
      fileName: "name-only.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: category.id,
    });

    expect(preview.errorCount).toBe(0);
    expect(preview.validRows).toBe(1);
    expect(preview.rows[0]!.normalizedData?.retailPrice).toBe(100);
    expect(preview.rows[0]!.normalizedData?.priceMissing).toBe(true);
    expect(preview.rows[0]!.normalizedData?.status).toBe("DRAFT");
    expect(preview.warnings.some((w) => w.includes("placeholder"))).toBe(true);

    const completed = await executeProductImport(preview.batchId, admin.id);
    expect(completed).toMatchObject({ status: "COMPLETED", createdCount: 1 });

    const [importRow] = await db.select().from(productImportRows).where(eq(productImportRows.batchId, preview.batchId));
    const [product] = await db.select().from(products).where(eq(products.id, importRow!.productId!));
    const [variant] = await db.select().from(productVariants).where(eq(productVariants.id, importRow!.variantId!));
    expect(product?.status).toBe("DRAFT");
    expect(variant?.retailPrice).toBe(100);
  });

  it("rejects rows with a blank product name while importing the valid rows around them", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const category = await categoryBySlug("tools");
    const skuBlank = `AUR-NAME-${uniq("b").toUpperCase()}`;
    const skuGood = `AUR-NAME-${uniq("g").toUpperCase()}`;
    const csv = [
      "name,sku,retailPrice",
      `,${skuBlank},5000`,
      `"Named Item ${uniq("item")}",${skuGood},6000`,
    ].join("\n");

    const preview = await previewProductImport({
      fileName: "blank-name.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: category.id,
      executionMode: "PARTIAL",
      duplicateMode: "FAIL",
    });

    expect(preview.rows[0]!.issues.map((i) => i.code)).toContain("IMPORT_NAME_INVALID");
    expect(preview.validRows).toBe(1);
    expect(preview.errorCount).toBe(1);

    const completed = await executeProductImport(preview.batchId, admin.id);
    expect(completed).toMatchObject({ status: "COMPLETED", createdCount: 1, errorCount: 1 });

    const [blank] = await db.select().from(productVariants).where(eq(productVariants.sku, skuBlank));
    expect(blank).toBeUndefined();
    const [good] = await db.select().from(productVariants).where(eq(productVariants.sku, skuGood));
    expect(good).toBeTruthy();
  });
});

describe("bulk product import: existing SKU/Product Name matches are flagged and updatable", () => {
  it("updates the existing item when only the Product Name matches (no SKU in file)", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const category = await categoryBySlug("tools");
    const existing = await makeProduct({ name: `Existing Widget ${uniq("w")}`, stock: 4, retail: 1_000_000 });

    // No SKU column at all: the row can only be matched by Product Name.
    const csv = ["name,retailPrice,stock,status", `"${existing.product.name}",18000,50,ACTIVE`].join("\n");

    const preview = await previewProductImport({
      fileName: "update-by-name.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: category.id,
      duplicateMode: "UPDATE",
      executionMode: "PARTIAL",
    });

    expect(preview.errorCount).toBe(0);
    expect(preview.rows[0]!.action).toBe("UPDATE");
    expect(preview.rows[0]!.existingMatch).toMatchObject({ by: "name", sku: existing.variant.sku, productName: existing.product.name });
    // The matched variant's real SKU is stamped so execution updates it
    // instead of allocating a fresh auto-SKU.
    expect(preview.rows[0]!.normalizedData?.sku).toBe(existing.variant.sku);
    expect(preview.rows[0]!.normalizedData?.skuAutoGenerated).toBe(false);
    expect(preview.rows[0]!.normalizedData?.retailPrice).toBe(1_800_000);

    const completed = await executeProductImport(preview.batchId, admin.id);
    expect(completed).toMatchObject({ status: "COMPLETED", createdCount: 0, updatedCount: 1 });

    const [variant] = await db.select().from(productVariants).where(eq(productVariants.id, existing.variant.id));
    expect(variant?.retailPrice).toBe(1_800_000);
    expect(await stockOf(existing.variant.id)).toMatchObject({ onHand: 50 });
    const sameName = await db.select().from(products).where(eq(products.name, existing.product.name));
    expect(sameName).toHaveLength(1);
    const variantsOfProduct = await db.select().from(productVariants).where(eq(productVariants.productId, existing.product.id));
    expect(variantsOfProduct).toHaveLength(1);
  });

  it("skips a Product Name match in SKIP mode and errors on it in FAIL mode", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const category = await categoryBySlug("tools");
    const existing = await makeProduct({ name: `Existing Gadget ${uniq("g")}`, stock: 7, retail: 1_000_000 });
    const csv = ["name,retailPrice,stock", `"${existing.product.name}",999999,99`].join("\n");

    const skipPreview = await previewProductImport({
      fileName: "skip-by-name.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: category.id,
      duplicateMode: "SKIP",
      executionMode: "PARTIAL",
    });
    expect(skipPreview.errorCount).toBe(0);
    expect(skipPreview.rows[0]!.action).toBe("SKIP");
    expect(skipPreview.rows[0]!.existingMatch).toMatchObject({ by: "name", sku: existing.variant.sku });

    const skipped = await executeProductImport(skipPreview.batchId, admin.id);
    expect(skipped).toMatchObject({ status: "COMPLETED", createdCount: 0, skippedCount: 1 });
    const [afterSkip] = await db.select().from(productVariants).where(eq(productVariants.id, existing.variant.id));
    expect(afterSkip?.retailPrice).toBe(1_000_000);

    const failPreview = await previewProductImport({
      fileName: "fail-by-name.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: category.id,
      duplicateMode: "FAIL",
      executionMode: "PARTIAL",
    });
    expect(failPreview.errorCount).toBe(1);
    expect(failPreview.rows[0]!.action).toBe("ERROR");
    expect(failPreview.rows[0]!.existingMatch).toMatchObject({ by: "name", sku: existing.variant.sku });
    expect(failPreview.rows[0]!.issues.map((i) => i.code)).toContain("IMPORT_DUPLICATE_PRODUCT_NAME");
  });

  it("flags a SKU-only match (different Product Name) with the existing item", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const category = await categoryBySlug("tools");
    const existing = await makeProduct({ name: `Catalogued Part ${uniq("p")}`, stock: 3, retail: 1_000_000 });

    const csv = [
      "name,sku,retailPrice,stock",
      `"Renamed Part ${uniq("r")}",${existing.variant.sku},22000,9`,
    ].join("\n");

    const preview = await previewProductImport({
      fileName: "sku-match.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: category.id,
      duplicateMode: "SKIP",
      executionMode: "PARTIAL",
    });

    expect(preview.errorCount).toBe(0);
    expect(preview.rows[0]!.action).toBe("SKIP");
    expect(preview.rows[0]!.existingMatch).toMatchObject({ by: "sku", sku: existing.variant.sku, productName: existing.product.name });

    const completed = await executeProductImport(preview.batchId, admin.id);
    expect(completed).toMatchObject({ status: "COMPLETED", createdCount: 0, skippedCount: 1 });
    const [after] = await db.select().from(productVariants).where(eq(productVariants.id, existing.variant.id));
    expect(after?.retailPrice).toBe(1_000_000);
  });
});

describe("bulk product import: large preview persistence", () => {
  it("saves a 9,094-row preview without exceeding PostgreSQL's bound-parameter ceiling", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const category = await categoryBySlug("tools");
    const prefix = uniq("bulk9094").toUpperCase();
    const csv = [
      "name,sku,retailPrice,stock",
      ...Array.from({ length: 9_094 }, (_, i) => `"Bulk ${prefix} Item ${i + 1}",${prefix}-${i + 1},10000,1`),
    ].join("\n");

    const preview = await previewProductImport({
      fileName: "large-9094.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: category.id,
      duplicateMode: "SKIP",
      executionMode: "PARTIAL",
    });

    expect(preview.totalRows).toBe(9_094);
    expect(preview.validRows).toBe(9_094);
    expect(preview.errorCount).toBe(0);

    const persisted = await db
      .select({ id: productImportRows.id })
      .from(productImportRows)
      .where(eq(productImportRows.batchId, preview.batchId));
    expect(persisted).toHaveLength(9_094);
  });
});

describe("bulk product import: chunked, resumable execution", () => {
  const makePreview = async (count: number, executionMode: "ATOMIC" | "PARTIAL") => {
    const admin = await makeUser({ role: "super_admin" });
    const category = await categoryBySlug("tools");
    const prefix = uniq("chunk").toUpperCase();
    const csv = [
      "name,sku,retailPrice,stock",
      ...Array.from({ length: count }, (_, i) => `"Chunk ${prefix} Item ${i + 1}",${prefix}-${i + 1},10000,1`),
    ].join("\n");
    const preview = await previewProductImport({
      fileName: `chunk-${executionMode.toLowerCase()}.csv`,
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: category.id,
      duplicateMode: "SKIP",
      executionMode,
    });
    expect(preview.errorCount).toBe(0);
    return { admin, preview };
  };

  it("executes a PARTIAL batch over multiple resumable chunks", async () => {
    const count = IMPORT_EXECUTION_CHUNK_SIZE + 1;
    const { admin, preview } = await makePreview(count, "PARTIAL");

    const first = await executeProductImport(preview.batchId, admin.id);
    expect(first?.status).toBe("PREVIEW");
    expect(first?.createdCount).toBe(IMPORT_EXECUTION_CHUNK_SIZE);

    const second = await executeProductImport(preview.batchId, admin.id);
    expect(second?.status).toBe("COMPLETED");
    expect(second?.createdCount).toBe(count);
  });

  it("executes an ATOMIC batch over multiple resumable chunks", async () => {
    const count = IMPORT_EXECUTION_CHUNK_SIZE + 1;
    const { admin, preview } = await makePreview(count, "ATOMIC");

    const first = await executeProductImport(preview.batchId, admin.id);
    expect(first?.status).toBe("PREVIEW");
    expect(first?.createdCount).toBe(IMPORT_EXECUTION_CHUNK_SIZE);

    const second = await executeProductImport(preview.batchId, admin.id);
    expect(second?.status).toBe("COMPLETED");
    expect(second?.createdCount).toBe(count);
  });

  it("refuses a fresh PROCESSING batch but resumes a stale one", async () => {
    const { admin, preview } = await makePreview(2, "PARTIAL");

    await db.execute(
      sql`update product_import_batches set status = 'PROCESSING', updated_at = now() where id = ${preview.batchId}`,
    );
    await expect(executeProductImport(preview.batchId, admin.id)).rejects.toMatchObject({
      code: "IMPORT_BATCH_PROCESSING",
    });

    await db.execute(
      sql`update product_import_batches set updated_at = now() - interval '10 minutes' where id = ${preview.batchId}`,
    );
    const completed = await executeProductImport(preview.batchId, admin.id);
    expect(completed?.status).toBe("COMPLETED");
    expect(completed?.createdCount).toBe(2);
  });

  it("resumes a FAILED batch instead of stranding it", async () => {
    const { admin, preview } = await makePreview(2, "PARTIAL");
    await db.update(productImportBatches).set({ status: "FAILED" }).where(eq(productImportBatches.id, preview.batchId));

    const completed = await executeProductImport(preview.batchId, admin.id);
    expect(completed?.status).toBe("COMPLETED");
    expect(completed?.createdCount).toBe(2);
  });
});

describe("bulk product import: image URL cells", () => {
  it("auto-maps 'Image URL(s)' and keeps comma-bearing URLs intact while splitting real URL lists", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const category = await categoryBySlug("tools");
    const prefix = uniq("imgurl").toUpperCase();
    const cloudinaryUrl =
      "https://img.bobshop.co.za/f_auto,q_auto:eco,d_notfound.png/https://img.myipadbox.com/sec/product_raw/EDA005665830.jpg";
    const queryUrl = "https://i0.wp.com/phonexperts.ng/wp-content/uploads/2023/03/EDA00305907.jpg?fit=300,300&ssl=1";
    const csv = [
      "name,sku,category,retailPrice,stock,Image URL(s)",
      `"Cloudinary Part ${prefix}",${prefix}-CLOUD,${category.name},10000,1,"${cloudinaryUrl}"`,
      `"Query Part ${prefix}",${prefix}-QUERY,${category.name},10000,1,"${queryUrl}"`,
      `"Two Images ${prefix}",${prefix}-TWO,${category.name},10000,1,"https://a.example/one.jpg?fit=300,300, https://b.example/two.jpg"`,
    ].join("\n");

    const preview = await previewProductImport({
      fileName: "image-urls.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: category.id,
      duplicateMode: "SKIP",
      executionMode: "PARTIAL",
    });

    expect(preview.columnMapping.imageUrl).toBe("Image URL(s)");
    expect(preview.errorCount).toBe(0);
    expect(preview.rows[0]!.normalizedData?.imageUrls).toEqual([cloudinaryUrl]);
    expect(preview.rows[1]!.normalizedData?.imageUrls).toEqual([queryUrl]);
    expect(preview.rows[2]!.normalizedData?.imageUrls).toEqual([
      "https://a.example/one.jpg?fit=300,300",
      "https://b.example/two.jpg",
    ]);
  });
});

describe("bulk product import: duplicate name listing & in-place row edits", () => {
  it("lists every scoped duplicate in preview and fixes rows via updateImportPreviewRow", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const category = await categoryBySlug("tools");
    const otherCategory = await categoryBySlug("screens");
    const prefix = uniq("dupname").toUpperCase();
    const makeScopedProduct = async (name: string) => {
      const [p] = await db
        .insert(products)
        .values({ name, slug: uniq("prod"), categoryId: category.id, status: "ACTIVE", warrantyMonths: 3, qualityGrade: "Original" })
        .returning();
      return p!;
    };
    // Products with no variants: execution's scoped name reservation sees
    // them, but variant-based preview matching cannot — preview must
    // still list both duplicates up front.
    const dupName1 = `Honor Dupalpha ${uniq("h10")}`;
    const dupName2 = `Honor Dupbeta ${uniq("h20")}`;
    await makeScopedProduct(dupName1);
    await makeScopedProduct(dupName2);

    const csv = [
      "name,sku,retailPrice,stock",
      `"${dupName1}",${prefix}-1,10000,1`,
      `"${dupName2}",${prefix}-2,10000,1`,
    ].join("\n");
    const preview = await previewProductImport({
      fileName: "scoped-duplicates.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: category.id,
      duplicateMode: "SKIP",
      executionMode: "PARTIAL",
    });

    expect(preview.errorCount).toBe(2);
    expect(preview.rows[0]!.issues.map((i) => i.code)).toContain("IMPORT_DUPLICATE_PRODUCT_NAME");
    expect(preview.rows[1]!.issues.map((i) => i.code)).toContain("IMPORT_DUPLICATE_PRODUCT_NAME");
    expect(preview.rows[0]!.normalizedData?.name).toBe(dupName1);

    const renamed = await updateImportPreviewRow({
      batchId: preview.batchId,
      rowNumber: preview.rows[0]!.rowNumber,
      updates: { name: `Honor Renamed ${uniq("r")}` },
      actorId: admin.id,
    });
    expect(renamed.row.status).toBe("VALID");
    expect(renamed.row.action).toBe("CREATE");
    expect(renamed.errorCount).toBe(1);
    expect(renamed.validRows).toBe(1);

    const recategorized = await updateImportPreviewRow({
      batchId: preview.batchId,
      rowNumber: preview.rows[1]!.rowNumber,
      updates: { categoryId: otherCategory.id },
      actorId: admin.id,
    });
    expect(recategorized.row.status).toBe("VALID");
    expect(recategorized.errorCount).toBe(0);
    expect(recategorized.validRows).toBe(2);

    const completed = await executeProductImport(preview.batchId, admin.id);
    expect(completed?.status).toBe("COMPLETED");
    expect(completed?.createdCount).toBe(2);
  });

  it("skips individual items, supports bulk skip, and un-skips via a row update", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const category = await categoryBySlug("tools");
    const prefix = uniq("skipdup").toUpperCase();
    const dupName = `Honor Skipdup ${uniq("hs")}`;
    await db.insert(products).values({
      name: dupName,
      slug: uniq("prod"),
      categoryId: category.id,
      status: "ACTIVE",
      warrantyMonths: 3,
      qualityGrade: "Original",
    });

    const csv = [
      "name,sku,retailPrice,stock",
      `"${dupName}",${prefix}-DUP,10000,1`,
      `"Normal ${prefix} Item",${prefix}-OK,10000,1`,
    ].join("\n");
    const preview = await previewProductImport({
      fileName: "skip-duplicates.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: category.id,
      duplicateMode: "SKIP",
      executionMode: "PARTIAL",
    });
    expect(preview.errorCount).toBe(1);

    const skipped = await skipImportPreviewRows({
      batchId: preview.batchId,
      rowNumbers: [preview.rows[0]!.rowNumber],
      actorId: admin.id,
    });
    expect(skipped.rows).toHaveLength(1);
    expect(skipped.rows[0]).toMatchObject({ status: "VALID", action: "SKIP" });
    expect(skipped.errorCount).toBe(0);
    expect(skipped.plannedSkips).toBe(1);

    const unskipped = await updateImportPreviewRow({
      batchId: preview.batchId,
      rowNumber: preview.rows[0]!.rowNumber,
      updates: { skip: false, name: `Honor Unskipped ${uniq("u")}` },
      actorId: admin.id,
    });
    expect(unskipped.row.status).toBe("VALID");
    expect(unskipped.row.action).toBe("CREATE");

    const completed = await executeProductImport(preview.batchId, admin.id);
    expect(completed?.status).toBe("COMPLETED");
    expect(completed?.createdCount).toBe(2);
    expect(completed?.skippedCount).toBe(0);
  });

  it("flags rows that became duplicates since preview instead of aborting the ATOMIC chunk", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const category = await categoryBySlug("tools");
    const prefix = uniq("staleatomic").toUpperCase();
    const futureName = `Honor Stale ${uniq("sa")}`;
    const normalName = `Normal ${prefix} Item`;

    const csv = [
      "name,sku,retailPrice,stock",
      `"${futureName}",${prefix}-1,10000,1`,
      `"${normalName}",${prefix}-2,10000,1`,
    ].join("\n");
    const preview = await previewProductImport({
      fileName: "stale-atomic.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: category.id,
      duplicateMode: "UPDATE",
      executionMode: "ATOMIC",
    });
    expect(preview.errorCount).toBe(0);

    // Another import creates the same scoped name before this batch runs.
    await db.insert(products).values({
      name: futureName,
      slug: uniq("prod"),
      categoryId: category.id,
      status: "ACTIVE",
      warrantyMonths: 3,
      qualityGrade: "Original",
    });

    await expect(executeProductImport(preview.batchId, admin.id)).rejects.toMatchObject({
      code: "IMPORT_ATOMIC_HAS_ERRORS",
    });

    const [batch] = await db
      .select()
      .from(productImportBatches)
      .where(eq(productImportBatches.id, preview.batchId));
    expect(batch?.status).toBe("PREVIEW");
    expect(batch?.errorCount).toBe(1);

    const rows = await db
      .select()
      .from(productImportRows)
      .where(eq(productImportRows.batchId, preview.batchId))
      .orderBy(productImportRows.rowNumber);
    expect(rows[0]).toMatchObject({ status: "ERROR", action: "ERROR" });
    expect(rows[0]!.issues.map((i) => i.code)).toContain("IMPORT_DUPLICATE_PRODUCT_NAME");
    expect(rows[1]).toMatchObject({ status: "VALID", action: "CREATE" });

    // ATOMIC: nothing from the aborted chunk was created.
    const [normalProduct] = await db.select().from(products).where(eq(products.name, normalName));
    expect(normalProduct).toBeUndefined();

    await skipImportPreviewRows({
      batchId: preview.batchId,
      rowNumbers: [rows[0]!.rowNumber],
      actorId: admin.id,
    });
    const completed = await executeProductImport(preview.batchId, admin.id);
    expect(completed?.status).toBe("COMPLETED");
    expect(completed?.createdCount).toBe(1);
    expect(completed?.skippedCount).toBe(1);
  });

  it("creates missing brands from the file Brand column and preserves brand on re-upload", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const category = await categoryBySlug("tools");
    const prefix = uniq("filebrand").toUpperCase();
    const brandName = `Zbrand ${uniq("zb")}`;
    const productName = `Board ${prefix} Item`;

    const csvWithBrand = (price: number, withBrand: boolean) =>
      [
        withBrand ? "name,sku,brand,retailPrice,stock" : "name,sku,retailPrice,stock",
        withBrand
          ? `"${productName}",${prefix}-1,${brandName},${price},1`
          : `"${productName}",${prefix}-1,${price},1`,
      ].join("\n");

    // First upload in selected-category mode with NO brand selected: the
    // file's Brand column must still be honoured (created on import).
    const preview1 = await previewProductImport({
      fileName: "brand-create.csv",
      buffer: Buffer.from(csvWithBrand(10000, true), "utf8"),
      actorId: admin.id,
      categoryId: category.id,
      duplicateMode: "SKIP",
      executionMode: "PARTIAL",
    });
    expect(preview1.rows[0]).toMatchObject({ status: "VALID", action: "CREATE" });
    expect(preview1.rows[0]!.normalizedData?.brand).toBe(brandName);

    const done1 = await executeProductImport(preview1.batchId, admin.id);
    expect(done1?.status).toBe("COMPLETED");
    const [created] = await db.select().from(products).where(eq(products.name, productName));
    expect(created?.brandId).toBeTruthy();
    const [createdBrand] = await db.select().from(brands).where(eq(brands.id, created!.brandId!));
    expect(createdBrand?.name).toBe(brandName);

    // Re-upload with UPDATE: brand from the file is applied (same brand),
    // and the price change lands on the existing variant.
    const preview2 = await previewProductImport({
      fileName: "brand-update.csv",
      buffer: Buffer.from(csvWithBrand(12000, true), "utf8"),
      actorId: admin.id,
      categoryId: category.id,
      duplicateMode: "UPDATE",
      executionMode: "PARTIAL",
    });
    expect(preview2.rows[0]).toMatchObject({ status: "VALID", action: "UPDATE" });
    const done2 = await executeProductImport(preview2.batchId, admin.id);
    expect(done2?.status).toBe("COMPLETED");
    const [afterUpdate] = await db.select().from(products).where(eq(products.id, created!.id));
    expect(afterUpdate?.brandId).toBe(created!.brandId);

    // Re-upload WITHOUT a brand column must not clear the existing brand.
    const preview3 = await previewProductImport({
      fileName: "brand-absent.csv",
      buffer: Buffer.from(csvWithBrand(13000, false), "utf8"),
      actorId: admin.id,
      categoryId: category.id,
      duplicateMode: "UPDATE",
      executionMode: "PARTIAL",
    });
    const done3 = await executeProductImport(preview3.batchId, admin.id);
    expect(done3?.status).toBe("COMPLETED");
    const [afterNoBrand] = await db.select().from(products).where(eq(products.id, created!.id));
    expect(afterNoBrand?.brandId).toBe(created!.brandId);
  });

  it("loops batch rows, diffs duplicates against the live catalog, and applies file updates", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const category = await categoryBySlug("tools");
    const prefix = uniq("dupreview").toUpperCase();
    const dupName = `Dup Product ${uniq("dr")}`;
    const existing = await makeProduct({ stock: 4, retail: 1_000_000 });
    await db.update(products).set({ name: dupName, brandId: null }).where(eq(products.id, existing.product.id));

    const csv = [
      "name,sku,retailPrice,stock",
      `"${dupName}",${existing.variant.sku},12000,9`,
      `"${dupName}",${prefix}-NAME,13000,2`,
      `"Brand New ${prefix} Item",${prefix}-NEW,9000,1`,
    ].join("\n");
    const preview = await previewProductImport({
      fileName: "dup-review.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: category.id,
      duplicateMode: "SKIP",
      executionMode: "PARTIAL",
    });

    const review = await getDuplicateReview(preview.batchId);
    expect(review).not.toBeNull();
    // Rows 1 (SKU match) and 2 (name match) are duplicates; row 3 is new.
    expect(review!.summary.duplicates).toBe(2);
    expect(review!.summary.changed).toBe(2);
    const bySku = review!.rows.find((r) => r.matchedBy === "sku");
    const byName = review!.rows.find((r) => r.matchedBy === "name");
    expect(bySku?.existingProduct?.id).toBe(existing.product.id);
    expect(byName?.existingProduct?.id).toBe(existing.product.id);
    expect(bySku!.differences.map((d) => d.field)).toContain("retailPrice");
    expect(bySku!.differences.map((d) => d.field)).toContain("stock");

    // Apply the SKU-matched row: price + stock land on the existing variant.
    const applied = await applyDuplicateRowUpdates({
      batchId: preview.batchId,
      rowNumbers: [bySku!.rowNumber],
      actorId: admin.id,
    });
    expect(applied.updatedCount).toBe(1);
    expect(applied.failedRows).toEqual([]);
    const [variantAfter] = await db.select().from(productVariants).where(eq(productVariants.id, existing.variant.id));
    expect(variantAfter?.retailPrice).toBe(1_200_000);
    expect(await stockOf(existing.variant.id)).toEqual(expect.objectContaining({ onHand: 9 }));

    // The applied row drops out of the duplicate loop; the name-matched
    // row remains and can now be applied too.
    const review2 = await getDuplicateReview(preview.batchId);
    expect(review2!.summary.duplicates).toBe(1);
    const applied2 = await applyDuplicateRowUpdates({
      batchId: preview.batchId,
      rowNumbers: [review2!.rows[0]!.rowNumber],
      actorId: admin.id,
    });
    expect(applied2.updatedCount).toBe(1);
    const [variantAfter2] = await db.select().from(productVariants).where(eq(productVariants.id, existing.variant.id));
    expect(variantAfter2?.retailPrice).toBe(1_300_000);
  });

  it("applies partial duplicate updates when the file leaves price and other fields blank", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const category = await categoryBySlug("tools");
    const dupName = `Partial Product ${uniq("pp")}`;
    const existing = await makeProduct({ stock: 4, retail: 1_000_000, wholesale: 800_000 });
    await db.update(products).set({ name: dupName, brandId: null }).where(eq(products.id, existing.product.id));

    // Blank retailPrice: only stock changes. Preview stamps the ₦1
    // placeholder + DRAFT status onto such SKIP rows, so this also
    // proves the apply path patches silent fields from the live record
    // instead of clearing wholesale prices or flipping status.
    const csv = ["name,sku,retailPrice,stock", `"${dupName}",${existing.variant.sku},,7`].join("\n");
    const preview = await previewProductImport({
      fileName: "dup-partial.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: category.id,
      duplicateMode: "SKIP",
      executionMode: "PARTIAL",
    });

    const review = await getDuplicateReview(preview.batchId);
    expect(review!.summary.duplicates).toBe(1);
    expect(review!.summary.changed).toBe(1);
    const row = review!.rows[0]!;
    expect(row.differences.map((d) => d.field)).toEqual(["stock"]);
    // Updated-file preview: price kept from Avalon, stock from the file.
    const retailField = row.previewFields.find((f) => f.field === "retailPrice")!;
    expect(retailField.fileValue).toBeNull();
    expect(retailField.finalValue).toBe("₦10,000");
    expect(row.previewFields.find((f) => f.field === "stock")!.finalValue).toBe("7");

    const applied = await applyDuplicateRowUpdates({ batchId: preview.batchId, rowNumbers: [row.rowNumber], actorId: admin.id });
    expect(applied.failedRows).toEqual([]);
    expect(applied.updatedCount).toBe(1);
    const [variantAfter] = await db.select().from(productVariants).where(eq(productVariants.id, existing.variant.id));
    expect(variantAfter?.retailPrice).toBe(1_000_000);
    expect(variantAfter?.wholesalePrice).toBe(800_000);
    expect(await stockOf(existing.variant.id)).toEqual(expect.objectContaining({ onHand: 7 }));
    const [productAfter] = await db.select().from(products).where(eq(products.id, existing.product.id));
    expect(productAfter?.status).toBe("ACTIVE");
  });
});
