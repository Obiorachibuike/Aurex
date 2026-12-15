import { and, asc, desc, eq, gt, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/db";
import {
  branches,
  chartOfAccounts,
  expenseCategories,
  financialTransactions,
  journalEntries,
  journalEntryLines,
  orders,
  orderItems,
  paymentReconciliationItems,
  paymentReconciliations,
  payments,
  productVariants,
  receivablePayments,
  refunds,
  storeSettings,
  supplierInvoices,
  supplierPayments,
  taxRates,
  suppliers,
  users,
} from "@/db/schema";
import { randomToken } from "@/lib/crypto";
import { AppError } from "@/lib/errors";
import { audit } from "./audit";

/**
 * Double-entry accounting for AVALON.
 *
 * Every financial event produced by the platform — a sale, a refund, an expense, a supplier
 * invoice, a supplier payment, a customer payment — posts exactly one balanced journal entry.
 * `journal_entries` carries a UNIQUE(source_type, source_id) index, so the same event can never
 * be posted twice, and a CHECK constraint enforces total debits = total credits at the database
 * level. Posted entries are immutable: corrections are made by posting a reversal.
 *
 * All amounts are integer minor units (kobo). No floating point is used for money.
 */

export const ACCOUNT_CODES = {
  CASH: "1000",
  BANK_PAYSTACK: "1010",
  BANK_FLUTTERWAVE: "1020",
  BANK_OTHER: "1030",
  INVENTORY: "1100",
  RECEIVABLES: "1200",
  VAT_INPUT: "1300",
  PAYABLES: "2000",
  VAT_OUTPUT: "2100",
  WHT_PAYABLE: "2200",
  OWNERS_EQUITY: "3000",
  RETAINED_EARNINGS: "3100",
  SALES_REVENUE: "4000",
  WHOLESALE_REVENUE: "4100",
  SHIPPING_INCOME: "4200",
  OTHER_INCOME: "4900",
  COGS: "5000",
  SHRINKAGE: "5100",
} as const;

export type AccountCode = (typeof ACCOUNT_CODES)[keyof typeof ACCOUNT_CODES];

export type JournalLine = { accountCode: string; debit: number; credit: number; memo?: string | null };

async function accountIdMap(conn: DbOrTx): Promise<Map<string, string>> {
  const rows = await conn.select({ id: chartOfAccounts.id, code: chartOfAccounts.code }).from(chartOfAccounts);
  return new Map(rows.map((r) => [r.code, r.id]));
}

function journalNumber() {
  const d = new Date();
  const stamp = `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, "0")}${String(d.getUTCDate()).padStart(2, "0")}`;
  return `JE-${stamp}-${randomToken(4).replace(/[^A-Za-z0-9]/g, "").slice(0, 6).toUpperCase()}`;
}

export type PostEntryInput = {
  entryDate?: Date;
  description: string;
  sourceType: string;
  sourceId: string | null;
  branchId?: string | null;
  lines: JournalLine[];
  actorId?: string | null;
};

/**
 * Posts one balanced journal entry. Returns null when the source has already been posted, which
 * makes every posting hook safe to call from a retried code path.
 */
export async function postJournalEntry(tx: DbOrTx, input: PostEntryInput): Promise<typeof journalEntries.$inferSelect | null> {
  const lines = input.lines.filter((l) => l.debit > 0 || l.credit > 0);
  if (lines.length < 2) {
    throw new AppError("A journal entry needs at least two lines.", "JOURNAL_TOO_FEW_LINES", 400);
  }
  const totalDebit = lines.reduce((s, l) => s + l.debit, 0);
  const totalCredit = lines.reduce((s, l) => s + l.credit, 0);
  if (totalDebit !== totalCredit) {
    throw new AppError(
      `This journal entry does not balance: debits ₦${(totalDebit / 100).toFixed(2)} vs credits ₦${(totalCredit / 100).toFixed(2)}.`,
      "JOURNAL_IMBALANCE",
      400,
      { totalDebit, totalCredit },
      { category: "INTERNAL", retryable: false, description: "Double-entry bookkeeping requires total debits to equal total credits.", action: "Report this to an administrator with the reference ID." },
    );
  }
  const accounts = await accountIdMap(tx);
  const resolved = lines.map((l) => {
    const accountId = accounts.get(l.accountCode);
    if (!accountId) {
      throw new AppError(`Accounting account "${l.accountCode}" is not configured. Re-run migrations or ask an administrator to restore the chart of accounts.`, "ACCOUNT_NOT_CONFIGURED", 500);
    }
    return { accountId, debit: l.debit, credit: l.credit, memo: l.memo ?? null };
  });

  const [entry] = await tx
    .insert(journalEntries)
    .values({
      number: journalNumber(),
      entryDate: input.entryDate ?? new Date(),
      description: input.description,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      branchId: input.branchId ?? null,
      status: "POSTED",
      totalDebit,
      totalCredit,
      postedBy: input.actorId ?? null,
      postedAt: new Date(),
    })
    .onConflictDoNothing({ target: [journalEntries.sourceType, journalEntries.sourceId] })
    .returning();

  if (!entry) return null; // already posted for this source — idempotent by design
  await tx.insert(journalEntryLines).values(resolved.map((r) => ({ ...r, entryId: entry.id })));
  return entry;
}

/**
 * Corrections are reversals, never edits. Posts the mirror image of the original entry and marks
 * the original REVERSED so the ledger keeps a complete, traceable history.
 */
export async function reverseJournalEntry(entryId: string, actorId: string | null, reason: string) {
  const trimmed = reason.trim();
  if (trimmed.length < 3) throw new AppError("Give a reason for the reversal (at least 3 characters).", "REVERSAL_REASON_REQUIRED", 400);
  return db.transaction(async (tx) => {
    const [entry] = await tx.select().from(journalEntries).where(eq(journalEntries.id, entryId)).for("update").limit(1);
    if (!entry) throw new AppError("That journal entry does not exist.", "JOURNAL_NOT_FOUND", 404);
    if (entry.status === "REVERSED") throw new AppError("That journal entry has already been reversed.", "JOURNAL_ALREADY_REVERSED", 409);
    const lines = await tx.select().from(journalEntryLines).where(eq(journalEntryLines.entryId, entryId));
    if (!lines.length) throw new AppError("That journal entry has no lines and cannot be reversed.", "JOURNAL_NO_LINES", 409);

    const accounts = await tx.select({ id: chartOfAccounts.id, code: chartOfAccounts.code }).from(chartOfAccounts);
    const codeById = new Map(accounts.map((a) => [a.id, a.code]));

    const reversal = await postJournalEntry(tx, {
      entryDate: new Date(),
      description: `Reversal of ${entry.number}: ${trimmed}`,
      sourceType: `REVERSAL:${entry.sourceType}`,
      sourceId: entry.id,
      branchId: entry.branchId,
      actorId,
      lines: lines.map((l) => ({ accountCode: codeById.get(l.accountId) ?? "", debit: l.credit, credit: l.debit, memo: `Reversal: ${trimmed}` })),
    });
    if (!reversal) throw new AppError("That journal entry has already been reversed.", "JOURNAL_ALREADY_REVERSED", 409);

    await tx.update(journalEntries).set({ status: "REVERSED", reversedById: reversal.id }).where(eq(journalEntries.id, entryId));
    const [linked] = await tx
      .update(journalEntries)
      .set({ reversalOfId: entry.id })
      .where(eq(journalEntries.id, reversal.id))
      .returning();
    await audit({ actorId, action: "journal.reverse", entityType: "journal_entry", entityId: entryId, metadata: { number: entry.number, reason: trimmed, reversalId: reversal.id } }, tx);
    return linked!;
  });
}

/* ─────────────────────────── Tax configuration ─────────────────────────── */

export type TaxConfigView = { ratePercent: number; pricesIncludeTax: boolean; label: string };

/**
 * Resolves the tax config that was in force on `at`.
 *
 * `tax_rates` is the configurable source of truth: the most recent active default rate that had
 * already taken effect on that date wins, so documents issued before a rate change keep the rate
 * they were issued with instead of being silently repriced. The legacy single-value store setting
 * is the fallback for installs that have never used the rate table.
 */
export async function effectiveTaxConfig(at: Date = new Date(), conn: DbOrTx = db): Promise<TaxConfigView> {
  const [rate] = await conn
    .select({ rateBps: taxRates.rateBps, pricesIncludeTax: taxRates.pricesIncludeTax, name: taxRates.name })
    .from(taxRates)
    .where(
      and(
        eq(taxRates.isActive, true),
        eq(taxRates.isDefault, true),
        lte(taxRates.effectiveFrom, at),
        or(isNull(taxRates.effectiveTo), gt(taxRates.effectiveTo, at)),
      ),
    )
    .orderBy(desc(taxRates.effectiveFrom))
    .limit(1);
  if (rate) return { ratePercent: rate.rateBps / 100, pricesIncludeTax: rate.pricesIncludeTax, label: rate.name };

  const [row] = await conn
    .select()
    .from(storeSettings)
    .where(eq(storeSettings.key, "tax"))
    .limit(1);
  const settings = row?.value as Partial<{ ratePercent: number; pricesIncludeTax: boolean; label: string }> | undefined;
  return {
    ratePercent: settings?.ratePercent ?? 0,
    pricesIncludeTax: settings?.pricesIncludeTax ?? true,
    label: settings?.label ?? "VAT",
  };
}

export const taxRateSchema = z.object({
  code: z.string().trim().min(2).max(20).regex(/^[A-Za-z0-9_-]+$/),
  name: z.string().trim().min(2).max(80),
  /** Percent with up to 2 decimals, e.g. 7.5 for Nigerian VAT. */
  ratePercent: z.number().min(0).max(100),
  pricesIncludeTax: z.boolean().default(true),
  isDefault: z.boolean().default(false),
  effectiveFrom: z.string().optional(),
});

export async function upsertTaxRate(raw: unknown, actorId: string | null) {
  const v = taxRateSchema.parse(raw);
  const rateBps = Math.round(v.ratePercent * 100);
  return db.transaction(async (tx) => {
    if (v.isDefault) await tx.update(taxRates).set({ isDefault: false }).where(eq(taxRates.isDefault, true));
    const [row] = await tx
      .insert(taxRates)
      .values({
        code: v.code.toUpperCase(),
        name: v.name,
        rateBps,
        pricesIncludeTax: v.pricesIncludeTax,
        isDefault: v.isDefault,
        isActive: true,
        effectiveFrom: v.effectiveFrom ? new Date(`${v.effectiveFrom}T00:00:00+01:00`) : new Date(),
        createdBy: actorId,
      })
      .onConflictDoUpdate({
        target: taxRates.code,
        set: { name: v.name, rateBps, pricesIncludeTax: v.pricesIncludeTax, isDefault: v.isDefault, isActive: true, effectiveFrom: v.effectiveFrom ? new Date(`${v.effectiveFrom}T00:00:00+01:00`) : new Date() },
      })
      .returning();
    // The default rate also drives checkout maths through the existing `tax` settings block.
    if (v.isDefault) {
      await tx
        .insert(storeSettings)
        .values({ key: "tax", value: { ratePercent: rateBps / 100, pricesIncludeTax: v.pricesIncludeTax, label: v.name }, updatedBy: actorId })
        .onConflictDoUpdate({ target: storeSettings.key, set: { value: { ratePercent: rateBps / 100, pricesIncludeTax: v.pricesIncludeTax, label: v.name }, updatedBy: actorId, updatedAt: new Date() } });
    }
    await audit({ actorId, action: "tax_rate.upsert", entityType: "tax_rate", entityId: row!.id, metadata: { code: row!.code, rateBps, isDefault: v.isDefault } }, tx);
    return row!;
  });
}

export async function listTaxRates() {
  return db.select().from(taxRates).orderBy(desc(taxRates.isDefault), asc(taxRates.code));
}

/* ─────────────────────────── Posting hooks ─────────────────────────── */

type SaleOrderRow = {
  id: string;
  number: string;
  subtotal: number;
  discountTotal: number;
  shippingTotal: number;
  taxTotal: number;
  total: number;
  pricingTier: "RETAIL" | "WHOLESALE";
  source: string;
  paidAt: Date | null;
  createdAt: Date;
};

/** Which asset account received the money, based on the tender actually recorded. */
function cashAccountForPayments(rows: { provider: "PAYSTACK" | "FLUTTERWAVE" | null; paymentMethod: string }[]): AccountCode {
  const hasGateway = rows.some((r) => r.paymentMethod === "GATEWAY");
  if (!hasGateway) return ACCOUNT_CODES.CASH;
  const provider = rows.find((r) => r.paymentMethod === "GATEWAY")?.provider;
  if (provider === "FLUTTERWAVE") return ACCOUNT_CODES.BANK_FLUTTERWAVE;
  if (provider === "PAYSTACK") return ACCOUNT_CODES.BANK_PAYSTACK;
  return ACCOUNT_CODES.BANK_OTHER;
}

/**
 * Posts a paid sale: cash/bank in, revenue and VAT out, plus the cost of goods sold.
 * Safe to call repeatedly for the same order — the unique source index makes it a no-op.
 */
export async function postSaleJournal(tx: DbOrTx, order: SaleOrderRow, opts: { branchId?: string | null; actorId?: string | null; creditSale?: boolean; cogs?: number } = {}) {
  const tax = await effectiveTaxConfig(order.paidAt ?? order.createdAt, tx);
  const payRows = await tx
    .select({ provider: payments.provider, paymentMethod: payments.paymentMethod })
    .from(payments)
    .where(and(eq(payments.orderId, order.id), eq(payments.status, "SUCCESS")));

  const netRevenue = order.subtotal - order.discountTotal - (tax.pricesIncludeTax ? order.taxTotal : 0);
  const revenueAccount = order.pricingTier === "WHOLESALE" ? ACCOUNT_CODES.WHOLESALE_REVENUE : ACCOUNT_CODES.SALES_REVENUE;

  const lines: JournalLine[] = [];
  if (opts.creditSale) {
    lines.push({ accountCode: ACCOUNT_CODES.RECEIVABLES, debit: order.total, credit: 0, memo: `Credit sale ${order.number}` });
  } else {
    const account = cashAccountForPayments(payRows);
    lines.push({ accountCode: account, debit: order.total, credit: 0, memo: `Sale ${order.number}` });
  }
  lines.push({ accountCode: revenueAccount, debit: 0, credit: netRevenue, memo: `${order.number} net revenue` });
  if (order.taxTotal > 0) lines.push({ accountCode: ACCOUNT_CODES.VAT_OUTPUT, debit: 0, credit: order.taxTotal, memo: `${order.number} ${tax.label}` });
  if (order.shippingTotal > 0) lines.push({ accountCode: ACCOUNT_CODES.SHIPPING_INCOME, debit: 0, credit: order.shippingTotal, memo: `${order.number} delivery` });

  const cogs = opts.cogs ?? (await costOfGoodsForOrder(tx, order.id));
  if (cogs > 0) {
    lines.push({ accountCode: ACCOUNT_CODES.COGS, debit: cogs, credit: 0, memo: `${order.number} cost of goods` });
    lines.push({ accountCode: ACCOUNT_CODES.INVENTORY, debit: 0, credit: cogs, memo: `${order.number} stock issued` });
  }

  return postJournalEntry(tx, {
    entryDate: order.paidAt ?? order.createdAt,
    description: `${opts.creditSale ? "Credit" : ""} sale ${order.number}`,
    sourceType: "ORDER",
    sourceId: order.id,
    branchId: opts.branchId ?? null,
    actorId: opts.actorId ?? null,
    lines,
  });
}

/** Weighted-average cost of the units sold on an order. */
export async function costOfGoodsForOrder(tx: DbOrTx, orderId: string): Promise<number> {
  const rows = await tx
    .select({ quantity: orderItems.quantity, cost: sql<number>`coalesce(${orderItems.baseUnitCost}, ${productVariants.costPrice}, 0)::int` })
    .from(orderItems)
    .leftJoin(productVariants, eq(productVariants.id, orderItems.variantId))
    .where(eq(orderItems.orderId, orderId));
  return rows.reduce((s, r) => s + r.quantity * r.cost, 0);
}

/** Reverses a refunded sale and, when goods came back, puts the stock cost back on the balance sheet. */
export async function postRefundJournal(tx: DbOrTx, input: { refundId: string; orderId: string; amount: number; restocked: boolean; actorId?: string | null; branchId?: string | null }) {
  const [order] = await tx.select().from(orders).where(eq(orders.id, input.orderId)).limit(1);
  if (!order) throw new AppError("The order being refunded no longer exists.", "ORDER_NOT_FOUND", 404);
  const tax = await effectiveTaxConfig(order.paidAt ?? order.createdAt, tx);
  const payRows = await tx.select({ provider: payments.provider, paymentMethod: payments.paymentMethod }).from(payments).where(and(eq(payments.orderId, order.id), eq(payments.status, "SUCCESS")));
  const refundShareBps = order.total > 0 ? Math.min(10_000, Math.round((input.amount / order.total) * 10_000)) : 0;
  const revenueBack = Math.round(((order.subtotal - order.discountTotal - (tax.pricesIncludeTax ? order.taxTotal : 0)) * refundShareBps) / 10_000);
  const taxBack = Math.round((order.taxTotal * refundShareBps) / 10_000);
  const shippingBack = Math.max(0, input.amount - revenueBack - taxBack);

  const lines: JournalLine[] = [];
  if (revenueBack > 0) lines.push({ accountCode: ACCOUNT_CODES.SALES_REVENUE, debit: revenueBack, credit: 0, memo: `Refund on ${order.number}` });
  if (taxBack > 0) lines.push({ accountCode: ACCOUNT_CODES.VAT_OUTPUT, debit: taxBack, credit: 0, memo: `${tax.label} reversed` });
  if (shippingBack > 0) lines.push({ accountCode: ACCOUNT_CODES.SHIPPING_INCOME, debit: shippingBack, credit: 0, memo: "Delivery refunded" });
  lines.push({ accountCode: cashAccountForPayments(payRows), debit: 0, credit: input.amount, memo: `Refund ${order.number}` });

  if (input.restocked) {
    const cogs = await costOfGoodsForOrder(tx, order.id);
    const cogsBack = Math.round((cogs * refundShareBps) / 10_000);
    if (cogsBack > 0) {
      lines.push({ accountCode: ACCOUNT_CODES.INVENTORY, debit: cogsBack, credit: 0, memo: "Goods returned to stock" });
      lines.push({ accountCode: ACCOUNT_CODES.COGS, debit: 0, credit: cogsBack, memo: "Cost of goods reversed" });
    }
  }

  return postJournalEntry(tx, {
    entryDate: new Date(),
    description: `Refund on order ${order.number}`,
    sourceType: "REFUND",
    sourceId: input.refundId,
    branchId: input.branchId ?? null,
    actorId: input.actorId ?? null,
    lines,
  });
}

export async function postFinancialTransactionJournal(tx: DbOrTx, row: typeof financialTransactions.$inferSelect, accountCode: string, actorId: string | null) {
  const cashAccount = row.paymentMethod === "CASH" ? ACCOUNT_CODES.CASH : row.paymentMethod === "BANK_TRANSFER" ? ACCOUNT_CODES.BANK_OTHER : ACCOUNT_CODES.BANK_OTHER;
  const lines: JournalLine[] =
    row.kind === "EXPENSE"
      ? [
          { accountCode, debit: row.amount, credit: 0, memo: row.description },
          { accountCode: cashAccount, debit: 0, credit: row.amount, memo: row.description },
        ]
      : [
          { accountCode: cashAccount, debit: row.amount, credit: 0, memo: row.description },
          { accountCode: accountCode, debit: 0, credit: row.amount, memo: row.description },
        ];
  return postJournalEntry(tx, {
    entryDate: row.occurredOn,
    description: `${row.kind === "EXPENSE" ? "Expense" : "Income"}: ${row.description}`,
    sourceType: "FINANCIAL_TX",
    sourceId: row.id,
    branchId: row.branchId,
    actorId,
    lines,
  });
}

/** Supplier invoice: goods and input VAT on the debit side, the payable on the credit side. */
export async function postSupplierInvoiceJournal(tx: DbOrTx, invoice: typeof supplierInvoices.$inferSelect, opts: { branchId?: string | null; actorId?: string | null } = {}) {
  const lines: JournalLine[] = [
    { accountCode: ACCOUNT_CODES.INVENTORY, debit: invoice.subtotal, credit: 0, memo: `Supplier invoice ${invoice.number}` },
    { accountCode: ACCOUNT_CODES.PAYABLES, debit: 0, credit: invoice.total, memo: `Payable to supplier (${invoice.number})` },
  ];
  if (invoice.taxTotal > 0) lines.push({ accountCode: ACCOUNT_CODES.VAT_INPUT, debit: invoice.taxTotal, credit: 0, memo: `Input VAT on ${invoice.number}` });
  return postJournalEntry(tx, {
    entryDate: invoice.invoiceDate,
    description: `Supplier invoice ${invoice.number}`,
    sourceType: "SUPPLIER_INVOICE",
    sourceId: invoice.id,
    branchId: opts.branchId ?? null,
    actorId: opts.actorId ?? null,
    lines,
  });
}

export async function postSupplierPaymentJournal(tx: DbOrTx, payment: typeof supplierPayments.$inferSelect, opts: { actorId?: string | null } = {}) {
  const cashAccount = payment.method === "CASH" ? ACCOUNT_CODES.CASH : ACCOUNT_CODES.BANK_OTHER;
  return postJournalEntry(tx, {
    entryDate: payment.paidAt,
    description: `Supplier payment ${payment.reference}`,
    sourceType: "SUPPLIER_PAYMENT",
    sourceId: payment.id,
    actorId: opts.actorId ?? null,
    lines: [
      { accountCode: ACCOUNT_CODES.PAYABLES, debit: payment.amount, credit: 0, memo: payment.reference },
      { accountCode: cashAccount, debit: 0, credit: payment.amount, memo: payment.reference },
    ],
  });
}

export async function postReceivablePaymentJournal(tx: DbOrTx, payment: typeof receivablePayments.$inferSelect, opts: { actorId?: string | null } = {}) {
  const cashAccount = payment.method === "CASH" ? ACCOUNT_CODES.CASH : ACCOUNT_CODES.BANK_OTHER;
  return postJournalEntry(tx, {
    entryDate: payment.paidAt,
    description: `Customer payment ${payment.reference}`,
    sourceType: "RECEIVABLE_PAYMENT",
    sourceId: payment.id,
    actorId: opts.actorId ?? null,
    lines: [
      { accountCode: cashAccount, debit: payment.amount, credit: 0, memo: payment.reference },
      { accountCode: ACCOUNT_CODES.RECEIVABLES, debit: 0, credit: payment.amount, memo: payment.reference },
    ],
  });
}

/* ─────────────────────────── Chart of accounts management ─────────────────────────── */

export const accountSchema = z.object({
  code: z.string().trim().min(2).max(20).regex(/^[0-9]{3,10}$/, "Account codes are 3–10 digits."),
  name: z.string().trim().min(2).max(120),
  type: z.enum(["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"]),
  subtype: z.string().trim().max(80).optional(),
  description: z.string().trim().max(300).optional(),
});

const NORMAL_BALANCE: Record<"ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE", "DEBIT" | "CREDIT"> = {
  ASSET: "DEBIT",
  EXPENSE: "DEBIT",
  LIABILITY: "CREDIT",
  EQUITY: "CREDIT",
  REVENUE: "CREDIT",
};

export async function upsertAccount(raw: unknown, actorId: string | null) {
  const v = accountSchema.parse(raw);
  const [row] = await db
    .insert(chartOfAccounts)
    .values({ code: v.code, name: v.name, type: v.type, subtype: v.subtype || null, description: v.description || null, normalBalance: NORMAL_BALANCE[v.type], isActive: true })
    .onConflictDoUpdate({ target: chartOfAccounts.code, set: { name: v.name, type: v.type, subtype: v.subtype || null, description: v.description || null, normalBalance: NORMAL_BALANCE[v.type] } })
    .returning();
  await audit({ actorId, action: "account.upsert", entityType: "chart_of_accounts", entityId: row!.id, metadata: { code: v.code, type: v.type } });
  return row!;
}

export async function listAccounts() {
  return db.select().from(chartOfAccounts).orderBy(asc(chartOfAccounts.code));
}

/* ─────────────────────────── Ledger reports ─────────────────────────── */

export type DateRange = { from: Date; to: Date; branchId?: string | null };

function rangeFilter(range: DateRange) {
  return and(
    gte(journalEntries.entryDate, range.from),
    lte(journalEntries.entryDate, range.to),
    inArray(journalEntries.status, ["POSTED"]),
    range.branchId ? eq(journalEntries.branchId, range.branchId) : undefined,
  );
}

export async function trialBalance(range: DateRange) {
  const rows = await db
    .select({
      accountId: chartOfAccounts.id,
      code: chartOfAccounts.code,
      name: chartOfAccounts.name,
      type: chartOfAccounts.type,
      normalBalance: chartOfAccounts.normalBalance,
      debit: sql<number>`coalesce(sum(${journalEntryLines.debit}), 0)::bigint`,
      credit: sql<number>`coalesce(sum(${journalEntryLines.credit}), 0)::bigint`,
    })
    .from(journalEntryLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalEntryLines.entryId))
    .innerJoin(chartOfAccounts, eq(chartOfAccounts.id, journalEntryLines.accountId))
    .where(rangeFilter(range))
    .groupBy(chartOfAccounts.id, chartOfAccounts.code, chartOfAccounts.name, chartOfAccounts.type, chartOfAccounts.normalBalance)
    .orderBy(asc(chartOfAccounts.code));

  const lines = rows.map((r) => {
    const debit = Number(r.debit);
    const credit = Number(r.credit);
    const balance = r.normalBalance === "DEBIT" ? debit - credit : credit - debit;
    return { ...r, id: r.accountId, debit, credit, balance };
  });
  return {
    lines,
    totals: {
      debit: lines.reduce((s, l) => s + l.debit, 0),
      credit: lines.reduce((s, l) => s + l.credit, 0),
    },
  };
}

