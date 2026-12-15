"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { bool, int, kobo, optInt, optStr, runAction, str, type ActionState } from "@/lib/action";
import { requireAnyPermission, requirePermission, requireUserAction } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import { randomToken } from "@/lib/crypto";
import { requestCreditLimit, reviewCreditLimitRequest, setCreditFacilityStatus, shareCustomerStatement } from "@/services/credit";
import { claimReferral, getOrCreateReferralCode, redeemPoints, saveLoyaltyRule } from "@/services/loyalty";

const key = (fd: FormData) => str(fd, "idempotencyKey") || `ui-${Date.now()}-${randomToken(10)}`;

export async function requestCreditLimitAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("customer_finance.manage", "customers.manage");
    const amount = kobo(fd, "requestedLimit");
    if (amount === null || !Number.isFinite(amount) || amount <= 0) throw new AppError("Enter a valid requested credit limit.", "CREDIT_LIMIT_INVALID", 400);
    await requestCreditLimit({
      customerId: str(fd, "customerId"),
      requestedLimit: amount,
      requestedTermsDays: int(fd, "requestedTermsDays", 0),
      reason: str(fd, "reason"),
      idempotencyKey: key(fd),
    }, actor);
    revalidatePath("/admin/credit");
    return { message: "Credit limit request submitted for independent approval." };
  }, { scope: "credit.limit.request", audience: "admin" });
}

export async function reviewCreditLimitAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("customer_finance.manage", "customers.manage");
    await reviewCreditLimitRequest(z.string().uuid().parse(str(fd, "requestId")), { approve: str(fd, "decision") === "approve", note: str(fd, "note") }, actor);
    revalidatePath("/admin/credit");
    return { message: "Credit decision recorded." };
  }, { scope: "credit.limit.review", audience: "admin" });
}

export async function setCreditStatusAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("customer_finance.manage");
    const status = str(fd, "status");
    if (!["APPROVED", "SUSPENDED", "DISABLED"].includes(status)) throw new AppError("Choose a valid credit facility status.", "CREDIT_STATUS_INVALID", 400);
    await setCreditFacilityStatus(z.string().uuid().parse(str(fd, "customerId")), status as "APPROVED" | "SUSPENDED" | "DISABLED", str(fd, "note"), actor);
    revalidatePath("/admin/credit");
    return { message: "Credit facility status updated." };
  }, { scope: "credit.status", audience: "admin" });
}

export async function shareStatementAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("customer_finance.export");
    const channel = str(fd, "channel") === "WHATSAPP" ? "WHATSAPP" : "EMAIL";
    await shareCustomerStatement(z.string().uuid().parse(str(fd, "customerId")), channel, actor);
    return { message: `Statement queued for ${channel === "EMAIL" ? "email" : "WhatsApp"} delivery. The secure link expires in 7 days.` };
  }, { scope: "credit.statement.share", audience: "admin" });
}

export async function saveLoyaltyRuleAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("marketing.manage", "settings.manage");
    const sources = ["WEB", "AI", "POS", "WHATSAPP"].filter((source) => bool(fd, `source_${source}`));
    await saveLoyaltyRule({
      id: optStr(fd, "ruleId"),
      name: str(fd, "name"),
      isActive: bool(fd, "isActive"),
      spendPerPoint: kobo(fd, "spendPerPoint") ?? 0,
      minOrderTotal: kobo(fd, "minOrderTotal") ?? 0,
      pointValueMinor: kobo(fd, "pointValueMinor") ?? 100,
      maxRedeemBps: int(fd, "maxRedeemBps", 2000),
      eligibleSources: sources,
      referralRewardPoints: int(fd, "referralRewardPoints", 0),
      referralMinOrderTotal: kobo(fd, "referralMinOrderTotal") ?? 0,
      pointsExpiryDays: optInt(fd, "pointsExpiryDays"),
    }, actor);
    revalidatePath("/admin/loyalty");
    return { message: "Loyalty rule saved. Only one rule is active at a time." };
  }, { scope: "loyalty.rule.save", audience: "admin" });
}

export async function redeemPointsAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("customer_finance.manage", "marketing.manage");
    const result = await redeemPoints({ customerId: str(fd, "customerId"), points: int(fd, "points"), reason: str(fd, "reason"), idempotencyKey: key(fd) }, actor);
    revalidatePath("/admin/loyalty");
    return { message: `Redemption recorded. Remaining balance: ${result.balance.toLocaleString()} point(s).` };
  }, { scope: "loyalty.redeem", audience: "admin" });
}

export async function createMyReferralCodeAction(): Promise<ActionState> {
  return runAction(async () => {
    const user = await requireUserAction();
    const code = await getOrCreateReferralCode(user.id);
    revalidatePath("/account/rewards");
    return { message: "Your referral code is ready.", data: code };
  }, { scope: "loyalty.referral.create", audience: "customer" });
}

export async function claimReferralAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const user = await requireUserAction();
    const claim = await claimReferral(str(fd, "code"), user.id);
    revalidatePath("/account/rewards");
    return { message: "Referral code recorded. It qualifies after your first eligible completed order.", data: { id: claim.id } };
  }, { scope: "loyalty.referral.claim", audience: "customer" });
}
