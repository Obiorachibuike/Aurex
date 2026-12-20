import { and, asc, desc, eq, ilike, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  brands,
  categories,
  customerAccountBalances,
  customerCreditProfiles,
  customerProfiles,
  deviceModels,
  inventory,
  orderItems,
  orders,
  payments,
  productCompatibility,
  productImages,
  productVariants,
  products,
  roles,
  users,
} from "@/db/schema";
import { randomToken, sha256 } from "@/lib/crypto";
import { AppError, ForbiddenError } from "@/lib/errors";
import { escapeLike } from "@/lib/utils";
import { reportError } from "@/lib/monitoring";
import { postSaleJournal } from "./accounting";
import { audit } from "./audit";
import { recordSaleCashMovement } from "./pos-shifts";
import { clearCatalogCache } from "./catalog";
import { commitReservation, reserveStock } from "./inventory";
import { assertCreditAvailableTx, ensureOrderChargeTx, postRecordedPaymentTx } from "./customer-finance";
import { awardOrderPointsTx, processReferralForCompletedOrderTx } from "./loyalty";
import { recordCustomerActivityForIdentity } from "./crm-directory";
import { recordOrderCreation, recalculateOrderPaymentStateTx } from "./order-shared";
import { getSetting } from "./settings";
import { computeTotals, MAX_ORDER_TOTAL } from "./totals";

const liveProduct = and(
  eq(products.status, "ACTIVE"),
  isNull(products.deletedAt),
  eq(productVariants.isActive, true),
  isNull(productVariants.deletedAt),
);

export const POS_TENDER_METHODS = ["CASH", "CARD_TERMINAL", "BANK_TRANSFER"] as const;
export type PosTenderMethod = (typeof POS_TENDER_METHODS)[number];

const posLineSchema = z.object({
  variantId: z.string().uuid(),
  quantity: z.number().int().min(1).max(10_000),
});

const splitLegSchema = z.object({
  method: z.enum(POS_TENDER_METHODS),
  amount: z.number().int().min(1).max(MAX_ORDER_TOTAL),
});

export const posCheckoutSchema = z.object({
  idempotencyKey: z.string().uuid(),
  customerId: z.string().uuid().nullish(),
  customerName: z.string().trim().min(2).max(120).default("Walk-in customer"),
  phone: z.string().trim().max(40).default(""),
  email: z.string().trim().max(254).default(""),
  paymentMethod: z.enum(["CASH", "CARD_TERMINAL", "BANK_TRANSFER", "SPLIT", "CREDIT"]).default("CASH"),
  splitPayments: z.array(splitLegSchema).min(2).max(3).optional(),
  discountAmount: z.number().int().min(0).max(MAX_ORDER_TOTAL).default(0),
  note: z.string().trim().max(300).optional(),
  lines: z.array(posLineSchema).min(1).max(100),
});
export type PosCheckoutInput = z.input<typeof posCheckoutSchema>;

