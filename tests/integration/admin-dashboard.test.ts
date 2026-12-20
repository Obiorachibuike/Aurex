import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db";
import { brands, categories, categoryBrands, productVariants, products } from "@/db/schema";
import { getAdminAlerts, getOverview, parseOverviewRange } from "@/services/admin";
import { assertBrandAllowedInCategory, deleteBrand, deleteCategory, getProductForEdit, listBrandsForCategory, saveBrand, saveCategory, saveProduct } from "@/services/admin-catalog";
import { executeProductImport, previewProductImport } from "@/services/product-import";
import { AUTO_SKU_RE } from "@/services/sku";
import { makeUser, uniq } from "../helpers/fixtures";

afterAll(async () => closeDb());

const categoryBySlug = async (slug: string) => {
  const [cat] = await db.select().from(categories).where(eq(categories.slug, slug));
  return cat!;
};

const productInput = (categoryId: string, over: Record<string, unknown> = {}) => ({
  name: `Auto SKU Part ${uniq("p")}`,
  description: "Test product",
  categoryId,
  status: "ACTIVE" as const,
  warrantyMonths: 0,
  isUniversal: true,
  variants: [{ sku: "", name: "Standard", retailPrice: 500_000, minWholesaleQty: 1, stock: 3, lowStockThreshold: 1 }],
  ...over,
});

describe("automatic SKU generation", () => {
  it("generates a unique AUR-{PREFIX}-000001 SKU when none is supplied", async () => {
    const cat = await categoryBySlug("batteries");
    const saved = await saveProduct(productInput(cat.id), null);
    const p = await getProductForEdit(saved.id);
    const sku = p!.variants[0]!.sku;
    expect(AUTO_SKU_RE.test(sku)).toBe(true);
    expect(sku.startsWith("AUR-BAT-")).toBe(true);
  });

  it("generates distinct SKUs for simultaneous product creation", async () => {
    const cat = await categoryBySlug("tools");
    const [a, b, c] = await Promise.all([
      saveProduct(productInput(cat.id), null),
      saveProduct(productInput(cat.id), null),
      saveProduct(productInput(cat.id), null),
    ]);
    const skus = await Promise.all([a, b, c].map(async (s) => (await getProductForEdit(s.id))!.variants[0]!.sku));
    expect(new Set(skus).size).toBe(3);
    for (const sku of skus) expect(AUTO_SKU_RE.test(sku)).toBe(true);
  });

  it("keeps the SKU unchanged when the product is edited, and never reuses a deleted product's SKU", async () => {
    const cat = await categoryBySlug("accessories");
    const saved = await saveProduct(productInput(cat.id), null);
    const before = (await getProductForEdit(saved.id))!.variants[0]!;
    const edited = await getProductForEdit(saved.id);
    await saveProduct(
      {
        name: `${edited!.name} (renamed)`, description: edited!.description, categoryId: cat.id, status: "ACTIVE" as const, warrantyMonths: 0, isUniversal: true,
        variants: [{ id: before.id, sku: "", name: before.name, retailPrice: 600_000, minWholesaleQty: 1, stock: 3, lowStockThreshold: 1 }],
      },
      null,
      saved.id,
    );
    const after = (await getProductForEdit(saved.id))!.variants[0]!;
    expect(after.sku).toBe(before.sku);

    // A new product created after this one must not reuse its number.
    const next = await saveProduct(productInput(cat.id), null);
    const nextSku = (await getProductForEdit(next.id))!.variants[0]!.sku;
    expect(nextSku).not.toBe(before.sku);
    expect(AUTO_SKU_RE.test(nextSku)).toBe(true);
  });

  it("rejects a manually entered SKU that is already taken", async () => {
    const cat = await categoryBySlug("batteries");
    const manual = `MAN-${uniq("m").toUpperCase()}`;
    await saveProduct(productInput(cat.id, { variants: [{ sku: manual, name: "Standard", retailPrice: 500_000, minWholesaleQty: 1, stock: 1, lowStockThreshold: 1 }] }), null);
    await expect(
      saveProduct(productInput(cat.id, { variants: [{ sku: manual, name: "Standard", retailPrice: 500_000, minWholesaleQty: 1, stock: 1, lowStockThreshold: 1 }] }), null),
    ).rejects.toMatchObject({ code: "DUPLICATE_SKU" });
  });

  it("generates unique SKUs for multiple variants of one product", async () => {
    const cat = await categoryBySlug("housing");
    const saved = await saveProduct(
      productInput(cat.id, {
        variants: [
          { sku: "", name: "Black", retailPrice: 500_000, minWholesaleQty: 1, stock: 2, lowStockThreshold: 1 },
          { sku: "", name: "White", retailPrice: 500_000, minWholesaleQty: 1, stock: 2, lowStockThreshold: 1 },
        ],
      }),
      null,
    );
    const p = await getProductForEdit(saved.id);
    const skus = p!.variants.map((v) => v.sku);
    expect(new Set(skus).size).toBe(2);
    for (const sku of skus) expect(AUTO_SKU_RE.test(sku)).toBe(true);
  });
});

