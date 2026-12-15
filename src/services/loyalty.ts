import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/db";
import {
  customerProfiles,
  loyaltyAccounts,
  loyaltyLedger,
  loyaltyRules,
  orders,
  referralClaims,
  referralCodes,
  users,
} from "@/db/schema";
import { randomToken } from "@/lib/crypto";
import { AppError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { audit } from "./audit";
import { recordCustomerActivity } from "./crm-directory";
import { hasPermission, type SessionUser } from "./auth";

const ACTIVE_RULE_CACHE_MS = 60_000;
let activeRuleCache: { at: number; rule: typeof loyaltyRules.$inferSelect | null } = { at: 0, rule: null };

export function invalidateLoyaltyRuleCache() { activeRuleCache = { at: 0, rule: null }; }

export async function getActiveLoyaltyRule(conn: DbOrTx = db) {
  if (Date.now() - activeRuleCache.at < ACTIVE_RULE_CACHE_MS) return activeRuleCache.rule;
  const [rule] = await conn.select().from(loyaltyRules).where(eq(loyaltyRules.isActive, true)).orderBy(desc(loyaltyRules.createdAt)).limit(1);
  activeRuleCache = { at: Date.now(), rule: rule ?? null };
  return activeRuleCache.rule;
}

export function pointsForCompletedOrder(order: Pick<typeof orders.$inferSelect, "total" | "baseTotal" | "source" | "status" | "paidAt">, rule: Pick<typeof loyaltyRules.$inferSelect, "spendPerPoint" | "minOrderTotal" | "eligibleSources">): number {
  if (!rule.eligibleSources.includes(order.source)) return 0;
  const completed = order.status === "DELIVERED" || (order.source === "POS" && Boolean(order.paidAt));
  if (!completed) return 0;
  const eligibleSpend = order.baseTotal ?? order.total;
  if (eligibleSpend < rule.minOrderTotal || rule.spendPerPoint <= 0) return 0;
  return Math.floor(eligibleSpend / rule.spendPerPoint);
}

async function lockAccount(tx: DbOrTx, customerId: string) {
  await tx.insert(loyaltyAccounts).values({ customerId }).onConflictDoNothing();
  const [account] = await tx.select().from(loyaltyAccounts).where(eq(loyaltyAccounts.customerId, customerId)).for("update").limit(1);
  if (!account) throw new AppError("Loyalty account could not be opened.", "LOYALTY_ACCOUNT_FAILED", 500);
  return account;
}

async function postPointsTx(tx: DbOrTx, input: {
  customerId: string;
  type: "EARN" | "REDEEM" | "REVERSAL" | "ADJUSTMENT" | "EXPIRY";
  points: number;
  orderId?: string | null;
  refundId?: string | null;
  reversalOfId?: string | null;
  reason: string;
  actorId?: string | null;
  idempotencyKey: string;
  metadata?: Record<string, unknown>;
}) {
  if (!Number.isSafeInteger(input.points) || input.points === 0) throw new AppError("Points must be a non-zero integer.", "LOYALTY_POINTS_INVALID", 400);
  const [existing] = await tx.select().from(loyaltyLedger).where(eq(loyaltyLedger.idempotencyKey, input.idempotencyKey)).limit(1);
  if (existing) return { entry: existing, duplicate: true };
  const account = await lockAccount(tx, input.customerId);
  const balanceAfter = account.pointsBalance + input.points;
  const [entry] = await tx.insert(loyaltyLedger).values({
    customerId: input.customerId,
    type: input.type,
    points: input.points,
    balanceAfter,
    orderId: input.orderId ?? null,
    refundId: input.refundId ?? null,
    reversalOfId: input.reversalOfId ?? null,
    idempotencyKey: input.idempotencyKey,
    reason: input.reason,
    actorId: input.actorId ?? null,
    metadata: input.metadata ?? {},
  }).returning();
  await tx.update(loyaltyAccounts).set({
    pointsBalance: balanceAfter,
    lifetimeEarned: input.points > 0 && input.type !== "REVERSAL" ? account.lifetimeEarned + input.points : account.lifetimeEarned,
    lifetimeRedeemed: input.type === "REDEEM" ? account.lifetimeRedeemed + Math.abs(input.points) : account.lifetimeRedeemed,
    version: account.version + 1,
    updatedAt: new Date(),
  }).where(eq(loyaltyAccounts.customerId, input.customerId));
  const referral = Boolean(input.metadata && typeof input.metadata === "object" && "referralClaimId" in input.metadata);
  await recordCustomerActivity({
    userId: input.customerId,
    type: referral ? "REFERRAL" : "LOYALTY",
    title: `${input.type === "EARN" ? "Points earned" : input.type === "REDEEM" ? "Points redeemed" : input.type === "REVERSAL" ? "Points reversed" : "Points adjusted"}: ${input.points > 0 ? "+" : ""}${input.points}`,
    description: input.reason,
    entityType: "loyalty_ledger",
    entityId: entry!.id,
    actorId: input.actorId ?? null,
    metadata: { points: input.points, balanceAfter, orderId: input.orderId ?? null, refundId: input.refundId ?? null },
  }, tx);
  return { entry: entry!, duplicate: false };
}

/** Awards exactly once for an eligible completed order. Never awards at checkout for online orders. */
export async function awardOrderPointsTx(tx: DbOrTx, orderId: string, actorId: string | null = null) {
  const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update").limit(1);
  if (!order || !order.userId) return { awarded: 0, reason: "NO_CUSTOMER" as const };
  const rule = await getActiveLoyaltyRule(tx);
  if (!rule) return { awarded: 0, reason: "NO_ACTIVE_RULE" as const };
  const points = pointsForCompletedOrder(order, rule);
  if (points <= 0) return { awarded: 0, reason: "NOT_ELIGIBLE" as const };
  const result = await postPointsTx(tx, {
    customerId: order.userId,
    type: "EARN",
    points,
    orderId: order.id,
    reason: `Points earned on ${order.number}`,
    actorId,
    idempotencyKey: `loyalty:earn:order:${order.id}`,
    metadata: { orderNumber: order.number, eligibleSpend: order.baseTotal ?? order.total, spendPerPoint: rule.spendPerPoint, source: order.source },
  });
  if (!result.duplicate && result.entry) {
    await audit({ actorId, action: "loyalty.points_earned", entityType: "loyalty_ledger", entityId: result.entry.id, metadata: { orderId: order.id, points, customerId: order.userId } }, tx);
  }
  return { awarded: result.duplicate ? 0 : points, reason: result.duplicate ? "ALREADY_AWARDED" as const : "AWARDED" as const };
}

/**
 * Reverses the proportion of earned points represented by cumulative processed refunds. The
 * final refund catches any rounding remainder. Linked negative entries keep the ledger immutable.
 */
export async function reverseOrderPointsForRefundTx(tx: DbOrTx, input: { orderId: string; refundId: string; actorId?: string | null; refundAmount: number }) {
  const [order] = await tx.select().from(orders).where(eq(orders.id, input.orderId)).limit(1);
  if (!order || !order.userId) return { reversed: 0 };
  const [earned] = await tx.select().from(loyaltyLedger).where(and(eq(loyaltyLedger.orderId, input.orderId), eq(loyaltyLedger.type, "EARN"))).limit(1);
  if (!earned || earned.points <= 0) return { reversed: 0 };
  const refunds = await tx.execute(sql`select coalesce(sum(amount),0)::bigint as amount, count(*)::int as count from refunds where order_id = ${input.orderId} and status = 'PROCESSED'`);
  const rows = (refunds as unknown as { rows?: { amount: string | number; count: number }[] }).rows ?? (refunds as unknown as { amount: string | number; count: number }[]);
  const refundedTotal = Number(rows[0]?.amount ?? 0);
  const orderTotal = order.total || 1;
  const target = refundedTotal >= orderTotal ? earned.points : Math.min(earned.points, Math.floor((earned.points * refundedTotal) / orderTotal));
  const prior = await tx.select({ points: sql<number>`coalesce(sum(${loyaltyLedger.points}),0)::bigint` }).from(loyaltyLedger).where(and(eq(loyaltyLedger.orderId, input.orderId), eq(loyaltyLedger.type, "REVERSAL")));
  const alreadyReversed = Math.abs(Number(prior[0]?.points ?? 0));
  const toReverse = Math.max(0, target - alreadyReversed);
  if (toReverse <= 0) return { reversed: 0 };
  const result = await postPointsTx(tx, {
    customerId: order.userId,
    type: "REVERSAL",
    points: -toReverse,
    orderId: input.orderId,
    refundId: input.refundId,
    reversalOfId: earned.id,
    reason: `Points reversed for refund on ${order.number}`,
    actorId: input.actorId ?? null,
    idempotencyKey: `loyalty:reversal:refund:${input.refundId}`,
    metadata: { earnedPoints: earned.points, cumulativeRefunded: refundedTotal, orderTotal, refundAmount: input.refundAmount },
  });
  if (!result.duplicate) {
    await audit({ actorId: input.actorId ?? null, action: "loyalty.points_reversed", entityType: "loyalty_ledger", entityId: result.entry!.id, metadata: { orderId: input.orderId, refundId: input.refundId, points: toReverse } }, tx);
  }
  return { reversed: result.duplicate ? 0 : toReverse };
}

export const redeemPointsSchema = z.object({
  customerId: z.string().uuid(),
  points: z.number().int().min(1).max(1_000_000),
  reason: z.string().trim().min(3).max(300),
  idempotencyKey: z.string().trim().min(8).max(180),
});

export async function redeemPoints(raw: unknown, actor: SessionUser) {
  if (!hasPermission(actor, "customer_finance.manage") && !hasPermission(actor, "marketing.manage")) throw new ForbiddenError();
  const input = redeemPointsSchema.parse(raw);
  return db.transaction(async (tx) => {
    const account = await lockAccount(tx, input.customerId);
    if (account.pointsBalance < input.points) throw new AppError("The customer does not have enough points for this redemption.", "LOYALTY_INSUFFICIENT_POINTS", 409, { available: account.pointsBalance });
    const result = await postPointsTx(tx, {
      customerId: input.customerId,
      type: "REDEEM",
      points: -input.points,
      reason: input.reason,
      actorId: actor.id,
      idempotencyKey: `loyalty:redeem:${input.idempotencyKey}`,
      metadata: { source: "MANUAL_REDEMPTION" },
    });
    if (!result.duplicate) await audit({ actorId: actor.id, action: "loyalty.points_redeemed", entityType: "loyalty_ledger", entityId: result.entry!.id, metadata: { points: input.points, customerId: input.customerId } }, tx);
    return { balance: account.pointsBalance - input.points, entry: result.entry };
  });
}

export async function getCustomerLoyalty(userId: string, viewer?: SessionUser | null) {
  if (viewer && viewer.id !== userId && !hasPermission(viewer, "customers.view") && !hasPermission(viewer, "customer_finance.view")) throw new ForbiddenError();
  const [account, entries, codes, claims, referralUse] = await Promise.all([
    db.select().from(loyaltyAccounts).where(eq(loyaltyAccounts.customerId, userId)).limit(1),
    db.select().from(loyaltyLedger).where(eq(loyaltyLedger.customerId, userId)).orderBy(desc(loyaltyLedger.createdAt)).limit(100),
    db.select().from(referralCodes).where(and(eq(referralCodes.userId, userId), eq(referralCodes.isActive, true))).limit(1),
    db.select().from(referralClaims).where(eq(referralClaims.referrerId, userId)).orderBy(desc(referralClaims.createdAt)).limit(50),
    db.select().from(referralClaims).where(eq(referralClaims.referredUserId, userId)).limit(1),
  ]);
  return { account: account[0] ?? null, entries, referralCode: codes[0] ?? null, referredCustomers: claims, referralUse: referralUse[0] ?? null };
}

export async function getOrCreateReferralCode(userId: string) {
  const [existing] = await db.select().from(referralCodes).where(and(eq(referralCodes.userId, userId), eq(referralCodes.isActive, true))).limit(1);
  if (existing) return existing;
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = `AV${randomToken(5).replace(/[^A-Za-z0-9]/g, "").slice(0, 7).toUpperCase()}`;
    const [row] = await db.insert(referralCodes).values({ userId, code }).onConflictDoNothing().returning();
    if (row) return row;
    const [raced] = await db.select().from(referralCodes).where(and(eq(referralCodes.userId, userId), eq(referralCodes.isActive, true))).limit(1);
    if (raced) return raced;
  }
  throw new AppError("A referral code could not be generated. Please try again.", "REFERRAL_CODE_FAILED", 500);
}

