import { desc, eq, inArray, sql } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db";
import { auditLogs, authTokens, brands, categories, inventory, inventoryMovements, notifications, priceHistory, productImages, productRequests, products, productVariants, roles, userSessions, users } from "@/db/schema";
import { seedBase } from "@/db/seed/base";
import { MAIN_ADMIN_EMAIL } from "@/lib/auth/permissions";
import { sha256 } from "@/lib/crypto";
import { getInventoryReport, listStaffUsers, updateCustomer } from "@/services/admin";
import { attachImagesBySku, bulkGenerateProductDescriptions, bulkRestockProducts, bulkSetRetailPriceByScope, bulkSetWholesaleByScope, bulkUpdateProducts, getAttentionCounts, getProductForEdit, listCategoryHealth, listCategoryMargins, listProductsAdmin, listReorderReport, placeholderPriceBrandCounts, saveProduct, setVariantRetailPrice, setProductStatus } from "@/services/admin-catalog";
import { createProductFromProductRequest, createProductRequest } from "@/services/product-requests";
import { applyStocktake, parseCountedSheet, previewStocktake } from "@/services/stocktake";
import { authenticate, changePassword, createSession, destroySession, getSessionUser, getUserContext, hasPermission, inspectSessionToken, registerCustomer, requestPasswordReset, resetPassword, setUserRole, verifyEmail } from "@/services/auth";
import { getProductDetail, searchProducts } from "@/services/catalog";
import { adjustStock } from "@/services/inventory";
import { RETAIL_CONTEXT } from "@/services/pricing";
import { makeProduct, makeUser, stockOf, uniq } from "../helpers/fixtures";

afterAll(async () => {
  await closeDb();
});

const tokenFromEmail = async (recipient: string, template: string) => {
  const [n] = await db.select().from(notifications).where(eq(notifications.recipient, recipient)).orderBy(desc(notifications.createdAt));
  expect(n?.template).toBe(template);
  return new URL(String((n!.payload as { url: string }).url)).searchParams.get("token")!;
};