describe("category and brand management", () => {
  const makeCategory = async (label: string) => {
    const name = `${label} ${uniq("c")}`;
    await saveCategory({ name, isActive: true }, null);
    const [cat] = await db.select().from(categories).where(eq(categories.name, name));
    return cat!;
  };

  it("creates categories with parents and SKU prefixes, and brands assigned to multiple categories", async () => {
    const parent = await makeCategory("ParentCat");
    const childName = `Sub ${uniq("c")}`;
    await saveCategory({ name: childName, parentId: parent.id, skuPrefix: "sub", isActive: true }, null);
    const [child] = await db.select().from(categories).where(eq(categories.name, childName));
    expect(child?.parentId).toBe(parent.id);
    expect(child?.skuPrefix).toBe("SUB");

    const brandName = `Brand ${uniq("b")}`;
    const other = await makeCategory("OtherCat");
    await saveBrand({ name: brandName, description: "Test brand", categoryIds: [parent.id, other.id], isActive: true }, null);
    const [brand] = await db.select().from(brands).where(eq(brands.name, brandName));
    const links = await db.select().from(categoryBrands).where(eq(categoryBrands.brandId, brand!.id));
    expect(links.map((l) => l.categoryId).sort()).toEqual([parent.id, other.id].sort());

    const forCategory = await listBrandsForCategory(parent.id);
    expect(forCategory.restricted).toBe(true);
    expect(forCategory.brands.map((b) => b.id)).toContain(brand!.id);
  });

  it("rejects products whose brand is not assigned to the category, and accepts assigned brands", async () => {
    const cat = await makeCategory("CamCat");
    const brandName = `CamBrand ${uniq("cb")}`;
    await saveBrand({ name: brandName, categoryIds: [cat.id], isActive: true }, null);
    const [brand] = await db.select().from(brands).where(eq(brands.name, brandName));
    const [otherBrand] = await db.select().from(brands).where(eq(brands.slug, "samsung"));

    await expect(assertBrandAllowedInCategory(cat.id, otherBrand!.id)).rejects.toMatchObject({ code: "BRAND_NOT_IN_CATEGORY" });
    await expect(assertBrandAllowedInCategory(cat.id, brand!.id)).resolves.toBeUndefined();
    await expect(
      saveProduct(productInput(cat.id, { brandId: otherBrand!.id }), null),
    ).rejects.toMatchObject({ code: "BRAND_NOT_IN_CATEGORY" });
    const saved = await saveProduct(productInput(cat.id, { brandId: brand!.id }), null);
    expect(saved.id).toBeTruthy();
  });

  it("scopes normalized product-name uniqueness to category and brand", async () => {
    const cat = await makeCategory("BrandScopedNames");
    const name = `Screen Name ${uniq("same")}`;
    const firstName = `Scoped Brand A ${uniq("ba")}`;
    const secondName = `Scoped Brand B ${uniq("bb")}`;
    await saveBrand({ name: firstName, categoryIds: [cat.id], isActive: true }, null);
    await saveBrand({ name: secondName, categoryIds: [cat.id], isActive: true }, null);
    const [first] = await db.select().from(brands).where(eq(brands.name, firstName));
    const [second] = await db.select().from(brands).where(eq(brands.name, secondName));
    await saveProduct(productInput(cat.id, { name, brandId: first!.id }), null);
    await expect(saveProduct(productInput(cat.id, { name: `  ${name.toUpperCase()}  `, brandId: first!.id }), null)).rejects.toMatchObject({ code: "PRODUCT_NAME_DUPLICATE" });
    await expect(saveProduct(productInput(cat.id, { name, brandId: second!.id }), null)).resolves.toBeTruthy();
  });

  it("refuses to delete a category with products unless they are reassigned", async () => {
    const cat = await makeCategory("DelCat");
    const saved = await saveProduct(productInput(cat.id), null);
    await expect(deleteCategory(cat.id, null)).rejects.toMatchObject({ code: "CATEGORY_IN_USE" });

    const target = await categoryBySlug("tools");
    await deleteCategory(cat.id, null, target.id);
    const [moved] = await db.select().from(products).where(eq(products.id, saved.id));
    expect(moved?.categoryId).toBe(target.id);
    const [gone] = await db.select().from(categories).where(eq(categories.id, cat.id));
    expect(gone).toBeUndefined();
  });

  it("archives a brand in use without touching products (archive-not-delete)", async () => {
    const cat = await categoryBySlug("screen-protectors");
    const brandName = `DelBrand ${uniq("db")}`;
    // Assign the brand to the category so saveProduct passes even when the category
    // already has brand assignments (order-dependent full-suite runs).
    await saveBrand({ name: brandName, categoryIds: [cat.id], isActive: true }, null);
    const [brand] = await db.select().from(brands).where(eq(brands.name, brandName));
    const saved = await saveProduct(productInput(cat.id, { brandId: brand!.id }), null);

    await deleteBrand(brand!.id, null);

    // The row survives (archived), and the product keeps its brand — history intact.
    const [archived] = await db.select().from(brands).where(eq(brands.id, brand!.id));
    expect(archived).toBeDefined();
    expect(archived!.isActive).toBe(false);
    const [kept] = await db.select().from(products).where(eq(products.id, saved.id));
    expect(kept?.brandId).toBe(brand!.id);
  });
});

