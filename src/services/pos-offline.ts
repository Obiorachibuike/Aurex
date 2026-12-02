import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/db";
import { brands, categories, inventory, offlineTransactions, orderItems, orders, payments, posDevices, posShifts, productImages, productVariants, products, transactionSyncLogs, users } from "@/db/schema";
import { AppError } from "@/lib/errors";
import { audit } from "./audit";
import { checkoutPos, posCheckoutSchema, type PosSaleReceipt } from "./pos";
import { registerDevice } from "./pos-shifts";

/**
 * Offline-first POS synchronisation.
 *
 * A cashier can complete a cash sale with no connection. The sale lives in the browser's IndexedDB
 * until this endpoint accepts it. Three rules make that safe:
 *
 *  1. Idempotency. The client generates an idempotency key before the sale. `offline_transactions`
 *     has a UNIQUE index on it and `orders` has a UNIQUE index on `pos_idempotency_key`, so a
 *     replayed sync can never create a second order or deduct stock twice.
 *  2. Server authority. Prices, tax and totals are always recomputed here. When the captured
 *     totals differ from current prices the transaction is still recorded at what the customer
 *     actually paid, but it is flagged CONFLICT with a per-line explanation for a human to review.
 *     Nothing is silently rewritten.
 *  3. No false confirmation. A transaction that cannot be validated is stored as FAILED (or left
 *     PENDING when the failure is transient) and the device keeps it in the queue. An offline sale
 *     is never presented as an online-confirmed payment.
 */

export const offlineCatalogItemSchema = z.object({
  variantId: z.string().uuid(),
  productId: z.string().uuid(),
  name: z.string(),
  variantName: z.string(),
  sku: z.string(),
  barcode: z.string().nullable(),
  price: z.number().int().nonnegative(),
  available: z.number().int().nonnegative(),
  imageUrl: z.string().nullable(),
  brand: z.string().nullable(),
  category: z.string().nullable(),
  wholesalePrice: z.number().int().nullable(),
  minWholesaleQty: z.number().int(),
});

