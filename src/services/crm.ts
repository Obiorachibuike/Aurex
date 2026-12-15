import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/db";
import {
  abandonedCarts,
  campaignAutomationRules,
  campaignRecipients,
  campaigns,
  campaignRuns,
  cartRecoveryEvents,
  carts,
  customerMetrics,
  customerProfiles,
  customerSegments,
  marketingSubscriptions,
  orders,
  roles,
  users,
  whatsappTemplates,
} from "@/db/schema";
import { randomToken, sha256 } from "@/lib/crypto";
import { AppError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { hasPermission, type SessionUser } from "./auth";
import { audit } from "./audit";
import { getSetting } from "./settings";
import { queueNotification } from "./notifications";
import { env } from "@/lib/env";

export type SegmentDefinition = {
  minOrders?: number;
  maxOrders?: number;
  minSpent?: number;
  lastOrderWithinDays?: number;
  lastOrderOlderThanDays?: number;
  country?: string;
  wholesaleApproved?: boolean;
  marketingOptIn?: boolean;
  hasNoOrders?: boolean;
};

export const segmentSchema = z.object({
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(300).optional(),
  definition: z.record(z.string(), z.unknown()).default({}),
});

export async function listSegments() {
  return db.select().from(customerSegments).orderBy(asc(customerSegments.name));
}

export async function createSegment(raw: unknown, actor: SessionUser) {
  if (!hasPermission(actor, "marketing.manage") && !hasPermission(actor, "marketing.create")) throw new ForbiddenError();
  const v = segmentSchema.parse(raw);
  const [row] = await db.insert(customerSegments).values({ name: v.name, description: v.description || null, definition: v.definition }).returning();
  await audit({ actorId: actor.id, action: "crm.segment_created", entityType: "customer_segment", entityId: row!.id, metadata: { name: v.name } });
  return row!;
}

export async function resolveSegmentCustomerIds(definition: SegmentDefinition, limit = 5000): Promise<string[]> {
  const conditions = [];
  if (definition.hasNoOrders) conditions.push(sql`${customerMetrics.userId} is null`);
  if (definition.minOrders != null) conditions.push(gte(customerMetrics.orderCount, definition.minOrders));
  if (definition.maxOrders != null) conditions.push(lte(customerMetrics.orderCount, definition.maxOrders));
  if (definition.minSpent != null) conditions.push(gte(customerMetrics.totalSpent, definition.minSpent));
  if (definition.lastOrderWithinDays != null) conditions.push(gte(customerMetrics.lastOrderAt, new Date(Date.now() - definition.lastOrderWithinDays * 86_400_000)));
  if (definition.lastOrderOlderThanDays != null) conditions.push(lte(customerMetrics.lastOrderAt, new Date(Date.now() - definition.lastOrderOlderThanDays * 86_400_000)));
  if (definition.wholesaleApproved) conditions.push(eq(customerProfiles.wholesaleStatus, "APPROVED"));
  if (definition.marketingOptIn) conditions.push(eq(customerProfiles.marketingOptIn, true));
  if (definition.country) conditions.push(eq(users.country, definition.country.toUpperCase()));
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .innerJoin(roles, and(eq(roles.id, users.roleId), eq(roles.isStaff, false)))
    .leftJoin(customerProfiles, eq(customerProfiles.userId, users.id))
    .leftJoin(customerMetrics, eq(customerMetrics.userId, users.id))
    .where(and(isNull(users.deletedAt), eq(users.isSuspended, false), ...conditions))
    .limit(Math.min(limit, 20_000));
  return rows.map((r) => r.id);
}

/* ─────────────────────────── Customer metrics / CLV ─────────────────────────── */

export async function recomputeCustomerMetrics(userId?: string | null): Promise<{ updated: number }> {
  const rows = await db.execute(sql`
    with paid_orders as (
      select o.id, o.user_id, o.paid_at, o.created_at,
             coalesce(o.base_total, o.total) as spend,
             coalesce(sum(oi.quantity * coalesce(oi.base_unit_price, oi.unit_price)), 0)::bigint as revenue,
             coalesce(sum(oi.quantity * coalesce(pv.cost_price, 0)), 0)::bigint as cost
      from orders o
      left join order_items oi on oi.order_id = o.id
      left join product_variants pv on pv.id = oi.variant_id
      where o.user_id is not null and o.paid_at is not null and o.status not in ('CANCELLED','REFUNDED')
        ${userId ? sql`and o.user_id = ${userId}::uuid` : sql``}
      group by o.id
    ), agg as (
      select user_id,
             min(paid_at) as first_order_at,
             max(paid_at) as last_order_at,
             count(*)::int as order_count,
             sum(spend)::bigint as total_spent,
             sum(revenue - cost)::bigint as gross_profit
      from paid_orders group by user_id
    )
    select * from agg
  `);
  const data = ((rows as unknown as { rows?: Record<string, unknown>[] }).rows ?? (rows as unknown as Record<string, unknown>[])) as {
    user_id: string;
    first_order_at: Date | string;
    last_order_at: Date | string;
    order_count: number;
    total_spent: string | number;
    gross_profit: string | number;
  }[];
  let updated = 0;
  for (const row of data) {
    const orderCount = Number(row.order_count);
    const totalSpent = Number(row.total_spent);
    const grossProfit = Number(row.gross_profit);
    const first = new Date(row.first_order_at);
    const last = new Date(row.last_order_at);
    const observedDays = Math.max(30, Math.round((last.getTime() - first.getTime()) / 86_400_000));
    const annualizedProfit = Math.round((grossProfit * 365) / observedDays);
    const retentionMultiplier = orderCount >= 5 ? 1.5 : orderCount >= 3 ? 1.25 : 1;
    const estimatedClv = Math.max(0, Math.round(annualizedProfit * retentionMultiplier));
    const averageDaysBetweenOrders = orderCount > 1 ? Math.max(1, Math.round(observedDays / (orderCount - 1))) : null;
    await db
      .insert(customerMetrics)
      .values({
        userId: row.user_id,
        firstOrderAt: first,
        lastOrderAt: last,
        orderCount,
        totalSpent,
        grossProfit,
        averageOrderValue: orderCount ? Math.round(totalSpent / orderCount) : 0,
        averageDaysBetweenOrders,
        estimatedClv,
        clvMethod: "HISTORICAL_GROSS_PROFIT_ANNUALIZED",
        clvIsEstimate: true,
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: customerMetrics.userId,
        set: {
          firstOrderAt: first,
          lastOrderAt: last,
          orderCount,
          totalSpent,
          grossProfit,
          averageOrderValue: orderCount ? Math.round(totalSpent / orderCount) : 0,
          averageDaysBetweenOrders,
          estimatedClv,
          clvMethod: "HISTORICAL_GROSS_PROFIT_ANNUALIZED",
          clvIsEstimate: true,
          updatedAt: new Date(),
        },
      });
    updated++;
  }
  return { updated };
}

export async function getCustomerInsights(userId: string) {
  const [metrics] = await db.select().from(customerMetrics).where(eq(customerMetrics.userId, userId)).limit(1);
  const recentOrders = await db.select({ id: orders.id, number: orders.number, total: orders.total, currency: orders.currency, status: orders.status, paidAt: orders.paidAt }).from(orders).where(eq(orders.userId, userId)).orderBy(desc(orders.createdAt)).limit(10);
  return { metrics: metrics ?? null, recentOrders, clvNote: "CLV is an explicitly estimated annualised historical gross-profit contribution. It is not a guaranteed future value." };
}

/* ───────────────────────────── Subscriptions ───────────────────────────── */

export async function setMarketingSubscription(input: { userId?: string | null; email?: string | null; phone?: string | null; channel: "EMAIL" | "WHATSAPP"; subscribed: boolean; source?: string }) {
  if (!input.email && !input.phone && !input.userId) throw new AppError("A customer, email or phone number is required.", "SUBSCRIPTION_TARGET_REQUIRED", 400);
  const normalizedEmail = input.email?.trim().toLowerCase() || null;
  const normalizedPhone = input.phone?.trim() || null;
  const existing = await db
    .select()
    .from(marketingSubscriptions)
    .where(and(eq(marketingSubscriptions.channel, input.channel), input.userId ? eq(marketingSubscriptions.userId, input.userId) : undefined, normalizedEmail ? eq(marketingSubscriptions.email, normalizedEmail) : undefined, normalizedPhone ? eq(marketingSubscriptions.phone, normalizedPhone) : undefined))
    .limit(1);
  const now = new Date();
  if (existing[0]) {
    await db.update(marketingSubscriptions).set({ status: input.subscribed ? "SUBSCRIBED" : "UNSUBSCRIBED", source: input.source ?? existing[0].source, ...(input.subscribed ? { consentedAt: now, revokedAt: null } : { revokedAt: now }), updatedAt: now }).where(eq(marketingSubscriptions.id, existing[0].id));
  } else {
    await db.insert(marketingSubscriptions).values({ userId: input.userId ?? null, email: normalizedEmail, phone: normalizedPhone, channel: input.channel, status: input.subscribed ? "SUBSCRIBED" : "UNSUBSCRIBED", token: randomToken(24), source: input.source ?? "account", consentedAt: input.subscribed ? now : null, revokedAt: input.subscribed ? null : now });
  }
  if (input.userId) {
    await db.update(customerProfiles).set(input.channel === "EMAIL" ? { marketingOptIn: input.subscribed } : { whatsappOptIn: input.subscribed }).where(eq(customerProfiles.userId, input.userId));
  }
  if (input.channel === "WHATSAPP" && normalizedPhone) {
    const { setWhatsAppMarketingConsent } = await import("./whatsapp/service");
    // Marketing opt-out must not globally opt a customer out of service messages.
    await setWhatsAppMarketingConsent(normalizedPhone, input.subscribed, "ACCOUNT");
  }
  return { subscribed: input.subscribed };
}

export async function unsubscribeByToken(token: string): Promise<{ channel: string }> {
  const [row] = await db.select().from(marketingSubscriptions).where(eq(marketingSubscriptions.token, token)).limit(1);
  if (!row) throw new NotFoundError("This unsubscribe link is invalid or has already been used.", "UNSUBSCRIBE_INVALID");
  await setMarketingSubscription({ userId: row.userId, email: row.email, phone: row.phone, channel: row.channel === "WHATSAPP" ? "WHATSAPP" : "EMAIL", subscribed: false, source: "UNSUBSCRIBE" });
  return { channel: row.channel };
}

export function unsubscribeUrl(token: string): string {
  return `${env.appUrl}/api/marketing/unsubscribe?token=${encodeURIComponent(token)}`;
}

async function subscriptionFor(userId: string | null, channel: "EMAIL" | "WHATSAPP") {
  if (!userId) return null;
  const [row] = await db.select().from(marketingSubscriptions).where(and(eq(marketingSubscriptions.userId, userId), eq(marketingSubscriptions.channel, channel))).limit(1);
  return row ?? null;
}

async function frequencyAllows(userId: string | null, recipient: string, hours: number): Promise<boolean> {
  if (hours <= 0) return true;
  const since = new Date(Date.now() - hours * 3_600_000);
  const [row] = await db
    .select({ c: count() })
    .from(campaignRecipients)
    .where(and(gte(campaignRecipients.sentAt, since), userId ? eq(campaignRecipients.userId, userId) : sql`(${campaignRecipients.email} = ${recipient} or ${campaignRecipients.phone} = ${recipient})`))
    .limit(1);
  return Number(row?.c ?? 0) === 0;
}

/* ─────────────────────────────── Campaigns ─────────────────────────────── */

export const campaignSchema = z.object({
  name: z.string().trim().min(2).max(160),
  description: z.string().trim().max(500).optional(),
  channel: z.enum(["EMAIL", "WHATSAPP"]).default("EMAIL"),
  segmentId: z.string().uuid().nullable().optional(),
  subject: z.string().trim().max(200).optional(),
  body: z.string().trim().min(1).max(4000),
  templateKey: z.string().trim().max(120).optional(),
  trigger: z.enum(["MANUAL", "POST_PURCHASE", "ABANDONED_CART", "REACTIVATION", "RESTOCK", "WARRANTY", "BIRTHDAY", "REPEAT_PURCHASE", "WHOLESALE"]).default("MANUAL"),
  scheduledAt: z.string().datetime().nullable().optional(),
  frequencyCapHours: z.number().int().min(0).max(8760).default(72),
  requireConsent: z.boolean().default(true),
  unsubscribeEnabled: z.boolean().default(true),
});

export async function createCampaign(raw: unknown, actor: SessionUser) {
  if (!hasPermission(actor, "marketing.manage") && !hasPermission(actor, "marketing.create")) throw new ForbiddenError();
  const v = campaignSchema.parse(raw);
  const [row] = await db.insert(campaigns).values({ name: v.name, description: v.description || null, channel: v.channel, segmentId: v.segmentId || null, subject: v.subject || null, body: v.body, templateKey: v.templateKey || null, trigger: v.trigger, scheduledAt: v.scheduledAt ? new Date(v.scheduledAt) : null, frequencyCapHours: v.frequencyCapHours, requireConsent: v.requireConsent, unsubscribeEnabled: v.unsubscribeEnabled, status: v.scheduledAt ? "SCHEDULED" : "DRAFT", createdBy: actor.id }).returning();
  await audit({ actorId: actor.id, action: "crm.campaign_created", entityType: "campaign", entityId: row!.id, metadata: { channel: v.channel, trigger: v.trigger } });
  return row!;
}

export async function listCampaigns() {
  return db.select().from(campaigns).orderBy(desc(campaigns.createdAt)).limit(200);
}

export async function listAutomationRules() {
  return db.select().from(campaignAutomationRules).orderBy(desc(campaignAutomationRules.createdAt));
}

export const automationRuleSchema = z.object({
  name: z.string().trim().min(2).max(160),
  trigger: z.enum(["POST_PURCHASE", "ABANDONED_CART", "REACTIVATION", "RESTOCK", "WARRANTY", "BIRTHDAY", "REPEAT_PURCHASE", "WHOLESALE"]),
  channel: z.enum(["EMAIL", "WHATSAPP"]).default("EMAIL"),
  segmentId: z.string().uuid().nullable().optional(),
  templateKey: z.string().trim().max(120).optional(),
  subject: z.string().trim().max(200).optional(),
  body: z.string().trim().min(1).max(4000),
  delayMinutes: z.number().int().min(0).max(525600).default(0),
  cooldownHours: z.number().int().min(0).max(8760).default(72),
  maxPerCustomer: z.number().int().min(1).max(100).default(3),
  isActive: z.boolean().default(true),
  config: z.record(z.string(), z.unknown()).default({}),
});

export async function createAutomationRule(raw: unknown, actor: SessionUser) {
  if (!hasPermission(actor, "marketing.manage") && !hasPermission(actor, "marketing.create")) throw new ForbiddenError();
  const v = automationRuleSchema.parse(raw);
  const [row] = await db.insert(campaignAutomationRules).values({ ...v, segmentId: v.segmentId || null, templateKey: v.templateKey || null, subject: v.subject || null, createdBy: actor.id }).returning();
  await audit({ actorId: actor.id, action: "crm.automation_rule_created", entityType: "campaign_automation_rule", entityId: row!.id, metadata: { trigger: v.trigger, channel: v.channel } });
  return row!;
}

export async function setAutomationRuleActive(id: string, isActive: boolean, actor: SessionUser) {
  if (!hasPermission(actor, "marketing.manage") && !hasPermission(actor, "marketing.edit")) throw new ForbiddenError();
  const [row] = await db.update(campaignAutomationRules).set({ isActive, updatedAt: new Date() }).where(eq(campaignAutomationRules.id, id)).returning();
  if (!row) throw new NotFoundError("Automation rule not found.", "AUTOMATION_RULE_NOT_FOUND");
  await audit({ actorId: actor.id, action: isActive ? "crm.rule_enabled" : "crm.rule_disabled", entityType: "campaign_automation_rule", entityId: id });
  return row;
}

export async function queueCampaign(campaignId: string, actor: SessionUser | null): Promise<{ eligible: number; queued: number; skipped: number }> {
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId)).limit(1);
  if (!campaign) throw new NotFoundError("Campaign not found.", "CAMPAIGN_NOT_FOUND");
  if (campaign.status === "COMPLETED") return { eligible: 0, queued: 0, skipped: 0 };
  const definition = campaign.segmentId ? (await db.select({ definition: customerSegments.definition }).from(customerSegments).where(eq(customerSegments.id, campaign.segmentId)).limit(1))[0]?.definition as SegmentDefinition | undefined : {};
  const userIds = await resolveSegmentCustomerIds(definition ?? {}, 10_000);
  const rows = userIds.length
    ? await db.select({ id: users.id, email: users.email, phone: users.phone, name: users.name }).from(users).where(inArray(users.id, userIds))
    : [];
  let queued = 0;
  let skipped = 0;
  for (const user of rows) {
    const recipient = campaign.channel === "EMAIL" ? user.email : user.phone;
    if (!recipient) { skipped++; continue; }
    const dedupeKey = `campaign:${campaign.id}:${user.id}`;
    const inserted = await db.insert(campaignRecipients).values({ campaignId: campaign.id, userId: user.id, email: user.email, phone: user.phone, status: "PENDING", dedupeKey }).onConflictDoNothing().returning({ id: campaignRecipients.id });
    if (inserted.length) queued++;
    else skipped++;
  }
  await db.update(campaigns).set({ status: "SCHEDULED", startedAt: campaign.startedAt ?? new Date() }).where(eq(campaigns.id, campaign.id));
  await audit({ actorId: actor?.id ?? null, action: "crm.campaign_queued", entityType: "campaign", entityId: campaign.id, metadata: { eligible: rows.length, queued, skipped } });
  return { eligible: rows.length, queued, skipped };
}