export async function generalLedger(accountCode: string, range: DateRange, limit = 200) {
  const [account] = await db.select().from(chartOfAccounts).where(eq(chartOfAccounts.code, accountCode)).limit(1);
  if (!account) throw new AppError(`Accounting account "${accountCode}" does not exist.`, "ACCOUNT_NOT_FOUND", 404);
  const rows = await db
    .select({
      entryId: journalEntries.id,
      number: journalEntries.number,
      entryDate: journalEntries.entryDate,
      description: journalEntries.description,
      status: journalEntries.status,
      debit: journalEntryLines.debit,
      credit: journalEntryLines.credit,
      memo: journalEntryLines.memo,
    })
    .from(journalEntryLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalEntryLines.entryId))
    .where(and(eq(journalEntryLines.accountId, account.id), rangeFilter(range)))
    .orderBy(asc(journalEntries.entryDate), asc(journalEntries.number))
    .limit(Math.min(Math.max(limit, 1), 1000));

  let running = 0;
  const entries = rows.map((r) => {
    running += account.normalBalance === "DEBIT" ? r.debit - r.credit : r.credit - r.debit;
    return { ...r, balance: running };
  });
  return { account, entries, closingBalance: running };
}

export async function listJournalEntries(range: DateRange, limit = 100) {
  return db
    .select({
      id: journalEntries.id,
      number: journalEntries.number,
      entryDate: journalEntries.entryDate,
      description: journalEntries.description,
      sourceType: journalEntries.sourceType,
      sourceId: journalEntries.sourceId,
      status: journalEntries.status,
      totalDebit: journalEntries.totalDebit,
      totalCredit: journalEntries.totalCredit,
      branchName: branches.name,
      postedByName: users.name,
      createdAt: journalEntries.createdAt,
    })
    .from(journalEntries)
    .leftJoin(branches, eq(branches.id, journalEntries.branchId))
    .leftJoin(users, eq(users.id, journalEntries.postedBy))
    .where(rangeFilter(range))
    .orderBy(desc(journalEntries.entryDate), desc(journalEntries.createdAt))
    .limit(Math.min(Math.max(limit, 1), 500));
}

