"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { runAction, str, bool, int, type ActionState } from "@/lib/action";
import { AppError } from "@/lib/errors";
import { requirePermission } from "@/lib/auth/session";
import {
  createAutomationRule,
  createCampaign,
  createSegment,
  detectAbandonedCarts,
  dispatchCampaign,
  queueCampaign,
  recomputeCustomerMetrics,
  runMarketingAutomation,
  sendCartRecoveryReminders,
  setAutomationRuleActive,
  setMarketingSubscription,
} from "@/services/crm";
import { db } from "@/db";
import { abandonedCarts } from "@/db/schema";
import { eq } from "drizzle-orm";

const revalidate = () => { revalidatePath("/admin/crm"); revalidatePath("/admin/marketing"); };

export async function createSegmentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("marketing.create");
    const definition = {
      minOrders: int(fd, "minOrders") || undefined,
      minSpent: int(fd, "minSpent") ? int(fd, "minSpent") * 100 : undefined,
      lastOrderOlderThanDays: int(fd, "lastOrderOlderThanDays") || undefined,
      lastOrderWithinDays: int(fd, "lastOrderWithinDays") || undefined,
      country: str(fd, "country") || undefined,
      wholesaleApproved: bool(fd, "wholesaleApproved") || undefined,
      marketingOptIn: bool(fd, "marketingOptIn") || undefined,
      hasNoOrders: bool(fd, "hasNoOrders") || undefined,
    };
    await createSegment({ name: str(fd, "name"), description: str(fd, "description") || undefined, definition }, actor);
    revalidate();
    return { message: "Customer segment created." };
  });
}

export async function createCampaignAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("marketing.create");
    const scheduled = str(fd, "scheduledAt");
    await createCampaign({
      name: str(fd, "name"),
      description: str(fd, "description") || undefined,
      channel: str(fd, "channel") === "WHATSAPP" ? "WHATSAPP" : "EMAIL",
      segmentId: str(fd, "segmentId") || null,
      subject: str(fd, "subject") || undefined,
      body: str(fd, "body"),
      templateKey: str(fd, "templateKey") || undefined,
      trigger: "MANUAL",
      scheduledAt: scheduled ? new Date(scheduled).toISOString() : null,
      frequencyCapHours: int(fd, "frequencyCapHours", 72),
      requireConsent: bool(fd, "requireConsent"),
      unsubscribeEnabled: bool(fd, "unsubscribeEnabled"),
    }, actor);
    revalidate();
    return { message: "Campaign saved. Queue it when you are ready to send." };
  });
}

export async function queueCampaignAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("marketing.manage");
    const result = await queueCampaign(z.string().uuid().parse(str(fd, "campaignId")), actor);
    revalidate();
    return { message: `${result.queued} recipient(s) queued; ${result.skipped} skipped.` };
  });
}

export async function dispatchCampaignAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("marketing.manage");
    const result = await dispatchCampaign(z.string().uuid().parse(str(fd, "campaignId")), actor);
    revalidate();
    return { message: `Delivery: ${result.sent} sent, ${result.failed} failed, ${result.skipped} skipped.` };
  });
}

export async function createAutomationRuleAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("marketing.create");
    await createAutomationRule({
      name: str(fd, "name"),
      trigger: str(fd, "trigger"),
      channel: str(fd, "channel") === "WHATSAPP" ? "WHATSAPP" : "EMAIL",
      templateKey: str(fd, "templateKey") || undefined,
      subject: str(fd, "subject") || undefined,
      body: str(fd, "body"),
      delayMinutes: int(fd, "delayMinutes", 0),
      cooldownHours: int(fd, "cooldownHours", 72),
      maxPerCustomer: int(fd, "maxPerCustomer", 3),
      isActive: bool(fd, "isActive"),
      config: { days: int(fd, "days") || undefined, remindBeforeDays: int(fd, "remindBeforeDays") || undefined },
    }, actor);
    revalidate();
    return { message: "Automation rule created." };
  });
}

export async function toggleAutomationRuleAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("marketing.edit");
    await setAutomationRuleActive(z.string().uuid().parse(str(fd, "ruleId")), bool(fd, "isActive"), actor);
    revalidate();
    return { message: "Automation rule updated." };
  });
}

export async function runCrmMaintenanceAction(): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("marketing.manage");
    const [detected, automation, reminders, metrics] = await Promise.all([
      detectAbandonedCarts(),
      runMarketingAutomation(actor.id),
      sendCartRecoveryReminders(actor.id),
      recomputeCustomerMetrics(),
    ]);
    revalidate();
    return { message: `Detected ${detected.detected} cart(s); queued ${automation.queued} automation message(s); ${reminders.sent} recovery reminder(s); refreshed ${metrics.updated} customer metric(s).`, data: { detected, automation, reminders, metrics } };
  });
}

export async function markCartRecoveryResolvedAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requirePermission("marketing.manage");
    await db.update(abandonedCarts).set({ status: "EXPIRED", updatedAt: new Date() }).where(eq(abandonedCarts.id, str(fd, "abandonedCartId")));
    revalidate();
    return { message: "Recovery reminders stopped for this cart." };
  });
}

export async function updateSubscriptionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requirePermission("marketing.manage");
    const email = str(fd, "email") || null;
    const phone = str(fd, "phone") || null;
    if (!email && !phone) throw new AppError("Enter an email or WhatsApp number.", "MARKETING_RECIPIENT_REQUIRED", 400);
    await setMarketingSubscription({ email, phone, channel: str(fd, "channel") === "WHATSAPP" ? "WHATSAPP" : "EMAIL", subscribed: bool(fd, "subscribed"), source: "admin" });
    revalidate();
    return { message: "Subscription preference updated." };
  });
}