type CampaignDelivery = { campaignId: string; recipientId: string; ruleId?: string | null };

async function deliverCampaignRecipient(input: CampaignDelivery, _actorId: string | null): Promise<"SENT" | "FAILED" | "SKIPPED"> {
  const [recipient] = await db.select().from(campaignRecipients).where(eq(campaignRecipients.id, input.recipientId)).limit(1);
  if (!recipient || recipient.status !== "PENDING") return "SKIPPED";
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, recipient.campaignId)).limit(1);
  if (!campaign) return "SKIPPED";
  const target = campaign.channel === "EMAIL" ? recipient.email : recipient.phone;
  if (!target) return "SKIPPED";
  if (!(await frequencyAllows(recipient.userId, target, campaign.frequencyCapHours))) {
    await db.update(campaignRecipients).set({ status: "SKIPPED", error: "Frequency cap reached." }).where(eq(campaignRecipients.id, recipient.id));
    return "SKIPPED";
  }
  if (campaign.requireConsent) {
    if (campaign.channel === "EMAIL") {
      const sub = await subscriptionFor(recipient.userId, "EMAIL");
      const [profile] = recipient.userId ? await db.select({ marketingOptIn: customerProfiles.marketingOptIn }).from(customerProfiles).where(eq(customerProfiles.userId, recipient.userId)).limit(1) : [];
      if (sub?.status === "UNSUBSCRIBED" || (!sub && !profile?.marketingOptIn)) {
        await db.update(campaignRecipients).set({ status: "SKIPPED", error: "Marketing email consent is not recorded." }).where(eq(campaignRecipients.id, recipient.id));
        return "SKIPPED";
      }
    }
  }
  const [subscription] = recipient.userId ? await db.select({ token: marketingSubscriptions.token }).from(marketingSubscriptions).where(and(eq(marketingSubscriptions.userId, recipient.userId), eq(marketingSubscriptions.channel, campaign.channel))).limit(1) : [];
  const unsubscribe = campaign.unsubscribeEnabled && subscription ? unsubscribeUrl(subscription.token) : null;
  if (campaign.channel === "EMAIL") {
    await queueNotification({ template: "crm_message", recipient: target, userId: recipient.userId, payload: { name: recipient.userId ? "Customer" : "there", subject: campaign.subject ?? campaign.name, message: campaign.body, url: unsubscribe ?? env.appUrl, ctaLabel: unsubscribe ? "Manage preferences / unsubscribe" : "Visit AVALON" }, dedupeKey: `campaign-delivery:${recipient.id}` });
    await db.update(campaignRecipients).set({ status: "SENT", sentAt: new Date() }).where(eq(campaignRecipients.id, recipient.id));
    return "SENT";
  }

  const { canSendWhatsApp, listWhatsAppConversations, phoneForStorage, sendConversationMessage } = await import("./whatsapp/service");
  const allowed = await canSendWhatsApp(target, "MARKETING");
  if (!allowed.allowed) {
    await db.update(campaignRecipients).set({ status: "SKIPPED", error: allowed.reason ?? "WhatsApp consent missing" }).where(eq(campaignRecipients.id, recipient.id));
    return "SKIPPED";
  }
  const phone = phoneForStorage(target);
  const conversation = (await listWhatsAppConversations({ limit: 300 })).find((c) => c.phone === phone);
  if (!conversation) {
    await db.update(campaignRecipients).set({ status: "SKIPPED", error: "No WhatsApp conversation exists for this customer." }).where(eq(campaignRecipients.id, recipient.id));
    return "SKIPPED";
  }
  const templateName = campaign.templateKey;
  if (!templateName) {
    await db.update(campaignRecipients).set({ status: "FAILED", error: "WhatsApp campaigns require an approved template." }).where(eq(campaignRecipients.id, recipient.id));
    return "FAILED";
  }
  const [template] = await db.select().from(whatsappTemplates).where(and(eq(whatsappTemplates.name, templateName), eq(whatsappTemplates.status, "APPROVED"))).limit(1);
  if (!template) {
    await db.update(campaignRecipients).set({ status: "FAILED", error: "WhatsApp template is not approved or synced." }).where(eq(campaignRecipients.id, recipient.id));
    return "FAILED";
  }
  const body = campaign.body.replaceAll("{{unsubscribe}}", unsubscribe ?? "");
  try {
    await sendConversationMessage({ conversationId: conversation.id, kind: "MARKETING", template: { name: template.name, language: template.language, bodyParameters: [body], category: template.category }, allowOutsideWindow: true, campaignRecipientId: recipient.id });
    await db.update(campaignRecipients).set({ status: "SENT", sentAt: new Date() }).where(eq(campaignRecipients.id, recipient.id));
    return "SENT";
  } catch (e) {
    await db.update(campaignRecipients).set({ status: "FAILED", error: e instanceof Error ? e.message.slice(0, 400) : "WhatsApp send failed" }).where(eq(campaignRecipients.id, recipient.id));
    return "FAILED";
  }
}

