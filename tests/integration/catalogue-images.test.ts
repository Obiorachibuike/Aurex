import { asc, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { closeDb, db } from "@/db";
import { brands, catalogueImageReviews, categories, inventory, productImages, products, productVariants } from "@/db/schema";
import { readProgress } from "@/lib/catalogue-image/research";
import {
  addImageToProductByLookup,
  bulkCreateMissingProducts,
  createProductForCatalogueImage,
  decideCatalogueImage,
  listCatalogueImages,
  matchCatalogueImageToProduct,
  regenerateCatalogueImage,
  searchProductsForImageLookup,
  setCatalogueImageName,
} from "@/services/catalogue-images";
import { makeProduct, makeUser, uniq } from "../helpers/fixtures";

afterAll(async () => closeDb());

const made = readProgress().filter((r) => r.generation === "generated" && r.verification === "verified");
const [first, second] = made as [(typeof made)[number], (typeof made)[number]];
let actorId = "";
let productId = "";
const urls = async () => (await db.select({ url: productImages.url }).from(productImages).where(eq(productImages.productId, productId)).orderBy(asc(productImages.sortOrder))).map((i) => i.url);
const find = async (view: "approved" | "rejected" | "unconfirmed" | "confirmed", sku: string) => (await listCatalogueImages({ view, q: sku })).items.find((i) => i.sku === sku);

beforeAll(async () => {
  actorId = (await makeUser({ role: "super_admin" })).id;
  const made = await makeProduct({});
  productId = made.product.id;
  await db.update(productVariants).set({ sku: first.sku }).where(eq(productVariants.productId, productId));
  await db.delete(productImages).where(eq(productImages.productId, productId));
  await db.insert(productImages).values({ productId, url: "/staff-photo.jpg", sortOrder: 0 });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe("catalogue image review", () => {
  it("publishes only on approval, keeps existing images, and takes back only its own", async () => {
    expect(await find("confirmed", first.sku)).toMatchObject({ onProduct: false, product: { id: productId, images: 1 } });
    expect(await urls()).toEqual(["/staff-photo.jpg"]);

    expect(await decideCatalogueImage(first.sku, "APPROVED", actorId)).toEqual({ onProduct: true });
    await decideCatalogueImage(first.sku, "APPROVED", actorId);
    expect(await urls()).toEqual(["/staff-photo.jpg", first.outputFile]);
    expect(await find("approved", first.sku)).toMatchObject({ onProduct: true });

    await decideCatalogueImage(first.sku, "REJECTED", actorId, "Wrong connector");
    expect(await urls()).toEqual(["/staff-photo.jpg"]);
    expect(await find("rejected", first.sku)).toMatchObject({ staffNote: "Wrong connector" });
  });

  it("holds a new version for approval, then replaces the earlier one", async () => {
    await decideCatalogueImage(first.sku, "APPROVED", actorId);
    const input = { sku: first.sku, title: "Corrected name", specs: "Power", lightPart: false, photo: null, actorId };
    await expect(regenerateCatalogueImage(input)).rejects.toMatchObject({ code: "UPLOADS_NOT_CONFIGURED" });

    for (const key of ["CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"]) vi.stubEnv(key, "test");
    const url = "https://res.cloudinary.com/test/image/upload/v1/new.webp";
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ secure_url: url, public_id: "aurex/catalogue/new" })));
    expect(await regenerateCatalogueImage(input)).toBe(url);
    expect(await urls()).toEqual(["/staff-photo.jpg", first.outputFile]);
    expect(await find("unconfirmed", first.sku)).toMatchObject({ imageUrl: url, title: "CORRECTED NAME" });

    await decideCatalogueImage(first.sku, "APPROVED", actorId);
    expect(await urls()).toEqual(["/staff-photo.jpg", url]);
  });

  it("asks for a new review when the bundled image changes, and copes with products not in the shop", async () => {
    expect(await decideCatalogueImage(second.sku, "APPROVED", actorId)).toEqual({ onProduct: false });
    expect(await find("approved", second.sku)).toMatchObject({ product: null, onProduct: false });
    await db.update(catalogueImageReviews).set({ fingerprint: "older" }).where(eq(catalogueImageReviews.sku, second.sku));
    expect(await find("confirmed", second.sku)).toBeTruthy();
  });

  it("refuses rows without an image and rows that already had one", async () => {
    const rows = readProgress();
    await expect(decideCatalogueImage(rows.find((r) => r.generation === "no_photo")!.sku, "APPROVED", actorId)).rejects.toMatchObject({ code: "CATALOGUE_IMAGE_MISSING" });
    await expect(decideCatalogueImage(rows.find((r) => r.generation === "existing")!.sku, "REJECTED", actorId)).rejects.toMatchObject({ code: "CATALOGUE_IMAGE_EXISTING" });
  });

  it("finds products by name or SKU and adds an image directly to them", async () => {
    const name = `Lookup Part ${uniq("lk")}`;
    const made = await makeProduct({ name });
    expect((await searchProductsForImageLookup(name)).products.map((p) => p.id)).toContain(made.product.id);
    expect((await searchProductsForImageLookup(made.variant.sku.toLowerCase())).products.map((p) => p.id)).toContain(made.product.id);
    expect((await searchProductsForImageLookup(`no-such-product-${uniq("zz")}`)).products).toEqual([]);

    const before = (await searchProductsForImageLookup(made.variant.sku)).products.find((p) => p.id === made.product.id)!;
    expect(before.imageCount).toBe(0);
    expect(before.skus).toContain(made.variant.sku);
    const [toolsCat] = await db.select({ name: categories.name }).from(categories).where(eq(categories.slug, "tools"));
    expect(before.categoryName).toBe(toolsCat!.name);

    for (const key of ["CLOUDINARY_CLOUD_NAME", "CLOUDINARY_API_KEY", "CLOUDINARY_API_SECRET"]) vi.stubEnv(key, "test");
    const url = "https://res.cloudinary.com/test/image/upload/v1/lookup.webp";
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ secure_url: url, public_id: "aurex/products/lookup" })));
    const photo = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])], "part.png", { type: "image/png" });
    const stored = await addImageToProductByLookup({ productId: made.product.id, photo, actorId });
    expect(stored.url).toBe(url);
    const rows = await db.select({ url: productImages.url, alt: productImages.alt }).from(productImages).where(eq(productImages.productId, made.product.id));
    expect(rows).toEqual([{ url, alt: name }]);

    const after = (await searchProductsForImageLookup(made.variant.sku)).products.find((p) => p.id === made.product.id)!;
    expect(after.imageCount).toBe(1);
    expect(after.imageUrls).toEqual([url]);

    await expect(
      addImageToProductByLookup({ productId: "00000000-0000-0000-0000-000000000000", photo, actorId }),
    ).rejects.toMatchObject({ code: "PRODUCT_NOT_FOUND" });
  });

  it("matches an image to a product by hand and publishes it there on approval", async () => {
    // second.sku has no product in the shop (see earlier tests) and is
    // back in the confirmed queue after its bundled image changed.
    const target = await makeProduct({ name: `Match Target ${uniq("mt")}` });
    await db.delete(productImages).where(eq(productImages.productId, target.product.id));
    expect((await find("confirmed", second.sku))?.product ?? null).toBeNull();

    await matchCatalogueImageToProduct({ sku: second.sku, productId: target.product.id, actorId });
    const matchedItem = await find("confirmed", second.sku);
    expect(matchedItem?.product?.id).toBe(target.product.id);
    expect(matchedItem?.matchedProductId).toBe(target.product.id);
    expect(matchedItem?.manuallyMatched).toBe(true);

    await expect(
      matchCatalogueImageToProduct({ sku: second.sku, productId: "00000000-0000-0000-0000-000000000000", actorId }),
    ).rejects.toMatchObject({ code: "PRODUCT_NOT_FOUND" });

    // Approval publishes onto the matched product, not a SKU-resolved one.
    await decideCatalogueImage(second.sku, "APPROVED", actorId);
    const onTarget = await db.select({ url: productImages.url }).from(productImages).where(eq(productImages.productId, target.product.id)).orderBy(asc(productImages.sortOrder));
    expect(onTarget.map((i) => i.url)).toEqual([second.outputFile]);
    expect((await find("approved", second.sku))?.onProduct).toBe(true);

    // Unmatching takes the published image back off that product.
    await matchCatalogueImageToProduct({ sku: second.sku, productId: null, actorId });
    expect(await db.select({ url: productImages.url }).from(productImages).where(eq(productImages.productId, target.product.id))).toEqual([]);
    const after = await find("approved", second.sku);
    expect(after?.product ?? null).toBeNull();
    expect(after?.manuallyMatched).toBe(false);
  });

  it("treats a product with the same name and category as already in the shop", async () => {
    const row = made[2]!;
    const slug = row.category.toLowerCase().replace(/\s+/g, "-");
    const [existingCat] = await db.select({ id: categories.id }).from(categories).where(eq(categories.slug, slug));
    if (!existingCat) await db.insert(categories).values({ name: row.category, slug });

    // Same name, wrong category: still not in the shop.
    await makeProduct({ name: row.name, category: "tools" });
    expect((await find("confirmed", row.sku))?.product ?? null).toBeNull();

    // Same name and category: found by name + category, and approval publishes there.
    const target = await makeProduct({ name: row.name, category: slug });
    await db.delete(productImages).where(eq(productImages.productId, target.product.id));
    const found = await find("confirmed", row.sku);
    expect(found?.product?.id).toBe(target.product.id);
    expect(found?.nameMatched).toBe(true);
    expect(found?.manuallyMatched).toBe(false);
    expect(found?.category).toBe(row.category);
    expect(found?.productCategoryName).toBe(row.category);

    await decideCatalogueImage(row.sku, "APPROVED", actorId);
    const onTarget = await db.select({ url: productImages.url }).from(productImages).where(eq(productImages.productId, target.product.id)).orderBy(asc(productImages.sortOrder));
    expect(onTarget.map((i) => i.url)).toEqual([row.outputFile]);
    expect((await find("approved", row.sku))?.onProduct).toBe(true);
  });

  it("lists categories and filters the queue by category", async () => {
    const expected = readProgress().filter((r) => r.category === "Power Flex Cables").length;
    const all = await listCatalogueImages({ view: "confirmed" });
    expect(all.categories).toEqual([{ name: "Power Flex Cables", count: expected }]);
    expect(all.items.every((i) => i.category === "Power Flex Cables")).toBe(true);

    const filtered = await listCatalogueImages({ view: "confirmed", category: "Power Flex Cables" });
    expect(filtered.total).toBe(expected);
    expect(filtered.items.length).toBeGreaterThan(0);

    const none = await listCatalogueImages({ view: "confirmed", category: "No Such Category" });
    expect(none.total).toBe(0);
    expect(none.items).toEqual([]);
    // The dropdown options stay stable while a filter is active.
    expect(none.categories).toEqual([{ name: "Power Flex Cables", count: expected }]);
  });

  it("lets staff edit the name so the card finds the shop product, and clear it back", async () => {
    const row = made[3]!;
    const slug = row.category.toLowerCase().replace(/\s+/g, "-");
    const [existingCat] = await db.select({ id: categories.id }).from(categories).where(eq(categories.slug, slug));
    if (!existingCat) await db.insert(categories).values({ name: row.category, slug });
    const target = await makeProduct({ name: `Renamed Part ${uniq("rn")}`, category: slug });
    expect((await find("confirmed", row.sku))?.product ?? null).toBeNull();

    const renamed = await setCatalogueImageName({ sku: row.sku, name: target.product.name, actorId });
    expect(renamed.matchedProductName).toBe(target.product.name);
    const item = await find("confirmed", row.sku);
    expect(item?.name).toBe(target.product.name);
    expect(item?.catalogueName).toBe(row.name);
    expect(item?.nameEdited).toBe(true);
    expect(item?.product?.id).toBe(target.product.id);
    expect(item?.nameMatched).toBe(true);

    await setCatalogueImageName({ sku: row.sku, name: "", actorId });
    const cleared = await find("confirmed", row.sku);
    expect(cleared?.name).toBe(row.name);
    expect(cleared?.nameEdited).toBe(false);
    expect(cleared?.product ?? null).toBeNull();
  });

  it("creates the shop product from a card when no match exists, then approval publishes onto it", async () => {
    const row = made[4]!;
    const slug = row.category.toLowerCase().replace(/\s+/g, "-");
    const [existingCat] = await db.select({ id: categories.id }).from(categories).where(eq(categories.slug, slug));
    let categoryId = existingCat?.id;
    if (!categoryId) {
      const [created] = await db.insert(categories).values({ name: row.category, slug }).returning({ id: categories.id });
      categoryId = created!.id;
    }
    expect((await find("confirmed", row.sku))?.product ?? null).toBeNull();

    const [brand] = await db.insert(brands).values({ name: `Create Brand ${uniq("cb")}`, slug: uniq("cb") }).returning({ id: brands.id });
    const created = await createProductForCatalogueImage({ sku: row.sku, name: row.name, categoryId: categoryId!, brandId: brand!.id, variantSku: row.sku, retailPriceMinor: 850_000, compareAtPriceMinor: 1_200_000, quantity: 7, actorId });
    expect(created.categoryName).toBe(row.category);
    // Created live (active) by default, in the chosen brand.
    expect(created.status).toBe("ACTIVE");
    const [createdRow] = await db.select({ status: products.status, brandId: products.brandId }).from(products).where(eq(products.id, created.productId));
    expect(createdRow).toMatchObject({ status: "ACTIVE", brandId: brand!.id });
    const [createdVariant] = await db.select({ id: productVariants.id, retailPrice: productVariants.retailPrice, compareAtPrice: productVariants.compareAtPrice }).from(productVariants).where(eq(productVariants.productId, created.productId));
    expect(createdVariant).toMatchObject({ retailPrice: 850_000, compareAtPrice: 1_200_000 });
    const [createdStock] = await db.select({ onHand: inventory.onHand }).from(inventory).where(eq(inventory.variantId, createdVariant!.id));
    expect(createdStock!.onHand).toBe(7);
    expect((await find("confirmed", row.sku))?.product?.id).toBe(created.productId);

    await decideCatalogueImage(row.sku, "APPROVED", actorId);
    const onProduct = await db.select({ url: productImages.url }).from(productImages).where(eq(productImages.productId, created.productId)).orderBy(asc(productImages.sortOrder));
    expect(onProduct.map((i) => i.url)).toEqual([row.outputFile]);

    // Taken variant SKU: refused with a pointer to manual matching.
    await expect(
      createProductForCatalogueImage({ sku: made[5]!.sku, name: made[5]!.name, categoryId: categoryId!, variantSku: row.sku, retailPriceMinor: 100_000, actorId }),
    ).rejects.toMatchObject({ code: "CATALOGUE_SKU_EXISTS" });
    // Duplicate name in the category + brand: refused by the shop's name guard.
    await expect(
      createProductForCatalogueImage({ sku: made[5]!.sku, name: row.name, categoryId: categoryId!, brandId: brand!.id, variantSku: "FRESH-SKU-001", retailPriceMinor: 100_000, actorId }),
    ).rejects.toMatchObject({ code: "PRODUCT_NAME_DUPLICATE" });

    // Draft opt-out: staff can still create a hidden product when they tick the box.
    const draft = await createProductForCatalogueImage({ sku: made[5]!.sku, name: `${made[5]!.name} ${uniq("dr")}`, categoryId: categoryId!, variantSku: made[5]!.sku, retailPriceMinor: 100_000, status: "DRAFT", actorId });
    expect(draft.status).toBe("DRAFT");
    const [draftRow] = await db.select({ status: products.status }).from(products).where(eq(products.id, draft.productId));
    expect(draftRow!.status).toBe("DRAFT");
  });

  it("bulk-creates missing products at one price, live, and reports the ones it skips", async () => {
    const [rowA, rowB] = [made[6]!, made[7]!];
    const slug = rowA.category.toLowerCase().replace(/\s+/g, "-");
    const [existingCat] = await db.select({ id: categories.id }).from(categories).where(eq(categories.slug, slug));
    let categoryId = existingCat?.id;
    if (!categoryId) {
      const [createdCat] = await db.insert(categories).values({ name: rowA.category, slug }).returning({ id: categories.id });
      categoryId = createdCat!.id;
    }
    const [brand] = await db.insert(brands).values({ name: `Bulk Brand ${uniq("bb")}`, slug: uniq("bb") }).returning({ id: brands.id });
    expect((await find("confirmed", rowA.sku))?.product ?? null).toBeNull();

    // One price + category + brand creates the product (live) in one go.
    const bulk = await bulkCreateMissingProducts({ retailPriceMinor: 500_000, categoryId: categoryId!, brandId: brand!.id, compareAtPriceMinor: 900_000, quantity: 3, q: rowA.sku, actorId });
    expect(bulk.created).toContainEqual({ sku: rowA.sku, name: rowA.name });
    const productId = (await find("confirmed", rowA.sku))?.product?.id;
    expect(productId).toBeTruthy();
    const [createdRow] = await db.select({ status: products.status, brandId: products.brandId }).from(products).where(eq(products.id, productId!));
    expect(createdRow).toMatchObject({ status: "ACTIVE", brandId: brand!.id });
    const [variant] = await db.select({ id: productVariants.id, retailPrice: productVariants.retailPrice, compareAtPrice: productVariants.compareAtPrice }).from(productVariants).where(eq(productVariants.productId, productId!));
    expect(variant!.retailPrice).toBe(500_000);
    expect(variant!.compareAtPrice).toBe(900_000);
    const [bulkStock] = await db.select({ onHand: inventory.onHand }).from(inventory).where(eq(inventory.variantId, variant!.id));
    expect(bulkStock!.onHand).toBe(3);

    // Re-running over the same scope creates nothing twice.
    const again = await bulkCreateMissingProducts({ retailPriceMinor: 500_000, categoryId: categoryId!, brandId: brand!.id, q: rowA.sku, actorId });
    expect(again.created.map((c) => c.sku)).not.toContain(rowA.sku);
    expect(again.skipped.map((s) => s.sku)).not.toContain(rowA.sku);

    // A name already used in the chosen category is skipped with the reason named.
    await makeProduct({ name: rowB.name, category: "tools" });
    const [toolsCat] = await db.select({ id: categories.id }).from(categories).where(eq(categories.slug, "tools"));
    const blocked = await bulkCreateMissingProducts({ retailPriceMinor: 500_000, categoryId: toolsCat!.id, q: rowB.sku, actorId });
    expect(blocked.created.map((c) => c.sku)).not.toContain(rowB.sku);
    expect(blocked.skipped).toContainEqual(expect.objectContaining({ sku: rowB.sku }));
    expect(blocked.skipped.find((s) => s.sku === rowB.sku)!.reason.length).toBeGreaterThan(0);
    expect((await find("confirmed", rowB.sku))?.product ?? null).toBeNull();
  });
});
