import { and, asc, desc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/db";
import {
  auditLogs,
  customerAccountBalances,
  customerLedgerAllocations,
  customerLedgerEntries,
  customerLedgerReconciliations,
  customerCreditProfiles,
  customerNotes,
  orderItems,
  orders,
  paymentEvents,
  payments,
  receivablePayments,
  refunds,
  users,
  customerProfiles,
} from "@/db/schema";
import { AppError, ForbiddenError } from "@/lib/errors";
import { randomToken } from "@/lib/crypto";
import { audit } from "./audit";
import { recalculateOrderPaymentStateTx } from "./order-shared";
import { recordCustomerActivity } from "./crm-directory";
import { type BranchScope, scopeAllowsBranch } from "./locations";
import { getSetting } from "./settings";
import type { SessionUser } from "./auth";

const DAY = 86_400_000;
const money = z.number().int().min(1).max(1_000_000_000_000);
const optionalUuid = z.string().uuid().optional().or(z.literal(""));

export type CustomerAccountStatus = "CLEAR" | "OUTSTANDING" | "OVERDUE" | "IN_CREDIT" | "NO_ACTIVITY" | "WRITTEN_OFF";

export function customerNumber(prefix: string, at = new Date()): string {
  const stamp = at.toISOString().slice(0, 10).replace(/-/g, "");
  return `${prefix}-${stamp}-${randomToken(5).toUpperCase()}`;
}

export function assertMoney(value: number, label = "Amount"): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new AppError(`${label} must be a positive whole amount in minor units.`, "MONEY_INVALID", 400);
  }
  return value;
}

/**
 * Converts integer minor units with an order's immutable FX snapshot. BigInt keeps the
 * multiplication exact even for very large order totals; rounding is half-up to the nearest
 * minor unit and never uses floating point.
 */
export function convertMinorByRatio(amount: number, numerator: number, denominator: number): number {
  if (![amount, numerator, denominator].every(Number.isSafeInteger) || amount < 0 || numerator < 0 || denominator <= 0) {
    throw new AppError("The currency conversion snapshot is invalid.", "MONEY_CONVERSION_INVALID", 400);
  }
  const value = (BigInt(amount) * BigInt(numerator) + BigInt(Math.floor(denominator / 2))) / BigInt(denominator);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new AppError("The converted amount is too large to store safely.", "MONEY_OUT_OF_RANGE", 400);
  }
  return Number(value);
}

export function orderBaseAmount(order: Pick<typeof orders.$inferSelect, "total" | "baseTotal">, amount: number): number {
  const baseTotal = order.baseTotal ?? order.total;
  if (baseTotal === order.total) return amount;
  return convertMinorByRatio(amount, baseTotal, order.total);
}

export function financeBranchAllowed(scope: BranchScope, branchId: string | null | undefined): boolean {
  return scopeAllowsBranch(scope, branchId);
}

export function assertFinanceBranch(scope: BranchScope, branchId: string | null | undefined): void {
  if (!financeBranchAllowed(scope, branchId)) {
    throw new ForbiddenError("You do not have access to this customer record's branch.", "BRANCH_ACCESS_DENIED", {
      description: "The customer financial record belongs to a branch outside your assigned scope.",
      action: "Use an account or branch assigned to you, or ask an administrator to update your branch access.",
    });
  }
}

async function accountRow(tx: DbOrTx, customerId: string, currency = "NGN") {
  await tx
    .insert(customerAccountBalances)
    .values({ customerId, accountNumber: customerNumber("CA"), currency })
    .onConflictDoNothing();
  const [account] = await tx
    .select()
    .from(customerAccountBalances)
    .where(eq(customerAccountBalances.customerId, customerId))
    .for("update")
    .limit(1);
  if (!account) throw new AppError("Customer account could not be opened.", "CUSTOMER_ACCOUNT_FAILED", 500);
  return account;
}

type EntryRow = typeof customerLedgerEntries.$inferSelect;

/** Recomputes all balances from immutable entries and allocations. */
type AllocationWithSource = {
  allocation: typeof customerLedgerAllocations.$inferSelect;
  sourceType: EntryRow["type"];
};

function ledgerBranchCondition(column: typeof customerLedgerEntries.branchId, scope?: BranchScope, includeUnassigned = true) {
  if (!scope || scope.unrestricted) return undefined;
  if (!scope.branchIds.length) return includeUnassigned ? sql`${column} is null` : sql`false`;
  return includeUnassigned
    ? or(inArray(column, scope.branchIds), sql`${column} is null`)
    : inArray(column, scope.branchIds);
}

function foldAccountBalances(entries: EntryRow[], allocations: AllocationWithSource[], currency: string) {
  const entryById = new Map(entries.map((e) => [e.id, e]));
  let current = 0;
  let totalCharges = 0;
  let totalPayments = 0;
  let credit = 0;
  let unallocated = 0;
  for (const entry of entries) {
    current += entry.debit - entry.credit;
    if (entry.type === "CHARGE" || (entry.type === "OPENING_BALANCE" && entry.debit > 0)) totalCharges += entry.debit - entry.credit;
    if (entry.type === "PAYMENT") totalPayments += entry.credit - entry.debit;
    const reversalTarget = entry.reversalOfId ? entryById.get(entry.reversalOfId) : null;
    const isPaymentReversal = entry.type === "REVERSAL" && reversalTarget && (reversalTarget.type === "PAYMENT" || (reversalTarget.type === "OPENING_BALANCE" && reversalTarget.credit > 0));
    const isCreditReversal = entry.type === "REVERSAL" && reversalTarget?.type === "CREDIT";
    if (entry.type === "PAYMENT" || (entry.type === "OPENING_BALANCE" && entry.credit > 0) || isPaymentReversal) {
      unallocated += entry.credit - entry.debit;
    }
    if (entry.type === "CREDIT" || isCreditReversal) credit += entry.credit - entry.debit;
  }
  for (const { allocation, sourceType } of allocations) {
    if (sourceType === "PAYMENT" || sourceType === "OPENING_BALANCE") unallocated -= allocation.amount;
    if (sourceType === "CREDIT") credit -= allocation.amount;
  }
  return {
    currentBalance: current,
    creditBalance: Math.max(0, credit),
    unallocatedPayments: Math.max(0, unallocated),
    totalCharges: Math.max(0, totalCharges),
    totalPayments: Math.max(0, totalPayments),
    lastEntryAt: entries.reduce<Date | null>((latest, e) => (!latest || e.occurredAt > latest ? e.occurredAt : latest), null),
    currency,
  };
}

/** Batched balance calculation used by customer lists; one pair of queries serves the whole page. */
export async function computeAccountBalanceMapTx(
  tx: DbOrTx,
  customerIds: string[],
  currencies: Map<string, string>,
  scope?: BranchScope,
  opts: { includeUnassigned?: boolean } = {},
) {
  const result = new Map<string, ReturnType<typeof foldAccountBalances>>();
  if (!customerIds.length) return result;
  const includeUnassigned = opts.includeUnassigned ?? true;
  const [entries, allocations] = await Promise.all([
    tx
      .select()
      .from(customerLedgerEntries)
      .where(and(inArray(customerLedgerEntries.customerId, customerIds), ledgerBranchCondition(customerLedgerEntries.branchId, scope, includeUnassigned))),
    tx
      .select({
        customerId: customerLedgerAllocations.customerId,
        allocation: customerLedgerAllocations,
        sourceType: customerLedgerEntries.type,
      })
      .from(customerLedgerAllocations)
      .innerJoin(customerLedgerEntries, eq(customerLedgerEntries.id, customerLedgerAllocations.sourceEntryId))
      .where(and(inArray(customerLedgerAllocations.customerId, customerIds), ledgerBranchCondition(customerLedgerEntries.branchId, scope, includeUnassigned))),
  ]);
  const entriesByCustomer = new Map<string, EntryRow[]>();
  for (const entry of entries) {
    const list = entriesByCustomer.get(entry.customerId) ?? [];
    list.push(entry);
    entriesByCustomer.set(entry.customerId, list);
  }
  const allocationsByCustomer = new Map<string, AllocationWithSource[]>();
  for (const row of allocations) {
    const list = allocationsByCustomer.get(row.customerId) ?? [];
    list.push({ allocation: row.allocation, sourceType: row.sourceType });
    allocationsByCustomer.set(row.customerId, list);
  }
  for (const customerId of customerIds) {
    result.set(
      customerId,
      foldAccountBalances(entriesByCustomer.get(customerId) ?? [], allocationsByCustomer.get(customerId) ?? [], currencies.get(customerId) ?? "NGN"),
    );
  }
  return result;
}

async function computeAccountBalancesTx(tx: DbOrTx, customerId: string, currency: string, scope?: BranchScope) {
  const balances = await computeAccountBalanceMapTx(tx, [customerId], new Map([[customerId, currency]]), scope);
  return balances.get(customerId)!;
}

/** Recomputes and persists the cache while the caller holds the customer-account row lock. */
async function refreshAccountBalancesTx(tx: DbOrTx, customerId: string, currency: string) {
  const values = await computeAccountBalancesTx(tx, customerId, currency);
  const { currency: _currency, ...columns } = values;
  await tx
    .update(customerAccountBalances)
    .set({ ...columns, version: sql`${customerAccountBalances.version} + 1`, updatedAt: new Date() })
    .where(eq(customerAccountBalances.customerId, customerId));
  return { ...values, version: sql`${customerAccountBalances.version}` };
}

export async function getOrCreateCustomerAccount(customerId: string, currency = "NGN") {
  return db.transaction(async (tx) => {
    const account = await accountRow(tx, customerId, currency);
    const refreshed = await refreshAccountBalancesTx(tx, customerId, account.currency);
    return { ...account, ...refreshed };
  });
}

/**
 * Locks the approved facility and the account before a pay-on-account sale is posted. The
 * immutable ledger is the balance authority; callers must use the returned due date and post
 * the order charge in the same transaction.
 */
export async function assertCreditAvailableTx(
  tx: DbOrTx,
  input: { customerId: string; amount: number; currency?: string; branchId?: string | null },
): Promise<{ creditLimit: number; availableBefore: number; dueAt: Date; paymentTermsDays: number }> {
  if (!Number.isSafeInteger(input.amount) || input.amount <= 0) {
    throw new AppError("Credit sale amount must be a positive whole amount in minor units.", "CREDIT_AMOUNT_INVALID", 400);
  }
  const [profile] = await tx.select().from(customerCreditProfiles).where(eq(customerCreditProfiles.customerId, input.customerId)).for("update").limit(1);
  if (!profile || profile.status !== "APPROVED") {
    throw new AppError("This customer does not have an approved credit facility.", "CREDIT_NOT_APPROVED", 409);
  }
  const currency = input.currency ?? profile.currency;
  if (profile.currency !== currency) {
    throw new AppError(`Credit is approved in ${profile.currency}, not ${currency}.`, "CREDIT_CURRENCY_MISMATCH", 409);
  }
  const account = await accountRow(tx, input.customerId, currency);
  const availableBefore = profile.creditLimit - account.currentBalance;
  if (profile.creditLimit <= 0 || input.amount > availableBefore) {
    throw new AppError("This sale exceeds the customer's available credit limit.", "CREDIT_LIMIT_EXCEEDED", 409, {
      creditLimit: profile.creditLimit,
      currentBalance: account.currentBalance,
      availableBefore: Math.max(0, availableBefore),
      requested: input.amount,
    });
  }
  const dueAt = new Date(Date.now() + profile.paymentTermsDays * DAY);
  return { creditLimit: profile.creditLimit, availableBefore, dueAt, paymentTermsDays: profile.paymentTermsDays };
}

async function findIdempotentEntry(tx: DbOrTx, key: string) {
  const [entry] = await tx.select().from(customerLedgerEntries).where(eq(customerLedgerEntries.idempotencyKey, key)).limit(1);
  return entry ?? null;
}

type PostEntryInput = {
  customerId: string;
  type: EntryRow["type"];
  debit?: number;
  credit?: number;
  transactionRef: string;
  sourceType: string;
  sourceId: string;
  orderId?: string | null;
  paymentId?: string | null;
  refundId?: string | null;
  journalEntryId?: string | null;
  allocationId?: string | null;
  branchId?: string | null;
  description: string;
  reason?: string | null;
  actorId?: string | null;
  occurredAt?: Date;
  dueAt?: Date | null;
  reversalOfId?: string | null;
  idempotencyKey: string;
  currency?: string;
  metadata?: Record<string, unknown>;
};