export async function dispatchCampaign(campaignId: string, actor: SessionUser | null): Promise<{ sent: number; failed: number; skipped: number }> {
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId)).limit(1);
  if (!campaign) throw new NotFoundError("Campaign not found.", "CAMPAIGN_NOT_FOUND");
  const pending = await db.select({ id: campaignRecipients.id }).from(campaignRecipients).where(and(eq(campaignRecipients.campaignId, campaignId), eq(campaignRecipients.status, "PENDING"))).limit(1000);
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const row of pending) {
    const result = await deliverCampaignRecipient({ campaignId, recipientId: row.id }, actor?.id ?? null);
    if (result === "SENT") sent++;
    else if (result === "FAILED") failed++;
    else skipped++;
  }
  const remaining = await db.select({ c: count() }).from(campaignRecipients).where(and(eq(campaignRecipients.campaignId, campaignId), eq(campaignRecipients.status, "PENDING")));
  if (Number(remaining[0]?.c ?? 0) === 0) {
    await db.update(campaigns).set({ status: "COMPLETED", completedAt: new Date(), metrics: { sent, delivered: 0, failed, clicks: 0, conversions: 0 } }).where(eq(campaigns.id, campaignId));
  }
  return { sent, failed, skipped };
}

export async function getCampaignPerformance(campaignId: string) {
  const [campaign] = await db.select().from(campaigns).where(eq(campaigns.id, campaignId)).limit(1);
  if (!campaign) throw new NotFoundError("Campaign not found.", "CAMPAIGN_NOT_FOUND");
  const rows = await db.select({ status: campaignRecipients.status, c: count() }).from(campaignRecipients).where(eq(campaignRecipients.campaignId, campaignId)).groupBy(campaignRecipients.status);
  const counts = Object.fromEntries(rows.map((r) => [r.status, Number(r.c)]));
  const conversions = counts.CONVERTED ?? 0;
  const sent = (counts.SENT ?? 0) + (counts.CLICKED ?? 0) + conversions;
  return { campaign, counts, sent, conversions, conversionRateBps: sent ? Math.round((conversions / sent) * 10_000) : 0, revenue: campaign.metrics.conversions ?? 0 };
}