export async function searchPosProducts(query: string) {
  const q = query.trim().slice(0, 120);
  const like = q ? `%${escapeLike(q)}%` : null;
  const deviceMatch = like
    ? sql`exists (
        select 1 from ${productCompatibility} pc
        join ${deviceModels} dm on dm.id = pc.device_model_id
        where pc.product_id = ${products.id}
          and (dm.name ilike ${like} or exists (select 1 from unnest(dm.model_numbers || dm.aliases) as a where a ilike ${like}))
      )`
    : undefined;

  const where = and(
    liveProduct,
    like
      ? or(
          ilike(products.name, like),
          ilike(productVariants.sku, like),
          ilike(productVariants.barcode, like),
          ilike(productVariants.name, like),
          ilike(brands.name, like),
          ilike(categories.name, like),
          deviceMatch,
        )
      : undefined,
  );

  const rows = await db
    .select({
      variantId: productVariants.id,
      productId: products.id,
      name: products.name,
      slug: products.slug,
      variantName: productVariants.name,
      sku: productVariants.sku,
      barcode: productVariants.barcode,
      price: productVariants.retailPrice,
      wholesalePrice: productVariants.wholesalePrice,
      minWholesaleQty: productVariants.minWholesaleQty,
      available: sql<number>`greatest(${inventory.onHand} - ${inventory.reserved}, 0)::int`,
      imageUrl: sql<string | null>`(select pi.url from ${productImages} pi where pi.product_id = ${products.id} order by pi.sort_order asc limit 1)`,
      brand: brands.name,
      category: categories.name,
      warrantyMonths: products.warrantyMonths,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .innerJoin(inventory, eq(inventory.variantId, productVariants.id))
    .leftJoin(brands, eq(brands.id, products.brandId))
    .innerJoin(categories, eq(categories.id, products.categoryId))
    .where(where)
    .orderBy(
      q
        ? desc(sql`case when lower(${productVariants.barcode}) = lower(${q}) then 3 when lower(${productVariants.sku}) = lower(${q}) then 2 when ${productVariants.sku} ilike ${like} then 1 else 0 end`)
        : desc(products.soldCount),
      asc(products.name),
    )
    .limit(60);
  return rows;
}

export type PosCustomerSummary = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  wholesaleApproved: boolean;
  businessName: string | null;
  creditStatus: "DISABLED" | "PENDING" | "APPROVED" | "SUSPENDED" | null;
  creditLimit: number;
  creditOutstanding: number;
  creditAvailable: number;
  creditTermsDays: number;
};

export async function searchPosCustomers(query: string): Promise<PosCustomerSummary[]> {
  const q = query.trim().slice(0, 80);
  if (q.length < 2) return [];
  const like = `%${escapeLike(q)}%`;
  const rows = await db
    .select({
      id: users.id,
      name: users.name,
      email: users.email,
      phone: users.phone,
      wholesaleStatus: customerProfiles.wholesaleStatus,
      businessName: customerProfiles.businessName,
      creditStatus: customerCreditProfiles.status,
      creditLimit: customerCreditProfiles.creditLimit,
      creditTermsDays: customerCreditProfiles.paymentTermsDays,
      creditOutstanding: customerAccountBalances.currentBalance,
    })
    .from(users)
    .innerJoin(roles, eq(roles.id, users.roleId))
    .leftJoin(customerProfiles, eq(customerProfiles.userId, users.id))
    .leftJoin(customerCreditProfiles, eq(customerCreditProfiles.customerId, users.id))
    .leftJoin(customerAccountBalances, eq(customerAccountBalances.customerId, users.id))
    .where(
      and(
        isNull(users.deletedAt),
        eq(users.isSuspended, false),
        or(
          ilike(users.name, like),
          ilike(users.email, like),
          ilike(users.phone, like),
          ilike(customerProfiles.businessName, like),
        ),
      ),
    )
    .orderBy(desc(sql`case when ${customerProfiles.wholesaleStatus} = 'APPROVED' then 1 else 0 end`), asc(users.name))
    .limit(12);

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    email: r.email,
    phone: r.phone,
    wholesaleApproved: r.wholesaleStatus === "APPROVED",
    businessName: r.businessName ?? null,
    creditStatus: r.creditStatus ?? null,
    creditLimit: Number(r.creditLimit ?? 0),
    creditOutstanding: Math.max(0, Number(r.creditOutstanding ?? 0)),
    creditAvailable: r.creditStatus === "APPROVED" ? Math.max(0, Number(r.creditLimit ?? 0) - Math.max(0, Number(r.creditOutstanding ?? 0))) : 0,
    creditTermsDays: Number(r.creditTermsDays ?? 0),
  }));
}