async function postEntryTx(tx: DbOrTx, input: PostEntryInput): Promise<{ entry: EntryRow; inserted: boolean }> {
  const existing = await findIdempotentEntry(tx, input.idempotencyKey);
  if (existing) return { entry: existing, inserted: false };
  const debit = input.debit ?? 0;
  const credit = input.credit ?? 0;
  if (!Number.isSafeInteger(debit) || !Number.isSafeInteger(credit) || debit < 0 || credit < 0 || (debit > 0 && credit > 0)) {
    throw new AppError("Ledger entries must be one-sided, non-negative integer minor units.", "LEDGER_AMOUNT_INVALID", 400);
  }
  const account = await accountRow(tx, input.customerId, input.currency ?? "NGN");
  if (input.currency && account.currency !== input.currency) {
    throw new AppError(`This customer account is kept in ${account.currency}; convert the transaction before posting.`, "LEDGER_CURRENCY_MISMATCH", 409);
  }
  const balanceAfter = account.currentBalance + debit - credit;
  const [entry] = await tx
    .insert(customerLedgerEntries)
    .values({
      entryNumber: customerNumber("CL"),
      customerId: input.customerId,
      branchId: input.branchId ?? null,
      type: input.type,
      transactionRef: input.transactionRef,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      orderId: input.orderId ?? null,
      paymentId: input.paymentId ?? null,
      refundId: input.refundId ?? null,
      journalEntryId: input.journalEntryId ?? null,
      allocationId: input.allocationId ?? null,
      debit,
      credit,
      balanceAfter,
      currency: account.currency,
      description: input.description,
      reason: input.reason ?? null,
      actorId: input.actorId ?? null,
      occurredAt: input.occurredAt ?? new Date(),
      dueAt: input.dueAt ?? null,
      reversalOfId: input.reversalOfId ?? null,
      idempotencyKey: input.idempotencyKey,
      metadata: input.metadata ?? {},
    })
    .onConflictDoNothing({ target: customerLedgerEntries.idempotencyKey })
    .returning();
  if (!entry) {
    const raced = await findIdempotentEntry(tx, input.idempotencyKey);
    if (!raced) throw new AppError("The ledger entry could not be posted.", "LEDGER_POST_FAILED", 500);
    return { entry: raced, inserted: false };
  }
  await refreshAccountBalancesTx(tx, input.customerId, account.currency);
  return { entry, inserted: true };
}

async function allocationsForTarget(tx: DbOrTx, targetId: string): Promise<number> {
  const [row] = await tx
    .select({ total: sql<number>`coalesce(sum(${customerLedgerAllocations.amount}), 0)::int` })
    .from(customerLedgerAllocations)
    .where(eq(customerLedgerAllocations.targetEntryId, targetId));
  return Number(row?.total ?? 0);
}

async function chargeOutstandingTx(tx: DbOrTx, charge: EntryRow): Promise<number> {
  const [reversals, allocated] = await Promise.all([
    tx
      .select({ debit: customerLedgerEntries.debit, credit: customerLedgerEntries.credit })
      .from(customerLedgerEntries)
      .where(eq(customerLedgerEntries.reversalOfId, charge.id)),
    allocationsForTarget(tx, charge.id),
  ]);
  const reversed = reversals.reduce((sum, r) => sum + r.credit - r.debit, 0);
  return Math.max(0, charge.debit - charge.credit - reversed - allocated);
}

export async function getEntryOutstanding(entryId: string): Promise<number> {
  const [entry] = await db.select().from(customerLedgerEntries).where(eq(customerLedgerEntries.id, entryId)).limit(1);
  if (!entry || !(entry.debit > 0)) return 0;
  return chargeOutstandingTx(db, entry);
}

export async function getCustomerOpenCharges(customerId: string, opts: { orderId?: string; branchId?: string | null } = {}) {
  const conditions = [
    eq(customerLedgerEntries.customerId, customerId),
    inArray(customerLedgerEntries.type, ["CHARGE", "OPENING_BALANCE"]),
    sql`${customerLedgerEntries.debit} > 0`,
  ];
  if (opts.orderId) conditions.push(eq(customerLedgerEntries.orderId, opts.orderId));
  if (opts.branchId) conditions.push(eq(customerLedgerEntries.branchId, opts.branchId));
  const charges = await db.select().from(customerLedgerEntries).where(and(...conditions)).orderBy(asc(customerLedgerEntries.occurredAt), asc(customerLedgerEntries.entryNumber));
  const result: (EntryRow & { outstanding: number })[] = [];
  for (const charge of charges) {
    const outstanding = await chargeOutstandingTx(db, charge);
    if (outstanding > 0) result.push({ ...charge, outstanding });
  }
  return result;
}

export async function ensureOrderChargeTx(
  tx: DbOrTx,
  order: typeof orders.$inferSelect,
  opts: { actorId?: string | null; branchId?: string | null; dueAt?: Date | null; sourceType?: string } = {},
) {
  if (!order.userId) return null;
  const amount = order.baseTotal ?? order.total;
  if (amount <= 0) return null;
  const currency = order.baseCurrency || order.currency || "NGN";
  const result = await postEntryTx(tx, {
    customerId: order.userId,
    type: "CHARGE",
    debit: amount,
    transactionRef: `ORDER:${order.id}`,
    sourceType: opts.sourceType ?? (order.source === "POS" ? "POS_SALE" : "ORDER"),
    sourceId: order.id,
    orderId: order.id,
    branchId: opts.branchId !== undefined ? opts.branchId : order.branchId,
    description: `${order.source === "POS" ? "POS sale" : "Order"} ${order.number}`,
    actorId: opts.actorId ?? null,
    occurredAt: order.createdAt,
    dueAt: opts.dueAt ?? null,
    idempotencyKey: `order-charge:${order.id}`,
    currency,
    metadata: { orderNumber: order.number, orderCurrency: order.currency, orderTotal: order.total },
  });
  return result.entry;
}

/**
 * Posts the CHARGE for an approved quotation added to an existing order. Separate
 * idempotency key per quotation, so a retried "add to order" can never charge twice
 * while the original order charge stays untouched.
 */
export async function postOrderSupplementChargeTx(
  tx: DbOrTx,
  order: typeof orders.$inferSelect,
  input: { quotationId: string; amountMinor: number; description: string; actorId?: string | null; branchId?: string | null },
) {
  if (!order.userId) return null;
  if (!Number.isSafeInteger(input.amountMinor) || input.amountMinor <= 0) return null;
  const currency = order.baseCurrency || order.currency || "NGN";
  const result = await postEntryTx(tx, {
    customerId: order.userId,
    type: "CHARGE",
    debit: input.amountMinor,
    transactionRef: `ORDER:${order.id}`,
    sourceType: "QUOTATION_ADD",
    sourceId: input.quotationId,
    orderId: order.id,
    branchId: input.branchId !== undefined ? input.branchId : order.branchId,
    description: input.description,
    actorId: input.actorId ?? null,
    occurredAt: new Date(),
    idempotencyKey: `order-charge:${order.id}:quotation:${input.quotationId}`,
    currency,
    metadata: { orderNumber: order.number, quotationId: input.quotationId },
  });
  return result.entry;
}

export async function reverseOrderChargeTx(tx: DbOrTx, orderId: string, actorId: string | null, reason: string) {
  const [charge] = await tx
    .select()
    .from(customerLedgerEntries)
    .where(and(eq(customerLedgerEntries.orderId, orderId), eq(customerLedgerEntries.type, "CHARGE")))
    .limit(1);
  if (!charge) return null;
  return reverseEntryTx(tx, charge.id, { actorId, reason, idempotencyKey: `order-charge-reversal:${orderId}` });
}

export const allocationRequestSchema = z.object({
  paymentId: z.string().uuid(),
  allocations: z
    .array(z.object({ chargeEntryId: z.string().uuid(), amount: money }))
    .min(1)
    .max(100)
    .refine((lines) => new Set(lines.map((line) => line.chargeEntryId)).size === lines.length, {
      message: "Each invoice can appear only once per allocation request.",
    }),
  reason: z.string().trim().max(300).optional(),
  idempotencyKey: z.string().trim().min(8).max(180),
});

async function sourceAllocationTotalTx(tx: DbOrTx, sourceEntryId: string): Promise<number> {
  const [row] = await tx
    .select({ total: sql<number>`coalesce(sum(${customerLedgerAllocations.amount}), 0)::bigint` })
    .from(customerLedgerAllocations)
    .where(eq(customerLedgerAllocations.sourceEntryId, sourceEntryId));
  return Number(row?.total ?? 0);
}

/**
 * Money still available from a payment/credit source. A source that has itself been reversed can
 * never fund another allocation, even though its original credit row remains in the ledger.
 */
async function sourceAvailableTx(tx: DbOrTx, source: Pick<EntryRow, "id" | "credit" | "debit">): Promise<number> {
  const [reversal, allocated] = await Promise.all([
    tx
      .select({ total: sql<number>`coalesce(sum(${customerLedgerEntries.debit} - ${customerLedgerEntries.credit}), 0)::bigint` })
      .from(customerLedgerEntries)
      .where(eq(customerLedgerEntries.reversalOfId, source.id)),
    sourceAllocationTotalTx(tx, source.id),
  ]);
  return Math.max(0, source.credit - source.debit - Number(reversal[0]?.total ?? 0) - allocated);
}

/** Allocates unallocated payment funds to open charge entries. */
export async function allocatePayment(raw: unknown, actor: SessionUser, scope: BranchScope) {
  const input = allocationRequestSchema.parse(raw);
  return db.transaction(async (tx) => {
    const [paymentEntry] = await tx
      .select()
      .from(customerLedgerEntries)
      .where(and(eq(customerLedgerEntries.paymentId, input.paymentId), eq(customerLedgerEntries.type, "PAYMENT")))
      .for("update")
      .limit(1);
    if (!paymentEntry) throw new AppError("That payment has not been posted to a customer ledger.", "PAYMENT_NOT_POSTED", 404);
    assertFinanceBranch(scope, paymentEntry.branchId);

    // A request key is a unit: a retry returns the original allocations even if an invoice has
    // since been settled, rather than failing or allocating the money twice.
    const existing = await tx
      .select()
      .from(customerLedgerAllocations)
      .where(sql`${customerLedgerAllocations.metadata}->>'requestKey' = ${input.idempotencyKey}`)
      .orderBy(asc(customerLedgerAllocations.createdAt));
    if (existing.length) {
      return { paymentId: input.paymentId, allocations: existing.map((a) => ({ ...a, chargeEntryId: a.targetEntryId, duplicate: true })), duplicate: true };
    }

    const account = await accountRow(tx, paymentEntry.customerId, paymentEntry.currency);
    let available = await sourceAvailableTx(tx, paymentEntry);
    const allocations = [];
    for (const line of input.allocations) {
      const [charge] = await tx.select().from(customerLedgerEntries).where(eq(customerLedgerEntries.id, line.chargeEntryId)).for("update").limit(1);
      if (!charge || charge.customerId !== paymentEntry.customerId || !(charge.debit > 0)) {
        throw new AppError("One selected invoice does not belong to this customer.", "ALLOCATION_TARGET_INVALID", 400);
      }
      assertFinanceBranch(scope, charge.branchId);
      const outstanding = await chargeOutstandingTx(tx, charge);
      if (line.amount > outstanding) {
        throw new AppError(`Allocation exceeds the invoice balance of ${outstanding} minor units.`, "ALLOCATION_EXCEEDS_OUTSTANDING", 409, { outstanding });
      }
      if (line.amount > available) {
        throw new AppError("Allocation exceeds the payment's unallocated balance.", "ALLOCATION_EXCEEDS_PAYMENT", 409, { available: Math.max(0, available) });
      }
      const transactionRef = `ALLOC:${paymentEntry.transactionRef}`;
      const [allocation] = await tx
        .insert(customerLedgerAllocations)
        .values({
          customerId: paymentEntry.customerId,
          sourceEntryId: paymentEntry.id,
          targetEntryId: charge.id,
          kind: "PAYMENT_TO_INVOICE",
          amount: line.amount,
          transactionRef,
          idempotencyKey: `${input.idempotencyKey}:${charge.id}`,
          actorId: actor.id,
          reason: input.reason ?? null,
          metadata: { paymentId: input.paymentId, requestKey: input.idempotencyKey, orderNumber: charge.metadata && (charge.metadata as Record<string, unknown>).orderNumber },
        })
        .returning();
      if (!allocation) throw new AppError("The allocation could not be recorded.", "ALLOCATION_FAILED", 500);
      await postEntryTx(tx, {
        customerId: paymentEntry.customerId,
        type: "PAYMENT_ALLOCATION",
        transactionRef,
        sourceType: "PAYMENT_ALLOCATION",
        sourceId: allocation.id,
        orderId: charge.orderId,
        paymentId: input.paymentId,
        allocationId: allocation.id,
        branchId: charge.branchId ?? paymentEntry.branchId,
        description: `Payment allocation to ${String((charge.metadata as Record<string, unknown>).orderNumber ?? charge.sourceId)}`,
        reason: input.reason ?? null,
        actorId: actor.id,
        idempotencyKey: `allocation-entry:${allocation.id}`,
        currency: paymentEntry.currency,
        metadata: { targetEntryId: charge.id, amount: line.amount },
      });
      available -= line.amount;
      allocations.push({ ...allocation, chargeEntryId: charge.id, outstanding: outstanding - line.amount });
    }
    await refreshAccountBalancesTx(tx, paymentEntry.customerId, account.currency);
    await audit({
      actorId: actor.id,
      action: "customer_finance.payment_allocated",
      entityType: "receivable_payment",
      entityId: input.paymentId,
      branchId: paymentEntry.branchId,
      transactionRef: paymentEntry.transactionRef,
      newValues: { allocations: allocations.map((a) => ({ chargeEntryId: a.chargeEntryId, amount: a.amount })) },
      reason: input.reason,
    }, tx);
    return { paymentId: input.paymentId, allocations, duplicate: false };
  });
}