/* ────────────────────────── Abandoned cart recovery ────────────────────────── */

export async function detectAbandonedCarts(): Promise<{ detected: number }> {
  const settings = await getSetting("crm");
  const cutoff = new Date(Date.now() - settings.abandonedCartDelayMinutes * 60_000);
  const rows = await db.execute(sql`
    select c.id, c.user_id,
           coalesce(u.email, c.guest_email) as email,
           coalesce(u.phone, c.guest_phone) as phone
    from carts c
    left join users u on u.id = c.user_id
    left join customer_profiles cp on cp.user_id = u.id
    where c.status = 'ACTIVE' and c.updated_at <= ${cutoff}
      and exists (select 1 from cart_items ci where ci.cart_id = c.id)
      and not exists (select 1 from abandoned_carts a where a.cart_id = c.id and a.status in ('PENDING','NOTIFIED'))
      and (
        (c.user_id is not null and (cp.marketing_opt_in = true or cp.whatsapp_opt_in = true))
        or (c.user_id is null and (c.recovery_email_opt_in = true or c.recovery_whatsapp_opt_in = true))
      )
      and (coalesce(u.email, c.guest_email) is not null or coalesce(u.phone, c.guest_phone) is not null)
    order by c.updated_at asc
    limit 500
  `);
  const cartsFound = ((rows as unknown as { rows?: { id: string; user_id: string | null; email: string; phone: string | null }[] }).rows ?? (rows as unknown as { id: string; user_id: string | null; email: string; phone: string | null }[]));
  let detected = 0;
  for (const cart of cartsFound) {
    await db.insert(abandonedCarts).values({ cartId: cart.id, userId: cart.user_id, email: cart.email, phone: cart.phone, status: "PENDING", recoveryTokenHash: sha256(randomToken(24)) }).onConflictDoNothing();
    detected++;
  }
  return { detected };
}