export async function getPosDailySummary() {
  const tz = "Africa/Lagos";
  const [summary] = await db
    .select({
      salesCount: sql<number>`count(*)::int`,
      revenue: sql<number>`coalesce(sum(${orders.total}), 0)::bigint`,
      wholesaleCount: sql<number>`count(*) filter (where ${orders.pricingTier} = 'WHOLESALE')::int`,
    })
    .from(orders)
    .where(
      and(
        eq(orders.source, "POS"),
        sql`${orders.paidAt} is not null`,
        sql`${orders.status} not in ('CANCELLED', 'REFUNDED')`,
        sql`(${orders.paidAt} at time zone ${tz})::date = (now() at time zone ${tz})::date`,
      ),
    );

  const byTender = await db
    .select({
      method: payments.paymentMethod,
      total: sql<number>`coalesce(sum(${payments.amount}), 0)::bigint`,
      count: sql<number>`count(*)::int`,
    })
    .from(payments)
    .innerJoin(orders, eq(orders.id, payments.orderId))
    .where(
      and(
        eq(orders.source, "POS"),
        eq(payments.status, "SUCCESS"),
        sql`${orders.status} not in ('CANCELLED', 'REFUNDED')`,
        sql`(${payments.paidAt} at time zone ${tz})::date = (now() at time zone ${tz})::date`,
      ),
    )
    .groupBy(payments.paymentMethod);

  const recent = await db
    .select({
      id: orders.id,
      number: orders.number,
      customerName: orders.customerName,
      pricingTier: orders.pricingTier,
      total: orders.total,
      status: orders.status,
      createdAt: orders.createdAt,
      cashierName: users.name,
    })
    .from(orders)
    .leftJoin(users, eq(users.id, orders.cashierId))
    .where(eq(orders.source, "POS"))
    .orderBy(desc(orders.createdAt))
    .limit(10);

  const tenderTotals: Record<string, number> = { CASH: 0, CARD_TERMINAL: 0, BANK_TRANSFER: 0 };
  for (const t of byTender) {
    tenderTotals[t.method] = Number(t.total ?? 0);
  }

  return {
    salesCount: Number(summary?.salesCount ?? 0),
    revenue: Number(summary?.revenue ?? 0),
    wholesaleCount: Number(summary?.wholesaleCount ?? 0),
    byTender: tenderTotals,
    recent,
  };
}