export async function getJournalEntry(id: string) {
  const [entry] = await db
    .select({
      id: journalEntries.id,
      number: journalEntries.number,
      entryDate: journalEntries.entryDate,
      description: journalEntries.description,
      sourceType: journalEntries.sourceType,
      sourceId: journalEntries.sourceId,
      status: journalEntries.status,
      totalDebit: journalEntries.totalDebit,
      totalCredit: journalEntries.totalCredit,
      branchName: branches.name,
      postedByName: users.name,
      createdAt: journalEntries.createdAt,
    })
    .from(journalEntries)
    .leftJoin(branches, eq(branches.id, journalEntries.branchId))
    .leftJoin(users, eq(users.id, journalEntries.postedBy))
    .where(eq(journalEntries.id, id))
    .limit(1);
  if (!entry) throw new AppError("That journal entry does not exist.", "JOURNAL_NOT_FOUND", 404);
  const lines = await db
    .select({ id: journalEntryLines.id, code: chartOfAccounts.code, name: chartOfAccounts.name, debit: journalEntryLines.debit, credit: journalEntryLines.credit, memo: journalEntryLines.memo })
    .from(journalEntryLines)
    .innerJoin(chartOfAccounts, eq(chartOfAccounts.id, journalEntryLines.accountId))
    .where(eq(journalEntryLines.entryId, id))
    .orderBy(asc(chartOfAccounts.code));
  return { entry, lines, balanced: entry.totalDebit === entry.totalCredit };
}