export const recordPaymentSchema = z.object({
  customerId: z.string().uuid(),
  amount: money,
  method: z.enum(["CASH", "BANK_TRANSFER", "CARD_TERMINAL", "PAYSTACK", "FLUTTERWAVE"]).default("BANK_TRANSFER"),
  reference: z.string().trim().min(3).max(120).optional(),
  paidAt: z.string().datetime().optional(),
  note: z.string().trim().max(1000).optional(),
  evidenceUrl: z.string().trim().url().max(1000).optional().or(z.literal("")),
  branchId: optionalUuid,
  orderId: optionalUuid,
  autoAllocate: z.boolean().default(true),
  idempotencyKey: z.string().trim().min(8).max(180),
});

/**
 * Records a receipt in one transaction: payment row, immutable ledger credit, account cache and
 * audit trail. Allocation happens in the same transaction; the receipt number is returned only
 * after the commit succeeds, so callers can safely present it as proof of a committed receipt.
 */
export async function recordCustomerPayment(raw: unknown, actor: SessionUser, scope: BranchScope) {
  const input = recordPaymentSchema.parse(raw);
  const requestedBranchId = input.branchId || null;
  assertFinanceBranch(scope, requestedBranchId);
  const currency = (await getSetting("international")).baseCurrency || "NGN";
  const result = await db.transaction(async (tx) => {
    const [customer] = await tx.select({ id: users.id }).from(users).where(eq(users.id, input.customerId)).limit(1);
    if (!customer) throw new AppError("Customer account not found.", "CUSTOMER_NOT_FOUND", 404);
    let order: typeof orders.$inferSelect | null = null;
    if (input.orderId) {
      const [foundOrder] = await tx.select().from(orders).where(eq(orders.id, input.orderId)).for("update").limit(1);
      if (!foundOrder || foundOrder.userId !== input.customerId) {
        throw new AppError("That order does not belong to this customer.", "PAYMENT_ORDER_MISMATCH", 400);
      }
      assertFinanceBranch(scope, foundOrder.branchId);
      order = foundOrder;
    }
    const branchId = requestedBranchId ?? order?.branchId ?? null;
    const [existingPayment] = await tx.select().from(receivablePayments).where(eq(receivablePayments.idempotencyKey, input.idempotencyKey)).limit(1);
    if (existingPayment) {
      assertFinanceBranch(scope, existingPayment.branchId);
      const entries = await tx.select().from(customerLedgerEntries).where(eq(customerLedgerEntries.paymentId, existingPayment.id));
      return { payment: existingPayment, entry: entries[0] ?? null, allocations: [], duplicate: true };
    }
    if (order) await ensureOrderChargeTx(tx, order, { actorId: actor.id, branchId: order.branchId });
    const reference = input.reference?.trim() || customerNumber("RCP");
    const [duplicateReference] = await tx.select({ id: receivablePayments.id }).from(receivablePayments).where(eq(receivablePayments.reference, reference)).limit(1);
    if (duplicateReference) throw new AppError("That payment reference has already been used.", "PAYMENT_REFERENCE_DUPLICATE", 409);
    const paidAt = input.paidAt ? new Date(input.paidAt) : new Date();
    const [payment] = await tx
      .insert(receivablePayments)
      .values({
        orderId: input.orderId || null,
        customerId: input.customerId,
        amount: input.amount,
        currency,
        method: input.method,
        reference,
        paidAt,
        note: input.note || null,
        branchId,
        idempotencyKey: input.idempotencyKey,
        evidenceUrl: input.evidenceUrl || null,
        recordedBy: actor.id,
      })
      .onConflictDoNothing({ target: receivablePayments.idempotencyKey })
      .returning();
    if (!payment) {
      const [raced] = await tx.select().from(receivablePayments).where(eq(receivablePayments.idempotencyKey, input.idempotencyKey)).limit(1);
      if (!raced) throw new AppError("The payment could not be recorded.", "PAYMENT_RECORD_FAILED", 500);
      const entries = await tx.select().from(customerLedgerEntries).where(eq(customerLedgerEntries.paymentId, raced.id));
      return { payment: raced, entry: entries[0] ?? null, allocations: [], duplicate: true };
    }
    const transactionRef = `PAY:${payment.id}`;
    const posted = await postEntryTx(tx, {
      customerId: input.customerId,
      type: "PAYMENT",
      credit: input.amount,
      transactionRef,
      sourceType: "RECEIVABLE_PAYMENT",
      sourceId: payment!.id,
      orderId: input.orderId || null,
      paymentId: payment!.id,
      branchId,
      description: `Payment received · ${input.method.replace(/_/g, " ")}`,
      reason: input.note || null,
      actorId: actor.id,
      occurredAt: paidAt,
      idempotencyKey: `payment:${payment!.id}`,
      currency,
      metadata: { method: input.method, reference: payment!.reference, evidenceUrl: input.evidenceUrl || null },
    });
    const allocations: { chargeEntryId: string; amount: number }[] = [];
    if (input.autoAllocate) {
      let remaining = input.amount;
      const chargeConditions = [
        eq(customerLedgerEntries.customerId, input.customerId),
        inArray(customerLedgerEntries.type, ["CHARGE", "OPENING_BALANCE"]),
        sql`${customerLedgerEntries.debit} > 0`,
      ];
      if (input.orderId) chargeConditions.push(eq(customerLedgerEntries.orderId, input.orderId));
      const charges = await tx
        .select()
        .from(customerLedgerEntries)
        .where(and(...chargeConditions))
        .orderBy(asc(customerLedgerEntries.occurredAt), asc(customerLedgerEntries.entryNumber));
      for (const charge of charges) {
        if (remaining <= 0) break;
        if (!scopeAllowsBranch(scope, charge.branchId)) continue;
        const outstanding = await chargeOutstandingTx(tx, charge);
        const amount = Math.min(remaining, outstanding);
        if (amount <= 0) continue;
        const [allocation] = await tx.insert(customerLedgerAllocations).values({
          customerId: input.customerId,
          sourceEntryId: posted.entry.id,
          targetEntryId: charge.id,
          kind: "PAYMENT_TO_INVOICE",
          amount,
          transactionRef,
          idempotencyKey: `payment-allocation:${payment!.id}:${charge.id}`,
          actorId: actor.id,
          metadata: { paymentId: payment!.id, orderNumber: (charge.metadata as Record<string, unknown>).orderNumber },
        }).returning();
        await postEntryTx(tx, {
          customerId: input.customerId,
          type: "PAYMENT_ALLOCATION",
          transactionRef,
          sourceType: "PAYMENT_ALLOCATION",
          sourceId: allocation!.id,
          orderId: charge.orderId,
          paymentId: payment!.id,
          allocationId: allocation!.id,
          branchId: charge.branchId,
          description: `Payment allocated to ${String((charge.metadata as Record<string, unknown>).orderNumber ?? charge.sourceId)}`,
          actorId: actor.id,
          idempotencyKey: `payment-allocation-entry:${payment!.id}:${charge.id}`,
          currency,
          metadata: { targetEntryId: charge.id, amount },
        });
        allocations.push({ chargeEntryId: charge.id, amount });
        remaining -= amount;
      }
    }
    if (input.orderId) await recalculateOrderPaymentStateTx(tx, input.orderId);
    await refreshAccountBalancesTx(tx, input.customerId, currency);
    await audit({
      actorId: actor.id,
      action: "customer_finance.payment_recorded",
      entityType: "receivable_payment",
      entityId: payment!.id,
      branchId,
      transactionRef,
      newValues: { amount: input.amount, method: input.method, reference, orderId: input.orderId || null, allocations },
      reason: input.note,
    }, tx);
    return { payment: payment!, entry: posted.entry, allocations, duplicate: false };
  });
  return {
    ...result,
    receipt: {
      number: result.payment.reference,
      issuedAt: new Date().toISOString(),
      amount: result.payment.amount,
      currency: result.payment.currency,
      allocated: result.allocations.reduce((sum, a) => sum + a.amount, 0),
      unallocated: result.payment.amount - result.allocations.reduce((sum, a) => sum + a.amount, 0),
    },
  };
}

/** Verified gateway payment posting. Safe to call from both callback and webhook paths. */
export async function postVerifiedGatewayPaymentTx(
  tx: DbOrTx,
  payment: typeof payments.$inferSelect,
  order: typeof orders.$inferSelect,
) {
  if (!order.userId) return null;
  await ensureOrderChargeTx(tx, order, { branchId: order.branchId });
  const amount = payment.baseAmount ?? payment.amount;
  const currency = payment.baseCurrency || order.baseCurrency || payment.currency;
  const [existing] = await tx.select().from(receivablePayments).where(eq(receivablePayments.idempotencyKey, `gateway:${payment.id}`)).limit(1);
  if (existing) {
    const [entry] = await tx.select().from(customerLedgerEntries).where(eq(customerLedgerEntries.paymentId, existing.id)).limit(1);
    return entry ?? null;
  }
  const [receivable] = await tx.insert(receivablePayments).values({
    orderId: order.id,
    customerId: order.userId,
    amount,
    currency,
    method: payment.provider ?? "PAYSTACK",
    reference: payment.reference,
    paidAt: payment.paidAt ?? new Date(),
    note: `Verified ${payment.provider ?? "gateway"} payment`,
    branchId: order.branchId,
    idempotencyKey: `gateway:${payment.id}`,
    provider: payment.provider,
    providerReference: payment.providerTransactionId ?? payment.reference,
    verifiedAt: payment.verifiedAt ?? new Date(),
    recordedBy: null,
  }).onConflictDoNothing().returning();
  if (!receivable) {
    // A pre-existing legacy receipt may already own the gateway reference. Reuse it rather than
    // failing the webhook or creating a second customer payment for the same verified funds.
    const [existing] = await tx
      .select()
      .from(receivablePayments)
      .where(or(
        eq(receivablePayments.idempotencyKey, `gateway:${payment.id}`),
        eq(receivablePayments.reference, payment.reference),
      ))
      .limit(1);
    if (!existing) return null;
    const [entry] = await tx.select().from(customerLedgerEntries).where(and(eq(customerLedgerEntries.paymentId, existing.id), eq(customerLedgerEntries.type, "PAYMENT"))).limit(1);
    return entry ?? null;
  }
  const posted = await postEntryTx(tx, {
    customerId: order.userId,
    type: "PAYMENT",
    credit: amount,
    transactionRef: `PAY:${receivable.id}`,
    sourceType: "VERIFIED_GATEWAY_PAYMENT",
    sourceId: receivable.id,
    orderId: order.id,
    paymentId: receivable.id,
    branchId: order.branchId,
    description: `Verified ${payment.provider ?? "gateway"} payment · ${payment.reference}`,
    actorId: null,
    occurredAt: payment.paidAt ?? new Date(),
    idempotencyKey: `gateway-payment:${payment.id}`,
    currency,
    metadata: { provider: payment.provider, providerReference: payment.providerTransactionId ?? payment.reference, originalAmount: payment.amount, originalCurrency: payment.currency },
  });
  const charges = await tx.select().from(customerLedgerEntries).where(and(eq(customerLedgerEntries.orderId, order.id), eq(customerLedgerEntries.customerId, order.userId), inArray(customerLedgerEntries.type, ["CHARGE", "OPENING_BALANCE"]), sql`${customerLedgerEntries.debit} > 0`)).orderBy(asc(customerLedgerEntries.occurredAt));
  let remaining = amount;
  for (const charge of charges) {
    if (remaining <= 0) break;
    const outstanding = await chargeOutstandingTx(tx, charge);
    const allocatedAmount = Math.min(remaining, outstanding);
    if (allocatedAmount <= 0) continue;
    const [allocation] = await tx.insert(customerLedgerAllocations).values({
      customerId: order.userId,
      sourceEntryId: posted.entry.id,
      targetEntryId: charge.id,
      kind: "PAYMENT_TO_INVOICE",
      amount: allocatedAmount,
      transactionRef: `PAY:${receivable.id}`,
      idempotencyKey: `gateway-allocation:${payment.id}:${charge.id}`,
      metadata: { provider: payment.provider, paymentId: payment.id },
    }).returning();
    await postEntryTx(tx, {
      customerId: order.userId,
      type: "PAYMENT_ALLOCATION",
      transactionRef: `PAY:${receivable.id}`,
      sourceType: "PAYMENT_ALLOCATION",
      sourceId: allocation!.id,
      orderId: order.id,
      paymentId: receivable.id,
      allocationId: allocation!.id,
      branchId: order.branchId,
      description: `Verified payment allocated to ${order.number}`,
      idempotencyKey: `gateway-allocation-entry:${payment.id}:${charge.id}`,
      currency,
      metadata: { targetEntryId: charge.id, amount: allocatedAmount },
    });
    remaining -= allocatedAmount;
  }
  await refreshAccountBalancesTx(tx, order.userId, currency);
  await recordCustomerActivity({
    userId: order.userId,
    type: "PAYMENT",
    title: `Payment verified for ${order.number}`,
    description: `${payment.provider ?? "Gateway"} · ${payment.reference} · ${amount} ${currency} minor units`,
    entityType: "payment",
    entityId: payment.id,
    branchId: order.branchId,
    metadata: { provider: payment.provider, reference: payment.reference, amount, currency, orderId: order.id },
  }, tx);
  return posted.entry;
}