export async function sendCartRecoveryReminders(actorId: string | null = null): Promise<{ sent: number; skipped: number; stopped: number }> {
  const settings = await getSetting("crm");
  const active = await db.select().from(abandonedCarts).where(inArray(abandonedCarts.status, ["PENDING", "NOTIFIED"])).limit(500);
  let sent = 0;
  let skipped = 0;
  let stopped = 0;
  for (const cart of active) {
    const ageHours = (Date.now() - cart.createdAt.getTime()) / 3_600_000;
    if (ageHours > settings.abandonedCartExpiryHours) {
      await db.update(abandonedCarts).set({ status: "EXPIRED", updatedAt: new Date() }).where(eq(abandonedCarts.id, cart.id));
      stopped++;
      continue;
    }
    const [cartRow] = await db.select({ status: carts.status }).from(carts).where(eq(carts.id, cart.cartId)).limit(1);
    if (!cartRow || cartRow.status !== "ACTIVE") {
      await db.update(abandonedCarts).set({ status: "RECOVERED", recoveredAt: new Date(), updatedAt: new Date() }).where(eq(abandonedCarts.id, cart.id));
      stopped++;
      continue;
    }
    if (cart.lastNotifiedAt && Date.now() - cart.lastNotifiedAt.getTime() < settings.frequencyCapHours * 3_600_000) { skipped++; continue; }
    const reminders = await db.select({ c: count() }).from(cartRecoveryEvents).where(eq(cartRecoveryEvents.abandonedCartId, cart.id));
    if (Number(reminders[0]?.c ?? 0) >= settings.maxRecoveryMessages) { skipped++; continue; }
    const token = randomToken(24);
    const tokenHash = sha256(token);
    const url = `${env.appUrl}/api/cart/recover?token=${encodeURIComponent(token)}`;
    const rule = (await db.select().from(campaignAutomationRules).where(and(eq(campaignAutomationRules.trigger, "ABANDONED_CART"), eq(campaignAutomationRules.isActive, true))).limit(1))[0];
    const [cartConsent] = await db.select({
      userId: carts.userId,
      recoveryEmailOptIn: carts.recoveryEmailOptIn,
      recoveryWhatsappOptIn: carts.recoveryWhatsappOptIn,
      marketingOptIn: customerProfiles.marketingOptIn,
    }).from(carts).leftJoin(customerProfiles, eq(customerProfiles.userId, carts.userId)).where(eq(carts.id, cart.cartId)).limit(1);
    const emailAllowed = cart.userId ? Boolean(cartConsent?.marketingOptIn) : Boolean(cartConsent?.recoveryEmailOptIn);
    const channel = rule?.channel ?? (cart.email && emailAllowed ? "EMAIL" : cart.phone ? "WHATSAPP" : "EMAIL");
    let delivered = false;
    let error: string | null = null;
    if (channel === "EMAIL" && cart.email && emailAllowed) {
      await queueNotification({ template: "crm_message", recipient: cart.email, userId: cart.userId, payload: { name: "there", subject: rule?.subject ?? "You left something in your AVALON cart", message: rule?.body ?? "Your selected items are still in your cart. Return when you are ready — stock is only reserved after checkout.", url, ctaLabel: "Return to my cart" }, dedupeKey: `recovery:${cart.id}:${tokenHash}` });
      delivered = true;
    } else if (channel === "WHATSAPP" && cart.phone && (cart.userId || cartConsent?.recoveryWhatsappOptIn)) {
      const { canSendWhatsApp, listWhatsAppConversations, phoneForStorage, sendConversationMessage } = await import("./whatsapp/service");
      const allowed = await canSendWhatsApp(cart.phone, "MARKETING");
      if (allowed.allowed) {
        const phone = phoneForStorage(cart.phone);
        const conversation = (await listWhatsAppConversations({ limit: 300 })).find((c) => c.phone === phone);
        const templateName = rule?.templateKey;
        const [template] = templateName ? await db.select().from(whatsappTemplates).where(and(eq(whatsappTemplates.name, templateName), eq(whatsappTemplates.status, "APPROVED"))).limit(1) : [];
        if (conversation && template) {
          try {
            await sendConversationMessage({ conversationId: conversation.id, kind: "MARKETING", template: { name: template.name, language: template.language, bodyParameters: [rule?.body ?? "Your AVALON cart is waiting."], category: template.category }, allowOutsideWindow: true });
            delivered = true;
          } catch (e) {
            error = e instanceof Error ? e.message.slice(0, 300) : "send failed";
          }
        } else error = "No approved WhatsApp template or existing conversation.";
      } else error = allowed.reason ?? "WhatsApp marketing consent missing.";
    }
    if (delivered) {
      await db.insert(cartRecoveryEvents).values({ abandonedCartId: cart.id, token: tokenHash, channel, ruleId: rule?.id ?? null, recipient: channel === "EMAIL" ? cart.email ?? "" : cart.phone ?? "", status: "SENT" });
      await db.update(abandonedCarts).set({ status: "NOTIFIED", lastNotifiedAt: new Date(), recoveryTokenHash: tokenHash, updatedAt: new Date() }).where(eq(abandonedCarts.id, cart.id));
      sent++;
    } else {
      skipped++;
      error = error ?? (!emailAllowed && channel === "EMAIL" ? "Recovery email consent is not recorded." : "No consented recovery channel is available.");
      await audit({ actorId, action: "crm.recovery_skipped", entityType: "abandoned_cart", entityId: cart.id, metadata: { reason: error } });
    }
  }
  return { sent, skipped, stopped };
}

