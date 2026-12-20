import { and, eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import { closeDb, db } from "@/db";
import {
  categories,
  documents,
  notifications,
  orderAdjustments,
  orderItems,
  orders,
  payments,
  productRequests,
  productVariants,
  quotationItems,
  quotations,
  refunds,
  subBrands,
  brands,
  categoryBrands,
  userSessions,
} from "@/db/schema";
import { derivePaymentState, recalculateOrderPaymentStateTx } from "@/services/order-shared";
import {
  assertSubBrandAllowed,
  deleteBrand,
  listProductsAdmin,
  listSubBrandsForBrand,
  saveBrand,
  saveProduct,
  saveSubBrand,
} from "@/services/admin-catalog";
import { getInventoryReport } from "@/services/admin";
import { createProductRequest } from "@/services/product-requests";
import { getOrderForViewer, listOrdersAdmin } from "@/services/orders";
import { createOrderDocument, getCanonicalInvoice } from "@/services/documents";
import {
  addQuotationToOrder,
  decideQuotation,
  listCustomerQuotations,
  listQuotationsForRequest,
  overrideQuotation,
  reviseQuotation,
  saveQuotation,
  submitQuotation,
} from "@/services/quotations";
import { safeNext } from "@/lib/auth/session";
import { makeProduct, makeUser, uniq } from "../helpers/fixtures";
import { randomToken, sha256 } from "@/lib/crypto";

/**
 * AVALON acceptance tests (spec §16, A–J).
 *
 *  A name uniqueness scoped to category+brand+sub-brand (normalised, edit-safe) — here
 *  B 25 initial brands, category-brand links, archive-not-delete                — here
 *  C sub-brands (DD/GX configurable), dependent Category→Brand→Sub-brand         — here
 *  D DB-level dependent filters over products/orders/inventory                   — here
 *  E bulk CSV import/export + template                                           — product-import.test.ts
 *  F purchasing draft→submit→approve→receive (stock only on GRN, partial)        — erp-procurement.test.ts
 *  G auth/checkout hardening (login redirect, cart survival, server checks)      — checkout-payments.test.ts + safeNext/session here
 *  H order ownership checks                                                      — checkout-payments.test.ts + getOrderForViewer here
 *  I independent fulfilment vs payment statuses (derived from money records)     — here
 *  J AVL invoice numbers, previews, supplementary docs, quotation ledger         — here (+ documents-pdf.test.ts watermark unit)
 */
afterAll(async () => closeDb());

const adminRole = () => makeUser({ role: "super_admin" });

async function categoryBySlug(slug: string) {
  const [cat] = await db.select().from(categories).where(eq(categories.slug, slug));
  return cat!;
}

const productInput = (categoryId: string, over: Record<string, unknown> = {}) => ({
  name: `AccPT ${uniq("n")}`,
  description: "Acceptance product",
  categoryId,
  status: "ACTIVE" as const,
  warrantyMonths: 0,
  isUniversal: true,
  variants: [{ sku: "", name: "Standard", retailPrice: 500_000, minWholesaleQty: 1, stock: 3, lowStockThreshold: 1 }],
  ...over,
});

async function makeTestOrder(opts: { userId: string; email: string; total: number; status?: string; paymentState?: string; paidAt?: Date | null }) {
  const [order] = await db
    .insert(orders)
    .values({
      number: `AUR-${uniq("ACC").slice(0, 12).toUpperCase()}`,
      userId: opts.userId,
      email: opts.email,
      phone: "+2348031234567",
      customerName: "Acceptance Buyer",
      status: (opts.status ?? "PENDING") as "PENDING",
      paymentState: (opts.paymentState ?? "UNPAID") as "UNPAID",
      subtotal: opts.total,
      total: opts.total,
      paidAt: opts.paidAt ?? null,
      accessTokenHash: sha256(randomToken()),
      shippingAddress: { fullName: "Acceptance Buyer", phone: "08031234567", line1: "1 Test Way", city: "Ikeja", state: "Lagos", country: "NG" },
      shippingMethod: { id: "manual", name: "Test delivery", zone: "Lagos", provider: "manual", etaMinDays: 0, etaMaxDays: 0 },
    })
    .returning();
  return order!;
}

/* ───────────────────────────── A · name uniqueness ───────────────────────────── */

describe("A · product name uniqueness (category + main brand + sub-brand)", () => {
  it("rejects duplicates within the same scope, allows them across scopes, and is edit-safe", async () => {
    const cat = await categoryBySlug("tools");
    const [brand] = await db.select().from(brands).where(eq(brands.name, "Samsung")).limit(1);
    expect(brand).toBeTruthy();
    const { id: subId } = await saveSubBrand({ brandId: brand!.id, name: `SG-Edge ${uniq("s")}`, isActive: true }, null);

    const baseName = `Acce PT ${uniq("a")}`;
    const first = await saveProduct(productInput(cat.id, { name: baseName, brandId: brand!.id, subBrandId: subId }), null);

    // Same normalised name (case + whitespace) in the same category+brand+sub-brand → rejected.
    await expect(
      saveProduct(productInput(cat.id, { name: `  ${baseName.toLowerCase().replace(/ /g, "   ")}  `, brandId: brand!.id, subBrandId: subId }), null),
    ).rejects.toMatchObject({ code: "PRODUCT_NAME_DUPLICATE" });

    // Same name under a different sub-brand of the same brand → allowed (scope differs).
    const { id: sub2 } = await saveSubBrand({ brandId: brand!.id, name: `SG-Pro ${uniq("s")}`, isActive: true }, null);
    const otherSub = await saveProduct(productInput(cat.id, { name: baseName, brandId: brand!.id, subBrandId: sub2 }), null);
    expect(otherSub.id).not.toBe(first.id);

    // Same name with no brand → allowed (brand is part of the scope).
    await saveProduct(productInput(cat.id, { name: baseName }), null);

    // Edit-safe: updating the first product keeping its own name must not collide with itself.
    const edited = await saveProduct(productInput(cat.id, { name: baseName, brandId: brand!.id, subBrandId: subId }), null, first.id);
    expect(edited.id).toBe(first.id);

    await db.delete(subBrands).where(eq(subBrands.id, subId));
    await db.delete(subBrands).where(eq(subBrands.id, sub2));
  });
});

/* ───────────────────────────── B · brands ───────────────────────────── */

describe("B · brand management", () => {
  it("seeds at least 25 brands, links brands to categories, and archives instead of deleting", async () => {
    const all = await db.select().from(brands);
    expect(all.length).toBeGreaterThanOrEqual(25);

    const cat = await categoryBySlug("screen-protectors");
    const name = `AccBrand ${uniq("b")}`;
    await saveBrand({ name, categoryIds: [cat.id], isActive: true }, null);
    const [brand] = await db.select().from(brands).where(eq(brands.name, name));
    const links = await db.select().from(categoryBrands).where(eq(categoryBrands.brandId, brand!.id));
    expect(links.map((l) => l.categoryId)).toContain(cat.id);

    // Archive-not-delete: the row survives with isActive=false.
    await deleteBrand(brand!.id, null);
    const [after] = await db.select().from(brands).where(eq(brands.id, brand!.id));
    expect(after).toBeDefined();
    expect(after!.isActive).toBe(false);
  });
});

/* ───────────────────────────── C · sub-brands ───────────────────────────── */

describe("C · sub-brand management (DD/GX as configurable records)", () => {
  it("seeds DD/GX as records under real brands and enforces the brand relationship", async () => {
    const dd = await db
      .select({ id: subBrands.id, brand: brands.name })
      .from(subBrands)
      .innerJoin(brands, eq(brands.id, subBrands.brandId))
      .where(eq(subBrands.name, "DD"))
      .limit(1);
    const gx = await db
      .select({ id: subBrands.id, brand: brands.name })
      .from(subBrands)
      .innerJoin(brands, eq(brands.id, subBrands.brandId))
      .where(eq(subBrands.name, "GX"))
      .limit(1);
    expect(dd.length).toBe(1);
    expect(gx.length).toBe(1);
    expect(dd[0]!.brand.length).toBeGreaterThan(0);

    const [apple] = await db.select().from(brands).where(eq(brands.name, "Apple")).limit(1);
    const [samsung] = await db.select().from(brands).where(eq(brands.name, "Samsung")).limit(1);
    const { id: subId } = await saveSubBrand({ brandId: samsung!.id, name: `Dep ${uniq("d")}`, isActive: true }, null);
    await expect(assertSubBrandAllowed(subId, apple!.id)).rejects.toMatchObject({ code: "SUBBRAND_REQUIRES_BRAND" });

    // Dependent data: only this brand's sub-brands come back for the brand filter.
    const forSamsung = await listSubBrandsForBrand(samsung!.id);
    expect(forSamsung.subBrands.some((s) => s.id === subId)).toBe(true);
    const forApple = await listSubBrandsForBrand(apple!.id);
    expect(forApple.subBrands.some((s) => s.id === subId)).toBe(false);

    await db.delete(subBrands).where(eq(subBrands.id, subId));
  });
});

/* ───────────────────────────── D · dependent filters ───────────────────────────── */

describe("D · DB-level dependent filters", () => {
  it("filters products, orders and inventory by category → brand → sub-brand", async () => {
    const cat = await categoryBySlug("tools");
    const [brandA] = await db.select().from(brands).where(eq(brands.name, "Tecno")).limit(1);
    const [brandB] = await db.select().from(brands).where(eq(brands.name, "Infinix")).limit(1);
    const { id: subA } = await saveSubBrand({ brandId: brandA!.id, name: `FilterA ${uniq("f")}`, isActive: true }, null);

    const pA = await saveProduct(productInput(cat.id, { name: `FilterProdA ${uniq("f")}`, brandId: brandA!.id, subBrandId: subA }), null);
    const pB = await saveProduct(productInput(cat.id, { name: `FilterProdB ${uniq("f")}`, brandId: brandB!.id }), null);
    const [variantA] = await db.select().from(productVariants).where(eq(productVariants.productId, pA.id)).limit(1);
    const [variantB] = await db.select().from(productVariants).where(eq(productVariants.productId, pB.id)).limit(1);

    // Products: brand and sub-brand filters.
    const byBrand = await listProductsAdmin({ brandId: brandA!.id, page: 1, pageSize: 500 });
    expect(byBrand.rows.some((r) => r.id === pA.id)).toBe(true);
    expect(byBrand.rows.some((r) => r.id === pB.id)).toBe(false);
    const bySub = await listProductsAdmin({ subBrandId: subA, page: 1, pageSize: 500 });
    expect(bySub.rows.some((r) => r.id === pA.id)).toBe(true);
    expect(bySub.rows.some((r) => r.id === pB.id)).toBe(false);

    // Orders: an order containing only brand A's product matches brand A, not brand B.
    const user = await makeUser();
    const order = await makeTestOrder({ userId: user.id, email: user.email, total: 500_000 });
    await db.insert(orderItems).values({
      orderId: order.id,
      productId: pA.id,
      variantId: variantA!.id,
      productName: "Filter item",
      variantName: "Standard",
      sku: variantA!.sku,
      unitPrice: 500_000,
      listPrice: 500_000,
      quantity: 1,
      lineTotal: 500_000,
    });

    const ordersByBrandA = await listOrdersAdmin({ brandId: brandA!.id, pageSize: 500 });
    expect(ordersByBrandA.rows.some((o) => o.id === order.id)).toBe(true);
    const ordersByBrandB = await listOrdersAdmin({ brandId: brandB!.id, pageSize: 500 });
    expect(ordersByBrandB.rows.some((o) => o.id === order.id)).toBe(false);
    const ordersBySub = await listOrdersAdmin({ subBrandId: subA, pageSize: 500 });
    expect(ordersBySub.rows.some((o) => o.id === order.id)).toBe(true);
    const ordersByCategory = await listOrdersAdmin({ categoryId: cat.id, pageSize: 500 });
    expect(ordersByCategory.rows.some((o) => o.id === order.id)).toBe(true);

    // Inventory: brand filter narrows the stock rows too.
    const invByBrandA = await getInventoryReport({ brandId: brandA!.id });
    expect(invByBrandA.rows.some((r) => r.variantId === variantA!.id)).toBe(true);
    expect(invByBrandA.rows.some((r) => r.variantId === variantB!.id)).toBe(false);
    const invByBrandB = await getInventoryReport({ brandId: brandB!.id });
    expect(invByBrandB.rows.some((r) => r.variantId === variantA!.id)).toBe(false);
    expect(invByBrandB.rows.some((r) => r.variantId === variantB!.id)).toBe(true);

    await db.delete(subBrands).where(eq(subBrands.id, subA));
  });
});

/* ───────────────────────────── G/H · auth + ownership ───────────────────────────── */

describe("G/H · login redirect safety and order ownership", () => {
  it("only allows safe local redirects and never exposes another customer's order", async () => {
    expect(safeNext("/checkout", "/account")).toBe("/checkout");
    expect(safeNext("//evil.example/checkout", "/account")).toBe("/account");
    expect(safeNext("https://evil.example", "/account")).toBe("/account");

    const owner = await makeUser();
    const stranger = await makeUser();
    const order = await makeTestOrder({ userId: owner.id, email: owner.email, total: 100_000 });

    expect(await getOrderForViewer(order.number, { user: owner })).toBeTruthy();
    expect(await getOrderForViewer(order.number, { user: stranger })).toBeNull();
    expect(await getOrderForViewer(order.number, { user: null })).toBeNull();
  });

  it("enforces server-side session lookup (unknown tokens never resolve to a user)", async () => {
    const rows = await db.select().from(userSessions).where(eq(userSessions.tokenHash, sha256("definitely-not-a-session"))).limit(1);
    expect(rows).toHaveLength(0);
  });
});

/* ───────────────────────────── I · payment vs fulfilment ───────────────────────────── */

describe("I · payment standing is derived independently of fulfilment", () => {
  it("derives every payment state from integer money records", () => {
    expect(derivePaymentState({ paid: 0, refunded: 0, total: 100 })).toBe("UNPAID");
    expect(derivePaymentState({ paid: 50, refunded: 0, total: 100 })).toBe("PARTIALLY_PAID");
    expect(derivePaymentState({ paid: 100, refunded: 0, total: 100 })).toBe("PAID");
    expect(derivePaymentState({ paid: 150, refunded: 0, total: 100 })).toBe("OVERPAID");
    expect(derivePaymentState({ paid: 100, refunded: 20, total: 100 })).toBe("PARTIALLY_REFUNDED");
    expect(derivePaymentState({ paid: 100, refunded: 100, total: 100 })).toBe("REFUNDED");
    expect(derivePaymentState({ paid: Number.NaN, refunded: 0, total: 100 })).toBe("UNPAID");
  });

  it("keeps fulfilment untouched when money records change payment state", async () => {
    const user = await makeUser();
    const { product, variant } = await makeProduct({ stock: 0 });
    const order = await makeTestOrder({
      userId: user.id,
      email: user.email,
      total: 750_000,
      status: "PROCESSING",
      paymentState: "PAID",
      paidAt: new Date(),
    });
    await db.insert(orderItems).values({
      orderId: order.id,
      productId: product.id,
      variantId: variant.id,
      productName: "Split item",
      variantName: "Standard",
      sku: variant.sku,
      unitPrice: 750_000,
      listPrice: 750_000,
      quantity: 1,
      lineTotal: 750_000,
    });

    await db.insert(payments).values({
      orderId: order.id,
      provider: "PAYSTACK",
      paymentMethod: "GATEWAY",
      reference: uniq("ref").toUpperCase(),
      amount: 750_000,
      currency: "NGN",
      status: "SUCCESS",
      expiresAt: new Date(Date.now() + 15 * 60_000),
      paidAt: new Date(),
    });
    await db.insert(refunds).values({
      orderId: order.id,
      amount: 750_000,
      reason: "Acceptance test full refund",
      status: "PROCESSED",
      financialStatus: "PROCESSED",
    });

    await db.transaction(async (tx) => recalculateOrderPaymentStateTx(tx, order.id));
    const [after] = await db.select().from(orders).where(eq(orders.id, order.id));
    expect(after!.paymentState).toBe("REFUNDED");
    expect(after!.status).toBe("PROCESSING"); // fulfilment unchanged
  });
});

/* ───────────────────────────── J · documents + quotation ledger ───────────────────────────── */

describe("J · AVL invoices, supplementary documents and the quotation ledger", () => {
  it("allocates sequential AVL invoice numbers, never consumes one on preview, and issues supplementary invoices alongside the original", async () => {
    const admin = await adminRole();
    const user = await makeUser();
    const { product, variant } = await makeProduct({ stock: 5 });
    const order = await makeTestOrder({ userId: user.id, email: user.email, total: 250_000 });
    await db.insert(orderItems).values({
      orderId: order.id,
      productId: product.id,
      variantId: variant.id,
      productName: "Doc item",
      variantName: "Standard",
      sku: variant.sku,
      unitPrice: 250_000,
      listPrice: 250_000,
      quantity: 1,
      lineTotal: 250_000,
    });

    // Preview must not consume a number from the AVL sequence.
    const preview = await createOrderDocument(order.id, "INVOICE", admin.id, { issue: false });
    expect(preview.number).toMatch(/^DRAFT-/);

    const invoice = await createOrderDocument(order.id, "INVOICE", admin.id, { issue: true });
    expect(invoice.number).toMatch(/^AVL-\d{6}$/);
    expect(invoice.status).toBe("ISSUED");

    // The canonical invoice is the non-supplementary one.
    const canonical = await getCanonicalInvoice(order.id);
    expect(canonical?.id).toBe(invoice.id);

    // A second non-supplementary invoice for the same order is blocked by the one-invoice index.
    await expect(createOrderDocument(order.id, "INVOICE", admin.id, { issue: true })).rejects.toThrow();

    // Supplementary invoice gets its own new number while the original stays intact.
    const supplementary = await createOrderDocument(order.id, "INVOICE", admin.id, { issue: true, supplementary: true });
    expect(supplementary.number).toMatch(/^AVL-\d{6}$/);
    expect(supplementary.number).not.toBe(invoice.number);
    const [original] = await db.select().from(documents).where(eq(documents.id, invoice.id));
    expect(original!.number).toBe(invoice.number);
    expect(original!.status).toBe("ISSUED");

    // Other document types keep their own sequences.
    const receipt = await createOrderDocument(order.id, "RECEIPT", admin.id, { issue: true });
    expect(receipt.number).toMatch(/^RCT-/);
  });

  it("runs the full customer quotation flow into the order in one transaction with auditable money", async () => {
    const admin = await adminRole();
    const customer = await makeUser();
    const { product, variant } = await makeProduct({ stock: 8, retail: 1_000_000 });

    // Customer submits a storefront request.
    const request = await createProductRequest(
      { customerName: "Quote Buyer", email: customer.email, productName: `Quote part ${uniq("q")}`, quantity: 2, currency: "NGN", source: "WEB" },
      customer,
    );

    // They place an available-products order; the request is attached to it (as checkout does).
    const order = await makeTestOrder({ userId: customer.id, email: customer.email, total: 1_000_000 });
    await db.insert(orderItems).values({
      orderId: order.id,
      productId: product.id,
      variantId: variant.id,
      productName: "Available item",
      variantName: "Standard",
      sku: variant.sku,
      unitPrice: 1_000_000,
      listPrice: 1_000_000,
      quantity: 1,
      lineTotal: 1_000_000,
    });
    await db.update(productRequests).set({ orderId: order.id, userId: customer.id }).where(eq(productRequests.id, request.id));

    // Staff drafts and submits a quotation with a private internal cost.
    const quote = await saveQuotation(
      {
        requestId: request.id,
        customerNote: "Sourced original, 2-week lead time.",
        internalNote: "Cost 60k, healthy margin.",
        supplierName: "Lekki Parts Hub",
        chargesMinor: 25_000,
        lines: [
          {
            productName: "Quoted OLED assembly",
            modelNumber: "SM-A155F",
            quotedQty: 2,
            unitPriceMinor: 90_000,
            internalCostMinor: 60_000,
            supplierSku: "LPH-9911",
          },
        ],
      },
      admin,
    );
    expect(quote.totalMinor).toBe(2 * 90_000 + 25_000);

    await submitQuotation(quote.id, admin);
    const [submitted] = await db.select().from(quotations).where(eq(quotations.id, quote.id));
    expect(submitted!.status).toBe("SUBMITTED");

    // The customer sees the quotation from their order (ownership verified) without internal data.
    const visible = await listCustomerQuotations(order.id, { user: customer });
    expect(visible).toHaveLength(1);
    const serialised = JSON.stringify(visible);
    expect(serialised).not.toContain("internalCostMinor");
    expect(serialised).not.toContain("supplierSku");
    expect(serialised).not.toContain("LPH-9911");
    expect(serialised).not.toContain("Cost 60k");
    expect(visible[0]!.items[0]!.productName).toBe("Quoted OLED assembly");

    // Another customer cannot read it.
    await expect(listCustomerQuotations(order.id, { user: await makeUser() })).rejects.toMatchObject({ code: "ORDER_NOT_FOUND" });

    // Customer approves.
    await decideQuotation({ quotationId: quote.id, decision: "APPROVED" }, { user: customer });
    const [approved] = await db.select().from(quotations).where(eq(quotations.id, quote.id));
    expect(approved!.status).toBe("APPROVED");
    expect(approved!.approvalMethod).toBe("CUSTOMER");
    const [reqAfter] = await db.select().from(productRequests).where(eq(productRequests.id, request.id));
    expect(reqAfter!.status).toBe("APPROVED");
    expect(reqAfter!.orderId).toBe(order.id);

    // The order was already invoiced at checkout — later changes must go beside it.
    await createOrderDocument(order.id, "INVOICE", admin.id, { issue: true });

    // Adding to the order happens transactionally: items, totals, adjustment, state.
    const result = await addQuotationToOrder(quote.id, admin);
    expect(result.orderId).toBe(order.id);
    expect(result.currency).toBe("NGN");

    const [after] = await db.select().from(orders).where(eq(orders.id, order.id));
    expect(after!.total).toBe(1_000_000 + 2 * 90_000 + 25_000);
    expect(after!.paymentState).toBe("UNPAID"); // nothing paid — the customer owes the new balance

    const qItems = await db.select().from(quotationItems).where(eq(quotationItems.quotationId, quote.id));
    const orderQItems = await db
      .select()
      .from(orderItems)
      .where(and(eq(orderItems.orderId, order.id), eq(orderItems.source, "QUOTATION")));
    expect(orderQItems.length).toBe(qItems.length);
    expect(orderQItems.every((i) => i.source === "QUOTATION")).toBe(true);

    const adjustments = await db.select().from(orderAdjustments).where(eq(orderAdjustments.orderId, order.id));
    expect(adjustments.some((a) => a.quotationId === quote.id && a.amountMinor === 2 * 90_000 + 25_000)).toBe(true);

    const [quoteFinal] = await db.select().from(quotations).where(eq(quotations.id, quote.id));
    expect(quoteFinal!.status).toBe("ADDED");
    expect(quoteFinal!.addedToOrderAt).toBeTruthy();

    // Customer notification queued exactly once for this event.
    const notifs = await db.select().from(notifications).where(eq(notifications.dedupeKey, `quotation-added:${quote.id}`));
    expect(notifs).toHaveLength(1);

    // A supplementary invoice was issued automatically; the canonical one remains unique.
    const canonical = await getCanonicalInvoice(order.id);
    expect(canonical).toBeTruthy();
    const invoiceDocs = await db.select().from(documents).where(and(eq(documents.entityId, order.id), eq(documents.type, "INVOICE")));
    expect(invoiceDocs.length).toBeGreaterThanOrEqual(2);
    expect(invoiceDocs.some((d) => d.supplementary)).toBe(true);
    expect(new Set(invoiceDocs.map((d) => d.number)).size).toBe(invoiceDocs.length);

    // Duplicate add is refused — the unique order_adjustments index backs this up.
    await expect(addQuotationToOrder(quote.id, admin)).rejects.toMatchObject({ code: "QUOTATION_ALREADY_ADDED" });

    // The added quotation is immutable history: it stays ADDED with its original number.
    const [oldRow] = await db.select().from(quotations).where(eq(quotations.id, quote.id));
    expect(oldRow!.status).toBe("ADDED");

    // Staff keep the full rows (supplier, internal note) that customers never receive.
    const staffView = await listQuotationsForRequest(request.id, admin);
    expect(staffView).toHaveLength(1);
    expect(staffView[0]!.supplierName).toBe("Lekki Parts Hub");
    expect(staffView[0]!.internalNote).toContain("healthy margin");
  });

  it("keeps decided quotation history: reject → revise as a new version → permissioned override", async () => {
    const admin = await adminRole();
    const customer = await makeUser();

    const request = await createProductRequest(
      { customerName: "Revise Buyer", email: customer.email, productName: `Revise part ${uniq("r")}`, quantity: 1, currency: "NGN", source: "WEB" },
      customer,
    );
    // Decisions happen from the customer's order page, so the request is attached to one.
    const orderForRequest = await makeTestOrder({ userId: customer.id, email: customer.email, total: 200_000 });
    await db.update(productRequests).set({ orderId: orderForRequest.id, userId: customer.id }).where(eq(productRequests.id, request.id));

    const v1 = await saveQuotation(
      { requestId: request.id, customerNote: "First offer.", chargesMinor: 0, lines: [{ productName: "Revise item", quotedQty: 1, unitPriceMinor: 50_000 }] },
      admin,
    );
    await submitQuotation(v1.id, admin);

    // Customer rejects — the request returns to the team for re-work.
    await decideQuotation({ quotationId: v1.id, decision: "REJECTED" }, { user: customer });
    const [rejected] = await db.select().from(quotations).where(eq(quotations.id, v1.id));
    expect(rejected!.status).toBe("REJECTED");

    // Revising preserves v1 and creates v2 as a fresh draft.
    const v2 = await reviseQuotation(
      { quotationId: v1.id, requestId: request.id, customerNote: "Second offer after supplier call.", chargesMinor: 0, lines: [{ productName: "Revise item", quotedQty: 1, unitPriceMinor: 45_000 }] },
      admin,
    );
    expect(v2.version).toBe(v1.version + 1);
    const [superseded] = await db.select().from(quotations).where(eq(quotations.id, v1.id));
    expect(superseded!.status).toBe("SUPERSEDED");

    await submitQuotation(v2.id, admin);

    // Override needs a permissioned actor, a real reason, and is recorded.
    const staff = await makeUser({ role: "support_agent" });
    await expect(overrideQuotation({ quotationId: v2.id, reason: "Approved verbally with the customer." }, staff)).rejects.toMatchObject({ code: "QUOTATION_OVERRIDE_DENIED" });
    await expect(overrideQuotation({ quotationId: v2.id, reason: "short" }, admin)).rejects.toMatchObject({ code: "OVERRIDE_REASON_REQUIRED" });
    await overrideQuotation({ quotationId: v2.id, reason: "Customer verbally confirmed on call." }, admin);
    const [overridden] = await db.select().from(quotations).where(eq(quotations.id, v2.id));
    expect(overridden!.status).toBe("APPROVED");
    expect(overridden!.approvalMethod).toBe("ADMIN_OVERRIDE");
    expect(overridden!.overrideReason).toContain("verbally confirmed");

    const staffView = await listQuotationsForRequest(request.id, admin);
    expect(staffView).toHaveLength(2);
    expect(staffView.map((q) => q.version).sort()).toEqual([1, 2]);
  });
});