export const creditAdjustmentSchema = z.object({
  customerId: z.string().uuid(),
  kind: z.enum(["CREDIT", "ADJUSTMENT_DEBIT", "ADJUSTMENT_CREDIT", "WRITE_OFF", "OPENING_BALANCE_DEBIT", "OPENING_BALANCE_CREDIT"]),
  amount: money,
  reason: z.string().trim().min(3).max(500),
  orderId: optionalUuid,
  chargeEntryId: optionalUuid,
  branchId: optionalUuid,
  occurredAt: z.string().datetime().optional(),
  idempotencyKey: z.string().trim().min(8).max(180),
});

export async function postCreditOrAdjustment(raw: unknown, actor: SessionUser, scope: BranchScope) {
  const input = creditAdjustmentSchema.parse(raw);
  let branchId = input.branchId || null;
  assertFinanceBranch(scope, branchId);
  const currency = (await getSetting("international")).baseCurrency || "NGN";
  return db.transaction(async (tx) => {
    if (input.orderId) {
      const [order] = await tx.select({ id: orders.id, customerId: orders.userId, branchId: orders.branchId }).from(orders).where(eq(orders.id, input.orderId)).limit(1);
      if (!order || order.customerId !== input.customerId) {
        throw new AppError("That order does not belong to this customer.", "FINANCE_ORDER_MISMATCH", 400);
      }
      assertFinanceBranch(scope, order.branchId);
      branchId = branchId ?? order.branchId;
    }
    const type = input.kind === "CREDIT"
      ? "CREDIT"
      : input.kind === "WRITE_OFF"
        ? "WRITE_OFF"
        : input.kind.startsWith("OPENING")
          ? "OPENING_BALANCE"
          : "ADJUSTMENT";
    const isCredit = input.kind === "CREDIT" || input.kind === "ADJUSTMENT_CREDIT" || input.kind === "OPENING_BALANCE_CREDIT" || input.kind === "WRITE_OFF";
    const transactionRef = `${type}:${input.idempotencyKey}`;
    const posted = await postEntryTx(tx, {
      customerId: input.customerId,
      type,
      debit: isCredit ? 0 : input.amount,
      credit: isCredit ? input.amount : 0,
      transactionRef,
      sourceType: type,
      sourceId: input.chargeEntryId || input.customerId,
      orderId: input.orderId || null,
      branchId,
      description: `${type.replace(/_/g, " ").toLowerCase()} · ${input.reason}`,
      reason: input.reason,
      actorId: actor.id,
      occurredAt: input.occurredAt ? new Date(input.occurredAt) : new Date(),
      idempotencyKey: `finance:${input.idempotencyKey}`,
      currency,
    });
    let allocation = null;
    const canApplyToInvoice = type === "CREDIT" || type === "WRITE_OFF" || (type === "ADJUSTMENT" && isCredit) || (type === "OPENING_BALANCE" && isCredit);
    if (input.chargeEntryId && canApplyToInvoice) {
      const allocationKey = `finance-allocation:${input.idempotencyKey}`;
      const [existingAllocation] = await tx.select().from(customerLedgerAllocations).where(eq(customerLedgerAllocations.idempotencyKey, allocationKey)).limit(1);
      if (existingAllocation) {
        if (existingAllocation.targetEntryId !== input.chargeEntryId) {
          throw new AppError("This idempotency key was already used for a different invoice.", "IDEMPOTENCY_KEY_REUSED", 409);
        }
        return { entry: posted.entry, allocation: existingAllocation, duplicate: true };
      }
      const [charge] = await tx.select().from(customerLedgerEntries).where(eq(customerLedgerEntries.id, input.chargeEntryId)).for("update").limit(1);
      if (!charge || charge.customerId !== input.customerId || !(charge.debit > 0)) throw new AppError("Choose a valid invoice charge to apply this entry.", "ALLOCATION_TARGET_INVALID", 400);
      assertFinanceBranch(scope, charge.branchId);
      const outstanding = await chargeOutstandingTx(tx, charge);
      if (input.amount > outstanding) throw new AppError("This entry exceeds the selected invoice's outstanding balance.", "ALLOCATION_EXCEEDS_OUTSTANDING", 409, { outstanding });
      const [row] = await tx.insert(customerLedgerAllocations).values({
        customerId: input.customerId,
        sourceEntryId: posted.entry.id,
        targetEntryId: charge.id,
        kind: type === "WRITE_OFF" ? "WRITE_OFF" : type === "CREDIT" ? "CREDIT_TO_INVOICE" : "CREDIT_TO_INVOICE",
        amount: input.amount,
        transactionRef,
        idempotencyKey: allocationKey,
        actorId: actor.id,
        reason: input.reason,
      }).returning();
      allocation = row;
      await postEntryTx(tx, {
        customerId: input.customerId,
        type: "CREDIT_ALLOCATION",
        transactionRef,
        sourceType: "CREDIT_ALLOCATION",
        sourceId: row!.id,
        orderId: charge.orderId,
        allocationId: row!.id,
        branchId: charge.branchId,
        description: `${type === "WRITE_OFF" ? "Write-off" : "Credit"} applied to ${String((charge.metadata as Record<string, unknown>).orderNumber ?? charge.sourceId)}`,
        reason: input.reason,
        actorId: actor.id,
        idempotencyKey: `finance-allocation-entry:${input.idempotencyKey}`,
        currency: posted.entry.currency,
        metadata: { targetEntryId: charge.id, amount: input.amount },
      });
    }
    await recordCustomerActivity({
      userId: input.customerId,
      type: "CREDIT",
      title: `${type.replace(/_/g, " ").toLowerCase()} recorded`,
      description: input.reason,
      entityType: "customer_ledger_entry",
      entityId: posted.entry.id,
      branchId,
      actorId: actor.id,
      metadata: { type, amount: input.amount, orderId: input.orderId || null, chargeEntryId: input.chargeEntryId || null },
    }, tx);
    await audit({
      actorId: actor.id,
      action: `customer_finance.${type.toLowerCase()}`,
      entityType: "customer_ledger_entry",
      entityId: posted.entry.id,
      branchId,
      transactionRef,
      newValues: { type, amount: input.amount, orderId: input.orderId || null, chargeEntryId: input.chargeEntryId || null },
      reason: input.reason,
    }, tx);
    return { entry: posted.entry, allocation };
  });
}

/** Reverses an immutable entry by adding a linked reversal, never by editing the original. */
export async function reverseEntryTx(
  tx: DbOrTx,
  entryId: string,
  opts: { actorId?: string | null; reason: string; idempotencyKey: string },
) {
  const existing = await findIdempotentEntry(tx, opts.idempotencyKey);
  if (existing) return existing;
  const [entry] = await tx.select().from(customerLedgerEntries).where(eq(customerLedgerEntries.id, entryId)).for("update").limit(1);
  if (!entry) throw new AppError("Ledger entry not found.", "LEDGER_ENTRY_NOT_FOUND", 404);
  if (entry.type === "PAYMENT_ALLOCATION" || entry.type === "CREDIT_ALLOCATION") {
    throw new AppError("This is an allocation marker. Reverse the payment, credit or charge entry it belongs to instead.", "LEDGER_ALLOCATION_MARKER", 400);
  }
  if (entry.type === "REVERSAL") {
    throw new AppError("A reversal cannot itself be reversed. Post a new adjustment if a further correction is required.", "LEDGER_REVERSAL_FINAL", 409);
  }
  const [already] = await tx.select().from(customerLedgerEntries).where(eq(customerLedgerEntries.reversalOfId, entry.id)).limit(1);
  if (already) throw new AppError("This ledger entry has already been reversed.", "LEDGER_ALREADY_REVERSED", 409);
  const reversal = await postEntryTx(tx, {
    customerId: entry.customerId,
    type: "REVERSAL",
    debit: entry.credit,
    credit: entry.debit,
    transactionRef: `${entry.transactionRef}:REV`,
    sourceType: "REVERSAL",
    sourceId: entry.id,
    orderId: entry.orderId,
    paymentId: entry.paymentId,
    refundId: entry.refundId,
    branchId: entry.branchId,
    description: `Reversal of ${entry.entryNumber}`,
    reason: opts.reason,
    actorId: opts.actorId ?? null,
    reversalOfId: entry.id,
    idempotencyKey: opts.idempotencyKey,
    currency: entry.currency,
    metadata: { originalEntryNumber: entry.entryNumber, originalType: entry.type },
  });
  // Undo allocations on both sides: reversing a payment releases its targets, while reversing a
  // charge/credit returns any funds that had been applied to it. Reversal rows preserve history.
  const linkedAllocations = await tx
    .select()
    .from(customerLedgerAllocations)
    .where(or(eq(customerLedgerAllocations.sourceEntryId, entry.id), eq(customerLedgerAllocations.targetEntryId, entry.id)));
  const sourceTypes = new Map<string, EntryRow["type"]>();
  if (linkedAllocations.length) {
    const sourceIds = [...new Set(linkedAllocations.map((a) => a.sourceEntryId))];
    const sourceEntries = await tx.select({ id: customerLedgerEntries.id, type: customerLedgerEntries.type }).from(customerLedgerEntries).where(inArray(customerLedgerEntries.id, sourceIds));
    for (const source of sourceEntries) sourceTypes.set(source.id, source.type);
  }
  for (const allocation of linkedAllocations) {
    if (allocation.amount < 0) continue;
    const [alreadyReversed] = await tx.select().from(customerLedgerAllocations).where(eq(customerLedgerAllocations.reversalOfId, allocation.id)).limit(1);
    if (alreadyReversed) continue;
    const [reversalAllocation] = await tx.insert(customerLedgerAllocations).values({
      customerId: allocation.customerId,
      sourceEntryId: allocation.sourceEntryId,
      targetEntryId: allocation.targetEntryId,
      kind: "REVERSAL",
      amount: -allocation.amount,
      transactionRef: `${entry.transactionRef}:REV`,
      idempotencyKey: `reversal-allocation:${allocation.id}`,
      actorId: opts.actorId ?? null,
      reason: opts.reason,
      reversalOfId: allocation.id,
    }).returning();
    if (!reversalAllocation) continue;
    const sourceType = sourceTypes.get(allocation.sourceEntryId);
    await postEntryTx(tx, {
      customerId: entry.customerId,
      type: sourceType === "CREDIT" ? "CREDIT_ALLOCATION" : "PAYMENT_ALLOCATION",
      transactionRef: `${entry.transactionRef}:REV`,
      sourceType: "ALLOCATION_REVERSAL",
      sourceId: reversalAllocation.id,
      orderId: entry.orderId,
      paymentId: sourceType === "CREDIT" ? null : entry.paymentId,
      allocationId: reversalAllocation.id,
      branchId: entry.branchId,
      description: `Allocation reversed with ${entry.entryNumber}`,
      reason: opts.reason,
      actorId: opts.actorId ?? null,
      idempotencyKey: `reversal-allocation-entry:${allocation.id}`,
      currency: entry.currency,
      metadata: { reversedAllocationId: allocation.id, amount: -allocation.amount },
    });
  }
  await refreshAccountBalancesTx(tx, entry.customerId, entry.currency);
  return reversal.entry;
}