/* ─────────────────────────── Financial statements ─────────────────────────── */

async function accountBalancesByType(range: DateRange) {
  const tb = await trialBalance(range);
  const byType: Record<string, number> = {};
  for (const line of tb.lines) byType[line.type] = (byType[line.type] ?? 0) + line.balance;
  return { byType, lines: tb.lines };
}

/**
 * Profit and loss. Revenue and expenses come from posted journal entries only, so the statement
 * is a true accounting result rather than a sum of order totals.
 */
export async function incomeStatement(range: DateRange) {
  const tb = await trialBalance(range);
  const revenue = tb.lines.filter((l) => l.type === "REVENUE");
  const cogs = tb.lines.filter((l) => l.code === ACCOUNT_CODES.COGS || l.code === ACCOUNT_CODES.SHRINKAGE);
  const operating = tb.lines.filter((l) => l.type === "EXPENSE" && !cogs.some((c) => c.id === l.id));

  const grossRevenue = revenue.reduce((s, l) => s + l.balance, 0);
  const cogsTotal = cogs.reduce((s, l) => s + l.balance, 0);
  const grossProfit = grossRevenue - cogsTotal;
  const operatingTotal = operating.reduce((s, l) => s + l.balance, 0);
  const netProfit = grossProfit - operatingTotal;
  const taxCollected = tb.lines.find((l) => l.code === ACCOUNT_CODES.VAT_OUTPUT)?.balance ?? 0;

  return {
    range,
    grossRevenue,
    costOfGoodsSold: cogsTotal,
    grossProfit,
    grossMarginBps: grossRevenue > 0 ? Math.round((grossProfit / grossRevenue) * 10_000) : 0,
    operatingExpenses: operatingTotal,
    netProfit,
    netMarginBps: grossRevenue > 0 ? Math.round((netProfit / grossRevenue) * 10_000) : 0,
    vatCollected: taxCollected,
    revenueLines: revenue,
    cogsLines: cogs,
    expenseLines: operating,
    balanced: tb.totals.debit === tb.totals.credit,
  };
}

export async function balanceSheet(range: DateRange) {
  const { byType, lines } = await accountBalancesByType(range);
  const assets = byType.ASSET ?? 0;
  const liabilities = byType.LIABILITY ?? 0;
  const equity = byType.EQUITY ?? 0;
  const revenue = byType.REVENUE ?? 0;
  const expenses = byType.EXPENSE ?? 0;
  const retained = revenue - expenses;
  return {
    range,
    assets,
    liabilities,
    equity: equity + retained,
    retainedEarnings: retained,
    totalLiabilitiesAndEquity: liabilities + equity + retained,
    balanced: assets === liabilities + equity + retained,
    lines,
  };
}

export async function cashFlowSummary(range: DateRange) {
  const tb = await trialBalance(range);
  const cashAccounts = tb.lines.filter((l) => l.type === "ASSET" && (l.code === ACCOUNT_CODES.CASH || l.code.startsWith("10")));
  const inflow = cashAccounts.reduce((s, l) => s + l.debit, 0);
  const outflow = cashAccounts.reduce((s, l) => s + l.credit, 0);
  return {
    range,
    openingCash: 0,
    inflow,
    outflow,
    netMovement: inflow - outflow,
    closingCash: cashAccounts.reduce((s, l) => s + l.balance, 0),
    byAccount: cashAccounts.map((l) => ({ code: l.code, name: l.name, inflow: l.debit, outflow: l.credit, closing: l.balance })),
  };
}