export async function claimReferral(codeRaw: string, referredUserId: string) {
  const code = codeRaw.trim().toUpperCase();
  if (!/^[A-Z0-9-]{4,30}$/.test(code)) throw new AppError("Enter a valid referral code.", "REFERRAL_CODE_INVALID", 400);
  return db.transaction(async (tx) => {
    const [codeRow] = await tx.select().from(referralCodes).where(and(eq(referralCodes.code, code), eq(referralCodes.isActive, true))).for("update").limit(1);
    if (!codeRow) throw new NotFoundError("That referral code is not active.", "REFERRAL_CODE_NOT_FOUND");
    if (codeRow.userId === referredUserId) throw new AppError("You cannot refer your own account.", "REFERRAL_SELF", 409);
    const [existing] = await tx.select().from(referralClaims).where(eq(referralClaims.referredUserId, referredUserId)).limit(1);
    if (existing) throw new AppError("This account has already used a referral code.", "REFERRAL_ALREADY_CLAIMED", 409);
    const [firstPaid] = await tx.select({ id: orders.id }).from(orders).where(and(eq(orders.userId, referredUserId), sql`${orders.paidAt} is not null`)).limit(1);
    if (firstPaid) throw new AppError("Referral codes can only be added before the first completed purchase.", "REFERRAL_TOO_LATE", 409);
    const [claim] = await tx.insert(referralClaims).values({ codeId: codeRow.id, referrerId: codeRow.userId, referredUserId, status: "PENDING" }).returning();
    await recordCustomerActivity({ userId: referredUserId, type: "REFERRAL", title: "Referral code claimed", description: `Referral code ${code} is pending the first eligible completed purchase.`, entityType: "referral_claim", entityId: claim!.id, actorId: referredUserId, metadata: { referrerId: codeRow.userId, code: codeRow.code } }, tx);
    await audit({ actorId: referredUserId, action: "loyalty.referral_claimed", entityType: "referral_claim", entityId: claim!.id, metadata: { referrerId: codeRow.userId, code: codeRow.code } }, tx);
    return claim!;
  });
}