export async function reverseLedgerEntry(entryId: string, raw: unknown, actor: SessionUser, scope: BranchScope) {
  const input = z.object({ reason: z.string().trim().min(3).max(500), idempotencyKey: z.string().trim().min(8).max(180) }).parse(raw);
  return db.transaction(async (tx) => {
    const [entry] = await tx.select().from(customerLedgerEntries).where(eq(customerLedgerEntries.id, entryId)).limit(1);
    if (!entry) throw new AppError("Ledger entry not found.", "LEDGER_ENTRY_NOT_FOUND", 404);
    assertFinanceBranch(scope, entry.branchId);
    const reversed = await reverseEntryTx(tx, entryId, { actorId: actor.id, reason: input.reason, idempotencyKey: input.idempotencyKey });
    await audit({ actorId: actor.id, action: "customer_finance.entry_reversed", entityType: "customer_ledger_entry", entityId: entryId, branchId: entry.branchId, transactionRef: entry.transactionRef, oldValues: { type: entry.type, debit: entry.debit, credit: entry.credit }, newValues: { reversalId: reversed.id }, reason: input.reason }, tx);
    return reversed;
  });
}

/* ───────────────────────────── Queries and reporting ───────────────────────────── */

export type DebtFilters = {
  q?: string;
  status?: CustomerAccountStatus | "ALL";
  branchId?: string;
  minBalance?: number;
  maxBalance?: number;
  overdueOnly?: boolean;
  sort?: "balance_desc" | "balance_asc" | "name_asc" | "name_desc" | "last_activity";
  page?: number;
  pageSize?: number;
};

export async function scopedCustomerIds(
  scope: BranchScope,
  branchId?: string,
  opts: { includeUnassigned?: boolean } = {},
): Promise<string[] | null> {
  if (scope.unrestricted && !branchId) return null;
  const includeUnassigned = opts.includeUnassigned ?? true;
  const conditions = [];
  if (branchId) {
    conditions.push(includeUnassigned
      ? or(eq(customerLedgerEntries.branchId, branchId), sql`${customerLedgerEntries.branchId} is null`)
      : eq(customerLedgerEntries.branchId, branchId));
  }
  // A caller-supplied branch narrows the assigned scope; it must never widen it.
  if (!scope.unrestricted) {
    conditions.push(includeUnassigned
      ? scope.branchIds.length
        ? or(inArray(customerLedgerEntries.branchId, scope.branchIds), sql`${customerLedgerEntries.branchId} is null`)
        : sql`${customerLedgerEntries.branchId} is null`
      : scope.branchIds.length
        ? inArray(customerLedgerEntries.branchId, scope.branchIds)
        : sql`false`);
  }
  const rows = await db.selectDistinct({ customerId: customerLedgerEntries.customerId }).from(customerLedgerEntries).where(and(...conditions));
  return rows.map((r) => r.customerId);
}

function branchVisibility(column: typeof customerLedgerEntries.branchId, scope?: BranchScope, includeUnassigned = true) {
  if (!scope || scope.unrestricted) return undefined;
  if (!scope.branchIds.length) return includeUnassigned ? sql`${column} is null` : sql`false`;
  return includeUnassigned
    ? or(inArray(column, scope.branchIds), sql`${column} is null`)
    : inArray(column, scope.branchIds);
}

async function deriveStatus(customerId: string, balance: number, credit: number, unallocated: number, scope?: BranchScope): Promise<CustomerAccountStatus> {
  const visible = branchVisibility(customerLedgerEntries.branchId, scope);
  const [charges, writeOff] = await Promise.all([
    db.select({ id: customerLedgerEntries.id, dueAt: customerLedgerEntries.dueAt, debit: customerLedgerEntries.debit }).from(customerLedgerEntries).where(and(eq(customerLedgerEntries.customerId, customerId), inArray(customerLedgerEntries.type, ["CHARGE", "OPENING_BALANCE"]), sql`${customerLedgerEntries.debit} > 0`, visible)),
    db.select({ id: customerLedgerEntries.id }).from(customerLedgerEntries).where(and(eq(customerLedgerEntries.customerId, customerId), eq(customerLedgerEntries.type, "WRITE_OFF"), visible)).limit(1),
  ]);
  if (!charges.length && balance === 0 && credit === 0 && unallocated === 0) return "NO_ACTIVITY";
  // Money on account does not hide a real outstanding balance; the oldest open invoice decides
  // whether the account is overdue. Credit-only states are reported once nothing is owed.
  if (balance > 0) {
    const now = Date.now();
    for (const charge of charges) {
      if (charge.dueAt && charge.dueAt.getTime() < now && (await getEntryOutstanding(charge.id)) > 0) return "OVERDUE";
    }
    return "OUTSTANDING";
  }
  if (balance < 0 || credit > 0 || unallocated > 0) return "IN_CREDIT";
  if (writeOff.length) return "WRITTEN_OFF";
  return "CLEAR";
}

export async function deriveStatusesForCustomers(
  customerIds: string[],
  balances: Map<string, { currentBalance: number; creditBalance: number; unallocatedPayments: number }>,
  scope?: BranchScope,
  opts: { includeUnassigned?: boolean } = {},
) {
  const statuses = new Map<string, CustomerAccountStatus>();
  if (!customerIds.length) return statuses;
  const visible = branchVisibility(customerLedgerEntries.branchId, scope, opts.includeUnassigned ?? true);
  const charges = await db
    .select({
      id: customerLedgerEntries.id,
      customerId: customerLedgerEntries.customerId,
      dueAt: customerLedgerEntries.dueAt,
      debit: customerLedgerEntries.debit,
    })
    .from(customerLedgerEntries)
    .where(and(
      inArray(customerLedgerEntries.customerId, customerIds),
      inArray(customerLedgerEntries.type, ["CHARGE", "OPENING_BALANCE"]),
      sql`${customerLedgerEntries.debit} > 0`,
      visible,
    ));
  const chargeIds = charges.map((charge) => charge.id);
  const [allocationRows, reversalRows, writeOffRows] = await Promise.all([
    chargeIds.length
      ? db
        .select({ targetId: customerLedgerAllocations.targetEntryId, amount: sql<number>`coalesce(sum(${customerLedgerAllocations.amount}), 0)::bigint` })
        .from(customerLedgerAllocations)
        .where(inArray(customerLedgerAllocations.targetEntryId, chargeIds))
        .groupBy(customerLedgerAllocations.targetEntryId)
      : Promise.resolve([]),
    chargeIds.length
      ? db
        .select({ targetId: customerLedgerEntries.reversalOfId, debit: customerLedgerEntries.debit, credit: customerLedgerEntries.credit })
        .from(customerLedgerEntries)
        .where(inArray(customerLedgerEntries.reversalOfId, chargeIds))
      : Promise.resolve([]),
    db
      .selectDistinct({ customerId: customerLedgerEntries.customerId })
      .from(customerLedgerEntries)
      .where(and(inArray(customerLedgerEntries.customerId, customerIds), eq(customerLedgerEntries.type, "WRITE_OFF"), visible)),
  ]);
  const allocated = new Map<string, number>();
  for (const row of allocationRows) if (row.targetId) allocated.set(row.targetId, Number(row.amount));
  const reversed = new Map<string, number>();
  for (const row of reversalRows) {
    if (!row.targetId) continue;
    reversed.set(row.targetId, (reversed.get(row.targetId) ?? 0) + row.credit - row.debit);
  }
  const outstanding = new Map<string, number>();
  const chargesByCustomer = new Map<string, typeof charges>();
  for (const charge of charges) {
    const open = Math.max(0, charge.debit - (reversed.get(charge.id) ?? 0) - (allocated.get(charge.id) ?? 0));
    outstanding.set(charge.id, open);
    const list = chargesByCustomer.get(charge.customerId) ?? [];
    list.push(charge);
    chargesByCustomer.set(charge.customerId, list);
  }
  const writeOffs = new Set(writeOffRows.map((row) => row.customerId));
  const now = Date.now();
  for (const customerId of customerIds) {
    const balance = balances.get(customerId) ?? { currentBalance: 0, creditBalance: 0, unallocatedPayments: 0 };
    const customerCharges = chargesByCustomer.get(customerId) ?? [];
    let status: CustomerAccountStatus;
    if (!customerCharges.length && balance.currentBalance === 0 && balance.creditBalance === 0 && balance.unallocatedPayments === 0) {
      status = "NO_ACTIVITY";
    } else if (balance.currentBalance > 0) {
      const overdue = customerCharges.some((charge) => charge.dueAt && charge.dueAt.getTime() < now && (outstanding.get(charge.id) ?? 0) > 0);
      status = overdue ? "OVERDUE" : "OUTSTANDING";
    } else if (balance.currentBalance < 0 || balance.creditBalance > 0 || balance.unallocatedPayments > 0) {
      status = "IN_CREDIT";
    } else if (writeOffs.has(customerId)) {
      status = "WRITTEN_OFF";
    } else {
      status = "CLEAR";
    }
    statuses.set(customerId, status);
  }
  return statuses;
}

export async function listCustomerDebts(filters: DebtFilters = {}, scope: BranchScope = { unrestricted: true, branchIds: [] }) {
  const pageSize = Math.min(Math.max(filters.pageSize ?? 25, 5), 100);
  const page = Math.max(filters.page ?? 1, 1);
  const customerIds = await scopedCustomerIds(scope, filters.branchId);
  if (customerIds && !customerIds.length) return { rows: [], total: 0, page, pageSize, pageCount: 1, totals: { balance: 0, credit: 0, unallocated: 0, overdue: 0 } };
  const conditions = [];
  if (customerIds) conditions.push(inArray(customerAccountBalances.customerId, customerIds));
  if (filters.q) {
    const q = `%${filters.q.trim()}%`;
    conditions.push(or(ilike(users.name, q), ilike(users.email, q), ilike(users.phone, q), ilike(customerProfiles.businessName, q), ilike(customerAccountBalances.accountNumber, q))!);
  }
  const rows = await db
    .select({
      customerId: customerAccountBalances.customerId,
      accountNumber: customerAccountBalances.accountNumber,
      currency: customerAccountBalances.currency,
      balance: customerAccountBalances.currentBalance,
      credit: customerAccountBalances.creditBalance,
      unallocated: customerAccountBalances.unallocatedPayments,
      totalCharges: customerAccountBalances.totalCharges,
      totalPayments: customerAccountBalances.totalPayments,
      lastEntryAt: customerAccountBalances.lastEntryAt,
      name: users.name,
      email: users.email,
      phone: users.phone,
      businessName: customerProfiles.businessName,
    })
    .from(customerAccountBalances)
    .innerJoin(users, eq(users.id, customerAccountBalances.customerId))
    .leftJoin(customerProfiles, eq(customerProfiles.userId, users.id))
    .where(and(...conditions));
  // An unrestricted user filtering by branch should see that branch's balances, not the
  // customer's network-wide cached balance. Scoped staff always use their assigned branch set.
  const balanceScope: BranchScope = !scope.unrestricted
    ? scope
    : filters.branchId
      ? { unrestricted: false, branchIds: [filters.branchId] }
      : scope;
  const currencies = new Map(rows.map((row) => [row.customerId, row.currency]));
  const computedBalances = balanceScope.unrestricted
    ? null
    : await computeAccountBalanceMapTx(db, rows.map((row) => row.customerId), currencies, balanceScope);
  const effectiveBalances = new Map<string, { currentBalance: number; creditBalance: number; unallocatedPayments: number }>();
  for (const row of rows) {
    const computed = computedBalances?.get(row.customerId);
    effectiveBalances.set(row.customerId, {
      currentBalance: computed?.currentBalance ?? row.balance,
      creditBalance: computed?.creditBalance ?? row.credit,
      unallocatedPayments: computed?.unallocatedPayments ?? row.unallocated,
    });
  }
  const statuses = await deriveStatusesForCustomers(rows.map((row) => row.customerId), effectiveBalances, balanceScope);
  const enriched = [];
  for (const row of rows) {
    const balance = effectiveBalances.get(row.customerId)!.currentBalance;
    const credit = effectiveBalances.get(row.customerId)!.creditBalance;
    const unallocated = effectiveBalances.get(row.customerId)!.unallocatedPayments;
    const status = statuses.get(row.customerId)!;
    if (filters.status && filters.status !== "ALL" && status !== filters.status) continue;
    if (filters.overdueOnly && status !== "OVERDUE") continue;
    if (filters.minBalance !== undefined && balance < filters.minBalance) continue;
    if (filters.maxBalance !== undefined && balance > filters.maxBalance) continue;
    enriched.push({ ...row, balance, credit, unallocated, status });
  }
  const sort = filters.sort ?? "balance_desc";
  enriched.sort((a, b) => {
    if (sort === "balance_asc") return a.balance - b.balance;
    if (sort === "name_asc") return a.name.localeCompare(b.name);
    if (sort === "name_desc") return b.name.localeCompare(a.name);
    if (sort === "last_activity") return (b.lastEntryAt?.getTime() ?? 0) - (a.lastEntryAt?.getTime() ?? 0);
    return b.balance - a.balance;
  });
  const total = enriched.length;
  const totals = enriched.reduce((acc, r) => ({ balance: acc.balance + Math.max(0, r.balance), credit: acc.credit + r.credit + (r.balance < 0 ? -r.balance : 0), unallocated: acc.unallocated + r.unallocated, overdue: acc.overdue + (r.status === "OVERDUE" ? Math.max(0, r.balance) : 0) }), { balance: 0, credit: 0, unallocated: 0, overdue: 0 });
  return {
    rows: enriched.slice((page - 1) * pageSize, page * pageSize),
    total,
    page,
    pageSize,
    pageCount: Math.max(1, Math.ceil(total / pageSize)),
    totals,
  };
}