/**
 * Financial dashboard. Revenue, cash received, profit and receivables are reported separately on
 * purpose — they are different numbers and conflating them is the most common accounting error.
 */
export async function getFinancialDashboard(range: DateRange) {
  const branchFilter = range.branchId ? eq(orders.branchId, range.branchId) : undefined;
  const paidOrders = and(
    sql`${orders.paidAt} is not null`,
    sql`${orders.status} not in ('CANCELLED', 'REFUNDED')`,
    gte(orders.paidAt, range.from),
    lte(orders.paidAt, range.to),
  );

  const [sales] = await db
    .select({
      grossRevenue: sql<number>`coalesce(sum(${orders.total}), 0)::bigint`,
      netSales: sql<number>`coalesce(sum(${orders.total} - ${orders.shippingTotal}), 0)::bigint`,
      taxCollected: sql<number>`coalesce(sum(${orders.taxTotal}), 0)::bigint`,
      discounts: sql<number>`coalesce(sum(${orders.discountTotal}), 0)::bigint`,
      orderCount: sql<number>`count(*)::int`,
    })
    .from(orders)
    .where(and(paidOrders, branchFilter));

  const [refundRow] = await db
    .select({
      total: sql<number>`coalesce(sum(${refunds.amount}), 0)::bigint`,
      count: sql<number>`count(*)::int`,
    })
    .from(refunds)
    .innerJoin(orders, eq(orders.id, refunds.orderId))
    .where(and(eq(refunds.status, "PROCESSED"), gte(refunds.processedAt, range.from), lte(refunds.processedAt, range.to), branchFilter));

  const byTender = await db
    .select({
      method: payments.paymentMethod,
      total: sql<number>`coalesce(sum(${payments.amount}), 0)::bigint`,
      count: sql<number>`count(*)::int`,
    })
    .from(payments)
    .innerJoin(orders, eq(orders.id, payments.orderId))
    .where(and(eq(payments.status, "SUCCESS"), gte(payments.paidAt, range.from), lte(payments.paidAt, range.to), branchFilter))
    .groupBy(payments.paymentMethod);

  const [expensesRow] = await db
    .select({ total: sql<number>`coalesce(sum(${financialTransactions.amount}), 0)::bigint` })
    .from(financialTransactions)
    .where(
      and(
        eq(financialTransactions.kind, "EXPENSE"),
        eq(financialTransactions.status, "APPROVED"),
        gte(financialTransactions.occurredOn, range.from),
        lte(financialTransactions.occurredOn, range.to),
        range.branchId ? eq(financialTransactions.branchId, range.branchId) : undefined,
      ),
    );

  const receivables = await getReceivablesSummary(range.branchId ?? null);
  const payables = await getPayablesSummary();
  const pnl = await incomeStatement(range);

  const grossRevenue = Number(sales?.grossRevenue ?? 0);
  const refundsTotal = Number(refundRow?.total ?? 0);
  return {
    range,
    grossRevenue,
    netSales: Number(sales?.netSales ?? 0) - refundsTotal,
    refunds: refundsTotal,
    refundCount: Number(refundRow?.count ?? 0),
    taxCollected: Number(sales?.taxCollected ?? 0),
    discounts: Number(sales?.discounts ?? 0),
    orderCount: Number(sales?.orderCount ?? 0),
    costOfGoodsSold: pnl.costOfGoodsSold,
    grossProfit: pnl.grossProfit,
    operatingExpenses: pnl.operatingExpenses + Number(expensesRow?.total ?? 0),
    manualExpenses: Number(expensesRow?.total ?? 0),
    netProfit: pnl.netProfit - Number(expensesRow?.total ?? 0),
    outstandingReceivables: receivables.outstanding,
    outstandingPayables: payables.outstanding,
    overduePayables: payables.overdue,
    cashPosition: await getCashPosition(),
    byTender: byTender.map((t) => ({ method: t.method, total: Number(t.total), count: Number(t.count) })),
    cashReceived: byTender.reduce((s, t) => s + Number(t.total), 0),
    revenueTrend: await revenueTrend(range),
    ledgerBalanced: pnl.balanced,
  };
}

export async function getCashPosition() {
  const rows = await db
    .select({ code: chartOfAccounts.code, name: chartOfAccounts.name, debit: sql<number>`coalesce(sum(${journalEntryLines.debit}), 0)::bigint`, credit: sql<number>`coalesce(sum(${journalEntryLines.credit}), 0)::bigint` })
    .from(journalEntryLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalEntryLines.entryId))
    .innerJoin(chartOfAccounts, eq(chartOfAccounts.id, journalEntryLines.accountId))
    .where(and(eq(journalEntries.status, "POSTED"), eq(chartOfAccounts.type, "ASSET"), sql`${chartOfAccounts.code} like '10%'`))
    .groupBy(chartOfAccounts.code, chartOfAccounts.name)
    .orderBy(asc(chartOfAccounts.code));
  const accounts = rows.map((r) => ({ code: r.code, name: r.name, balance: Number(r.debit) - Number(r.credit) }));
  return { total: accounts.reduce((s, a) => s + a.balance, 0), accounts };
}

export async function revenueTrend(range: DateRange) {
  const rows = await db
    .select({
      day: sql<string>`to_char(${orders.paidAt} at time zone 'Africa/Lagos', 'YYYY-MM-DD')`,
      revenue: sql<number>`coalesce(sum(${orders.total}), 0)::bigint`,
      orders: sql<number>`count(*)::int`,
    })
    .from(orders)
    .where(
      and(
        sql`${orders.paidAt} is not null`,
        sql`${orders.status} not in ('CANCELLED', 'REFUNDED')`,
        gte(orders.paidAt, range.from),
        lte(orders.paidAt, range.to),
        range.branchId ? eq(orders.branchId, range.branchId) : undefined,
      ),
    )
    .groupBy(sql`to_char(${orders.paidAt} at time zone 'Africa/Lagos', 'YYYY-MM-DD')`)
    .orderBy(asc(sql`to_char(${orders.paidAt} at time zone 'Africa/Lagos', 'YYYY-MM-DD')`));
  return rows.map((r) => ({ day: r.day, revenue: Number(r.revenue), orders: Number(r.orders) }));
}

/* ─────────────────────────── Income & expense records ─────────────────────────── */

export const categorySchema = z.object({
  code: z.string().trim().min(2).max(30).regex(/^[A-Z0-9_]+$/i),
  name: z.string().trim().min(2).max(80),
  kind: z.enum(["INCOME", "EXPENSE"]).default("EXPENSE"),
  accountCode: z.string().trim().optional(),
});

export async function upsertExpenseCategory(raw: unknown, actorId: string | null) {
  const v = categorySchema.parse(raw);
  let accountId: string | null = null;
  if (v.accountCode) {
    const [account] = await db.select({ id: chartOfAccounts.id }).from(chartOfAccounts).where(eq(chartOfAccounts.code, v.accountCode)).limit(1);
    if (!account) throw new AppError(`Accounting account "${v.accountCode}" does not exist.`, "ACCOUNT_NOT_FOUND", 404);
    accountId = account.id;
  }
  const [row] = await db
    .insert(expenseCategories)
    .values({ code: v.code.toUpperCase(), name: v.name, kind: v.kind, accountId })
    .onConflictDoUpdate({ target: expenseCategories.code, set: { name: v.name, kind: v.kind, ...(accountId ? { accountId } : {}) } })
    .returning();
  await audit({ actorId, action: "expense_category.upsert", entityType: "expense_categories", entityId: row!.id, metadata: { code: row!.code } });
  return row!;
}

export async function listExpenseCategories() {
  return db
    .select({
      id: expenseCategories.id,
      code: expenseCategories.code,
      name: expenseCategories.name,
      kind: expenseCategories.kind,
      isActive: expenseCategories.isActive,
      accountCode: chartOfAccounts.code,
      accountName: chartOfAccounts.name,
    })
    .from(expenseCategories)
    .leftJoin(chartOfAccounts, eq(chartOfAccounts.id, expenseCategories.accountId))
    .orderBy(asc(expenseCategories.kind), asc(expenseCategories.name));
}