/** Qualifies a pending referral after the referred customer's first eligible completed order. */
export async function processReferralForCompletedOrderTx(tx: DbOrTx, orderId: string, actorId: string | null = null) {
  const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!order?.userId || !(order.status === "DELIVERED" || (order.source === "POS" && order.paidAt))) return { rewarded: false };
  const [claim] = await tx.select().from(referralClaims).where(and(eq(referralClaims.referredUserId, order.userId), eq(referralClaims.status, "PENDING"))).for("update").limit(1);
  if (!claim) return { rewarded: false };
  const rule = await getActiveLoyaltyRule(tx);
  const eligibleTotal = order.baseTotal ?? order.total;
  const rewardPoints = rule?.referralRewardPoints ?? 0;
  const qualifies = Boolean(rule && rewardPoints > 0 && eligibleTotal >= rule.referralMinOrderTotal && claim.referrerId !== order.userId);
  if (!qualifies) {
    await tx.update(referralClaims).set({ status: "REJECTED", rejectionReason: !rule ? "No active loyalty rule." : "Order did not meet the referral threshold.", qualifiedAt: new Date() }).where(eq(referralClaims.id, claim.id));
    return { rewarded: false };
  }
  const posting = await postPointsTx(tx, {
    customerId: claim.referrerId,
    type: "EARN",
    points: rewardPoints,
    orderId: order.id,
    reason: "Referral reward — referred customer completed an eligible order",
    actorId,
    idempotencyKey: `loyalty:referral:${claim.id}`,
    metadata: { referralClaimId: claim.id, referredUserId: order.userId },
  });
  await tx.update(referralClaims).set({ status: posting.duplicate ? "REWARDED" : "REWARDED", rewardPoints, referredOrderId: order.id, qualifiedAt: new Date(), rewardedAt: new Date() }).where(eq(referralClaims.id, claim.id));
  if (!posting.duplicate) await audit({ actorId, action: "loyalty.referral_rewarded", entityType: "referral_claim", entityId: claim.id, metadata: { referrerId: claim.referrerId, referredUserId: order.userId, orderId: order.id, points: rewardPoints } }, tx);
  return { rewarded: !posting.duplicate, points: rewardPoints };
}