export async function getCustomerFinancialOverview(customerId: string, scope: BranchScope) {
  const [account] = await db.select().from(customerAccountBalances).where(eq(customerAccountBalances.customerId, customerId)).limit(1);
  if (!account) throw new AppError("This customer has no financial account yet.", "CUSTOMER_ACCOUNT_NOT_FOUND", 404);
  const [customer] = await db.select({ id: users.id, name: users.name, email: users.email, phone: users.phone, createdAt: users.createdAt }).from(users).where(eq(users.id, customerId)).limit(1);
  if (!customer) throw new AppError("Customer not found.", "CUSTOMER_NOT_FOUND", 404);
  const [ledger, purchases, paymentRows, openCharges, notes] = await Promise.all([
    db.select().from(customerLedgerEntries).where(eq(customerLedgerEntries.customerId, customerId)).orderBy(desc(customerLedgerEntries.occurredAt)).limit(500),
    db.select().from(orders).where(eq(orders.userId, customerId)).orderBy(desc(orders.createdAt)).limit(200),
    db.select().from(receivablePayments).where(eq(receivablePayments.customerId, customerId)).orderBy(desc(receivablePayments.paidAt)).limit(200),
    getCustomerOpenCharges(customerId),
    db.select({ note: customerNotes, actorName: users.name }).from(customerNotes).leftJoin(users, eq(users.id, customerNotes.actorId)).where(eq(customerNotes.customerId, customerId)).orderBy(desc(customerNotes.createdAt)).limit(100),
  ]);
  const relatedIds = [...new Set([
    ...ledger.map((entry) => entry.id),
    ...paymentRows.map((payment) => payment.id),
    ...ledger.map((entry) => entry.refundId).filter((id): id is string => Boolean(id)),
  ])];
  const customerActivity = and(eq(auditLogs.entityType, "customer"), eq(auditLogs.entityId, customerId));
  const activityWhere = relatedIds.length
    ? or(
      customerActivity,
      and(inArray(auditLogs.entityType, ["customer_ledger_entry", "receivable_payment", "refund"]), inArray(auditLogs.entityId, relatedIds)),
    )
    : customerActivity;
  const activity = await db
    .select()
    .from(auditLogs)
    .where(activityWhere)
    .orderBy(desc(auditLogs.createdAt))
    .limit(100);
  const visibleLedger = ledger.filter((e) => scopeAllowsBranch(scope, e.branchId));
  if (!scope.unrestricted && !visibleLedger.length) throw new ForbiddenError("This customer has no records in your branch scope.", "BRANCH_ACCESS_DENIED");
  const visiblePayments = paymentRows.filter((payment) => scopeAllowsBranch(scope, payment.branchId));
  const paymentEntries = visiblePayments.length
    ? await db
      .select({ id: customerLedgerEntries.id, paymentId: customerLedgerEntries.paymentId, debit: customerLedgerEntries.debit, credit: customerLedgerEntries.credit })
      .from(customerLedgerEntries)
      .where(and(inArray(customerLedgerEntries.paymentId, visiblePayments.map((payment) => payment.id)), eq(customerLedgerEntries.type, "PAYMENT")))
    : [];
  const entryIds = paymentEntries.map((entry) => entry.id);
  const allocationRows = entryIds.length
    ? await db
      .select({ sourceEntryId: customerLedgerAllocations.sourceEntryId, amount: sql<number>`coalesce(sum(${customerLedgerAllocations.amount}), 0)::bigint` })
      .from(customerLedgerAllocations)
      .where(inArray(customerLedgerAllocations.sourceEntryId, entryIds))
      .groupBy(customerLedgerAllocations.sourceEntryId)
    : [];
  const allocatedByEntry = new Map(allocationRows.map((row) => [row.sourceEntryId, Number(row.amount)]));
  const reversedRows = entryIds.length
    ? await db
      .select({ targetId: customerLedgerEntries.reversalOfId, amount: sql<number>`coalesce(sum(${customerLedgerEntries.debit} - ${customerLedgerEntries.credit}), 0)::bigint` })
      .from(customerLedgerEntries)
      .where(inArray(customerLedgerEntries.reversalOfId, entryIds))
      .groupBy(customerLedgerEntries.reversalOfId)
    : [];
  const reversedByEntry = new Map(reversedRows.map((row) => [row.targetId, Number(row.amount)]));
  const paymentsWithAvailability = visiblePayments.map((payment) => {
    const entry = paymentEntries.find((candidate) => candidate.paymentId === payment.id);
    if (!entry) return { ...payment, available: 0 };
    const allocated = allocatedByEntry.get(entry.id) ?? 0;
    const reversed = reversedByEntry.get(entry.id) ?? 0;
    return { ...payment, available: Math.max(0, entry.credit - entry.debit - reversed - allocated) };
  });
  const visibleCharges = openCharges.filter((c) => scopeAllowsBranch(scope, c.branchId));
  const scoped = scope.unrestricted ? null : await computeAccountBalancesTx(db, customerId, account.currency, scope);
  const currentBalance = scoped?.currentBalance ?? account.currentBalance;
  const creditBalance = scoped?.creditBalance ?? account.creditBalance;
  const unallocatedPayments = scoped?.unallocatedPayments ?? account.unallocatedPayments;
  const outstanding = visibleCharges.reduce((sum, c) => sum + c.outstanding, 0);
  const overdue = visibleCharges.filter((c) => c.dueAt && c.dueAt.getTime() < Date.now()).reduce((sum, c) => sum + c.outstanding, 0);
  const status = await deriveStatus(customerId, currentBalance, creditBalance, unallocatedPayments, scope);
  return {
    customer,
    account: { ...account, currentBalance, creditBalance, unallocatedPayments, outstanding, overdue, status },
    ledger: visibleLedger,
    purchases: purchases.filter((o) => scopeAllowsBranch(scope, o.branchId)),
    payments: paymentsWithAvailability,
    outstandingInvoices: visibleCharges,
    notes: notes.filter((n) => scopeAllowsBranch(scope, n.note.branchId)),
    activity: activity.filter((a) => scopeAllowsBranch(scope, a.branchId)),
  };
}

export async function addCustomerNote(raw: unknown, actor: SessionUser, scope: BranchScope) {
  const input = z.object({ customerId: z.string().uuid(), note: z.string().trim().min(1).max(4000), branchId: optionalUuid }).parse(raw);
  const branchId = input.branchId || null;
  assertFinanceBranch(scope, branchId);
  const [note] = await db.insert(customerNotes).values({ customerId: input.customerId, note: input.note, actorId: actor.id, branchId }).returning();
  await recordCustomerActivity({ userId: input.customerId, type: "NOTE", title: "Customer note added", description: input.note, entityType: "customer_note", entityId: note!.id, branchId, actorId: actor.id });
  await audit({ actorId: actor.id, action: "customer.note_added", entityType: "customer", entityId: input.customerId, branchId, newValues: { noteId: note!.id } });
  return note!;
}

export async function getLedgerEntry(entryId: string) {
  const [entry] = await db.select().from(customerLedgerEntries).where(eq(customerLedgerEntries.id, entryId)).limit(1);
  return entry ?? null;
}

export async function getPaymentWithAllocations(paymentId: string) {
  const [payment] = await db.select().from(receivablePayments).where(eq(receivablePayments.id, paymentId)).limit(1);
  if (!payment) return null;
  const allocations = await db
    .select({ allocation: customerLedgerAllocations, target: customerLedgerEntries })
    .from(customerLedgerAllocations)
    .innerJoin(customerLedgerEntries, eq(customerLedgerEntries.id, customerLedgerAllocations.targetEntryId))
    .where(eq(customerLedgerAllocations.sourceEntryId, sql`(select id from customer_ledger_entries where payment_id = ${paymentId} and type = 'PAYMENT' limit 1)`));
  return { payment, allocations };
}

export async function reconcileCustomerAccounts(actorId: string | null, opts: { repair?: boolean; customerId?: string; scope?: BranchScope } = {}) {
  return db.transaction(async (tx) => {
    const scope = opts.scope;
    let scopedCustomerIds: string[] | null = null;
    if (scope && !scope.unrestricted) {
      const rows = await tx
        .selectDistinct({ customerId: customerLedgerEntries.customerId })
        .from(customerLedgerEntries)
        .where(branchVisibility(customerLedgerEntries.branchId, scope));
      scopedCustomerIds = rows.map((r) => r.customerId);
      if (!scopedCustomerIds.length) return [];
    }
    const accountConditions = [];
    if (opts.customerId) accountConditions.push(eq(customerAccountBalances.customerId, opts.customerId));
    if (scopedCustomerIds) accountConditions.push(inArray(customerAccountBalances.customerId, scopedCustomerIds));
    const accounts = await tx.select().from(customerAccountBalances).where(and(...accountConditions)).orderBy(asc(customerAccountBalances.customerId));
    const results = [];
    for (const account of accounts) {
      // Lock the account row so a concurrent posting cannot change the cache between comparison
      // and a requested repair. Non-repair runs only read the immutable ledger and never write.
      const [locked] = await tx.select().from(customerAccountBalances).where(eq(customerAccountBalances.customerId, account.customerId)).for("update").limit(1);
      const cached = locked ?? account;
      const expected = await computeAccountBalancesTx(tx, account.customerId, account.currency);
      const mismatch = expected.currentBalance !== cached.currentBalance || expected.creditBalance !== cached.creditBalance || expected.unallocatedPayments !== cached.unallocatedPayments;
      const status = mismatch ? (opts.repair ? "REPAIRED" : "MISMATCH") : "MATCH";
      if (opts.repair) await refreshAccountBalancesTx(tx, account.customerId, account.currency);
      const [record] = await tx.insert(customerLedgerReconciliations).values({
        customerId: account.customerId,
        expectedBalance: expected.currentBalance,
        cachedBalance: cached.currentBalance,
        expectedCredit: expected.creditBalance,
        cachedCredit: cached.creditBalance,
        expectedUnallocated: expected.unallocatedPayments,
        cachedUnallocated: cached.unallocatedPayments,
        status,
        detail: { version: cached.version, repaired: Boolean(opts.repair && mismatch) },
        runBy: actorId,
      }).returning();
      results.push(record!);
    }
    return results;
  });
}