export async function trackRecoveryToken(token: string, event: "CLICKED" | "CONVERTED", orderId?: string | null) {
  const tokenHash = sha256(token);
  const [row] = await db.select().from(cartRecoveryEvents).where(sql`${cartRecoveryEvents.token} in (${tokenHash}, ${token})`).limit(1);
  if (!row) return null;
  const now = new Date();
  if (event === "CLICKED" && row.status === "SENT") {
    await db.update(cartRecoveryEvents).set({ status: "CLICKED", clickedAt: now }).where(eq(cartRecoveryEvents.id, row.id));
  } else if (event === "CONVERTED" && row.status !== "CONVERTED") {
    await db.update(cartRecoveryEvents).set({ status: "CONVERTED", convertedAt: now, orderId: orderId ?? null }).where(eq(cartRecoveryEvents.id, row.id));
    await db.update(abandonedCarts).set({ status: "RECOVERED", recoveredAt: now, updatedAt: now }).where(eq(abandonedCarts.id, row.abandonedCartId));
  }
  return row;
}

export async function markCartRecovered(cartId: string, orderId: string, tx: DbOrTx = db) {
  const [abandoned] = await tx.select().from(abandonedCarts).where(and(eq(abandonedCarts.cartId, cartId), inArray(abandonedCarts.status, ["PENDING", "NOTIFIED"]))).limit(1);
  if (!abandoned) return;
  await tx.update(abandonedCarts).set({ status: "RECOVERED", recoveredAt: new Date(), updatedAt: new Date() }).where(eq(abandonedCarts.id, abandoned.id));
  await tx.update(cartRecoveryEvents).set({ status: "CONVERTED", convertedAt: new Date(), orderId }).where(and(eq(cartRecoveryEvents.abandonedCartId, abandoned.id), inArray(cartRecoveryEvents.status, ["SENT", "CLICKED"])));
}

export async function getRecoveryAnalytics() {
  const [rows, revenueRows, abandonedRows] = await Promise.all([
    db.select({ status: cartRecoveryEvents.status, c: count() }).from(cartRecoveryEvents).groupBy(cartRecoveryEvents.status),
    db
      .select({
        channel: cartRecoveryEvents.channel,
        revenue: sql<number>`coalesce(sum(coalesce(${orders.baseTotal}, ${orders.total})), 0)::bigint`,
        orders: sql<number>`count(distinct ${orders.id})::int`,
      })
      .from(cartRecoveryEvents)
      .innerJoin(orders, eq(orders.id, cartRecoveryEvents.orderId))
      .where(and(eq(cartRecoveryEvents.status, "CONVERTED"), sql`${orders.status} not in ('CANCELLED','REFUNDED')`))
      .groupBy(cartRecoveryEvents.channel),
    db.select({ status: abandonedCarts.status, c: count() }).from(abandonedCarts).groupBy(abandonedCarts.status),
  ]);
  const counts = Object.fromEntries(rows.map((r) => [r.status, Number(r.c)]));
  const sent = (counts.SENT ?? 0) + (counts.CLICKED ?? 0) + (counts.CONVERTED ?? 0);
  const conversions = counts.CONVERTED ?? 0;
  const recoveredRevenue = revenueRows.reduce((sum, row) => sum + Number(row.revenue), 0);
  return {
    counts,
    sent,
    clicks: counts.CLICKED ?? 0,
    conversions,
    conversionRateBps: sent ? Math.round((conversions / sent) * 10_000) : 0,
    recoveredRevenue,
    recoveredRevenueByChannel: revenueRows.map((row) => ({ channel: row.channel, revenue: Number(row.revenue), orders: Number(row.orders) })),
    abandoned: Object.fromEntries(abandonedRows.map((r) => [r.status, Number(r.c)])),
  };
}

/* ─────────────────────────── Automation runner ─────────────────────────── */