export async function saveLoyaltyRule(raw: unknown, actor: SessionUser) {
  if (!hasPermission(actor, "marketing.manage") && !hasPermission(actor, "settings.manage")) throw new ForbiddenError();
  const input = z.object({
    id: z.string().uuid().optional(),
    name: z.string().trim().min(2).max(120),
    isActive: z.boolean().default(true),
    spendPerPoint: z.number().int().min(100).max(100_000_000),
    minOrderTotal: z.number().int().min(0).max(1_000_000_000_000),
    pointValueMinor: z.number().int().min(1).max(10_000_000),
    maxRedeemBps: z.number().int().min(0).max(10_000),
    eligibleSources: z.array(z.enum(["WEB", "AI", "POS", "WHATSAPP"])).min(1),
    referralRewardPoints: z.number().int().min(0).max(1_000_000),
    referralMinOrderTotal: z.number().int().min(0).max(1_000_000_000_000),
    pointsExpiryDays: z.number().int().min(1).max(3650).nullable().optional(),
  }).parse(raw);
  return db.transaction(async (tx) => {
    if (input.isActive) await tx.update(loyaltyRules).set({ isActive: false, updatedAt: new Date() }).where(eq(loyaltyRules.isActive, true));
    const [rule] = input.id
      ? await tx.update(loyaltyRules).set({ ...input, pointsExpiryDays: input.pointsExpiryDays ?? null, updatedAt: new Date() }).where(eq(loyaltyRules.id, input.id)).returning()
      : await tx.insert(loyaltyRules).values({ ...input, pointsExpiryDays: input.pointsExpiryDays ?? null, createdBy: actor.id }).returning();
    invalidateLoyaltyRuleCache();
    await audit({ actorId: actor.id, action: "loyalty.rule_saved", entityType: "loyalty_rule", entityId: rule!.id, newValues: input }, tx);
    return rule!;
  });
}