export async function getStatement(customerId: string, opts: { from?: Date; to?: Date; scope?: BranchScope } = {}) {
  const [account] = await db.select().from(customerAccountBalances).where(eq(customerAccountBalances.customerId, customerId)).limit(1);
  if (!account) throw new AppError("Customer account not found.", "CUSTOMER_ACCOUNT_NOT_FOUND", 404);
  const from = opts.from ?? new Date(Date.now() - 90 * DAY);
  const to = opts.to ?? new Date();
  const scope = opts.scope ?? { unrestricted: true, branchIds: [] };
  const branchFilter = scope.unrestricted
    ? undefined
    : scope.branchIds.length
      ? or(inArray(customerLedgerEntries.branchId, scope.branchIds), sql`${customerLedgerEntries.branchId} is null`)
      : sql`${customerLedgerEntries.branchId} is null`;
  if (!scope.unrestricted) {
    const [visible] = await db
      .select({ id: customerLedgerEntries.id })
      .from(customerLedgerEntries)
      .where(and(eq(customerLedgerEntries.customerId, customerId), branchFilter))
      .limit(1);
    if (!visible) throw new ForbiddenError("This customer has no records in your branch scope.", "BRANCH_ACCESS_DENIED");
  }
  const entries = await db.select().from(customerLedgerEntries).where(and(eq(customerLedgerEntries.customerId, customerId), sql`${customerLedgerEntries.occurredAt} >= ${from}`, sql`${customerLedgerEntries.occurredAt} <= ${to}`, branchFilter)).orderBy(asc(customerLedgerEntries.occurredAt), asc(customerLedgerEntries.entryNumber));
  const before = await db.select({ balance: sql<number>`coalesce(sum(${customerLedgerEntries.debit} - ${customerLedgerEntries.credit}), 0)::int` }).from(customerLedgerEntries).where(and(eq(customerLedgerEntries.customerId, customerId), sql`${customerLedgerEntries.occurredAt} < ${from}`, branchFilter));
  const opening = Number(before[0]?.balance ?? 0);
  const closing = opening + entries.reduce((sum, e) => sum + e.debit - e.credit, 0);
  return { account, currency: account.currency, from, to, opening, entries, closing, scoped: !scope.unrestricted };
}

export async function getCustomerOrderItems(orderId: string) {
  return db.select().from(orderItems).where(eq(orderItems.orderId, orderId)).orderBy(asc(orderItems.productName));
}

export async function getOrderFinance(orderId: string) {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!order) return null;
  const [entries, paymentsForOrder, refundsForOrder] = await Promise.all([
    db.select().from(customerLedgerEntries).where(eq(customerLedgerEntries.orderId, orderId)).orderBy(asc(customerLedgerEntries.occurredAt)),
    db.select().from(receivablePayments).where(eq(receivablePayments.orderId, orderId)).orderBy(desc(receivablePayments.paidAt)),
    db.select().from(refunds).where(eq(refunds.orderId, orderId)).orderBy(desc(refunds.createdAt)),
  ]);
  const charges = entries.filter((e) => e.debit > 0 && (e.type === "CHARGE" || e.type === "OPENING_BALANCE"));
  const outstanding = [];
  for (const charge of charges) outstanding.push({ entryId: charge.id, amount: charge.debit, outstanding: await chargeOutstandingTx(db, charge) });
  return { order, entries, payments: paymentsForOrder, refunds: refundsForOrder, outstanding };
}

/**
 * Posts an already-persisted receivable payment (for example the legacy finance screen) into the
 * unified customer ledger. Sharing this helper keeps the old and new payment workflows on one
 * immutable subledger without creating a duplicate receipt.
 */
export async function postExistingReceivablePaymentTx(
  tx: DbOrTx,
  payment: typeof receivablePayments.$inferSelect,
  opts: { actorId?: string | null; autoAllocate?: boolean } = {},
) {
  let customerId = payment.customerId;
  let order: typeof orders.$inferSelect | null = null;
  if (payment.orderId) {
    const [foundOrder] = await tx.select().from(orders).where(eq(orders.id, payment.orderId)).limit(1);
    if (foundOrder?.userId && !customerId) {
      customerId = foundOrder.userId;
      await tx.update(receivablePayments).set({ customerId }).where(eq(receivablePayments.id, payment.id));
    }
    order = foundOrder ?? null;
  }
  if (!customerId) return null;
  const [existing] = await tx
    .select()
    .from(customerLedgerEntries)
    .where(and(eq(customerLedgerEntries.paymentId, payment.id), eq(customerLedgerEntries.type, "PAYMENT")))
    .limit(1);
  if (existing) return existing;
  if (order) await ensureOrderChargeTx(tx, order, { actorId: opts.actorId ?? null, branchId: order.branchId });
  const currency = payment.currency || order?.baseCurrency || "NGN";
  const transactionRef = `PAY:${payment.id}`;
  const posted = await postEntryTx(tx, {
    customerId,
    type: "PAYMENT",
    credit: payment.amount,
    transactionRef,
    sourceType: "RECEIVABLE_PAYMENT",
    sourceId: payment.id,
    orderId: payment.orderId,
    paymentId: payment.id,
    branchId: payment.branchId ?? order?.branchId ?? null,
    description: `Payment received · ${payment.method.replace(/_/g, " ")}`,
    reason: payment.note,
    actorId: opts.actorId ?? null,
    occurredAt: payment.paidAt,
    idempotencyKey: `receivable-payment:${payment.id}`,
    currency,
    metadata: { method: payment.method, reference: payment.reference },
  });
  if (opts.autoAllocate !== false) {
    const conditions = [
      eq(customerLedgerEntries.customerId, customerId),
      inArray(customerLedgerEntries.type, ["CHARGE", "OPENING_BALANCE"]),
      sql`${customerLedgerEntries.debit} > 0`,
    ];
    if (payment.orderId) conditions.push(eq(customerLedgerEntries.orderId, payment.orderId));
    const charges = await tx.select().from(customerLedgerEntries).where(and(...conditions)).orderBy(asc(customerLedgerEntries.occurredAt), asc(customerLedgerEntries.entryNumber));
    let remaining = payment.amount;
    for (const charge of charges) {
      if (remaining <= 0) break;
      const outstanding = await chargeOutstandingTx(tx, charge);
      const amount = Math.min(remaining, outstanding);
      if (amount <= 0) continue;
      const [allocation] = await tx.insert(customerLedgerAllocations).values({
        customerId,
        sourceEntryId: posted.entry.id,
        targetEntryId: charge.id,
        kind: "PAYMENT_TO_INVOICE",
        amount,
        transactionRef,
        idempotencyKey: `receivable-allocation:${payment.id}:${charge.id}`,
        actorId: opts.actorId ?? null,
        metadata: { paymentId: payment.id, orderNumber: (charge.metadata as Record<string, unknown>).orderNumber },
      }).returning();
      await postEntryTx(tx, {
        customerId,
        type: "PAYMENT_ALLOCATION",
        transactionRef,
        sourceType: "PAYMENT_ALLOCATION",
        sourceId: allocation!.id,
        orderId: charge.orderId,
        paymentId: payment.id,
        allocationId: allocation!.id,
        branchId: charge.branchId,
        description: `Payment allocated to ${String((charge.metadata as Record<string, unknown>).orderNumber ?? charge.sourceId)}`,
        actorId: opts.actorId ?? null,
        idempotencyKey: `receivable-allocation-entry:${payment.id}:${charge.id}`,
        currency,
        metadata: { targetEntryId: charge.id, amount },
      });
      remaining -= amount;
    }
  }
  if (payment.orderId) await recalculateOrderPaymentStateTx(tx, payment.orderId, { legacyPaidFallback: order?.total });
  await refreshAccountBalancesTx(tx, customerId, currency);
  await recordCustomerActivity({
    userId: customerId,
    type: "PAYMENT",
    title: `Payment received · ${payment.method.replace(/_/g, " ")}`,
    description: `${payment.reference} · ${payment.amount} ${currency} minor units${order ? ` · ${order.number}` : ""}`,
    entityType: "receivable_payment",
    entityId: payment.id,
    branchId: payment.branchId ?? order?.branchId ?? null,
    actorId: opts.actorId ?? null,
    metadata: { method: payment.method, reference: payment.reference, amount: payment.amount, currency, orderId: payment.orderId },
  }, tx);
  return posted.entry;
}

/** Webhook provider events are keyed separately from posted payments for idempotent replay. */
export async function paymentEventAlreadyProcessed(provider: "PAYSTACK" | "FLUTTERWAVE", eventKey: string) {
  const [event] = await db.select().from(paymentEvents).where(and(eq(paymentEvents.provider, provider), eq(paymentEvents.eventKey, eventKey))).limit(1);
  return Boolean(event?.processedAt);
}

/** Posts an already-verified offline/POS tender without creating a second sale or stock movement. */
export async function postRecordedPaymentTx(
  tx: DbOrTx,
  input: {
    order: typeof orders.$inferSelect;
    amount: number;
    method: "CASH" | "BANK_TRANSFER" | "CARD_TERMINAL" | "PAYSTACK" | "FLUTTERWAVE";
    reference: string;
    paymentRowId?: string | null;
    idempotencyKey: string;
    actorId?: string | null;
    paidAt?: Date;
    note?: string | null;
    allocate?: boolean;
  },
) {
  if (!input.order.userId) return null;
  const currency = input.order.baseCurrency || input.order.currency || "NGN";
  const amount = orderBaseAmount(input.order, input.amount);
  const [receivable] = await tx.insert(receivablePayments).values({
    orderId: input.order.id,
    customerId: input.order.userId,
    amount,
    currency,
    method: input.method,
    reference: input.reference,
    paidAt: input.paidAt ?? new Date(),
    note: input.note ?? null,
    branchId: input.order.branchId,
    idempotencyKey: input.idempotencyKey,
    recordedBy: input.actorId ?? null,
  }).onConflictDoNothing({ target: receivablePayments.idempotencyKey }).returning();
  if (!receivable) {
    const [existing] = await tx.select().from(receivablePayments).where(eq(receivablePayments.idempotencyKey, input.idempotencyKey)).limit(1);
    return existing ?? null;
  }
  const posted = await postEntryTx(tx, {
    customerId: input.order.userId,
    type: "PAYMENT",
    credit: amount,
    transactionRef: `PAY:${receivable.id}`,
    sourceType: input.method === "CASH" ? "POS_CASH_PAYMENT" : "POS_PAYMENT",
    sourceId: receivable.id,
    orderId: input.order.id,
    paymentId: receivable.id,
    branchId: input.order.branchId,
    description: `Payment received · ${input.method.replace(/_/g, " ")}`,
    actorId: input.actorId ?? null,
    occurredAt: input.paidAt ?? new Date(),
    idempotencyKey: `payment:${receivable.id}`,
    currency,
    metadata: { method: input.method, reference: input.reference, paymentRowId: input.paymentRowId ?? null },
  });
  if (input.allocate !== false) {
    const charges = await tx.select().from(customerLedgerEntries).where(and(eq(customerLedgerEntries.orderId, input.order.id), eq(customerLedgerEntries.customerId, input.order.userId), sql`${customerLedgerEntries.debit} > 0`)).orderBy(asc(customerLedgerEntries.occurredAt));
    let remaining = amount;
    for (const charge of charges) {
      if (remaining <= 0) break;
      const outstanding = await chargeOutstandingTx(tx, charge);
      const allocatedAmount = Math.min(remaining, outstanding);
      if (allocatedAmount <= 0) continue;
      const [allocation] = await tx.insert(customerLedgerAllocations).values({
        customerId: input.order.userId,
        sourceEntryId: posted.entry.id,
        targetEntryId: charge.id,
        kind: "PAYMENT_TO_INVOICE",
        amount: allocatedAmount,
        transactionRef: `PAY:${receivable.id}`,
        idempotencyKey: `pos-allocation:${receivable.id}:${charge.id}`,
        actorId: input.actorId ?? null,
      }).returning();
      await postEntryTx(tx, {
        customerId: input.order.userId,
        type: "PAYMENT_ALLOCATION",
        transactionRef: `PAY:${receivable.id}`,
        sourceType: "PAYMENT_ALLOCATION",
        sourceId: allocation!.id,
        orderId: input.order.id,
        paymentId: receivable.id,
        allocationId: allocation!.id,
        branchId: input.order.branchId,
        description: `Payment allocated to ${input.order.number}`,
        actorId: input.actorId ?? null,
        idempotencyKey: `pos-allocation-entry:${receivable.id}:${charge.id}`,
        currency,
      });
      remaining -= allocatedAmount;
    }
  }
  await recalculateOrderPaymentStateTx(tx, input.order.id, { legacyPaidFallback: input.order.total });
  await refreshAccountBalancesTx(tx, input.order.userId, currency);
  return posted.entry;
}