export const financialTransactionSchema = z.object({
  kind: z.enum(["INCOME", "EXPENSE"]),
  categoryCode: z.string().trim().min(1).max(30),
  branchId: z.string().uuid().optional(),
  /** Major units, e.g. 12500.50 — converted to kobo here. */
  amount: z.number().positive().max(20_000_000),
  paymentMethod: z.enum(["CASH", "BANK_TRANSFER", "CARD", "CHEQUE", "OTHER"]).default("CASH"),
  description: z.string().trim().min(3).max(300),
  occurredOn: z.string().optional(),
  receiptUrl: z.string().trim().max(500).optional(),
  approveImmediately: z.boolean().default(false),
});

export async function recordFinancialTransaction(raw: unknown, actorId: string | null) {
  const v = financialTransactionSchema.parse(raw);
  const amount = Math.round(v.amount * 100);
  const [category] = await db
    .select({ id: expenseCategories.id, accountId: expenseCategories.accountId, kind: expenseCategories.kind, name: expenseCategories.name })
    .from(expenseCategories)
    .where(eq(expenseCategories.code, v.categoryCode.toUpperCase()))
    .limit(1);
  if (!category) throw new AppError(`Category "${v.categoryCode}" does not exist. Create it first.`, "CATEGORY_NOT_FOUND", 404);
  if (category.kind !== v.kind) throw new AppError(`"${category.name}" is a ${category.kind.toLowerCase()} category and cannot hold a ${v.kind.toLowerCase()} record.`, "CATEGORY_KIND_MISMATCH", 400);

  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(financialTransactions)
      .values({
        kind: v.kind,
        categoryId: category.id,
        branchId: v.branchId ?? null,
        amount,
        paymentMethod: v.paymentMethod,
        description: v.description,
        occurredOn: v.occurredOn ? new Date(`${v.occurredOn}T00:00:00+01:00`) : new Date(),
        status: v.approveImmediately ? "APPROVED" : "PENDING",
        receiptUrl: v.receiptUrl || null,
        recordedBy: actorId,
        ...(v.approveImmediately ? { approvedBy: actorId, approvedAt: new Date() } : {}),
      })
      .returning();

    if (v.approveImmediately) {
      const [withCategory] = await tx
        .select({ accountCode: chartOfAccounts.code })
        .from(expenseCategories)
        .leftJoin(chartOfAccounts, sql`${chartOfAccounts.id} = ${expenseCategories.accountId}`)
        .where(eq(expenseCategories.id, category.id))
        .limit(1);
      const accountCode = withCategory?.accountCode ?? (v.kind === "EXPENSE" ? "6900" : ACCOUNT_CODES.OTHER_INCOME);
      const entry = await postFinancialTransactionJournal(tx, row!, accountCode, actorId);
      if (entry) await tx.update(financialTransactions).set({ journalEntryId: entry.id }).where(eq(financialTransactions.id, row!.id));
    }
    await audit({ actorId, action: v.kind === "EXPENSE" ? "expense.record" : "income.record", entityType: "financial_transactions", entityId: row!.id, metadata: { kind: v.kind, amount, category: category.name } }, tx);
    return row!;
  });
}

/** Approving posts the journal entry. Rejecting never posts anything. */
export async function approveFinancialTransaction(id: string, approve: boolean, actorId: string | null) {
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(financialTransactions).where(eq(financialTransactions.id, id)).for("update").limit(1);
    if (!row) throw new AppError("That record no longer exists.", "FINANCIAL_TX_NOT_FOUND", 404);
    if (row.status !== "PENDING") throw new AppError(`That record is already ${row.status.toLowerCase()}.`, "FINANCIAL_TX_NOT_PENDING", 409);

    if (!approve) {
      const [rejected] = await tx.update(financialTransactions).set({ status: "REJECTED", approvedBy: actorId, approvedAt: new Date() }).where(eq(financialTransactions.id, id)).returning();
      await audit({ actorId, action: "financial_tx.reject", entityType: "financial_transactions", entityId: id, metadata: {} }, tx);
      return rejected!;
    }

    if (!row.categoryId) throw new AppError("That record has no category and cannot be posted.", "FINANCIAL_TX_NO_CATEGORY", 400);
    const [withCategory] = await tx
      .select({ accountCode: chartOfAccounts.code })
      .from(expenseCategories)
      .leftJoin(chartOfAccounts, sql`${chartOfAccounts.id} = ${expenseCategories.accountId}`)
      .where(eq(expenseCategories.id, row.categoryId))
      .limit(1);
    const accountCode = withCategory?.accountCode ?? (row.kind === "EXPENSE" ? "6900" : ACCOUNT_CODES.OTHER_INCOME);
    const entry = await postFinancialTransactionJournal(tx, row, accountCode, actorId);
    const [approved] = await tx
      .update(financialTransactions)
      .set({ status: "APPROVED", approvedBy: actorId, approvedAt: new Date(), journalEntryId: entry?.id ?? null })
      .where(eq(financialTransactions.id, id))
      .returning();
    await audit({ actorId, action: "financial_tx.approve", entityType: "financial_transactions", entityId: id, metadata: { journalEntry: entry?.number ?? null } }, tx);
    return approved!;
  });
}

export async function listFinancialTransactions(opts: { kind?: "INCOME" | "EXPENSE"; status?: string; branchId?: string | null; from?: Date; to?: Date; limit?: number } = {}) {
  return db
    .select({
      id: financialTransactions.id,
      kind: financialTransactions.kind,
      amount: financialTransactions.amount,
      description: financialTransactions.description,
      paymentMethod: financialTransactions.paymentMethod,
      occurredOn: financialTransactions.occurredOn,
      status: financialTransactions.status,
      receiptUrl: financialTransactions.receiptUrl,
      categoryName: expenseCategories.name,
      branchName: branches.name,
      recordedBy: sql<string | null>`u.name`,
      createdAt: financialTransactions.createdAt,
    })
    .from(financialTransactions)
    .leftJoin(expenseCategories, eq(expenseCategories.id, financialTransactions.categoryId))
    .leftJoin(branches, eq(branches.id, financialTransactions.branchId))
    .leftJoin(sql`users u`, sql`u.id = ${financialTransactions.recordedBy}`)
    .where(
      and(
        opts.kind ? eq(financialTransactions.kind, opts.kind) : undefined,
        opts.status && opts.status !== "ALL" ? eq(financialTransactions.status, opts.status as never) : undefined,
        opts.branchId ? eq(financialTransactions.branchId, opts.branchId) : undefined,
        opts.from ? gte(financialTransactions.occurredOn, opts.from) : undefined,
        opts.to ? lte(financialTransactions.occurredOn, opts.to) : undefined,
      ),
    )
    .orderBy(desc(financialTransactions.occurredOn), desc(financialTransactions.createdAt))
    .limit(Math.min(Math.max(opts.limit ?? 100, 1), 500));
}

/* ─────────────────────────── Accounts receivable / payable ─────────────────────────── */

/**
 * A customer balance is `order total − verified payments − recorded receivable payments`.
 * It is derived from real records, never from a manually typed balance.
 */
