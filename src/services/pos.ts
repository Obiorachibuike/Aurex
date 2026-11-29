import { and, asc, desc, eq, ilike, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { inventory, orderItems, orders, payments, productImages, productVariants, products, brands, categories, users } from "@/db/schema";
import { AppError } from "@/lib/errors";
import { randomToken, sha256 } from "@/lib/crypto";
import { escapeLike } from "@/lib/utils";
import { audit } from "./audit";
import { reserveStock, commitReservation } from "./inventory";
import { recordOrderCreation } from "./order-shared";
import { getSetting } from "./settings";
import { computeTotals, MAX_ORDER_TOTAL } from "./totals";

const liveProduct = and(eq(products.status, "ACTIVE"), isNull(products.deletedAt), eq(productVariants.isActive, true), isNull(productVariants.deletedAt));
const posLineSchema = z.object({ variantId: z.string().uuid(), quantity: z.number().int().min(1).max(10_000) });
export const posCheckoutSchema = z.object({
  idempotencyKey: z.string().uuid(),
  customerName: z.string().trim().min(2).max(120).default("Walk-in customer"),
  phone: z.string().trim().max(40).default(""),
  email: z.string().trim().max(254).default(""),
  lines: z.array(posLineSchema).min(1).max(100),
});
export type PosCheckoutInput = z.input<typeof posCheckoutSchema>;

export async function searchPosProducts(query: string) {
  const q = query.trim().slice(0, 120);
  const like = q ? `%${escapeLike(q)}%` : null;
  const where = and(liveProduct, like ? or(ilike(products.name, like), ilike(productVariants.sku, like), ilike(productVariants.barcode, like), ilike(brands.name, like), ilike(categories.name, like)) : undefined);
  const rows = await db.select({
    variantId: productVariants.id,
    productId: products.id,
    name: products.name,
    slug: products.slug,
    variantName: productVariants.name,
    sku: productVariants.sku,
    barcode: productVariants.barcode,
    price: productVariants.retailPrice,
    available: sql<number>`greatest(${inventory.onHand} - ${inventory.reserved}, 0)::int`,
    imageUrl: sql<string | null>`(select pi.url from ${productImages} pi where pi.product_id = ${products.id} order by pi.sort_order asc limit 1)`,
    brand: brands.name,
  }).from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .innerJoin(inventory, eq(inventory.variantId, productVariants.id))
    .leftJoin(brands, eq(brands.id, products.brandId))
    .innerJoin(categories, eq(categories.id, products.categoryId))
    .where(where)
    .orderBy(q ? desc(sql`case when ${productVariants.barcode} = ${q} then 2 when ${productVariants.sku} ilike ${q} then 1 else 0 end`) : desc(products.soldCount), asc(products.name))
    .limit(60);
  return rows;
}

function newOrderNumber() {
  const d = new Date();
  const day = `${String(d.getUTCFullYear()).slice(-2)}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  return `AUR-${day}-P${randomToken(5).replace(/[^A-Z0-9]/gi, "").slice(0, 7).toUpperCase()}`;
}

/**
 * Creates a cash POS sale in the same order, payment, stock-movement and audit tables as web sales.
 * Prices and stock are loaded again in this transaction; the browser sends only variant IDs and quantities.
 */
export async function checkoutPos(raw: PosCheckoutInput, cashierId: string, cashierName = "Cashier") {
  const input = posCheckoutSchema.parse(raw);
  const tax = await getSetting("tax");
  const grouped = new Map<string, number>();
  for (const line of input.lines) grouped.set(line.variantId, (grouped.get(line.variantId) ?? 0) + line.quantity);
  const lines = [...grouped].map(([variantId, quantity]) => ({ variantId, quantity }));
  if (lines.some((line) => line.quantity > 10_000)) throw new AppError("A product quantity exceeds the allowed maximum.");

  return db.transaction(async (tx) => {
    const [prior] = await tx.select({ id: orders.id, number: orders.number, total: orders.total, status: orders.status, customerName: orders.customerName, createdAt: orders.createdAt, cashierName: users.name })
      .from(orders).leftJoin(users, eq(users.id, orders.cashierId)).where(eq(orders.posIdempotencyKey, input.idempotencyKey)).limit(1);
    if (prior) {
      const items = await tx.select({ productName: orderItems.productName, sku: orderItems.sku, quantity: orderItems.quantity, unitPrice: orderItems.unitPrice, lineTotal: orderItems.lineTotal }).from(orderItems).where(eq(orderItems.orderId, prior.id));
      return { ...prior, cashierName: prior.cashierName ?? "Cashier", items, replayed: true };
    }

    const productsNow = await tx.select({
      variantId: productVariants.id,
      productId: products.id,
      name: products.name,
      slug: products.slug,
      variantName: productVariants.name,
      sku: productVariants.sku,
      price: productVariants.retailPrice,
      imageUrl: sql<string | null>`(select pi.url from ${productImages} pi where pi.product_id = ${products.id} order by pi.sort_order asc limit 1)`,
      qualityGrade: products.qualityGrade,
      warrantyMonths: products.warrantyMonths,
    }).from(productVariants)
      .innerJoin(products, eq(products.id, productVariants.productId))
      .where(and(inVariantIds(lines.map((line) => line.variantId)), liveProduct))
      .orderBy(asc(productVariants.id))
      .for("update");

    if (productsNow.length !== lines.length) throw new AppError("One or more items are no longer available. Refresh the product list.", "PRODUCT_UNAVAILABLE", 409);
    const byId = new Map(productsNow.map((p) => [p.variantId, p]));
    const pricedLines = lines.map((line) => {
      const product = byId.get(line.variantId);
      if (!product) throw new AppError("An item is no longer available.", "PRODUCT_UNAVAILABLE", 409);
      return { ...line, product, unitPrice: product.price, listPrice: product.price, lineTotal: product.price * line.quantity };
    });
    const totals = computeTotals(pricedLines, { tax });
    if (totals.total <= 0 || totals.total > MAX_ORDER_TOTAL) throw new AppError("This sale total is outside the supported range.", "INVALID_TOTAL", 400);

    const number = newOrderNumber();
    const name = input.customerName.trim() || "Walk-in customer";
    const [order] = await tx.insert(orders).values({
      number,
      userId: null,
      cashierId,
      accessTokenHash: sha256(randomToken()),
      email: input.email.trim().toLowerCase() || "walk-in@pos.aurex.invalid",
      phone: input.phone.trim(),
      customerName: name,
      status: "PAID",
      pricingTier: "RETAIL",
      currency: "NGN",
      subtotal: totals.subtotal,
      discountTotal: totals.discountTotal,
      shippingTotal: 0,
      taxTotal: totals.taxTotal,
      total: totals.total,
      shippingAddress: { fullName: name, phone: input.phone.trim(), line1: "In-store purchase", city: "Lagos", state: "Lagos", country: "NG" },
      shippingMethod: { id: "POS", name: "In-store purchase", zone: "In-store", provider: "PICKUP", etaMinDays: 0, etaMaxDays: 0 },
      source: "POS",
      posIdempotencyKey: input.idempotencyKey,
      inventoryState: "RESERVED",
      paidAt: new Date(),
    }).onConflictDoNothing({ target: orders.posIdempotencyKey }).returning();

    // A duplicate submit may race a prior request; the unique index makes it a replay, not a second sale.
    if (!order) {
      const [existing] = await tx.select({ id: orders.id, number: orders.number, total: orders.total, status: orders.status, customerName: orders.customerName, createdAt: orders.createdAt, cashierName: users.name })
        .from(orders).leftJoin(users, eq(users.id, orders.cashierId)).where(eq(orders.posIdempotencyKey, input.idempotencyKey)).limit(1);
      if (!existing) throw new AppError("The repeated checkout could not be recovered. Check the order list before trying again.", "POS_REPLAY_UNAVAILABLE", 409);
      const items = await tx.select({ productName: orderItems.productName, sku: orderItems.sku, quantity: orderItems.quantity, unitPrice: orderItems.unitPrice, lineTotal: orderItems.lineTotal }).from(orderItems).where(eq(orderItems.orderId, existing.id));
      return { ...existing, cashierName: existing.cashierName ?? "Cashier", items, replayed: true };
    }

    await reserveStock(tx, pricedLines.map((line) => ({ variantId: line.variantId, quantity: line.quantity, productName: line.product.name })), order.id, cashierId);

    await recordOrderCreation(tx, {
      orderId: order.id,
      status: "PAID",
      note: "Cash POS sale completed.",
      actorId: cashierId,
      items: pricedLines.map((line) => ({
        variantId: line.variantId,
        productId: line.product.productId,
        productName: line.product.name,
        productSlug: line.product.slug,
        variantName: line.product.variantName,
        sku: line.product.sku,
        imageUrl: line.product.imageUrl,
        qualityGrade: line.product.qualityGrade,
        warrantyMonths: line.product.warrantyMonths,
        unitPrice: line.unitPrice,
        listPrice: line.listPrice,
        quantity: line.quantity,
        lineTotal: line.lineTotal,
      })),
    });

    const [payment] = await tx.insert(payments).values({
      orderId: order.id,
      provider: null,
      paymentMethod: "CASH",
      reference: `POS-${number}`,
      amount: totals.total,
      currency: "NGN",
      status: "SUCCESS",
      channel: "cash",
      expiresAt: new Date(),
      paidAt: new Date(),
      verifiedAt: new Date(),
    }).returning({ id: payments.id });

    await commitReservation(tx, order.id, cashierId);
    await audit({ actorId: cashierId, action: "pos.sale.completed", entityType: "order", entityId: order.id, metadata: { number, paymentId: payment!.id, quantity: totals.itemCount, total: totals.total, source: "POS" } }, tx);
    const saved = await tx.select({ id: orders.id, number: orders.number, total: orders.total, status: orders.status, customerName: orders.customerName, createdAt: orders.createdAt }).from(orders).where(eq(orders.id, order.id)).then((rows) => rows[0]!);
    const items = await tx.select({ productName: orderItems.productName, sku: orderItems.sku, quantity: orderItems.quantity, unitPrice: orderItems.unitPrice, lineTotal: orderItems.lineTotal }).from(orderItems).where(eq(orderItems.orderId, order.id));
    return { ...saved, cashierName, items, replayed: false };
  });
}

function inVariantIds(ids: string[]) {
  // A SQL list helper is deliberately kept local to constrain dynamic input to validated UUIDs.
  return sql`${productVariants.id} in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`;
}