function newOrderNumber() {
  const d = new Date();
  const day = `${String(d.getUTCFullYear()).slice(-2)}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  return `AUR-${day}-P${randomToken(5).replace(/[^A-Z0-9]/gi, "").slice(0, 7).toUpperCase()}`;
}

function channelForMethod(method: PosTenderMethod): string {
  if (method === "CARD_TERMINAL") return "pos_terminal";
  if (method === "BANK_TRANSFER") return "bank_transfer";
  return "cash";
}

export type PosSaleReceipt = {
  id: string;
  number: string;
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  total: number;
  status: string;
  pricingTier: "RETAIL" | "WHOLESALE";
  paymentMethod: "CASH" | "CARD_TERMINAL" | "BANK_TRANSFER" | "SPLIT" | "CREDIT";
  payments: { method: string; amount: number; reference: string }[];
  customerName: string;
  phone: string;
  email: string;
  createdAt: Date;
  cashierName: string;
  items: { productName: string; sku: string; quantity: number; unitPrice: number; lineTotal: number }[];
  replayed: boolean;
};

async function loadExistingPosSale(tx: Parameters<Parameters<typeof db.transaction>[0]>[0], orderId: string, fallbackCashier: string): Promise<PosSaleReceipt> {
  const [saved] = await tx
    .select({
      id: orders.id,
      number: orders.number,
      subtotal: orders.subtotal,
      discountTotal: orders.discountTotal,
      taxTotal: orders.taxTotal,
      total: orders.total,
      status: orders.status,
      pricingTier: orders.pricingTier,
      customerName: orders.customerName,
      phone: orders.phone,
      email: orders.email,
      createdAt: orders.createdAt,
      cashierName: users.name,
    })
    .from(orders)
    .leftJoin(users, eq(users.id, orders.cashierId))
    .where(eq(orders.id, orderId));

  const [items, payRows] = await Promise.all([
    tx
      .select({
        productName: orderItems.productName,
        sku: orderItems.sku,
        quantity: orderItems.quantity,
        unitPrice: orderItems.unitPrice,
        lineTotal: orderItems.lineTotal,
      })
      .from(orderItems)
      .where(eq(orderItems.orderId, orderId)),
    tx
      .select({
        method: payments.paymentMethod,
        amount: payments.amount,
        reference: payments.reference,
      })
      .from(payments)
      .where(eq(payments.orderId, orderId)),
  ]);

  const paymentMethod: PosSaleReceipt["paymentMethod"] = !payRows.length
    ? "CREDIT"
    : payRows.length > 1
      ? "SPLIT"
      : ((payRows[0]?.method === "CARD_TERMINAL" || payRows[0]?.method === "BANK_TRANSFER" ? payRows[0].method : "CASH"));

  return {
    ...saved!,
    pricingTier: saved!.pricingTier,
    paymentMethod,
    payments: payRows,
    cashierName: saved!.cashierName ?? fallbackCashier,
    items,
    replayed: true,
  };
}

/**
 * Creates an in-store POS sale in the shared order, payment, stock-movement and audit tables.
 * Prices, wholesale eligibility, and stock are verified inside the database transaction.
 */
export async function checkoutPos(
  raw: PosCheckoutInput,
  cashierId: string,
  cashierName = "Cashier",
  options: { canDiscount?: boolean; branchId?: string | null; shiftId?: string | null; capturedOffline?: boolean } = {},
): Promise<PosSaleReceipt> {
  const input = posCheckoutSchema.parse(raw);
  if (input.discountAmount > 0 && options.canDiscount === false) {
    throw new ForbiddenError("Only managers can apply manual POS discounts.", "POS_DISCOUNT_FORBIDDEN", {
      description: "Applying a manual POS discount requires orders.manage or marketing.manage permission.",
      action: "Ask a store manager or administrator to apply the discount, or remove the discount.",
    });
  }

  const tax = await getSetting("tax");
  const grouped = new Map<string, number>();
  for (const line of input.lines) grouped.set(line.variantId, (grouped.get(line.variantId) ?? 0) + line.quantity);
  const lines = [...grouped].map(([variantId, quantity]) => ({ variantId, quantity }));
  if (lines.some((line) => line.quantity > 10_000)) {
    throw new AppError("A product quantity exceeds the allowed maximum (10,000).", "POS_MAX_QUANTITY", 400);
  }

  const receipt = await db.transaction(async (tx) => {
    const [prior] = await tx
      .select({ id: orders.id })
      .from(orders)
      .where(eq(orders.posIdempotencyKey, input.idempotencyKey))
      .limit(1);
    if (prior) {
      return loadExistingPosSale(tx, prior.id, cashierName);
    }

    // Resolve optional attached customer + wholesale status
    let customerId: string | null = null;
    let wholesaleApproved = false;
    let resolvedName = input.customerName.trim() || "Walk-in customer";
    let resolvedEmail = input.email.trim().toLowerCase();
    let resolvedPhone = input.phone.trim();

    if (input.customerId) {
      const [cust] = await tx
        .select({
          id: users.id,
          name: users.name,
          email: users.email,
          phone: users.phone,
          isSuspended: users.isSuspended,
          wholesaleStatus: customerProfiles.wholesaleStatus,
        })
        .from(users)
        .leftJoin(customerProfiles, eq(customerProfiles.userId, users.id))
        .where(and(eq(users.id, input.customerId), isNull(users.deletedAt)))
        .limit(1);
      if (!cust) throw new AppError("Selected customer account could not be found.", "CUSTOMER_NOT_FOUND", 404);
      if (cust.isSuspended) throw new AppError("Selected customer account is suspended.", "CUSTOMER_SUSPENDED", 409);
      customerId = cust.id;
      wholesaleApproved = cust.wholesaleStatus === "APPROVED";
      if (!raw.customerName || raw.customerName === "Walk-in customer") resolvedName = cust.name;
      if (!resolvedEmail) resolvedEmail = cust.email;
      if (!resolvedPhone && cust.phone) resolvedPhone = cust.phone;
    }

    const productsNow = await tx
      .select({
        variantId: productVariants.id,
        productId: products.id,
        name: products.name,
        slug: products.slug,
        variantName: productVariants.name,
        sku: productVariants.sku,
        retailPrice: productVariants.retailPrice,
        costPrice: productVariants.costPrice,
        wholesalePrice: productVariants.wholesalePrice,
        minWholesaleQty: productVariants.minWholesaleQty,
        imageUrl: sql<string | null>`(select pi.url from ${productImages} pi where pi.product_id = ${products.id} order by pi.sort_order asc limit 1)`,
        qualityGrade: products.qualityGrade,
        warrantyMonths: products.warrantyMonths,
      })
      .from(productVariants)
      .innerJoin(products, eq(products.id, productVariants.productId))
      .where(and(inVariantIds(lines.map((line) => line.variantId)), liveProduct))
      .orderBy(asc(productVariants.id))
      .for("update");

    if (productsNow.length !== lines.length) {
      throw new AppError("One or more items are no longer available. Refresh the product list.", "PRODUCT_UNAVAILABLE", 409);
    }

    const byId = new Map(productsNow.map((p) => [p.variantId, p]));
    let usedWholesale = false;
    const pricedLines = lines.map((line) => {
      const product = byId.get(line.variantId);
      if (!product) throw new AppError("An item is no longer available.", "PRODUCT_UNAVAILABLE", 409);
      const eligibleWholesale =
        wholesaleApproved &&
        product.wholesalePrice !== null &&
        product.wholesalePrice > 0 &&
        line.quantity >= product.minWholesaleQty;
      if (eligibleWholesale) usedWholesale = true;
      const unitPrice = eligibleWholesale ? product.wholesalePrice! : product.retailPrice;
      return {
        ...line,
        product,
        unitPrice,
        listPrice: product.retailPrice,
        lineTotal: unitPrice * line.quantity,
      };
    });

    const rawSubtotal = pricedLines.reduce((sum, l) => sum + l.lineTotal, 0);
    if (input.discountAmount > rawSubtotal) {
      throw new AppError("Discount amount cannot exceed the cart subtotal.", "POS_INVALID_DISCOUNT", 400);
    }

    const totals = computeTotals(pricedLines, { discount: input.discountAmount, tax });
    if (totals.total <= 0 || totals.total > MAX_ORDER_TOTAL) {
      throw new AppError("This sale total is outside the supported range.", "INVALID_TOTAL", 400);
    }

    const isCreditSale = input.paymentMethod === "CREDIT";
    if (isCreditSale && !customerId) {
      throw new AppError("Select an approved customer account before selling on credit.", "CREDIT_CUSTOMER_REQUIRED", 400);
    }
    const credit = isCreditSale ? await assertCreditAvailableTx(tx, { customerId: customerId!, amount: totals.total, currency: "NGN", branchId: options.branchId ?? null }) : null;

    // Validate tender legs. Credit sales have no immediate tender and settle through receivables.
    let paymentLegs: { method: PosTenderMethod; amount: number }[];
    if (isCreditSale) {
      paymentLegs = [];
    } else if (input.paymentMethod === "SPLIT") {
      if (!input.splitPayments || input.splitPayments.length < 2) {
        throw new AppError("Split payment requires at least two payment legs.", "POS_SPLIT_INVALID", 400);
      }
      const splitSum = input.splitPayments.reduce((s, p) => s + p.amount, 0);
      if (splitSum !== totals.total) {
        throw new AppError(
          `Split payment amounts (₦${(splitSum / 100).toLocaleString("en-NG")}) must equal the order total (₦${(totals.total / 100).toLocaleString("en-NG")}).`,
          "POS_SPLIT_MISMATCH",
          400,
        );
      }
      paymentLegs = input.splitPayments;
    } else if (input.paymentMethod === "CASH" || input.paymentMethod === "CARD_TERMINAL" || input.paymentMethod === "BANK_TRANSFER") {
      paymentLegs = [{ method: input.paymentMethod, amount: totals.total }];
    } else {
      paymentLegs = [];
    }

    const number = newOrderNumber();
    const pricingTier: "RETAIL" | "WHOLESALE" = wholesaleApproved && usedWholesale ? "WHOLESALE" : "RETAIL";
    const [order] = await tx
      .insert(orders)
      .values({
        number,
        userId: customerId,
        cashierId,
        accessTokenHash: sha256(randomToken()),
        email: resolvedEmail || "walk-in@pos.aurex.invalid",
        phone: resolvedPhone,
        customerName: resolvedName,
        status: isCreditSale ? "PENDING" : "COMPLETED",
        paymentState: isCreditSale ? "UNPAID" : "PAID",
        pricingTier,
        currency: "NGN",
        subtotal: totals.subtotal,
        discountTotal: totals.discountTotal,
        shippingTotal: 0,
        taxTotal: totals.taxTotal,
        total: totals.total,
        notes: input.note || null,
        shippingAddress: {
          fullName: resolvedName,
          phone: resolvedPhone,
          line1: "In-store purchase",
          city: "Lagos",
          state: "Lagos",
          country: "NG",
        },
        shippingMethod: { id: "POS", name: "In-store purchase", zone: "In-store", provider: "PICKUP", etaMinDays: 0, etaMaxDays: 0 },
        source: "POS",
        branchId: options.branchId ?? null,
        posIdempotencyKey: input.idempotencyKey,
        inventoryState: "RESERVED",
        paidAt: isCreditSale ? null : new Date(),
      })
      .onConflictDoNothing({ target: orders.posIdempotencyKey })
      .returning();

    if (!order) {
      const [existing] = await tx
        .select({ id: orders.id })
        .from(orders)
        .where(eq(orders.posIdempotencyKey, input.idempotencyKey))
        .limit(1);
      if (!existing) {
        throw new AppError("The repeated checkout could not be recovered. Check the order list before trying again.", "POS_REPLAY_UNAVAILABLE", 409);
      }
      return loadExistingPosSale(tx, existing.id, cashierName);
    }

    await ensureOrderChargeTx(tx, order, { actorId: cashierId, branchId: options.branchId ?? null, sourceType: "POS_SALE", dueAt: credit?.dueAt ?? null });
    await reserveStock(
      tx,
      pricedLines.map((line) => ({ variantId: line.variantId, quantity: line.quantity, productName: line.product.name })),
      order.id,
      cashierId,
    );

    const methodLabel = isCreditSale
      ? "Pay on account"
      : input.paymentMethod === "SPLIT"
        ? `Split (${paymentLegs.map((l) => l.method.replace(/_/g, " ").toLowerCase()).join(" + ")})`
        : input.paymentMethod.replace(/_/g, " ").toLowerCase();

    await recordCustomerActivityForIdentity({
      userId: order.userId,
      email: order.email.endsWith(".invalid") ? null : order.email,
      phone: order.phone,
      type: "PURCHASE",
      title: `${isCreditSale ? "Credit sale" : "POS purchase"} ${order.number}`,
      description: `${methodLabel} · ${totals.itemCount} item(s) · ${totals.total} NGN minor units`,
      entityType: "order",
      entityId: order.id,
      branchId: order.branchId,
      actorId: cashierId,
      metadata: { source: "POS", creditSale: isCreditSale, total: totals.total, itemCount: totals.itemCount },
    }, tx);
    await recordOrderCreation(tx, {
      orderId: order.id,
      status: isCreditSale ? "PENDING" : "COMPLETED",
      note: isCreditSale ? `Credit sale approved (${methodLabel}); due ${credit?.dueAt.toLocaleDateString("en-NG") ?? "on agreed terms"}.` : `POS sale completed (${methodLabel}).`,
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
        baseUnitCost: line.product.costPrice,
        quantity: line.quantity,
        lineTotal: line.lineTotal,
      })),
    });

    const recordedPayments: { id: string; method: string; amount: number; reference: string }[] = [];
    for (let idx = 0; idx < paymentLegs.length; idx++) {
      const leg = paymentLegs[idx]!;
      const reference = paymentLegs.length === 1 ? `POS-${number}` : `POS-${number}-${idx + 1}`;
      const [payRow] = await tx
        .insert(payments)
        .values({
          orderId: order.id,
          provider: null,
          paymentMethod: leg.method,
          reference,
          amount: leg.amount,
          currency: "NGN",
          status: "SUCCESS",
          channel: channelForMethod(leg.method),
          expiresAt: new Date(),
          paidAt: new Date(),
          verifiedAt: new Date(),
        })
        .returning({ id: payments.id });
      recordedPayments.push({ id: payRow!.id, method: leg.method, amount: leg.amount, reference });
      await postRecordedPaymentTx(tx, {
        order,
        amount: leg.amount,
        method: leg.method,
        reference,
        paymentRowId: payRow!.id,
        idempotencyKey: `pos-payment:${order.id}:${idx}`,
        actorId: cashierId,
        note: `POS ${methodLabel}`,
      });
    }

    // Derived financial standing follows the captured payment legs (idempotent on re-runs).
    await recalculateOrderPaymentStateTx(tx, order.id, isCreditSale ? {} : { legacyPaidFallback: order.total });
    await commitReservation(tx, order.id, cashierId);

    // Only a completed paid POS sale earns points immediately; online orders earn on delivery.
    if (!isCreditSale) {
      await awardOrderPointsTx(tx, order.id, cashierId);
      await processReferralForCompletedOrderTx(tx, order.id, cashierId);
    }

    // Drawer reconciliation: only cash legs change the drawer.
    for (const p of recordedPayments) {
      await recordSaleCashMovement(tx, { shiftId: options.shiftId ?? null, type: "SALE", amount: p.method === "CASH" ? p.amount : 0, reference: p.reference, actorId: cashierId });
    }

    // Double-entry records for the sale. Idempotent on the order id, so an offline replay cannot
    // post the same sale twice.
    try {
      await postSaleJournal(tx, order, { branchId: options.branchId ?? null, actorId: cashierId, creditSale: isCreditSale });
    } catch (e) {
      reportError(e, { scope: "accounting.pos_sale_journal", orderId: order.id });
    }

    await audit(
      {
        actorId: cashierId,
        action: "pos.sale.completed",
        entityType: "order",
        entityId: order.id,
        metadata: {
          number,
          paymentIds: recordedPayments.map((p) => p.id),
          paymentMethod: input.paymentMethod,
          creditSale: isCreditSale,
          paymentTermsDays: credit?.paymentTermsDays ?? null,
          pricingTier,
          discountTotal: totals.discountTotal,
          quantity: totals.itemCount,
          total: totals.total,
          source: "POS",
        },
      },
      tx,
    );

    const items = await tx
      .select({
        productName: orderItems.productName,
        sku: orderItems.sku,
        quantity: orderItems.quantity,
        unitPrice: orderItems.unitPrice,
        lineTotal: orderItems.lineTotal,
      })
      .from(orderItems)
      .where(eq(orderItems.orderId, order.id));

    return {
      id: order.id,
      number: order.number,
      subtotal: order.subtotal,
      discountTotal: order.discountTotal,
      taxTotal: order.taxTotal,
      total: order.total,
      status: order.status,
      pricingTier,
      paymentMethod: input.paymentMethod,
      payments: recordedPayments.map(({ method, amount, reference }) => ({ method, amount, reference })),
      customerName: order.customerName,
      phone: order.phone,
      email: order.email,
      createdAt: order.createdAt,
      cashierName,
      items,
      replayed: false,
    };
  });

  clearCatalogCache();
  return receipt;
}

function inVariantIds(ids: string[]) {
  return sql`${productVariants.id} in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})`;
}