async function ruleRecipientIds(rule: typeof campaignAutomationRules.$inferSelect): Promise<{ userId: string; email: string; phone: string | null }[]> {
  const config = (rule.config ?? {}) as Record<string, unknown>;
  if (rule.trigger === "REACTIVATION") {
    const days = Number(config.days ?? 90);
    const rows = await db.select({ userId: users.id, email: users.email, phone: users.phone }).from(users).innerJoin(customerMetrics, eq(customerMetrics.userId, users.id)).where(lte(customerMetrics.lastOrderAt, new Date(Date.now() - days * 86_400_000))).limit(2000);
    return rows;
  }
  if (rule.trigger === "BIRTHDAY") {
    const rows = await db.execute(sql`select u.id as "userId", u.email, u.phone from users u join customer_profiles p on p.user_id = u.id where p.date_of_birth is not null and extract(month from p.date_of_birth) = extract(month from now()) and extract(day from p.date_of_birth) = extract(day from now()) and u.deleted_at is null limit 2000`);
    return ((rows as unknown as { rows?: { userId: string; email: string; phone: string | null }[] }).rows ?? (rows as unknown as { userId: string; email: string; phone: string | null }[]));
  }
  if (rule.trigger === "ANNIVERSARY") {
    const rows = await db.execute(sql`select u.id as "userId", u.email, u.phone from users u join customer_metrics m on m.user_id = u.id where m.first_order_at is not null and extract(month from m.first_order_at) = extract(month from now()) and extract(day from m.first_order_at) = extract(day from now()) and u.deleted_at is null limit 2000`);
    return ((rows as unknown as { rows?: { userId: string; email: string; phone: string | null }[] }).rows ?? (rows as unknown as { userId: string; email: string; phone: string | null }[]));
  }
  if (rule.trigger === "REPEAT_PURCHASE") {
    const rows = await db.select({ userId: users.id, email: users.email, phone: users.phone, last: customerMetrics.lastOrderAt, avg: customerMetrics.averageDaysBetweenOrders }).from(users).innerJoin(customerMetrics, eq(customerMetrics.userId, users.id)).where(and(isNotNull(customerMetrics.averageDaysBetweenOrders), sql`${customerMetrics.lastOrderAt} + (${customerMetrics.averageDaysBetweenOrders} || ' days')::interval <= now()`)).limit(2000);
    return rows.map((r) => ({ userId: r.userId, email: r.email, phone: r.phone }));
  }
  if (rule.trigger === "WHOLESALE") {
    const rows = await db.select({ userId: users.id, email: users.email, phone: users.phone }).from(users).innerJoin(customerProfiles, eq(customerProfiles.userId, users.id)).where(eq(customerProfiles.wholesaleStatus, "APPROVED")).limit(2000);
    return rows;
  }
  if (rule.trigger === "POST_PURCHASE") {
    const delayMs = rule.delayMinutes * 60_000;
    const rows = await db.select({ userId: users.id, email: users.email, phone: users.phone }).from(orders).innerJoin(users, eq(users.id, orders.userId)).where(and(isNotNull(orders.paidAt), lte(orders.paidAt, new Date(Date.now() - delayMs)), gte(orders.paidAt, new Date(Date.now() - Math.max(delayMs + 86_400_000, 7 * 86_400_000))), sql`${users.deletedAt} is null`)).limit(2000);
    return rows;
  }
  if (rule.trigger === "WARRANTY") {
    const days = Number(config.remindBeforeDays ?? 30);
    const rows = await db.execute(sql`
      select distinct u.id as "userId", u.email, u.phone
      from orders o join users u on u.id = o.user_id
      join order_items oi on oi.order_id = o.id
      where oi.warranty_months > 0 and o.paid_at is not null and u.deleted_at is null
        and (o.paid_at + (oi.warranty_months || ' months')::interval) between now() and now() + (${days} || ' days')::interval
      limit 2000
    `);
    return ((rows as unknown as { rows?: { userId: string; email: string; phone: string | null }[] }).rows ?? (rows as unknown as { userId: string; email: string; phone: string | null }[]));
  }
  return [];
}

type AutomationRecipient = { userId: string; email: string; phone: string | null };

/** One logical send per rule, recipient and cooldown bucket. */
function automationBucket(rule: typeof campaignAutomationRules.$inferSelect, now = new Date()): string {
  if (rule.trigger === "BIRTHDAY" || rule.trigger === "ANNIVERSARY") return `year-${now.getUTCFullYear()}`;
  const hours = rule.cooldownHours > 0 ? rule.cooldownHours : 24;
  return `window-${Math.floor(now.getTime() / (hours * 3_600_000))}`;
}

async function applyAutomationSegment(rule: typeof campaignAutomationRules.$inferSelect, recipients: AutomationRecipient[]): Promise<AutomationRecipient[]> {
  if (!rule.segmentId) return recipients;
  const [segment] = await db.select({ definition: customerSegments.definition }).from(customerSegments).where(eq(customerSegments.id, rule.segmentId)).limit(1);
  if (!segment) return [];
  const allowed = new Set(await resolveSegmentCustomerIds((segment.definition ?? {}) as SegmentDefinition, 20_000));
  return recipients.filter((recipient) => allowed.has(recipient.userId));
}

/** True when the recipient already received this rule in the rolling cooldown or reached its lifetime cap. */
async function automationAlreadyHandled(
  conn: DbOrTx,
  rule: typeof campaignAutomationRules.$inferSelect,
  recipient: AutomationRecipient,
  dedupeKey: string,
): Promise<boolean> {
  const [existing] = await conn.select({ id: campaignRecipients.id }).from(campaignRecipients).where(eq(campaignRecipients.dedupeKey, dedupeKey)).limit(1);
  if (existing) return true;
  const [stats] = await conn
    .select({
      sent: sql<number>`count(*) filter (where ${campaignRecipients.status} in ('SENT','CLICKED','CONVERTED'))::int`,
      lastSentAt: sql<Date | null>`max(${campaignRecipients.sentAt}) filter (where ${campaignRecipients.status} in ('SENT','CLICKED','CONVERTED'))`,
    })
    .from(campaignRecipients)
    .innerJoin(campaigns, eq(campaigns.id, campaignRecipients.campaignId))
    .where(and(eq(campaigns.ruleId, rule.id), eq(campaignRecipients.userId, recipient.userId)));
  if (Number(stats?.sent ?? 0) >= rule.maxPerCustomer) return true;
  if (rule.cooldownHours > 0 && stats?.lastSentAt) {
    const elapsed = Date.now() - new Date(stats.lastSentAt).getTime();
    if (elapsed < rule.cooldownHours * 3_600_000) return true;
  }
  return false;
}