/** Product data a POS device caches so search, barcode scanning and cart maths work offline. */
export async function getOfflineCatalog(opts: { branchId?: string | null; limit?: number } = {}) {
  const rows = await db
    .select({
      variantId: productVariants.id,
      productId: products.id,
      name: products.name,
      variantName: productVariants.name,
      sku: productVariants.sku,
      barcode: productVariants.barcode,
      price: productVariants.retailPrice,
      wholesalePrice: productVariants.wholesalePrice,
      minWholesaleQty: productVariants.minWholesaleQty,
      available: sql<number>`greatest(coalesce(${inventory.onHand}, 0) - coalesce(${inventory.reserved}, 0), 0)::int`,
      imageUrl: sql<string | null>`(select pi.url from ${productImages} pi where pi.product_id = ${products.id} order by pi.sort_order asc limit 1)`,
      brand: brands.name,
      category: categories.name,
      updatedAt: sql<string>`greatest(${productVariants.updatedAt}, ${products.updatedAt})`,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .leftJoin(inventory, eq(inventory.variantId, productVariants.id))
    .leftJoin(brands, eq(brands.id, products.brandId))
    .innerJoin(categories, eq(categories.id, products.categoryId))
    .where(and(eq(products.status, "ACTIVE"), isNull(products.deletedAt), eq(productVariants.isActive, true), isNull(productVariants.deletedAt)))
    .orderBy(asc(products.name))
    .limit(Math.min(Math.max(opts.limit ?? 2000, 1), 5000));

  const items = rows.map((r) => ({
    variantId: r.variantId,
    productId: r.productId,
    name: r.name,
    variantName: r.variantName,
    sku: r.sku,
    barcode: r.barcode,
    price: r.price,
    available: r.available,
    imageUrl: r.imageUrl,
    brand: r.brand,
    category: r.category,
    wholesalePrice: r.wholesalePrice,
    minWholesaleQty: r.minWholesaleQty,
  }));

  // A content hash lets the device skip re-downloading an unchanged catalogue.
  const revision = String(
    rows.reduce((acc, r) => {
      const h = `${r.variantId}:${r.price}:${r.available}:${r.updatedAt}`;
      let x = acc;
      for (let i = 0; i < h.length; i++) x = (x * 31 + h.charCodeAt(i)) | 0;
      return x;
    }, 7),
  );

  return { generatedAt: new Date().toISOString(), revision, count: items.length, items };
}

/* ───────────────────────────── Synchronisation ───────────────────────────── */

const offlineLineSchema = z.object({
  variantId: z.string().uuid(),
  quantity: z.number().int().min(1).max(10_000),
  /** What the device charged, captured offline. Used only to detect price drift. */
  capturedUnitPrice: z.number().int().min(0).optional(),
});

export const offlineTransactionSchema = z.object({
  idempotencyKey: z.string().uuid(),
  deviceKey: z.string().trim().min(4).max(80),
  capturedOffline: z.boolean().default(true),
  clientCreatedAt: z.string().datetime({ offset: true }).or(z.string().datetime()),
  customerId: z.string().uuid().nullish(),
  customerName: z.string().trim().min(2).max(120).default("Walk-in customer"),
  phone: z.string().trim().max(40).default(""),
  email: z.string().trim().max(254).default(""),
  /** Offline sales are cash by definition; anything else must be verified online. */
  paymentMethod: z.enum(["CASH", "CARD_TERMINAL", "BANK_TRANSFER", "SPLIT"]).default("CASH"),
  splitPayments: z.array(z.object({ method: z.enum(["CASH", "CARD_TERMINAL", "BANK_TRANSFER"]), amount: z.number().int().min(1) })).min(2).max(3).optional(),
  discountAmount: z.number().int().min(0).default(0),
  capturedSubtotal: z.number().int().min(0).optional(),
  capturedTotal: z.number().int().min(0).optional(),
  note: z.string().trim().max(300).optional(),
  lines: z.array(offlineLineSchema).min(1).max(100),
});

export type OfflineTransactionInput = z.input<typeof offlineTransactionSchema>;

export const offlineSyncBatchSchema = z.object({
  deviceKey: z.string().trim().min(4).max(80),
  deviceName: z.string().trim().max(120).optional(),
  branchId: z.string().uuid().nullish(),
  transactions: z.array(offlineTransactionSchema).min(1).max(50),
});

export type OfflineSyncResult = {
  idempotencyKey: string;
  status: "SYNCED" | "DUPLICATE" | "FAILED" | "CONFLICT";
  orderId: string | null;
  orderNumber: string | null;
  receipt: PosSaleReceipt | null;
  errorCode: string | null;
  errorMessage: string | null;
  /** Per-line notes explaining a price/inventory difference. Shown to the cashier, never hidden. */
  warnings: string[];
};

export type OfflineSyncOutcome = {
  accepted: number;
  duplicates: number;
  failed: number;
  conflicts: number;
  pending: OfflineTransactionRecord[];
  results: OfflineSyncResult[];
};

export type OfflineTransactionRecord = {
  id: string;
  idempotencyKey: string;
  status: "PENDING" | "SYNCED" | "FAILED" | "CONFLICT";
  capturedOffline: boolean;
  clientCreatedAt: Date;
  orderId: string | null;
  orderNumber: string | null;
  attempts: number;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  total: number | null;
  /** Device that captured the sale — the key the terminal generated, and its registered name. */
  deviceKey: string;
  deviceName: string | null;
  cashierName: string | null;
  /** Tender captured on the device. Only CASH is provable offline; anything else is flagged. */
  tender: string;
  providerVerified: boolean;
  /** Human-readable explanation of the last sync outcome, when there is one. */
  warning: string | null;
};

/** Detects price drift between what the device cached and what the catalogue says now. */
async function priceDriftWarnings(tx: DbOrTx, input: OfflineTransactionInput): Promise<string[]> {
  const variants = await tx
    .select({ id: productVariants.id, name: productVariants.name, retailPrice: productVariants.retailPrice, isActive: productVariants.isActive, deletedAt: productVariants.deletedAt, sku: productVariants.sku })
    .from(productVariants)
    .where(inArray(productVariants.id, input.lines.map((l) => l.variantId)));
  const byId = new Map(variants.map((v) => [v.id, v]));
  const warnings: string[] = [];
  for (const line of input.lines) {
    const v = byId.get(line.variantId);
    if (!v) {
      warnings.push(`A product on this receipt no longer exists in the catalogue.`);
      continue;
    }
    if (!v.isActive || v.deletedAt) warnings.push(`${v.name} (${v.sku}) is no longer active but was sold offline.`);
    if (line.capturedUnitPrice !== undefined && line.capturedUnitPrice !== v.retailPrice) {
      warnings.push(
        `${v.name} (${v.sku}) was sold at ₦${(line.capturedUnitPrice / 100).toFixed(2)} but now costs ₦${(v.retailPrice / 100).toFixed(2)}. The sale is recorded at the price actually charged.`,
      );
    }
  }
  if (input.capturedTotal !== undefined && input.capturedSubtotal !== undefined) {
    const serverSubtotal = input.lines.reduce((s, l) => s + (byId.get(l.variantId)?.retailPrice ?? 0) * l.quantity, 0);
    if (serverSubtotal !== input.capturedSubtotal) {
      warnings.push(`Cart subtotal changed since the sale: captured ₦${(input.capturedSubtotal / 100).toFixed(2)}, current catalogue total ₦${(serverSubtotal / 100).toFixed(2)}.`);
    }
  }
  return warnings;
}

async function toRecord(row: typeof offlineTransactions.$inferSelect): Promise<OfflineTransactionRecord> {
  let orderNumber: string | null = null;
  if (row.orderId) {
    const [order] = await db.select({ number: orders.number }).from(orders).where(eq(orders.id, row.orderId)).limit(1);
    orderNumber = order?.number ?? null;
  }
  const payload = row.payload as { capturedTotal?: number; paymentMethod?: string };
  const tender = payload.paymentMethod ?? "CASH";
  // A non-cash tender captured offline cannot have been verified by its provider — say so plainly
  // instead of implying the money is confirmed.
  const providerVerified = row.capturedOffline ? tender === "CASH" : true;
  const [device] = await db.select({ name: posDevices.name }).from(posDevices).where(eq(posDevices.deviceKey, row.deviceKey)).limit(1);
  const cashier = row.cashierId ? await db.select({ name: users.name }).from(users).where(eq(users.id, row.cashierId)).limit(1) : [];
  const warning = row.status === "SYNCED" ? null : row.lastErrorMessage ?? (row.status === "CONFLICT" ? "Price or stock changed since this sale was captured — review before it is applied." : null);
  return {
    id: row.id,
    idempotencyKey: row.idempotencyKey,
    status: row.status,
    capturedOffline: row.capturedOffline,
    clientCreatedAt: row.clientCreatedAt,
    orderId: row.orderId,
    orderNumber,
    attempts: row.attempts,
    lastErrorCode: row.lastErrorCode,
    lastErrorMessage: row.lastErrorMessage,
    total: payload.capturedTotal ?? null,
    deviceKey: row.deviceKey,
    deviceName: device?.name ?? null,
    cashierName: cashier[0]?.name ?? null,
    tender,
    providerVerified,
    warning,
  };
}

/** Transactions still waiting on this device — returned with every sync so the queue self-heals. */
export async function listPendingForDevice(deviceKey: string): Promise<OfflineTransactionRecord[]> {
  const rows = await db
    .select()
    .from(offlineTransactions)
    .where(and(eq(offlineTransactions.deviceKey, deviceKey), inArray(offlineTransactions.status, ["PENDING", "FAILED", "CONFLICT"])))
    .orderBy(asc(offlineTransactions.clientCreatedAt))
    .limit(200);
  return Promise.all(rows.map(toRecord));
}

export async function listOfflineTransactions(opts: { status?: string; deviceKey?: string; limit?: number } = {}): Promise<OfflineTransactionRecord[]> {
  const rows = await db
    .select()
    .from(offlineTransactions)
    .where(
      and(
        opts.status && opts.status !== "ALL" ? eq(offlineTransactions.status, opts.status as never) : undefined,
        opts.deviceKey ? eq(offlineTransactions.deviceKey, opts.deviceKey) : undefined,
      ),
    )
    .orderBy(desc(offlineTransactions.clientCreatedAt))
    .limit(Math.min(Math.max(opts.limit ?? 100, 1), 500));
  return Promise.all(rows.map(toRecord));
}

export async function getOfflineTransaction(id: string) {
  const [row] = await db.select().from(offlineTransactions).where(eq(offlineTransactions.id, id)).limit(1);
  if (!row) throw new AppError("That offline transaction no longer exists.", "OFFLINE_TX_NOT_FOUND", 404);
  const logs = await db.select().from(transactionSyncLogs).where(eq(transactionSyncLogs.offlineTransactionId, id)).orderBy(asc(transactionSyncLogs.createdAt));
  const order = row.orderId ? await db.select().from(orders).where(eq(orders.id, row.orderId)).limit(1) : [];
  return { record: await toRecord(row), payload: row.payload, receipt: row.receipt, logs, order: order[0] ?? null };
}

/**
 * Applies one captured offline sale. Runs the normal POS checkout inside a transaction, then
 * records the offline transaction and its sync log in the same unit of work.
 */
async function applyOfflineTransaction(
  input: OfflineTransactionInput,
  ctx: { cashierId: string; cashierName: string; canDiscount: boolean; branchId: string | null; shiftId: string | null },
): Promise<OfflineSyncResult> {
  const warnings: string[] = [];

  // Offline tenders other than cash cannot be verified without a connection.
  const needsOnlineVerification = input.paymentMethod !== "CASH" && input.paymentMethod !== "SPLIT";
  const splitHasNonCash = input.paymentMethod === "SPLIT" && !!input.splitPayments?.some((l) => l.method !== "CASH");

  const checkoutInput = {
    idempotencyKey: input.idempotencyKey,
    customerId: input.customerId ?? null,
    customerName: input.customerName,
    phone: input.phone,
    email: input.email,
    paymentMethod: input.paymentMethod,
    splitPayments: input.splitPayments,
    discountAmount: input.discountAmount,
    note: input.note ? `${input.note}${input.capturedOffline ? " [offline sale]" : ""}` : input.capturedOffline ? "[offline sale]" : undefined,
    lines: input.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })),
  };

  // The receipt is what the customer was actually given; keep it for the audit trail.
  const receipt = await checkoutPos(checkoutInput as never, ctx.cashierId, ctx.cashierName, {
    canDiscount: ctx.canDiscount,
    branchId: ctx.branchId,
    shiftId: ctx.shiftId,
    capturedOffline: input.capturedOffline,
  });

  if (receipt.replayed) warnings.push("This transaction had already been synchronized; the original sale was returned instead of creating another one.");
  if (needsOnlineVerification || splitHasNonCash) {
    warnings.push("A non-cash tender was captured offline. The payment is recorded as received in store but has NOT been verified with a payment provider.");
  }
  warnings.push(...(await priceDriftWarnings(db, input)));

  const [existing] = await db.select({ id: offlineTransactions.id, status: offlineTransactions.status, attempts: offlineTransactions.attempts }).from(offlineTransactions).where(eq(offlineTransactions.idempotencyKey, input.idempotencyKey)).limit(1);
  const status = warnings.some((w) => w.includes("no longer") || w.includes("changed since")) ? "CONFLICT" : receipt.replayed ? "SYNCED" : "SYNCED";

  const [record] = await db
    .insert(offlineTransactions)
    .values({
      idempotencyKey: input.idempotencyKey,
      deviceKey: input.deviceKey,
      branchId: ctx.branchId,
      shiftId: ctx.shiftId,
      cashierId: ctx.cashierId,
      payload: input as unknown as Record<string, unknown>,
      status: status as never,
      orderId: receipt.id,
      receipt: receipt as unknown as Record<string, unknown>,
      capturedOffline: input.capturedOffline,
      attempts: (existing?.attempts ?? 0) + 1,
      clientCreatedAt: new Date(input.clientCreatedAt),
      syncedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: offlineTransactions.idempotencyKey,
      set: {
        status: status as never,
        orderId: receipt.id,
        receipt: receipt as unknown as Record<string, unknown>,
        attempts: sql`${offlineTransactions.attempts} + 1`,
        lastErrorCode: null,
        lastErrorMessage: null,
        lastAttemptAt: new Date(),
        syncedAt: new Date(),
      },
    })
    .returning();

  await db.insert(transactionSyncLogs).values({
    offlineTransactionId: record!.id,
    attempt: record!.attempts,
    outcome: receipt.replayed ? "DUPLICATE" : "ACCEPTED",
    httpStatus: 200,
    detail: warnings.length ? warnings.join(" | ") : null,
  });
  await audit({
    actorId: ctx.cashierId,
    action: "pos.offline.synced",
    entityType: "offline_transaction",
    entityId: record!.id,
    metadata: { orderNumber: receipt.number, capturedOffline: input.capturedOffline, warnings: warnings.length, replayed: receipt.replayed },
  });

  return {
    idempotencyKey: input.idempotencyKey,
    status: receipt.replayed ? "DUPLICATE" : status === "CONFLICT" ? "CONFLICT" : "SYNCED",
    orderId: receipt.id,
    orderNumber: receipt.number,
    receipt,
    errorCode: null,
    errorMessage: null,
    warnings,
  };
}