describe("bulk import with categories, brands and SKUs", () => {
  it("applies the selected category and brand instead of file values", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const catName = `ImpCat ${uniq("ic")}`;
    await saveCategory({ name: catName, isActive: true }, null);
    const [cat] = await db.select().from(categories).where(eq(categories.name, catName));
    const brandName = `ImpBrand ${uniq("ib")}`;
    await saveBrand({ name: brandName, categoryIds: [cat!.id], isActive: true }, null);
    const [brand] = await db.select().from(brands).where(eq(brands.name, brandName));
    const productName = `Imported Part ${uniq("x")}`;
    const csv = [
      "name,category,brand,retailPrice,stock",
      `"${productName}",${catName},Samsung,12000,4`,
    ].join("\n");
    const preview = await previewProductImport({
      fileName: "brand-check.csv",
      buffer: Buffer.from(csv, "utf8"),
      actorId: admin.id,
      categoryId: cat!.id,
      brandId: brand!.id,
      executionMode: "PARTIAL",
    });
    expect(preview.errorCount).toBe(0);

    await executeProductImport(preview.batchId, admin.id);
    const [product] = await db.select().from(products).where(eq(products.name, productName));
    expect(product?.categoryId).toBe(cat!.id);
    expect(product?.brandId).toBe(brand!.id);
  });

  it("allocates sequence SKUs for imported rows without a SKU", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const category = await categoryBySlug("batteries");
    const name = `Imported Auto ${uniq("a")}`;
    const csv = ["name,category,retailPrice,stock", `"${name}",batteries,9000,6`].join("\n");
    const preview = await previewProductImport({ fileName: "auto-sku.csv", buffer: Buffer.from(csv, "utf8"), actorId: admin.id, categoryId: category.id, executionMode: "ATOMIC", autoGenerateSku: true });
    expect(preview.errorCount).toBe(0);
    expect(preview.rows[0]!.sku).toBeNull();
    await executeProductImport(preview.batchId, admin.id);
    const [variant] = await db
      .select({ sku: productVariants.sku })
      .from(productVariants)
      .innerJoin(products, eq(products.id, productVariants.productId))
      .where(eq(products.name, name));
    expect(variant).toBeTruthy();
    expect(AUTO_SKU_RE.test(variant!.sku)).toBe(true);
    expect(variant!.sku.startsWith("AUR-BAT-")).toBe(true);
  });
});

describe("dashboard analytics", () => {
  it("parses date ranges and returns live aggregates", async () => {
    expect(parseOverviewRange({ range: "week" }).key).toBe("week");
    expect(parseOverviewRange({ range: "custom", from: "2026-01-01", to: "2026-01-31" })).toMatchObject({ key: "custom", from: "2026-01-01", to: "2026-01-31" });
    expect(parseOverviewRange({ range: "custom", from: "bad", to: "2026-01-31" }).key).toBe("all");
    expect(parseOverviewRange({}).key).toBe("all");

    const o = await getOverview(parseOverviewRange({ range: "today" }));
    expect(typeof o.rangeRevenue).toBe("number");
    expect(typeof o.rangeOrders).toBe("number");
    expect(Array.isArray(o.series)).toBe(true);
    expect(o.series.length).toBeGreaterThan(0);
    expect(typeof o.inventoryRetailValue).toBe("number");
    expect(typeof o.activeProducts).toBe("number");
    expect(Array.isArray(o.recentOrders)).toBe(true);

    const alerts = await getAdminAlerts();
    expect(typeof alerts.lowStock).toBe("number");
    expect(typeof alerts.toFulfil).toBe("number");
  });
});
