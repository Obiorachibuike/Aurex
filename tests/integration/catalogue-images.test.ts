import { asc, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { closeDb, db } from "@/db";
import { catalogueImageReviews, productImages, productVariants } from "@/db/schema";
import { readProgress } from "@/lib/catalogue-image/research";
import { decideCatalogueImage, listCatalogueImages, regenerateCatalogueImage } from "@/services/catalogue-images";
import { makeProduct, makeUser } from "../helpers/fixtures";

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
});