export async function listLoyaltyRules() {
  return db.select().from(loyaltyRules).orderBy(desc(loyaltyRules.createdAt)).limit(50);
}

export async function listTopLoyaltyAccounts(limit = 100) {
  return db.select({ account: loyaltyAccounts, name: users.name, email: users.email }).from(loyaltyAccounts).innerJoin(users, eq(users.id, loyaltyAccounts.customerId)).orderBy(desc(loyaltyAccounts.lifetimeEarned)).limit(limit);
}

export async function customerLoyaltySummary(userId: string) {
  const [account, profile] = await Promise.all([
    db.select().from(loyaltyAccounts).where(eq(loyaltyAccounts.customerId, userId)).limit(1),
    db.select({ dateOfBirth: customerProfiles.dateOfBirth, marketingOptIn: customerProfiles.marketingOptIn }).from(customerProfiles).where(eq(customerProfiles.userId, userId)).limit(1),
  ]);
  return { account: account[0] ?? null, preferences: profile[0] ?? null };
}

export function calculateRedemptionValue(points: number, rule: Pick<typeof loyaltyRules.$inferSelect, "pointValueMinor">) {
  if (!Number.isSafeInteger(points) || points < 0) return 0;
  return points * rule.pointValueMinor;
}

export async function customerLoyaltyLedger(userId: string) {
  return db.select().from(loyaltyLedger).where(eq(loyaltyLedger.customerId, userId)).orderBy(asc(loyaltyLedger.createdAt)).limit(500);
}