/**
 * Executes active automation rules. A rule row lock and a per-recipient dedupe key make repeated
 * or overlapping cron runs safe: a recipient is evaluated once per cooldown bucket and one
 * campaign is created per rule run, not one campaign per recipient.
 */
export async function runMarketingAutomation(actorId: string | null = null): Promise<{ rules: number; queued: number; failed: number }> {
  const rules = await db.select().from(campaignAutomationRules).where(eq(campaignAutomationRules.isActive, true)).limit(100);
  let queued = 0;
  let failed = 0;
  for (const rule of rules) {
    const [run] = await db.insert(campaignRuns).values({ ruleId: rule.id, status: "RUNNING" }).returning();
    try {
      const recipients = await applyAutomationSegment(rule, await ruleRecipientIds(rule));
      const uniqueRecipients = [...new Map(recipients.map((recipient) => [recipient.userId, recipient])).values()];
      const bucket = automationBucket(rule);
      const pending: { recipient: AutomationRecipient; dedupeKey: string }[] = [];
      let campaignId: string | null = null;

      await db.transaction(async (tx) => {
        const [locked] = await tx.select({ id: campaignAutomationRules.id }).from(campaignAutomationRules).where(eq(campaignAutomationRules.id, rule.id)).for("update");
        if (!locked) return;
        for (const recipient of uniqueRecipients) {
          const dedupeKey = `rule:${rule.id}:${recipient.userId}:${bucket}`;
          if (await automationAlreadyHandled(tx, rule, recipient, dedupeKey)) continue;
          pending.push({ recipient, dedupeKey });
        }
        if (!pending.length) return;
        const [campaign] = await tx.insert(campaigns).values({
          name: `${rule.name} (${new Date().toISOString().slice(0, 10)})`,
          channel: rule.channel,
          segmentId: rule.segmentId,
          subject: rule.subject,
          body: rule.body,
          templateKey: rule.templateKey,
          trigger: rule.trigger,
          status: "SCHEDULED",
          frequencyCapHours: rule.cooldownHours,
          requireConsent: true,
          unsubscribeEnabled: true,
          createdBy: rule.createdBy,
          ruleId: rule.id,
        }).returning();
        campaignId = campaign!.id;
        for (const item of pending) {
          await tx.insert(campaignRecipients).values({
            campaignId: campaign!.id,
            userId: item.recipient.userId,
            email: item.recipient.email,
            phone: item.recipient.phone,
            status: "PENDING",
            dedupeKey: item.dedupeKey,
          }).onConflictDoNothing();
        }
      });

      let sent = 0;
      let skipped = 0;
      let messageFailures = 0;
      if (campaignId) {
        const recipientRows = await db.select().from(campaignRecipients).where(and(eq(campaignRecipients.campaignId, campaignId), eq(campaignRecipients.status, "PENDING")));
        for (const recipient of recipientRows) {
          const result = await deliverCampaignRecipient({ campaignId, recipientId: recipient.id, ruleId: rule.id }, actorId);
          if (result === "SENT") sent++;
          else if (result === "FAILED") messageFailures++;
          else skipped++;
        }
        const [remaining] = await db.select({ n: count() }).from(campaignRecipients).where(and(eq(campaignRecipients.campaignId, campaignId), eq(campaignRecipients.status, "PENDING")));
        if (Number(remaining?.n ?? 0) === 0) {
          await db.update(campaigns).set({ status: "COMPLETED", completedAt: new Date(), metrics: { sent, delivered: 0, failed: messageFailures, clicks: 0, conversions: 0 } }).where(eq(campaigns.id, campaignId));
        }
      }
      queued += sent;
      if (messageFailures) failed++;
      await db.update(campaignRuns).set({ status: "COMPLETED", campaignId, eligible: uniqueRecipients.length, sent, skipped, failed: messageFailures, completedAt: new Date() }).where(eq(campaignRuns.id, run!.id));
      await db.update(campaignAutomationRules).set({ lastRunAt: new Date() }).where(eq(campaignAutomationRules.id, rule.id));
    } catch (e) {
      failed++;
      await db.update(campaignRuns).set({ status: "FAILED", error: e instanceof Error ? e.message.slice(0, 400) : "Automation failed", completedAt: new Date() }).where(eq(campaignRuns.id, run!.id));
    }
  }
  await audit({ actorId, action: "crm.automation_ran", entityType: "campaign_automation_rule", entityId: null, metadata: { rules: rules.length, sent: queued, failed } });
  return { rules: rules.length, queued, failed };
}

export { count, sql, gte, lte, and, eq, isNull, desc, asc };

/** Queues and delivers campaigns whose scheduled time has arrived. Cron-safe and idempotent. */
export async function dispatchDueCampaigns(actorId: string | null = null): Promise<{ due: number; sent: number; failed: number; skipped: number }> {
  const due = await db
    .select({ id: campaigns.id })
    .from(campaigns)
    .where(and(eq(campaigns.status, "SCHEDULED"), isNotNull(campaigns.scheduledAt), lte(campaigns.scheduledAt, new Date())))
    .limit(20);
  let sent = 0;
  let failed = 0;
  let skipped = 0;
  for (const campaign of due) {
    await queueCampaign(campaign.id, null);
    const result = await dispatchCampaign(campaign.id, null);
    sent += result.sent;
    failed += result.failed;
    skipped += result.skipped;
  }
  if (due.length) await audit({ actorId, action: "crm.scheduled_campaigns_dispatched", entityType: "campaign", entityId: null, metadata: { due: due.length, sent, failed, skipped } });
  return { due: due.length, sent, failed, skipped };
}