export async function getReceivablesSummary(branchId: string | null = null) {
  const branchClause = branchId ? sql`and o.branch_id = ${branchId}::uuid` : sql``;
  const result = await db.execute(sql`
    select
      u.id as "customerId",
      u.name,
      u.email,
      case when ccp.status = 'APPROVED' then ccp.credit_limit else null end as "creditLimit",
      coalesce((
        select sum(coalesce(o.base_total, o.total))
        from orders o
        where o.user_id = u.id and o.status <> 'CANCELLED' ${branchClause}
      ), 0)::bigint as billed,
      coalesce((
        select sum(coalesce(
          p.base_amount,
          case when o.total > 0 then round(p.amount::numeric * coalesce(o.base_total, o.total)::numeric / o.total) else p.amount end
        ))
        from payments p
        join orders o on o.id = p.order_id
        where o.user_id = u.id and p.status = 'SUCCESS' ${branchClause}
      ), 0)::bigint as paid,
      coalesce((select sum(rp.amount) from receivable_payments rp where rp.customer_id = u.id), 0)::bigint as "manualPaid",
      (select min(to_char(o.created_at at time zone 'Africa/Lagos', 'YYYY-MM-DD'))
        from orders o
        where o.user_id = u.id and o.status <> 'CANCELLED' ${branchClause}
      ) as "oldestUnpaid"
    from users u
    left join customer_credit_profiles ccp on ccp.customer_id = u.id
    where exists (
      select 1 from orders o where o.user_id = u.id and o.status <> 'CANCELLED' ${branchClause}
    )
    order by billed desc
    limit 500
  `);
  const rows = (result as unknown as { rows?: Record<string, unknown>[] }).rows ?? (result as unknown as Record<string, unknown>[]);

  const accounts = rows
    .map((r) => {
      const outstanding = Math.max(0, Number(r.billed ?? 0) - Number(r.paid ?? 0) - Number(r.manualPaid ?? 0));
      const oldestUnpaid = (r.oldestUnpaid as string | null) ?? null;
      return {
        customerId: String(r.customerId),
        name: String(r.name),
        email: String(r.email),
        creditLimit: r.creditLimit == null ? null : Number(r.creditLimit),
        outstanding,
        limitExceeded: r.creditLimit != null && outstanding > Number(r.creditLimit),
        oldestUnpaid,
        overdueDays: oldestUnpaid ? Math.max(0, Math.floor((Date.now() - new Date(`${oldestUnpaid}T00:00:00+01:00`).getTime()) / 86_400_000) - 30) : 0,
      };
    })
    .filter((a) => a.outstanding > 0);

  return {
    accounts,
    outstanding: accounts.reduce((s, a) => s + a.outstanding, 0),
    overdue: accounts.filter((a) => a.overdueDays > 0).reduce((s, a) => s + a.outstanding, 0),
    overLimit: accounts.filter((a) => a.limitExceeded).length,
  };
}

export const receivablePaymentSchema = z.object({
  customerId: z.string().uuid().optional(),
  orderId: z.string().uuid().optional(),
  /** Major units. */
  amount: z.number().positive().max(20_000_000),
  method: z.enum(["CASH", "BANK_TRANSFER", "CARD", "CHEQUE", "OTHER"]).default("BANK_TRANSFER"),
  reference: z.string().trim().min(3).max(80),
  note: z.string().trim().max(300).optional(),
  paidAt: z.string().optional(),
});

export async function recordReceivablePayment(raw: unknown, actorId: string | null) {
  const v = receivablePaymentSchema.parse(raw);
  if (!v.customerId && !v.orderId) throw new AppError("Select the customer or the order this payment settles.", "RECEIVABLE_TARGET_REQUIRED", 400);
  const amount = Math.round(v.amount * 100);
  return db.transaction(async (tx) => {
    const [dupe] = await tx.select({ id: receivablePayments.id }).from(receivablePayments).where(eq(receivablePayments.reference, v.reference)).limit(1);
    if (dupe) throw new AppError(`A payment with reference "${v.reference}" has already been recorded.`, "RECEIVABLE_REFERENCE_DUPLICATE", 409);
    const [row] = await tx
      .insert(receivablePayments)
      .values({
        customerId: v.customerId ?? null,
        orderId: v.orderId ?? null,
        amount,
        method: v.method,
        reference: v.reference,
        note: v.note || null,
        paidAt: v.paidAt ? new Date(`${v.paidAt}T00:00:00+01:00`) : new Date(),
        recordedBy: actorId,
      })
      .returning();
    // Keep the legacy finance screen and the unified customer subledger on the same receipt.
    const { postExistingReceivablePaymentTx } = await import("./customer-finance");
    await postExistingReceivablePaymentTx(tx, row!, { actorId });
    await postReceivablePaymentJournal(tx, row!, { actorId });
    await audit({ actorId, action: "receivable.payment", entityType: "receivable_payments", entityId: row!.id, metadata: { amount, reference: v.reference } }, tx);
    return row!;
  });
}

export async function getPayablesSummary() {
  const rows = await db
    .select({
      supplierId: suppliers.id,
      name: suppliers.name,
      invoiced: sql<number>`coalesce(sum(${supplierInvoices.total}), 0)::bigint`,
      paid: sql<number>`coalesce(sum(${supplierInvoices.paidTotal}), 0)::bigint`,
      overdue: sql<number>`coalesce(sum(case when ${supplierInvoices.status} in ('OPEN', 'PARTIAL') and ${supplierInvoices.dueDate} < now() then ${supplierInvoices.total} - ${supplierInvoices.paidTotal} else 0 end), 0)::bigint`,
      openInvoices: sql<number>`count(*) filter (where ${supplierInvoices.status} in ('OPEN', 'PARTIAL'))::int`,
    })
    .from(suppliers)
    .leftJoin(supplierInvoices, eq(supplierInvoices.supplierId, suppliers.id))
    .groupBy(suppliers.id)
    .orderBy(desc(sql`coalesce(sum(${supplierInvoices.total} - ${supplierInvoices.paidTotal}), 0)`));

  const accounts = rows.map((r) => ({
    supplierId: r.supplierId,
    name: r.name,
    outstanding: Math.max(0, Number(r.invoiced) - Number(r.paid)),
    overdue: Number(r.overdue),
    openInvoices: Number(r.openInvoices),
  }));
  return {
    accounts: accounts.filter((a) => a.outstanding > 0),
    outstanding: accounts.reduce((s, a) => s + a.outstanding, 0),
    overdue: accounts.reduce((s, a) => s + a.overdue, 0),
  };
}

/** A customer statement is built from real orders, payments and receipts — no estimated balances. */
export async function getCustomerStatement(customerId: string, range: DateRange) {
  const [customer] = await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(eq(users.id, customerId)).limit(1);
  if (!customer) throw new AppError("That customer no longer exists.", "CUSTOMER_NOT_FOUND", 404);
  const orderRows = await db
    .select({ id: orders.id, number: orders.number, date: orders.createdAt, total: orders.total, status: orders.status, paid: sql<number>`coalesce((select sum(p.amount) from ${payments} p where p.order_id = ${orders.id} and p.status = 'SUCCESS'), 0)::bigint` })
    .from(orders)
    .where(and(eq(orders.userId, customerId), gte(orders.createdAt, range.from), lte(orders.createdAt, range.to)))
    .orderBy(asc(orders.createdAt));
  const receiptRows = await db
    .select({ id: receivablePayments.id, reference: receivablePayments.reference, date: receivablePayments.paidAt, amount: receivablePayments.amount, method: receivablePayments.method })
    .from(receivablePayments)
    .where(and(eq(receivablePayments.customerId, customerId), gte(receivablePayments.paidAt, range.from), lte(receivablePayments.paidAt, range.to)))
    .orderBy(asc(receivablePayments.paidAt));

  let running = 0;
  const lines = [
    ...orderRows.map((o) => ({ date: o.date, type: "SALE" as const, reference: o.number, debit: o.total, credit: Number(o.paid), balanceAfter: 0 })),
    ...receiptRows.map((r) => ({ date: r.date, type: "PAYMENT" as const, reference: r.reference, debit: 0, credit: r.amount, balanceAfter: 0 })),
  ]
    .sort((a, b) => a.date.getTime() - b.date.getTime())
    .map((l) => {
      running += l.debit - l.credit;
      return { ...l, balanceAfter: running };
    });

  return { customer, range, lines, openingBalance: 0, closingBalance: running };
}

export async function getSupplierStatement(supplierId: string, range: DateRange) {
  const [supplier] = await db.select({ id: suppliers.id, name: suppliers.name }).from(suppliers).where(eq(suppliers.id, supplierId)).limit(1);
  if (!supplier) throw new AppError("That supplier no longer exists.", "SUPPLIER_NOT_FOUND", 404);
  const invoices = await db
    .select({ id: supplierInvoices.id, number: supplierInvoices.number, date: supplierInvoices.invoiceDate, total: supplierInvoices.total, paid: supplierInvoices.paidTotal, status: supplierInvoices.status })
    .from(supplierInvoices)
    .where(and(eq(supplierInvoices.supplierId, supplierId), gte(supplierInvoices.invoiceDate, range.from), lte(supplierInvoices.invoiceDate, range.to)))
    .orderBy(asc(supplierInvoices.invoiceDate));
  const paymentsRows = await db
    .select({ id: supplierPayments.id, reference: supplierPayments.reference, date: supplierPayments.paidAt, amount: supplierPayments.amount })
    .from(supplierPayments)
    .where(and(eq(supplierPayments.supplierId, supplierId), gte(supplierPayments.paidAt, range.from), lte(supplierPayments.paidAt, range.to)))
    .orderBy(asc(supplierPayments.paidAt));

  let running = 0;
  const lines = [
    ...invoices.map((i) => ({ date: i.date, type: "INVOICE" as const, reference: i.number, debit: i.total, credit: 0, balanceAfter: 0 })),
    ...paymentsRows.map((p) => ({ date: p.date, type: "PAYMENT" as const, reference: p.reference, debit: 0, credit: p.amount, balanceAfter: 0 })),
  ]
    .sort((a, b) => a.date.getTime() - b.date.getTime())
    .map((l) => {
      running += l.debit - l.credit;
      return { ...l, balanceAfter: running };
    });

  return { supplier, range, lines, closingBalance: running };
}