describe("registration, sign-in and sessions", () => {
  const email = `${uniq("reg")}@Example.com`;
  const password = "Str0ngPassword!";

  it("registers a customer with a hashed password and a verification email", async () => {
    const user = await registerCustomer({ name: "Ngozi Eze", email, password });
    expect(user.email).toBe(email.toLowerCase());
    expect(user.passwordHash).not.toContain(password);
    expect(user.emailVerifiedAt).toBeNull();
    const token = await tokenFromEmail(user.email, "welcome_verify");
    // Only a hash of the token is stored.
    const [row] = await db.select().from(authTokens).where(eq(authTokens.tokenHash, sha256(token)));
    expect(row).toBeTruthy();
    expect(await verifyEmail(token)).toBe(true);
    expect(await verifyEmail(token)).toBe(false); // single use
  });

  it("rejects a duplicate email regardless of letter case", async () => {
    await expect(registerCustomer({ name: "Someone Else", email: email.toUpperCase(), password })).rejects.toMatchObject({ code: "EMAIL_TAKEN" });
  });

  it("signs in with the right password only, with the same error for unknown accounts", async () => {
    expect((await authenticate(email, password)).email).toBe(email.toLowerCase());
    await expect(authenticate(email, "wrong-password")).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    await expect(authenticate("nobody@example.com", password)).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
  });

  it("creates a session that resolves to a customer without staff permissions, and can be revoked", async () => {
    const user = await authenticate(email, password);
    const { token } = await createSession(user.id);
    const session = await getSessionUser(token);
    expect(session?.roleKey).toBe("customer");
    expect(session?.isStaff).toBe(false);
    expect(hasPermission(session, "admin.access")).toBe(false);
    expect(session?.wholesaleApproved).toBe(false);
    expect(await getSessionUser("not-a-real-token")).toBeNull();
    await destroySession(token);
    expect(await getSessionUser(token)).toBeNull();
  });

  it("resets a password with a single-use token and signs out existing sessions", async () => {
    const user = await authenticate(email, password);
    const { token: sessionToken } = await createSession(user.id);
    await requestPasswordReset(email);
    const token = await tokenFromEmail(user.email, "password_reset");
    expect(await resetPassword(token, "An0therPassword!")).toBe(true);
    expect(await resetPassword(token, "ThirdPassw0rd!!")).toBe(false);
    expect(await getSessionUser(sessionToken)).toBeNull();
    await expect(authenticate(email, password)).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    await authenticate(email, "An0therPassword!");
    await expect(changePassword(user.id, "not-the-current", "Whatever12345!")).rejects.toBeTruthy();
  });

  it("does not reveal whether an email is registered when a reset is requested", async () => {
    await expect(requestPasswordReset("ghost@example.com")).resolves.toBeUndefined();
  });

  it("blocks suspended accounts and ends their sessions", async () => {
    const admin = await makeUser({ role: "super_admin" });
    const target = await makeUser();
    const { token } = await createSession(target.id);
    await updateCustomer(target.id, admin, { isSuspended: true });
    expect(await getSessionUser(token)).toBeNull();
    await expect(authenticate(target.email, "Password12345")).rejects.toMatchObject({ code: "SUSPENDED" });
  });

  it("lets only a super administrator change roles", async () => {
    const admin = await makeUser({ role: "admin" });
    const target = await makeUser();
    await expect(updateCustomer(target.id, admin, { role: "admin" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(updateCustomer(target.id, target, { role: "admin" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const [after] = await db.select().from(users).where(eq(users.id, target.id));
    expect(after).toBeTruthy();
  });
});

describe("main administrator account (obiorachibuike22@gmail.com)", () => {
  const password = "MainAdminPassword123!";
  const cleanupMainAdmin = async () => {
    await db.delete(users).where(sql`lower(${users.email}) = ${MAIN_ADMIN_EMAIL}`);
  };

  it("automatically grants protected super_admin privileges on registration and blocks demotion or suspension", async () => {
    await cleanupMainAdmin();
    try {
      const user = await registerCustomer({
        name: "Chibuike Obiora",
        email: "  ObioraChibuike22@Gmail.com ",
        password,
      });
      expect(user.email).toBe(MAIN_ADMIN_EMAIL);
      expect(user.emailVerifiedAt).toBeTruthy();

      const ctx = await getUserContext(user.id);
      expect(ctx).toMatchObject({
        email: MAIN_ADMIN_EMAIL,
        roleKey: "super_admin",
        isStaff: true,
        isMainAdmin: true,
        emailVerified: true,
      });
      expect(hasPermission(ctx, "admin.access")).toBe(true);
      expect(hasPermission(ctx, "staff.manage")).toBe(true);
      expect(hasPermission(ctx, "settings.manage")).toBe(true);

      // Listed first in staff list
      const staff = await listStaffUsers();
      expect(staff[0]?.email).toBe(MAIN_ADMIN_EMAIL);

      // Even another super_admin cannot demote or suspend the main admin
      const otherSuperAdmin = await makeUser({ role: "super_admin" });
      await expect(updateCustomer(user.id, otherSuperAdmin, { role: "customer" })).rejects.toMatchObject({
        code: "MAIN_ADMIN_PROTECTED",
        status: 403,
      });
      await expect(updateCustomer(user.id, otherSuperAdmin, { isSuspended: true })).rejects.toMatchObject({
        code: "MAIN_ADMIN_PROTECTED",
        status: 403,
      });
      await expect(setUserRole(user.id, "admin")).rejects.toMatchObject({
        code: "MAIN_ADMIN_PROTECTED",
        status: 403,
      });

      const afterCtx = await getUserContext(user.id);
      expect(afterCtx?.roleKey).toBe("super_admin");
    } finally {
      await cleanupMainAdmin();
    }
  });

  it("promotes an existing customer account via seedBase, login, and active session inspection while still requiring valid credentials", async () => {
    await cleanupMainAdmin();
    try {
      const created = await registerCustomer({ name: "Chibuike Obiora", email: MAIN_ADMIN_EMAIL, password });
      const [customerRole] = await db.select({ id: roles.id }).from(roles).where(eq(roles.key, "customer")).limit(1);

      // Simulate a pre-existing customer row that was suspended & unverified before this change
      await db
        .update(users)
        .set({ roleId: customerRole!.id, isSuspended: true, emailVerifiedAt: null })
        .where(eq(users.id, created.id));

      // 1. seedBase promotes the pre-existing account automatically during migration/deploy
      await seedBase(db);
      const afterSeed = await getUserContext(created.id);
      expect(afterSeed?.roleKey).toBe("super_admin");
      expect(afterSeed?.isMainAdmin).toBe(true);
      expect(afterSeed?.emailVerified).toBe(true);

      // 2. Downgrade again directly in SQL and verify wrong password still fails, right password restores super_admin
      await db
        .update(users)
        .set({ roleId: customerRole!.id, isSuspended: true, emailVerifiedAt: null })
        .where(eq(users.id, created.id));
      await expect(authenticate(MAIN_ADMIN_EMAIL, "WrongPassword999")).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
      await authenticate(MAIN_ADMIN_EMAIL, password);
      const afterLogin = await getUserContext(created.id);
      expect(afterLogin?.roleKey).toBe("super_admin");
      expect(afterLogin?.emailVerified).toBe(true);

      // 3. Active session upgrades seamlessly if DB role lagged, while expired sessions stay expired
      const { token } = await createSession(created.id);
      await db
        .update(users)
        .set({ roleId: customerRole!.id, isSuspended: true })
        .where(eq(users.id, created.id));
      const inspected = await inspectSessionToken(token);
      expect(inspected.status).toBe("active");
      if (inspected.status === "active") {
        expect(inspected.user.roleKey).toBe("super_admin");
        expect(inspected.user.isMainAdmin).toBe(true);
      }

      await db.update(userSessions).set({ expiresAt: new Date(Date.now() - 5_000) }).where(eq(userSessions.userId, created.id));
      const expired = await inspectSessionToken(token);
      expect(expired.status).toBe("expired");
    } finally {
      await cleanupMainAdmin();
    }
  });
});

describe("product creation and search", () => {
  const input = async (over: Record<string, unknown> = {}) => {
    const [cat] = await db.select().from(categories).where(eq(categories.slug, "batteries"));
    const tag = uniq("zq");
    return {
      tag,
      data: { name: `Volt ${tag} Battery`, description: "High capacity replacement battery.", categoryId: cat!.id, status: "ACTIVE" as const, warrantyMonths: 6, isUniversal: true,
        variants: [{ sku: `BAT-${tag}`.toUpperCase(), name: "Standard", retailPrice: 1_250_000, wholesalePrice: 1_000_000, minWholesaleQty: 5, stock: 9, lowStockThreshold: 2 }], ...over },
    };
  };

  it("creates a product with stock, an audit entry and an opening stock movement", async () => {
    const admin = await makeUser({ role: "admin" });
    const { data, tag } = await input();
    const saved = await saveProduct(data, admin.id);
    const p = await getProductForEdit(saved.id);
    expect(p?.variants[0]?.inventory?.onHand).toBe(9);
    expect(p?.slug).toContain(tag);
    const moves = await db.select().from(inventoryMovements).where(eq(inventoryMovements.variantId, p!.variants[0]!.id));
    expect(moves.reduce((n, m) => n + m.quantity, 0)).toBe(9);
    const [log] = await db.select().from(auditLogs).where(eq(auditLogs.entityId, saved.id));
    expect(log?.actorId).toBe(admin.id);
  });

  it("finds the new product by name and by SKU, and hides wholesale prices from retail shoppers", async () => {
    const { data, tag } = await input();
    await saveProduct(data, null);
    const byName = await searchProducts({ q: `volt ${tag}` }, RETAIL_CONTEXT);
    expect(byName.items.map((i) => i.name)).toContain(data.name);
    const bySku = await searchProducts({ q: data.variants[0]!.sku }, RETAIL_CONTEXT);
    expect(bySku.items[0]?.name).toBe(data.name);
    expect(JSON.stringify(byName.items)).not.toContain("1000000");
    expect(JSON.stringify(byName.items)).not.toContain("wholesale");
  });

  it("keeps drafts and archived products out of the store", async () => {
    const { data, tag } = await input({ status: "DRAFT" });
    const saved = await saveProduct(data, null);
    expect((await searchProducts({ q: tag }, RETAIL_CONTEXT)).total).toBe(0);
    expect(await getProductDetail({ slug: saved.slug }, RETAIL_CONTEXT)).toBeNull();
    await setProductStatus(saved.id, "ACTIVE", null);
    expect((await searchProducts({ q: tag }, RETAIL_CONTEXT)).total).toBe(1);
    await setProductStatus(saved.id, "ARCHIVED", null);
    expect((await searchProducts({ q: tag }, RETAIL_CONTEXT)).total).toBe(0);
  });

  it("rejects invalid products: duplicate SKU, wholesale above retail, bad image URL", async () => {
    const first = await input();
    await saveProduct(first.data, null);
    const dup = await input();
    dup.data.variants[0]!.sku = first.data.variants[0]!.sku;
    await expect(saveProduct(dup.data, null)).rejects.toBeTruthy();
    const pricey = await input();
    pricey.data.variants[0]!.wholesalePrice = 9_999_999;
    await expect(saveProduct(pricey.data, null)).rejects.toBeTruthy();
    const img = await input({ images: [{ url: "javascript:alert(1)" }] });
    await expect(saveProduct(img.data, null)).rejects.toBeTruthy();
  });

  it("filters by compatible device and treats search text as data, not SQL", async () => {
    const tag = uniq("fit");
    await makeProduct({ name: `Frame ${tag} for A15 4G`, category: "housing", deviceLabels: ["Samsung Galaxy A15 4G"] });
    await makeProduct({ name: `Frame ${tag} for A15 5G`, category: "housing", deviceLabels: ["Samsung Galaxy A15 5G"] });
    const ambiguous = await searchProducts({ q: `${tag} a15` }, RETAIL_CONTEXT);
    expect(ambiguous.device.status).toBe("ambiguous");
    const exact = await searchProducts({ q: `${tag} galaxy a15 5g` }, RETAIL_CONTEXT);
    expect(exact.device.status).toBe("exact");
    expect(exact.items.map((i) => i.name)).toEqual([`Frame ${tag} for A15 5G`]);
    const hostile = await searchProducts({ q: `%' OR 1=1; drop table products; --` }, RETAIL_CONTEXT);
    expect(hostile.total).toBe(0);
    expect((await searchProducts({}, RETAIL_CONTEXT)).total).toBeGreaterThan(0);
  });
});

describe("inventory adjustments", () => {
  it("adds, removes and sets stock with a movement for each change", async () => {
    const admin = await makeUser({ role: "inventory_manager" });
    const { variant } = await makeProduct({ stock: 10 });
    await adjustStock({ variantId: variant.id, mode: "DELTA", value: 5, actorId: admin.id, note: "Delivery" });
    expect((await stockOf(variant.id)).onHand).toBe(15);
    await adjustStock({ variantId: variant.id, mode: "DELTA", value: -3, actorId: admin.id, note: "Damaged" });
    await adjustStock({ variantId: variant.id, mode: "SET", value: 20, actorId: admin.id, note: "Stock count" });
    expect((await stockOf(variant.id)).onHand).toBe(20);
    const moves = await db.select().from(inventoryMovements).where(eq(inventoryMovements.variantId, variant.id));
    expect(moves.map((m) => m.quantity).sort((a, b) => a - b)).toEqual([-3, 5, 8]);
    expect(moves.every((m) => m.actorId === admin.id)).toBe(true);
  });

  it("never lets stock go negative or below what unpaid orders have reserved", async () => {
    const { variant } = await makeProduct({ stock: 4 });
    await expect(adjustStock({ variantId: variant.id, mode: "DELTA", value: -5, actorId: null })).rejects.toBeTruthy();
    await expect(adjustStock({ variantId: variant.id, mode: "SET", value: -1, actorId: null })).rejects.toBeTruthy();
    expect((await stockOf(variant.id)).onHand).toBe(4);
  });

  it("reports low and out-of-stock items", async () => {
    const tag = uniq("inv");
    const low = await makeProduct({ stock: 2, name: `Low ${tag}` });
    const out = await makeProduct({ stock: 0, name: `Out ${tag}` });
    await makeProduct({ stock: 50, name: `Plenty ${tag}` });
    const lowReport = await getInventoryReport({ q: tag, view: "low" });
    expect(lowReport.rows.map((r) => r.variantId).sort()).toEqual([low.variant.id, out.variant.id].sort());
    const outReport = await getInventoryReport({ q: tag, view: "out" });
    expect(outReport.rows.map((r) => r.variantId)).toEqual([out.variant.id]);
    // An out-of-stock item is still listed in the store but cannot be bought.
    const found = await searchProducts({ q: `Out ${tag}` }, RETAIL_CONTEXT);
    expect(found.items[0]?.inStock).toBe(false);
    expect((await searchProducts({ q: `Out ${tag}`, inStockOnly: true }, RETAIL_CONTEXT)).total).toBe(0);
  });

  it("sets one retail price across a category/brand scope only", async () => {
    const actor = (await makeUser({})).id;
    const [toolsCat] = await db.select({ id: categories.id }).from(categories).where(eq(categories.slug, "tools"));
    const otherSlug = uniq("cat");
    await db.insert(categories).values({ name: `Scope Cat ${otherSlug}`, slug: otherSlug });
    const [brand] = await db.insert(brands).values({ name: `Scope Brand ${uniq("sb")}`, slug: uniq("sb") }).returning({ id: brands.id });

    const branded = await makeProduct({ category: "tools", retail: 100_000 });
    await db.update(products).set({ brandId: brand!.id }).where(eq(products.id, branded.product.id));
    const unbranded = await makeProduct({ category: "tools", retail: 200_000 });
    const outsider = await makeProduct({ category: otherSlug, retail: 300_000 });
    const priceOf = async (variantId: string) =>
      (await db.select({ retailPrice: productVariants.retailPrice }).from(productVariants).where(eq(productVariants.id, variantId)))[0]!.retailPrice;

    // Category scope: both tools products change, the other category does not.
    const byCategory = await bulkSetRetailPriceByScope({ categoryId: toolsCat!.id, retailPrice: 555_000, actorId: actor });
    expect(await priceOf(branded.variant.id)).toBe(555_000);
    expect(await priceOf(unbranded.variant.id)).toBe(555_000);
    expect(await priceOf(outsider.variant.id)).toBe(300_000);
    expect(byCategory.products).toBeGreaterThanOrEqual(2);
    expect(byCategory.variants).toBeGreaterThanOrEqual(2);

    // Brand scope: only the branded product changes.
    await bulkSetRetailPriceByScope({ brandId: brand!.id, retailPrice: 777_000, actorId: actor });
    expect(await priceOf(branded.variant.id)).toBe(777_000);
    expect(await priceOf(unbranded.variant.id)).toBe(555_000);

    // A price history row was recorded for the branded variant.
    const history = await db.select({ retailPrice: priceHistory.retailPrice }).from(priceHistory).where(eq(priceHistory.variantId, branded.variant.id)).orderBy(desc(priceHistory.createdAt));
    expect(history[0]!.retailPrice).toBe(777_000);

    // No scope at all is refused, and re-applying the same price changes nothing.
    await expect(bulkSetRetailPriceByScope({ retailPrice: 100, actorId: actor })).rejects.toMatchObject({ code: "BULK_PRICE_SCOPE_REQUIRED" });
    const noop = await bulkSetRetailPriceByScope({ brandId: brand!.id, retailPrice: 777_000, actorId: actor });
    expect(noop.variants).toBe(0);
  });

  it("sorts the admin product list, filters products without an image, and flags single-variant stock for inline edits", async () => {
    const tag = uniq("srt");
    const alpha = await makeProduct({ name: `${tag} Alpha`, stock: 30, retail: 300_000 });
    const beta = await makeProduct({ name: `${tag} Beta`, stock: 5, retail: 100_000, status: "DRAFT" });
    const gamma = await makeProduct({ name: `${tag} Gamma`, stock: 15, retail: 200_000 });
    await db.update(products).set({ soldCount: 40 }).where(eq(products.id, alpha.product.id));
    await db.update(products).set({ soldCount: 90 }).where(eq(products.id, beta.product.id));
    await db.update(products).set({ soldCount: 10 }).where(eq(products.id, gamma.product.id));
    await db.insert(productImages).values({ productId: gamma.product.id, url: `/img-${tag}.jpg`, sortOrder: 0 });

    const ids = (rows: Awaited<ReturnType<typeof listProductsAdmin>>["rows"]) => rows.map((r) => r.id);
    expect(ids((await listProductsAdmin({ q: tag, sort: "sales", dir: "desc", pageSize: 50 })).rows)).toEqual([beta.product.id, alpha.product.id, gamma.product.id]);
    expect(ids((await listProductsAdmin({ q: tag, sort: "stock", dir: "asc", pageSize: 50 })).rows)).toEqual([beta.product.id, gamma.product.id, alpha.product.id]);
    expect(ids((await listProductsAdmin({ q: tag, sort: "name", dir: "asc", pageSize: 50 })).rows)).toEqual([alpha.product.id, beta.product.id, gamma.product.id]);
    expect(ids((await listProductsAdmin({ q: tag, sort: "price", dir: "asc", pageSize: 50 })).rows)).toEqual([beta.product.id, gamma.product.id, alpha.product.id]);
    const byStatus = await listProductsAdmin({ q: tag, sort: "status", dir: "asc", pageSize: 50 });
    expect(byStatus.rows[0]!.id).toBe(alpha.product.id); // ACTIVE sorts before DRAFT
    expect(byStatus.rows[byStatus.rows.length - 1]!.id).toBe(beta.product.id);

    const noImage = await listProductsAdmin({ q: tag, noImage: true, pageSize: 50 });
    expect(noImage.total).toBe(2);
    expect(ids(noImage.rows).sort()).toEqual([alpha.product.id, beta.product.id].sort());
    const flags = Object.fromEntries(noImage.rows.map((r) => [r.id, r]));
    expect(flags[alpha.product.id]!.hasImage).toBe(false);
    expect(flags[alpha.product.id]!.quantityEdit).toEqual({ variantId: alpha.variant.id, quantity: 30, multi: false });
    expect(flags[alpha.product.id]!.priceEdit).toEqual({ variantId: alpha.variant.id, retailPrice: 300_000 });
    expect(flags[beta.product.id]!.isLowStock).toBe(true); // 5 available against the default threshold of 5
    const all = await listProductsAdmin({ q: tag, pageSize: 50 });
    expect(all.rows.find((r) => r.id === gamma.product.id)!.hasImage).toBe(true);

    // A second variant: quantity editing targets the main variant, price editing steps back.
    const [secondVariant] = await db.insert(productVariants).values({ productId: gamma.product.id, sku: uniq("MV2").toUpperCase(), name: "Alt", retailPrice: 250_000, isDefault: false }).returning({ id: productVariants.id });
    await db.insert(inventory).values({ variantId: secondVariant!.id, onHand: 4 });
    const multi = await listProductsAdmin({ q: tag, pageSize: 50 });
    const gammaRow = multi.rows.find((r) => r.id === gamma.product.id)!;
    expect(gammaRow.quantityEdit).toEqual({ variantId: gamma.variant.id, quantity: 15, multi: true });
    expect(gammaRow.priceEdit).toBeNull();

    // Inline price set: updates the variant, records history, and validates its inputs.
    const actor = (await makeUser({})).id;
    await expect(setVariantRetailPrice(alpha.variant.id, 450_000, actor)).resolves.toEqual({ productId: alpha.product.id, retailPrice: 450_000 });
    const [alphaVariant] = await db.select({ retailPrice: productVariants.retailPrice }).from(productVariants).where(eq(productVariants.id, alpha.variant.id));
    expect(alphaVariant!.retailPrice).toBe(450_000);
    const priceHistoryRows = await db.select({ retailPrice: priceHistory.retailPrice, wholesalePrice: priceHistory.wholesalePrice }).from(priceHistory).where(eq(priceHistory.variantId, alpha.variant.id)).orderBy(desc(priceHistory.createdAt));
    expect(priceHistoryRows[0]).toMatchObject({ retailPrice: 450_000, wholesalePrice: 800_000 });
    await expect(setVariantRetailPrice(alpha.variant.id, 0, actor)).rejects.toMatchObject({ code: "INVALID_PRICE" });
    await expect(setVariantRetailPrice("00000000-0000-0000-0000-000000000000", 100, actor)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("lists ₦1 placeholder drafts by brand and publishes them at a set price", async () => {
    const actor = (await makeUser({})).id;
    const [toolsCat] = await db.select({ id: categories.id }).from(categories).where(eq(categories.slug, "tools"));
    const [brand] = await db.insert(brands).values({ name: `Backlog Brand ${uniq("bb")}`, slug: uniq("bb") }).returning({ id: brands.id });
    const placeholder = await makeProduct({ name: `Placeholder ${uniq("ph")}`, retail: 100, status: "DRAFT" });
    await db.update(products).set({ brandId: brand!.id }).where(eq(products.id, placeholder.product.id));
    const pricedDraft = await makeProduct({ name: `Priced Draft ${uniq("pd")}`, retail: 500_000, status: "DRAFT" });
    await db.update(products).set({ brandId: brand!.id }).where(eq(products.id, pricedDraft.product.id));

    const counts = await placeholderPriceBrandCounts();
    const brandRow = counts.find((c) => c.brandId === brand!.id)!;
    expect(brandRow.brand).toContain("Backlog Brand");
    expect(brandRow.count).toBeGreaterThanOrEqual(1);

    const listed = await listProductsAdmin({ needsPrice: true, status: "DRAFT", brandId: brand!.id, pageSize: 50 });
    const ids = listed.rows.map((r) => r.id);
    expect(ids).toContain(placeholder.product.id);
    expect(ids).not.toContain(pricedDraft.product.id);

    // Reprice + publish the brand's drafts in one run within a category scope.
    const res = await bulkSetRetailPriceByScope({ categoryId: toolsCat!.id, brandId: brand!.id, retailPrice: 650_000, publishDrafts: true, actorId: actor });
    expect(res.published).toBeGreaterThanOrEqual(2);
    const [placeholderAfter] = await db.select({ status: products.status }).from(products).where(eq(products.id, placeholder.product.id));
    expect(placeholderAfter!.status).toBe("ACTIVE");
    const [placeholderVariant] = await db.select({ retailPrice: productVariants.retailPrice }).from(productVariants).where(eq(productVariants.id, placeholder.variant.id));
    expect(placeholderVariant!.retailPrice).toBe(650_000);
    const [pricedDraftAfter] = await db.select({ status: products.status }).from(products).where(eq(products.id, pricedDraft.product.id));
    expect(pricedDraftAfter!.status).toBe("ACTIVE");
  });

  it("filters dead stock and flags below-cost variants", async () => {
    const tag = uniq("ds");
    const unsold = await makeProduct({ name: `${tag} Unsold`, stock: 9, retail: 100_000, cost: 200_000 });
    const sold = await makeProduct({ name: `${tag} Sold`, stock: 9, retail: 300_000 });
    await db.update(products).set({ soldCount: 12 }).where(eq(products.id, sold.product.id));
    const dead = await listProductsAdmin({ q: tag, deadStock: true, pageSize: 50 });
    expect(dead.rows.map((r) => r.id)).toEqual([unsold.product.id]);
    const all = await listProductsAdmin({ q: tag, pageSize: 50 });
    expect(all.rows.find((r) => r.id === unsold.product.id)!.priceFlags).toContain("Below cost");
    expect(all.rows.find((r) => r.id === sold.product.id)!.priceFlags).not.toContain("Below cost");
  });

  it("reports category completeness and the reorder list", async () => {
    const slug = uniq("cat");
    const [cat] = await db.insert(categories).values({ name: `Health Cat ${slug}`, slug }).returning({ id: categories.id });
    const complete = await makeProduct({ name: `Health Complete ${uniq("hc")}`, category: slug, retail: 500_000, stock: 10 });
    await db.insert(productImages).values({ productId: complete.product.id, url: `/health-${uniq("hi")}.jpg`, sortOrder: 0 });
    const lowDraft = await makeProduct({ name: `Health Draft ${uniq("hd")}`, category: slug, retail: 100, status: "DRAFT", stock: 3 });

    const health = await listCategoryHealth();
    const row = health.find((h) => h.id === cat!.id)!;
    expect(row).toMatchObject({ total: 2, active: 1, priced: 1, withImage: 1, complete: 1 });

    const reorder = await listReorderReport();
    expect(reorder.find((r) => r.variantId === complete.variant.id)).toBeUndefined(); // 10 available, above the threshold of 5
    const low = reorder.find((r) => r.variantId === lowDraft.variant.id)!;
    expect(low.available).toBeLessThanOrEqual(low.lowStockThreshold);
    expect(low.reorderQuantity).toBeGreaterThan(0);
  });

  it("bulk-updates ticked products: publish, reprice and move category", async () => {
    const actor = (await makeUser({})).id;
    const tag = uniq("bu");
    const one = await makeProduct({ name: `${tag} One`, retail: 100_000, status: "DRAFT" });
    const two = await makeProduct({ name: `${tag} Two`, retail: 200_000, status: "DRAFT" });
    const [toolsCat] = await db.select({ id: categories.id }).from(categories).where(eq(categories.slug, "tools"));

    await expect(bulkUpdateProducts({ ids: [one.product.id, two.product.id, one.product.id], op: "ACTIVE", actorId: actor })).resolves.toEqual({ updated: 2 });
    const statuses = await db.select({ id: products.id, status: products.status }).from(products).where(inArray(products.id, [one.product.id, two.product.id]));
    expect(statuses.every((s) => s.status === "ACTIVE")).toBe(true);

    await bulkUpdateProducts({ ids: [one.product.id, two.product.id], op: "SET_PRICE", retailPrice: 700_000, actorId: actor });
    const prices = await db.select({ retailPrice: productVariants.retailPrice }).from(productVariants).where(inArray(productVariants.id, [one.variant.id, two.variant.id]));
    expect(prices.every((p) => p.retailPrice === 700_000)).toBe(true);

    await bulkUpdateProducts({ ids: [one.product.id], op: "SET_CATEGORY", categoryId: toolsCat!.id, actorId: actor });
    const [moved] = await db.select({ categoryId: products.categoryId }).from(products).where(eq(products.id, one.product.id));
    expect(moved!.categoryId).toBe(toolsCat!.id);

    await expect(bulkUpdateProducts({ ids: [one.product.id], op: "SET_PRICE", retailPrice: 0, actorId: actor })).rejects.toMatchObject({ code: "INVALID_PRICE" });
    await expect(bulkUpdateProducts({ ids: [], op: "ACTIVE", actorId: actor })).resolves.toEqual({ updated: 0 });
  });

  it("finds live products that are unbuyable, undescribed, incompatible, missing wholesale and stale-priced", async () => {
    const tag = uniq("dq");
    const bare = await makeProduct({ name: `${tag} Bare`, stock: 0, retail: 500_000, cost: 300_000, wholesale: null });
    const universal = await makeProduct({ name: `${tag} Universal`, stock: 5, retail: 500_000, wholesale: 400_000 });
    await db.update(products).set({ isUniversal: true, description: "Universal cable." }).where(eq(products.id, universal.product.id));
    const withFit = await makeProduct({ name: `${tag} WithFit`, stock: 5, retail: 500_000, wholesale: 400_000, deviceLabels: ["Samsung Galaxy A15 4G"] });
    await db.execute(sql`update product_variants set updated_at = now() - interval '120 days' where id = ${bare.variant.id}`);

    const ids = async (f: Parameters<typeof listProductsAdmin>[0]) => (await listProductsAdmin({ q: tag, status: "ACTIVE", pageSize: 50, ...f })).rows.map((r) => r.id);
    expect(await ids({ outOfStock: true })).toEqual([bare.product.id]);
    const undescribed = await ids({ noDescription: true });
    expect(undescribed).toContain(bare.product.id);
    expect(undescribed).not.toContain(universal.product.id);
    const incompatible = await ids({ noCompat: true });
    expect(incompatible).toContain(bare.product.id);
    expect(incompatible).not.toContain(universal.product.id);
    expect(incompatible).not.toContain(withFit.product.id);
    expect(await ids({ noWholesale: true })).toEqual([bare.product.id]);
    expect(await ids({ stalePrice: true })).toEqual([bare.product.id]);

    const all = await listProductsAdmin({ q: tag, pageSize: 50 });
    const bareRow = all.rows.find((r) => r.id === bare.product.id)!;
    expect(bareRow.descriptionBlank).toBe(true);
    expect(bareRow.missingWholesale).toBe(true);
    expect(bareRow.staleSince).not.toBeNull();
    expect(bareRow.hasCompat).toBe(false);
    expect(all.rows.find((r) => r.id === withFit.product.id)!.hasCompat).toBe(true);
  });

  it("writes descriptions for blank products and never overwrites existing ones", async () => {
    const actor = (await makeUser({})).id;
    const tag = uniq("desc");
    const [brand] = await db.insert(brands).values({ name: `Desc Brand ${uniq("db")}`, slug: uniq("db") }).returning({ id: brands.id });
    const blank = await makeProduct({ name: `${tag} Blank Screen Assembly`, retail: 900_000 });
    const written = await makeProduct({ name: `${tag} Written`, retail: 900_000 });
    await db.update(products).set({ brandId: brand!.id }).where(eq(products.id, blank.product.id));
    await db.update(products).set({ description: "Keep me." }).where(eq(products.id, written.product.id));

    const res = await bulkGenerateProductDescriptions({ ids: [blank.product.id, written.product.id], actorId: actor });
    expect(res.updated).toBe(1);
    expect(res.skipped).toBeGreaterThanOrEqual(1);
    const [b] = await db.select({ description: products.description }).from(products).where(eq(products.id, blank.product.id));
    expect(b!.description).toContain("Blank Screen Assembly");
    const [w] = await db.select({ description: products.description }).from(products).where(eq(products.id, written.product.id));
    expect(w!.description).toBe("Keep me.");

    // Scope mode (nothing ticked) fills blanks in the brand scope only.
    await db.update(products).set({ description: "" }).where(eq(products.id, blank.product.id));
    const scoped = await bulkGenerateProductDescriptions({ brandId: brand!.id, actorId: actor });
    expect(scoped.updated).toBe(1);
    const [b2] = await db.select({ description: products.description }).from(products).where(eq(products.id, blank.product.id));
    expect(b2!.description.length).toBeGreaterThan(40);
  });

  it("sets wholesale prices from cost plus markup within a scope only", async () => {
    const actor = (await makeUser({})).id;
    const [brand] = await db.insert(brands).values({ name: `Wholesale Brand ${uniq("wb")}`, slug: uniq("wb") }).returning({ id: brands.id });
    const gap = await makeProduct({ name: `WS Gap ${uniq("wg")}`, retail: 1_000_000, cost: 600_000, wholesale: null });
    const existing = await makeProduct({ name: `WS Existing ${uniq("we")}`, retail: 1_000_000, cost: 600_000, wholesale: 700_000 });
    const noCost = await makeProduct({ name: `WS NoCost ${uniq("wn")}`, retail: 1_000_000, wholesale: null });
    const outside = await makeProduct({ name: `WS Outside ${uniq("wo")}`, retail: 1_000_000, cost: 600_000, wholesale: null });
    for (const p of [gap, existing, noCost]) await db.update(products).set({ brandId: brand!.id }).where(eq(products.id, p.product.id));

    const res = await bulkSetWholesaleByScope({ brandId: brand!.id, markupPercent: 25, actorId: actor });
    expect(res.variants).toBe(1);
    expect(res.skippedNoCost).toBe(1);
    const priceOf = async (variantId: string) => (await db.select({ wholesalePrice: productVariants.wholesalePrice }).from(productVariants).where(eq(productVariants.id, variantId)))[0]!.wholesalePrice;
    expect(await priceOf(gap.variant.id)).toBe(750_000);
    expect(await priceOf(existing.variant.id)).toBe(700_000);
    expect(await priceOf(outside.variant.id)).toBeNull();
    await expect(bulkSetWholesaleByScope({ markupPercent: 10, actorId: actor })).rejects.toMatchObject({ code: "BULK_PRICE_SCOPE_REQUIRED" });
  });

  it("reports average category margin from costed variants", async () => {
    const slug = uniq("mg");
    const [cat] = await db.insert(categories).values({ name: `Margin Cat ${slug}`, slug }).returning({ id: categories.id });
    await makeProduct({ category: slug, retail: 1_000_000, cost: 600_000 });
    await makeProduct({ category: slug, retail: 500_000, cost: 400_000 });
    await makeProduct({ category: slug, retail: 500_000 });
    const row = (await listCategoryMargins()).find((m) => m.id === cat!.id)!;
    expect(row.withCost).toBe(2);
    expect(row.variants).toBe(3);
    expect(row.avgMarginPct).toBeCloseTo(30, 5);
    expect(row.avgRetail).toBe(750_000);
    expect(row.avgCost).toBe(500_000);
  });

  it("attaches photos by SKU only to products without one, reporting the rest", async () => {
    const actor = (await makeUser({})).id;
    const bare = await makeProduct({ name: `Attach Bare ${uniq("ab")}`, retail: 100_000 });
    const pictured = await makeProduct({ name: `Attach Pictured ${uniq("ap")}`, retail: 100_000 });
    await db.insert(productImages).values({ productId: pictured.product.id, url: "/existing.jpg", sortOrder: 0 });
    const res = await attachImagesBySku({
      pairs: [
        { sku: bare.variant.sku.toLowerCase(), url: "https://cdn.example.com/a.jpg" },
        { sku: pictured.variant.sku, url: "https://cdn.example.com/b.jpg" },
        { sku: "AUR-NOPE-999", url: "https://cdn.example.com/c.jpg" },
        { sku: "AUR-BAD-1", url: "http://insecure.example.com/d.jpg" },
      ],
      actorId: actor,
    });
    expect(res.attached).toBe(1);
    expect(res.alreadyHasImage).toEqual([pictured.variant.sku.toUpperCase()]);
    expect(res.notFound).toEqual(["AUR-NOPE-999"]);
    expect(res.invalid).toHaveLength(1);
    const imgs = await db.select().from(productImages).where(eq(productImages.productId, bare.product.id));
    expect(imgs).toHaveLength(1);
    expect(imgs[0]!.url).toContain("a.jpg");
  });

  it("restocks ticked products' main variant to a quantity", async () => {
    const actor = (await makeUser({})).id;
    const one = await makeProduct({ name: `Restock One ${uniq("r1")}`, stock: 0 });
    const two = await makeProduct({ name: `Restock Two ${uniq("r2")}`, stock: 3 });
    const res = await bulkRestockProducts({ ids: [one.product.id, two.product.id], quantity: 12, actorId: actor });
    expect(res.updated).toBe(2);
    expect((await stockOf(one.variant.id)).onHand).toBe(12);
    expect((await stockOf(two.variant.id)).onHand).toBe(12);
  });

  it("counts the attention backlogs behind the admin home cards", async () => {
    const before = await getAttentionCounts();
    await makeProduct({ name: `Attention Placeholder ${uniq("atp")}`, retail: 100, status: "DRAFT" });
    await makeProduct({ name: `Attention Bare ${uniq("atb")}`, stock: 0, retail: 500_000, wholesale: null });
    await createProductRequest({ customerName: "Attention Buyer", email: `${uniq("at")}@example.com`, productName: `Attention Request ${uniq("atr")}`, quantity: 1, currency: "NGN", source: "WEB" }, null);
    const after = await getAttentionCounts();
    expect(after.placeholderDrafts).toBeGreaterThanOrEqual(before.placeholderDrafts + 1);
    expect(after.liveUnbuyable).toBeGreaterThanOrEqual(before.liveUnbuyable + 1);
    expect(after.noDescriptionLive).toBeGreaterThanOrEqual(before.noDescriptionLive + 1);
    expect(after.pendingRequests).toBeGreaterThanOrEqual(before.pendingRequests + 1);
  });

  it("previews stocktake variances and applies counted quantities", async () => {
    const actor = (await makeUser({})).id;
    const p = await makeProduct({ name: `Stocktake Part ${uniq("st")}`, stock: 10 });
    const preview = await previewStocktake([
      { sku: p.variant.sku.toLowerCase(), quantity: 7 },
      { sku: "AUR-NOPE-1", quantity: 3 },
    ]);
    expect(preview.totals).toMatchObject({ counted: 2, changed: 1, unknown: 1, netUnits: -3 });
    const res = await applyStocktake({ rows: [{ variantId: p.variant.id, sku: p.variant.sku, counted: 7 }], actorId: actor });
    expect(res.applied).toBe(1);
    expect((await stockOf(p.variant.id)).onHand).toBe(7);

    const parsed = parseCountedSheet(`sku,product,system_on_hand,counted_quantity\r\n"${p.variant.sku}","Widget, Large",10,4\r\n`);
    expect(parsed.rows).toEqual([{ sku: p.variant.sku.toUpperCase(), quantity: 4 }]);
    expect(parsed.invalid).toEqual([]);
  });

  it("creates a draft catalogue product from a customer request in one click", async () => {
    const admin = await makeUser({ role: "admin" });
    const [cat] = await db.select().from(categories).where(eq(categories.slug, "batteries"));
    const request = await createProductRequest(
      {
        customerName: "Adaeze Obi",
        email: `${uniq("rq")}@example.com`,
        productName: `Requested Pump ${uniq("rp")}`,
        description: "Strong 1HP pump for borehole",
        specifications: "220V, 1HP, manual included",
        modelNumber: "BP-220",
        compatibility: "Standard borehole fittings",
        referenceImageUrl: "https://cdn.example.com/pump.jpg",
        categoryId: cat!.id,
        quantity: 2,
        currency: "NGN",
        source: "WEB",
      },
      null,
    );
    const result = await createProductFromProductRequest(
      { requestId: request.id, name: request.productName, categoryId: cat!.id, retailPriceMinor: 4_500_000, status: "DRAFT" },
      admin,
    );
    const p = await getProductForEdit(result.productId);
    expect(p?.status).toBe("DRAFT");
    expect(p?.description).toContain("Strong 1HP pump");
    expect(p?.description).toContain("Customer-stated compatibility");
    expect(p?.specs).toMatchObject({ "Model number": "BP-220" });
    expect(p?.images).toHaveLength(1);
    expect(p?.variants[0]?.retailPrice).toBe(4_500_000);
    const [after] = await db.select().from(productRequests).where(eq(productRequests.id, request.id));
    expect(after?.productId).toBe(result.productId);
    expect(after?.status).toBe("LISTED");
    await expect(
      createProductFromProductRequest({ requestId: request.id, name: request.productName, categoryId: cat!.id, retailPriceMinor: 4_500_000 }, admin),
    ).rejects.toMatchObject({ code: "PRODUCT_REQUEST_ALREADY_LINKED" });
  });
});
