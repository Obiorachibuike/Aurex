import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db";
import { categories, inventoryMovements, priceHistory, productImportRows, productVariants, products } from "@/db/schema";
import {
  executeProductImport,
  previewProductImport,
  rollbackImportBatch,
} from "@/services/product-import";
import { makeProduct, makeUser, stockOf, uniq } from "../helpers/fixtures";

afterAll(async () => closeDb());

describe("bulk product import: preview, atomic vs partial execution, duplicate modes & rollback", () => {
  it("blocks ATOMIC execution when any row has validation errors without mutating catalog", async () => {
    const admin = await makeUser({ role: "super_admin" });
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
      executionMode: "ATOMIC",
      duplicateMode: "FAIL",
      autoCreateCategories: true,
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

    const skuGood = `AUR-PRT-${uniq("g").toUpperCase()}`;
    const skuConflict = `AUR-PRT-${uniq("c").toUpperCase()}`;
    const json = JSON.stringify([
      {
        name: "Redmi Note 13 Display",
        sku: skuGood,
        category: "Bulk Screens",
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
        category: "Bulk Screens",
        retailPrice: 12000,
        stock: 4,
      },
    ]);

    const preview = await previewProductImport({
      fileName: "partial.json",
      buffer: Buffer.from(json, "utf8"),
      actorId: admin.id,
      executionMode: "PARTIAL",
      duplicateMode: "FAIL",
      autoCreateCategories: true,
      autoCreateBrands: true,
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
    const existing = await makeProduct({ stock: 6, retail: 2_000_000, wholesale: 1_700_000 });
    const newSku = `AUR-RB-${uniq("n").toUpperCase()}`;

    const csv = [
      "name,sku,category,retailPrice,wholesalePrice,stock",
      `"${existing.product.name}",${existing.variant.sku},tools,25000,21000,16`,
      `"Brand New Flex Cable",${newSku},"Flex Cables",7500,6000,22`,
    ].join("\n");

    const preview = await previewProductImport({
      fileName: "update-and-rollback.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      executionMode: "ATOMIC",
      duplicateMode: "UPDATE",
      autoCreateCategories: true,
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

  it("imports a minimal name-and-price sheet without category, brand, or SKU columns", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const csv = ["name,retailPrice,stock", "Compact Wireless Charger,12500,7"].join("\n");

    const preview = await previewProductImport({
      fileName: "minimal.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
    });

    expect(preview.errorCount).toBe(0);
    expect(preview.validRows).toBe(1);
    expect(preview.warnings).toContain("Rows without a category will be filed under Uncategorized.");

    const completed = await executeProductImport(preview.batchId, admin.id);
    expect(completed).toMatchObject({ status: "COMPLETED", createdCount: 1, errorCount: 0 });

    const [importRow] = await db.select().from(productImportRows).where(eq(productImportRows.batchId, preview.batchId));
    expect(importRow?.sku).toMatch(/^AUR-UNC-\d{6}$/);
    const [product] = await db.select().from(products).where(eq(products.id, importRow!.productId!));
    const [category] = await db.select().from(categories).where(eq(categories.id, product!.categoryId));
    const [variant] = await db.select().from(productVariants).where(eq(productVariants.id, importRow!.variantId!));
    expect(category?.name).toBe("Uncategorized");
    expect(variant?.sku).toBe(importRow?.sku);
    expect(variant?.retailPrice).toBe(1_250_000);
  });
});