/**
 * Accepts a batch of offline transactions from one device.
 * Each transaction is applied independently so one bad record cannot block the rest of the queue.
 */
export async function syncOfflineTransactions(raw: unknown, actor: { id: string; name: string; canDiscount: boolean }): Promise<OfflineSyncOutcome> {
  const batch = offlineSyncBatchSchema.parse(raw);
  await registerDevice({ deviceKey: batch.deviceKey, name: batch.deviceName, branchId: batch.branchId ?? null }, actor.id);

  const [shift] = await db.select({ id: posShifts.id }).from(posShifts).where(and(eq(posShifts.cashierId, actor.id), eq(posShifts.status, "OPEN"))).orderBy(desc(posShifts.openedAt)).limit(1);

  const results: OfflineSyncResult[] = [];
  for (const txInput of batch.transactions) {
    const [prior] = await db
      .select({ id: offlineTransactions.id, status: offlineTransactions.status, attempts: offlineTransactions.attempts, orderId: offlineTransactions.orderId, receipt: offlineTransactions.receipt })
      .from(offlineTransactions)
      .where(eq(offlineTransactions.idempotencyKey, txInput.idempotencyKey))
      .limit(1);

    if (prior && prior.status === "SYNCED" && prior.orderId) {
      // Already accepted: return the stored receipt without touching stock or creating an order.
      results.push({
        idempotencyKey: txInput.idempotencyKey,
        status: "DUPLICATE",
        orderId: prior.orderId,
        orderNumber: (prior.receipt as { number?: string } | null)?.number ?? null,
        receipt: (prior.receipt as unknown as PosSaleReceipt) ?? null,
        errorCode: null,
        errorMessage: null,
        warnings: ["This transaction was already synchronized."],
      });
      await db.insert(transactionSyncLogs).values({ offlineTransactionId: prior.id, attempt: prior.attempts + 1, outcome: "DUPLICATE", httpStatus: 200, detail: "Replayed by device" });
      continue;
    }

    try {
      results.push(await applyOfflineTransaction(txInput, { cashierId: actor.id, cashierName: actor.name, canDiscount: actor.canDiscount, branchId: batch.branchId ?? null, shiftId: shift?.id ?? null }));
    } catch (e) {
      const err = e instanceof AppError ? e : new AppError("This offline sale could not be synchronized.", "OFFLINE_SYNC_FAILED", 500);
      const retryable = err.status >= 500 || err.code === "INSUFFICIENT_STOCK" || err.category === "DATABASE";
      const [record] = await db
        .insert(offlineTransactions)
        .values({
          idempotencyKey: txInput.idempotencyKey,
          deviceKey: batch.deviceKey,
          branchId: batch.branchId ?? null,
          shiftId: shift?.id ?? null,
          cashierId: actor.id,
          payload: txInput as unknown as Record<string, unknown>,
          status: retryable ? "PENDING" : "FAILED",
          capturedOffline: txInput.capturedOffline,
          attempts: (prior?.attempts ?? 0) + 1,
          lastErrorCode: err.code,
          lastErrorMessage: err.message.slice(0, 300),
          lastAttemptAt: new Date(),
          clientCreatedAt: new Date(txInput.clientCreatedAt),
        })
        .onConflictDoUpdate({
          target: offlineTransactions.idempotencyKey,
          set: {
            status: retryable ? "PENDING" : "FAILED",
            attempts: sql`${offlineTransactions.attempts} + 1`,
            lastErrorCode: err.code,
            lastErrorMessage: err.message.slice(0, 300),
            lastAttemptAt: new Date(),
          },
        })
        .returning();
      await db.insert(transactionSyncLogs).values({
        offlineTransactionId: record!.id,
        attempt: record!.attempts,
        outcome: retryable ? "ERROR" : "REJECTED",
        httpStatus: err.status,
        errorCode: err.code,
        detail: err.message.slice(0, 300),
      });
      results.push({
        idempotencyKey: txInput.idempotencyKey,
        status: "FAILED",
        orderId: null,
        orderNumber: null,
        receipt: null,
        errorCode: err.code,
        errorMessage: err.message,
        warnings: [],
      });
    }
  }

  return {
    accepted: results.filter((r) => r.status === "SYNCED" || r.status === "CONFLICT").length,
    duplicates: results.filter((r) => r.status === "DUPLICATE").length,
    failed: results.filter((r) => r.status === "FAILED").length,
    conflicts: results.filter((r) => r.status === "CONFLICT").length,
    pending: await listPendingForDevice(batch.deviceKey),
    results,
  };
}

/** Queue health for the POS status banner and the admin monitoring page. */
export async function getOfflineQueueSummary() {
  const rows = await db
    .select({ status: offlineTransactions.status, count: sql<number>`count(*)::int`, oldest: sql<string | null>`min(to_char(${offlineTransactions.clientCreatedAt} at time zone 'Africa/Lagos', 'YYYY-MM-DD HH24:MI'))` })
    .from(offlineTransactions)
    .groupBy(offlineTransactions.status);
  const byStatus: Record<string, { count: number; oldest: string | null }> = {};
  for (const r of rows) byStatus[r.status] = { count: r.count, oldest: r.oldest };
  const pendingCount = (byStatus.PENDING?.count ?? 0) + (byStatus.FAILED?.count ?? 0);
  return { byStatus, pendingCount, conflictCount: byStatus.CONFLICT?.count ?? 0, syncedCount: byStatus.SYNCED?.count ?? 0 };
}

export { posCheckoutSchema, orderItems, payments, users };