async function allocationEntryTx(tx: DbOrTx, input: {
  customerId: string;
  type: "PAYMENT_ALLOCATION" | "CREDIT_ALLOCATION";
  transactionRef: string;
  allocationId: string;
  orderId?: string | null;
  paymentId?: string | null;
  refundId?: string | null;
  branchId?: string | null;
  currency: string;
  description: string;
  actorId?: string | null;
  metadata?: Record<string, unknown>;
}) {
  return postEntryTx(tx, {
    customerId: input.customerId,
    type: input.type,
    transactionRef: input.transactionRef,
    sourceType: "ALLOCATION",
    sourceId: input.allocationId,
    orderId: input.orderId ?? null,
    paymentId: input.paymentId ?? null,
    refundId: input.refundId ?? null,
    allocationId: input.allocationId,
    branchId: input.branchId ?? null,
    description: input.description,
    actorId: input.actorId ?? null,
    idempotencyKey: `allocation-entry:${input.allocationId}`,
    currency: input.currency,
    metadata: input.metadata ?? {},
  });
}

async function reversePaymentAllocationsTx(tx: DbOrTx, input: {
  customerId: string;
  orderId: string;
  amount: number;
  actorId?: string | null;
  transactionRef: string;
  currency: string;
  branchId?: string | null;
  reason: string;
}) {
  // The target charge belongs to the order being refunded, even when the payment itself was
  // recorded against another order or against the customer account as a whole.
  const targets = await tx
    .select({ id: customerLedgerEntries.id })
    .from(customerLedgerEntries)
    .where(and(
      eq(customerLedgerEntries.customerId, input.customerId),
      eq(customerLedgerEntries.orderId, input.orderId),
      inArray(customerLedgerEntries.type, ["CHARGE", "OPENING_BALANCE"]),
    ));
  const targetIds = targets.map((t) => t.id);
  if (!targetIds.length) return { reversed: [], remaining: input.amount };
  const rows = await tx
    .select({ allocation: customerLedgerAllocations, source: customerLedgerEntries })
    .from(customerLedgerAllocations)
    .innerJoin(customerLedgerEntries, eq(customerLedgerEntries.id, customerLedgerAllocations.sourceEntryId))
    .where(and(
      eq(customerLedgerAllocations.customerId, input.customerId),
      inArray(customerLedgerAllocations.targetEntryId, targetIds),
      eq(customerLedgerAllocations.kind, "PAYMENT_TO_INVOICE"),
      sql`${customerLedgerAllocations.amount} > 0`,
    ))
    .orderBy(asc(customerLedgerAllocations.createdAt));
  let remaining = input.amount;
  const reversed: { allocationId: string; amount: number }[] = [];
  for (const row of rows) {
    if (remaining <= 0) break;
    const [reversalSum] = await tx
      .select({ total: sql<number>`coalesce(sum(${customerLedgerAllocations.amount}), 0)::int` })
      .from(customerLedgerAllocations)
      .where(eq(customerLedgerAllocations.reversalOfId, row.allocation.id));
    const reversible = row.allocation.amount + Number(reversalSum?.total ?? 0);
    const amount = Math.min(remaining, reversible);
    if (amount <= 0) continue;
    const [reversal] = await tx.insert(customerLedgerAllocations).values({
      customerId: input.customerId,
      sourceEntryId: row.allocation.sourceEntryId,
      targetEntryId: row.allocation.targetEntryId,
      kind: "REVERSAL",
      amount: -amount,
      transactionRef: input.transactionRef,
      idempotencyKey: `refund-allocation-reversal:${input.transactionRef}:${row.allocation.id}`,
      actorId: input.actorId ?? null,
      reason: input.reason,
      reversalOfId: row.allocation.id,
    }).returning();
    await allocationEntryTx(tx, {
      customerId: input.customerId,
      type: "PAYMENT_ALLOCATION",
      transactionRef: input.transactionRef,
      allocationId: reversal!.id,
      orderId: input.orderId,
      paymentId: row.source.paymentId,
      branchId: input.branchId,
      currency: input.currency,
      description: "Payment allocation reversed for refund",
      actorId: input.actorId,
      metadata: { reversedAllocationId: row.allocation.id, amount: -amount },
    });
    reversed.push({ allocationId: row.allocation.id, amount });
    remaining -= amount;
  }
  return { reversed, remaining };
}

async function customerPaymentSourcesTx(tx: DbOrTx, customerId: string, orderId?: string | null, includeExhausted = false) {
  const entries = await tx
    .select()
    .from(customerLedgerEntries)
    .where(and(
      eq(customerLedgerEntries.customerId, customerId),
      inArray(customerLedgerEntries.type, ["PAYMENT", "OPENING_BALANCE"]),
      sql`${customerLedgerEntries.credit} > 0`,
    ))
    .orderBy(sql`case when ${customerLedgerEntries.orderId} = ${orderId ?? null} then 0 else 1 end`, asc(customerLedgerEntries.occurredAt));
  const result: (EntryRow & { available: number })[] = [];
  for (const entry of entries) {
    const available = await sourceAvailableTx(tx, entry);
    if (available > 0 || includeExhausted) result.push({ ...entry, available });
  }
  return result;
}

/**
 * Posts the financial side of an approved refund independently of physical stock. Money and stock
 * only meet through the shared order/refund transaction reference; neither operation implies the
 * other.
 */
export async function postRefundFinancialsTx(
  tx: DbOrTx,
  input: { refund: typeof refunds.$inferSelect; order: typeof orders.$inferSelect; actorId?: string | null },
) {
  const { refund, order, actorId } = input;
  if (!order.userId) return null;
  const customerId = order.userId;
  const currency = order.baseCurrency || order.currency || "NGN";
  const baseRefund = orderBaseAmount(order, refund.amount);
  if (baseRefund <= 0) return null;
  const transactionRef = `REFUND:${refund.id}`;
  const already = await findIdempotentEntry(tx, `refund:${refund.id}`);
  if (already) return already;
  await ensureOrderChargeTx(tx, order, { actorId, branchId: order.branchId });
  // Include fully allocated payments: their allocations are about to be released for this refund.
  const paymentSources = await customerPaymentSourcesTx(tx, customerId, order.id, true);
  const availableBefore = paymentSources.reduce((sum, source) => sum + source.available, 0);
  // A refund of money already sitting as customer credit does not need a credit note. The rest
  // cancels part of the sale (credit note) and, where funds exist, returns cash to the customer.
  const overpaymentRefund = Math.min(baseRefund, availableBefore);
  const creditRefund = baseRefund - overpaymentRefund;
  // Release the paid portion of this sale before paying the refund. Unpaid charges release zero;
  // their refund remains a credit note and must not create a new receivable.
  const releaseNeeded = creditRefund;
  let released = 0;
  if (releaseNeeded > 0) {
    const reversal = await reversePaymentAllocationsTx(tx, {
      customerId,
      orderId: order.id,
      amount: releaseNeeded,
      actorId,
      transactionRef,
      currency,
      branchId: order.branchId,
      reason: refund.reason,
    });
    released = reversal.reversed.reduce((sum, row) => sum + row.amount, 0);
  }
  // Only money actually held can be refunded as cash. The unpaid remainder stays as a credit
  // note, never a new receivable: refunding an unpaid ₦100 order by ₦40 leaves ₦60 outstanding.
  const cashRefund = Math.min(baseRefund, availableBefore + released);
  let creditEntry = null;
  if (creditRefund > 0) {
    const postedCredit = await postEntryTx(tx, {
      customerId,
      type: "CREDIT",
      credit: creditRefund,
      transactionRef,
      sourceType: "REFUND",
      sourceId: refund.id,
      orderId: order.id,
      refundId: refund.id,
      branchId: order.branchId,
      description: `Credit note for refund on ${order.number}`,
      reason: refund.reason,
      actorId: actorId ?? null,
      idempotencyKey: `refund-credit:${refund.id}`,
      currency,
      metadata: { refundAmount: refund.amount, refundCurrency: order.currency, cashRefund, creditRefund },
    });
    creditEntry = postedCredit.entry;
    const charges = await tx.select().from(customerLedgerEntries).where(and(eq(customerLedgerEntries.orderId, order.id), eq(customerLedgerEntries.customerId, customerId), inArray(customerLedgerEntries.type, ["CHARGE", "OPENING_BALANCE"]), sql`${customerLedgerEntries.debit} > 0`)).orderBy(asc(customerLedgerEntries.occurredAt));
    let remainingCredit = creditRefund;
    for (const charge of charges) {
      if (remainingCredit <= 0) break;
      const outstanding = await chargeOutstandingTx(tx, charge);
      const amount = Math.min(remainingCredit, outstanding);
      if (amount <= 0) continue;
      const [allocation] = await tx.insert(customerLedgerAllocations).values({
        customerId,
        sourceEntryId: creditEntry.id,
        targetEntryId: charge.id,
        kind: "CREDIT_TO_INVOICE",
        amount,
        transactionRef,
        idempotencyKey: `refund-credit-allocation:${refund.id}:${charge.id}`,
        actorId: actorId ?? null,
        reason: refund.reason,
      }).returning();
      await allocationEntryTx(tx, {
        customerId,
        type: "CREDIT_ALLOCATION",
        transactionRef,
        allocationId: allocation!.id,
        orderId: order.id,
        refundId: refund.id,
        branchId: order.branchId,
        currency,
        description: `Credit note applied to ${order.number}`,
        actorId,
        metadata: { targetEntryId: charge.id, amount },
      });
      remainingCredit -= amount;
    }
  }
  const refundEntry = await postEntryTx(tx, {
    customerId,
    type: "REFUND",
    debit: cashRefund,
    transactionRef,
    sourceType: "REFUND",
    sourceId: refund.id,
    orderId: order.id,
    refundId: refund.id,
    branchId: order.branchId,
    description: `Refund paid · ${refund.reason}`,
    reason: refund.reason,
    actorId: actorId ?? null,
    idempotencyKey: `refund:${refund.id}`,
    currency,
    metadata: { refundAmount: refund.amount, refundCurrency: order.currency, cashRefund, creditRefund, financialStatus: "PROCESSED" },
  });
  // Apply the refund against the customer's available payment funds, including funds released
  // from this sale by the reversal above. Multiple source payments are supported.
  let refundAllocationRemaining = cashRefund;
  for (const source of paymentSources) {
    if (refundAllocationRemaining <= 0) break;
    const allocated = await sourceAllocationTotalTx(tx, source.id);
    const spendable = Math.max(0, source.credit - source.debit - allocated);
    const refundAllocation = Math.min(refundAllocationRemaining, spendable);
    if (refundAllocation <= 0) continue;
    const [allocation] = await tx.insert(customerLedgerAllocations).values({
      customerId,
      sourceEntryId: source.id,
      targetEntryId: refundEntry.entry.id,
      kind: "PAYMENT_REFUND",
      amount: refundAllocation,
      transactionRef,
      idempotencyKey: `refund-payment-allocation:${refund.id}:${source.id}`,
      actorId: actorId ?? null,
      reason: refund.reason,
    }).returning();
    await allocationEntryTx(tx, {
      customerId,
      type: "PAYMENT_ALLOCATION",
      transactionRef,
      allocationId: allocation!.id,
      orderId: order.id,
      paymentId: source.paymentId,
      refundId: refund.id,
      branchId: order.branchId,
      currency,
      description: `Payment applied to refund on ${order.number}`,
      actorId,
      metadata: { amount: refundAllocation },
    });
    refundAllocationRemaining -= refundAllocation;
  }
  await refreshAccountBalancesTx(tx, customerId, currency);
  return refundEntry.entry;
}

/**
 * Branch scope for financial screens. Assigned staff are restricted to their branches; scoped
 * operational roles without an assignment receive no cross-branch financial access (single-branch
 * installs can assign the default branch to those users).
 */
export async function getFinanceBranchScope(actor: SessionUser): Promise<BranchScope> {
  const { getBranchScope } = await import("./locations");
  const scope = await getBranchScope(actor);
  if (!scope.unrestricted) return scope;
  const unrestrictedRoles = new Set(["super_admin", "admin", "finance_manager", "accountant", "finance_staff", "inventory_manager", "store_manager"]);
  if (unrestrictedRoles.has(actor.roleKey) || actor.permissions.includes("branches.manage")) return scope;
  if (["branch_manager", "cashier", "sales_associate", "sales_manager", "warehouse_staff", "warehouse_supervisor", "procurement_officer"].includes(actor.roleKey)) {
    return { unrestricted: false, branchIds: [] };
  }
  return scope;
}