/* ─────────────────────────── Payment reconciliation ─────────────────────────── */

export type ProviderTransaction = { reference: string; amount: number; status: string; paidAt: string | null };

/**
 * Matches provider transactions against AVALON payment records.
 * A frontend "success" is never trusted: only records the provider itself reports are matched,
 * and every difference is written to `payment_reconciliation_items` for a human to resolve.
 */
export async function reconcileProviderTransactions(
  provider: "PAYSTACK" | "FLUTTERWAVE",
  providerTransactions: ProviderTransaction[],
  range: DateRange,
  actorId: string | null,
) {
  return db.transaction(async (tx) => {
    const local = await tx
      .select({ id: payments.id, reference: payments.reference, amount: payments.amount, status: payments.status, paidAt: payments.paidAt })
      .from(payments)
      .where(and(eq(payments.provider, provider), gte(payments.createdAt, range.from), lte(payments.createdAt, range.to)));

    const localByRef = new Map<string, (typeof local)[number][]>();
    for (const p of local) {
      const list = localByRef.get(p.reference) ?? [];
      list.push(p);
      localByRef.set(p.reference, list);
    }

    const items: Omit<typeof paymentReconciliationItems.$inferInsert, "reconciliationId">[] = [];
    let matched = 0;
    let duplicates = 0;
    let discrepancies = 0;
    const seenProvider = new Set<string>();

    for (const pt of providerTransactions) {
      const ref = pt.reference.trim();
      if (seenProvider.has(ref)) {
        duplicates++;
        items.push({ kind: "DUPLICATE_REFERENCE", reference: ref, providerAmount: pt.amount, note: "The provider reported this reference more than once." });
        continue;
      }
      seenProvider.add(ref);
      const candidates = localByRef.get(ref);
      if (!candidates || candidates.length === 0) {
        items.push({ kind: "UNMATCHED_PROVIDER", reference: ref, providerAmount: pt.amount, note: "The provider has this transaction but AVALON has no matching payment record." });
        continue;
      }
      if (candidates.length > 1) {
        duplicates++;
        items.push({ kind: "DUPLICATE_REFERENCE", reference: ref, paymentId: candidates[0]!.id, providerAmount: pt.amount, localAmount: candidates.reduce((s, c) => s + c.amount, 0), note: `${candidates.length} AVALON payments share this reference.` });
        continue;
      }
      const record = candidates[0]!;
      if (record.amount !== pt.amount) {
        discrepancies++;
        items.push({ kind: "DISCREPANCY", reference: ref, paymentId: record.id, providerAmount: pt.amount, localAmount: record.amount, note: `Amount differs by ${pt.amount - record.amount} minor units.` });
        continue;
      }
      if (pt.status.toLowerCase() !== "success" && record.status === "SUCCESS") {
        discrepancies++;
        items.push({ kind: "DISCREPANCY", reference: ref, paymentId: record.id, providerAmount: pt.amount, localAmount: record.amount, note: `AVALON marked this SUCCESS but the provider reports "${pt.status}".` });
        continue;
      }
      matched++;
      items.push({ kind: "MATCHED", reference: ref, paymentId: record.id, providerAmount: pt.amount, localAmount: record.amount });
    }

    for (const p of local) {
      if (!seenProvider.has(p.reference) && p.status === "SUCCESS") {
        items.push({ kind: "UNMATCHED_LOCAL", reference: p.reference, paymentId: p.id, localAmount: p.amount, note: "AVALON recorded this as successful but the provider export does not contain it." });
      }
    }

    const [run] = await tx
      .insert(paymentReconciliations)
      .values({
        provider,
        periodStart: range.from,
        periodEnd: range.to,
        status: "COMPLETED",
        matchedCount: matched,
        unmatchedProviderCount: items.filter((i) => i.kind === "UNMATCHED_PROVIDER").length,
        unmatchedLocalCount: items.filter((i) => i.kind === "UNMATCHED_LOCAL").length,
        duplicateReferenceCount: duplicates,
        discrepancyCount: discrepancies,
        note: `${providerTransactions.length} provider transaction(s) compared with ${local.length} AVALON payment(s).`,
        runBy: actorId,
      })
      .returning();
    if (items.length) await tx.insert(paymentReconciliationItems).values(items.map((i) => ({ ...i, reconciliationId: run!.id })));
    await audit({ actorId, action: "payments.reconcile", entityType: "payment_reconciliation", entityId: run!.id, metadata: { provider, matched, duplicates, discrepancies } }, tx);
    return { run: run!, items };
  });
}

export async function listReconciliations(limit = 20) {
  return db
    .select({
      id: paymentReconciliations.id,
      provider: paymentReconciliations.provider,
      periodStart: paymentReconciliations.periodStart,
      periodEnd: paymentReconciliations.periodEnd,
      status: paymentReconciliations.status,
      matchedCount: paymentReconciliations.matchedCount,
      unmatchedProviderCount: paymentReconciliations.unmatchedProviderCount,
      unmatchedLocalCount: paymentReconciliations.unmatchedLocalCount,
      duplicateReferenceCount: paymentReconciliations.duplicateReferenceCount,
      discrepancyCount: paymentReconciliations.discrepancyCount,
      note: paymentReconciliations.note,
      createdAt: paymentReconciliations.createdAt,
      runByName: users.name,
    })
    .from(paymentReconciliations)
    .leftJoin(users, eq(users.id, paymentReconciliations.runBy))
    .orderBy(desc(paymentReconciliations.createdAt))
    .limit(limit);
}

export async function getReconciliation(id: string) {
  const [run] = await db.select().from(paymentReconciliations).where(eq(paymentReconciliations.id, id)).limit(1);
  if (!run) throw new AppError("That reconciliation run does not exist.", "RECONCILIATION_NOT_FOUND", 404);
  const items = await db.select().from(paymentReconciliationItems).where(eq(paymentReconciliationItems.reconciliationId, id)).limit(1000);
  return { run, items };
}

/* ─────────────────────────── Tax summary ─────────────────────────── */

export async function getTaxSummary(range: DateRange) {
  const tb = await trialBalance(range);
  const output = tb.lines.find((l) => l.code === ACCOUNT_CODES.VAT_OUTPUT)?.balance ?? 0;
  const input = tb.lines.find((l) => l.code === ACCOUNT_CODES.VAT_INPUT)?.balance ?? 0;
  const wht = tb.lines.find((l) => l.code === ACCOUNT_CODES.WHT_PAYABLE)?.balance ?? 0;
  const tax = await effectiveTaxConfig(new Date());
  return { range, label: tax.label, ratePercent: tax.ratePercent, outputVat: output, inputVat: input, netPayable: output - input, withholdingTax: wht };
}

/* ─────────────────────────── Helpers ─────────────────────────── */

export function parseDateRange(searchParams: URLSearchParams | Record<string, string | undefined> = {}): DateRange {
  const get = (k: string) => (searchParams instanceof URLSearchParams ? searchParams.get(k) : searchParams[k]);
  const fromRaw = get("from");
  const toRaw = get("to");
  const to = toRaw ? new Date(`${toRaw}T23:59:59+01:00`) : new Date();
  const from = fromRaw ? new Date(`${fromRaw}T00:00:00+01:00`) : new Date(to.getTime() - 29 * 86_400_000);
  const branchId = get("branchId") || null;
  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    throw new AppError("The date range could not be read. Use YYYY-MM-DD for from and to.", "INVALID_DATE_RANGE", 400);
  }
  if (from > to) throw new AppError("The start date is after the end date.", "INVALID_DATE_RANGE", 400);
  return { from, to, branchId: branchId && /^[0-9a-f-]{36}$/i.test(branchId) ? branchId : null };
}

