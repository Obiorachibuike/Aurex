import { and, desc, eq, gte, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  aiRecommendations,
  inventory,
  orderItems,
  orders,
  payments,
  priceHistory,
  pricingRecommendations,
  productVariants,
  refunds,
  riskAssessments,
  salesForecasts,
  supplierProducts,
  suppliers,
  users,
} from "@/db/schema";
import { AppError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { hasPermission, type SessionUser } from "./../auth";
import { audit } from "./../audit";
import { getBranchScope } from "./../locations";
import { createPurchaseOrder } from "./../procurement";
import { getBaseCurrency } from "./../currency";
import { formatMoney } from "@/lib/utils";

const DAY = 86_400_000;
const LAGOS_FORMATTER = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos", year: "numeric", month: "2-digit", day: "2-digit" });
function lagosDayKey(date: Date): string {
  const parts = LAGOS_FORMATTER.formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}`;
}
function lagosWeekday(date: Date): number {
  return new Date(`${lagosDayKey(date)}T12:00:00Z`).getUTCDay();
}
const average = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);
function stddev(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = average(values);
  return Math.sqrt(average(values.map((v) => (v - mean) ** 2)));
}
function slope(values: number[]): number {
  if (values.length < 2) return 0;
  const n = values.length;
  const xMean = (n - 1) / 2;
  const yMean = average(values);
  let numerator = 0;
  let denominator = 0;
  for (let i = 0; i < n; i++) {
    numerator += (i - xMean) * (values[i]! - yMean);
    denominator += (i - xMean) ** 2;
  }
  return denominator ? numerator / denominator : 0;
}

export const aiForecastSchema = z.object({ horizonDays: z.number().int().min(7).max(180).default(30), sampleDays: z.number().int().min(28).max(365).default(120), reviewDays: z.number().int().min(1).max(90).default(14), limit: z.number().int().min(1).max(200).default(60) });

/**
 * Statistical-first replenishment advisor. It exposes its assumptions, uncertainty and data
 * limitations, and only creates a pending recommendation — never a purchase order on its own.
 */
export async function generateInventoryAdvice(raw: unknown, actor: SessionUser) {
  if (!hasPermission(actor, "ai.manage") && !hasPermission(actor, "ai.analyst") && !hasPermission(actor, "ai.view") && !hasPermission(actor, "inventory.manage")) throw new ForbiddenError();
  const input = aiForecastSchema.parse(raw ?? {});
  const now = new Date();
  const since = new Date(now.getTime() - input.sampleDays * DAY);
  const variantId = sql.raw('"product_variants"."id"');
  const variants = await db
    .select({
      id: productVariants.id,
      sku: productVariants.sku,
      costPrice: productVariants.costPrice,
      productName: sql<string>`p.name`,
      onHand: sql<number>`coalesce(${inventory.onHand}, 0)::int`,
      reserved: sql<number>`coalesce(${inventory.reserved}, 0)::int`,
      reorderPoint: sql<number>`coalesce(${inventory.lowStockThreshold}, 5)::int`,
      reorderQuantity: sql<number>`coalesce(${inventory.reorderQuantity}, 20)::int`,
      leadTimeDays: sql<number | null>`(select rr.lead_time_days from reorder_rules rr where rr.variant_id = ${variantId} and rr.is_active = true order by rr.updated_at desc limit 1)`,
      supplierLeadTime: sql<number | null>`(select coalesce(sp.lead_time_days, s.lead_time_days) from supplier_products sp join suppliers s on s.id = sp.supplier_id where sp.variant_id = ${variantId} order by sp.is_preferred desc limit 1)`,
    })
    .from(productVariants)
    .innerJoin(sql`products p`, sql`p.id = ${productVariants.productId} and p.deleted_at is null and p.status = 'ACTIVE'`)
    .leftJoin(inventory, eq(inventory.variantId, productVariants.id))
    .where(and(sql`${productVariants.deletedAt} is null`, eq(productVariants.isActive, true)))
    .limit(500);

  const dailyRows = await db
    .select({
      variantId: orderItems.variantId,
      day: sql<string>`to_char(${orders.paidAt} at time zone 'Africa/Lagos', 'YYYY-MM-DD')`,
      quantity: sql<number>`sum(${orderItems.quantity})::int`,
    })
    .from(orderItems)
    .innerJoin(orders, eq(orders.id, orderItems.orderId))
    .where(and(isNotNull(orders.paidAt), gte(orders.paidAt, since), sql`${orders.status} not in ('CANCELLED','REFUNDED')`))
    .groupBy(orderItems.variantId, sql`to_char(${orders.paidAt} at time zone 'Africa/Lagos', 'YYYY-MM-DD')`)
    .limit(100_000);
  const byVariant = new Map<string, Map<string, number>>();
  for (const row of dailyRows) {
    if (!row.variantId) continue;
    const map = byVariant.get(row.variantId) ?? new Map<string, number>();
    map.set(row.day, (map.get(row.day) ?? 0) + Number(row.quantity));
    byVariant.set(row.variantId, map);
  }
  const openPoRows = await db.execute(sql`
    select poi.variant_id as "variantId", coalesce(sum(poi.quantity_ordered - poi.quantity_received - poi.quantity_damaged), 0)::int as "onOrder"
    from purchase_order_items poi join purchase_orders po on po.id = poi.purchase_order_id
    where po.status in ('SUBMITTED','APPROVED','PARTIALLY_RECEIVED') group by poi.variant_id
  `);
  const onOrderMap = new Map<string, number>();
  for (const row of ((openPoRows as unknown as { rows?: { variantId: string; onOrder: number }[] }).rows ?? (openPoRows as unknown as { variantId: string; onOrder: number }[]))) onOrderMap.set(row.variantId, Number(row.onOrder));

  const created: (typeof aiRecommendations.$inferSelect)[] = [];
  for (const variant of variants) {
    const map = byVariant.get(variant.id) ?? new Map<string, number>();
    const series: number[] = [];
    const recent: number[] = [];
    const weekdayBuckets = new Map<number, number[]>();
    for (let i = input.sampleDays - 1; i >= 0; i--) {
      const date = new Date(now.getTime() - i * DAY);
      const key = lagosDayKey(date);
      const qty = map.get(key) ?? 0;
      series.push(qty);
      if (i < 28) recent.push(qty);
      const weekday = lagosWeekday(date);
      const bucket = weekdayBuckets.get(weekday) ?? [];
      bucket.push(qty);
      weekdayBuckets.set(weekday, bucket);
    }
    const unitsSold = series.reduce((a, b) => a + b, 0);
    const activeDays = series.filter((q) => q > 0).length;
    if (unitsSold === 0 && variant.onHand - variant.reserved > variant.reorderPoint) continue;
    const overallDaily = unitsSold / input.sampleDays;
    const recentDaily = average(recent);
    const blendedDaily = unitsSold > 0 ? recentDaily * 0.55 + overallDaily * 0.45 : 0;
    const weekdayAverages = Array.from({ length: 7 }, (_, day) => average(weekdayBuckets.get(day) ?? []));
    const overallMean = average(series);
    const weeklySeasonality = overallMean > 0 ? weekdayAverages.map((v) => Math.max(0.5, Math.min(1.8, v / overallMean))) : weekdayAverages.map(() => 1);
    let forecastUnits = 0;
    for (let i = 1; i <= input.horizonDays; i++) {
      const date = new Date(now.getTime() + i * DAY);
      const seasonal = weeklySeasonality[lagosWeekday(date)] ?? 1;
      forecastUnits += Math.max(0, (blendedDaily + slope(series) * i) * seasonal);
    }
    forecastUnits = Math.round(forecastUnits);
    const leadTime = variant.leadTimeDays ?? variant.supplierLeadTime ?? 7;
    const available = Math.max(0, variant.onHand - variant.reserved);
    const onOrder = onOrderMap.get(variant.id) ?? 0;
    const safetyStock = variant.reorderPoint;
    const demandDuringLead = Math.max(0, (blendedDaily + slope(series) * leadTime) * leadTime * (weeklySeasonality[lagosWeekday(now)] ?? 1));
    const variability = stddev(series);
    const uncertaintyUnits = Math.round(variability * Math.sqrt(Math.max(1, leadTime + input.reviewDays)));
    const netNeed = demandDuringLead + safetyStock + uncertaintyUnits - available - onOrder;
    const recommendedQuantity = netNeed > 0 ? Math.max(variant.reorderQuantity, Math.ceil(netNeed)) : 0;
    const daysOfCover = blendedDaily > 0 ? available / blendedDaily : null;
    const stockoutRisk = available <= 0 || (daysOfCover != null && daysOfCover <= leadTime);
    const confidenceBps = Math.max(500, Math.min(9500, Math.round((activeDays / Math.min(input.sampleDays, 60)) * 6500 + (unitsSold >= 20 ? 1500 : 0) + (activeDays >= 28 ? 1000 : 0))));
    const assumptions = `Weighted daily demand (${recentDaily.toFixed(2)} recent/day, ${overallDaily.toFixed(2)} over ${input.sampleDays} days), weekly seasonality, linear trend and a ${leadTime}-day lead time. Safety stock uses the reorder threshold (${safetyStock}).`;
    const uncertainty = `Forecast demand ${forecastUnits} unit(s) over ${input.horizonDays} days; uncertainty band ±${uncertaintyUnits} unit(s) around lead-time need. ${activeDays} selling day(s), ${unitsSold} unit(s) observed.`;
    const limitations = "Statistical estimate only: promotions, holidays, supplier delays and unrecorded stockouts can change demand. Review before creating a purchase order.";
    const [rec] = await db
      .insert(aiRecommendations)
      .values({
        domain: "INVENTORY",
        kind: "REPLENISHMENT",
        entityType: "product_variant",
        entityId: variant.id,
        title: stockoutRisk ? `Stockout risk: ${variant.productName}` : `Replenishment review: ${variant.productName}`,
        summary: `${available} available, ${onOrder} on order. ${recommendedQuantity > 0 ? `Suggested purchase quantity ${recommendedQuantity}.` : "No purchase is currently suggested."}`,
        recommendation: { sku: variant.sku, available, onOrder, leadTimeDays: leadTime, forecastUnits, recommendedQuantity, daysOfCover: daysOfCover == null ? null : Math.round(daysOfCover * 10) / 10, stockoutRisk, assumptions, uncertainty, limitations, reviewDays: input.reviewDays, sampleDays: input.sampleDays },
        confidenceBps,
        status: "PENDING",
        createdBy: actor.id,
        expiresAt: new Date(now.getTime() + 14 * DAY),
      })
      .returning();
    created.push(rec!);
  }
  await audit({ actorId: actor.id, action: "ai.inventory_advice_generated", entityType: "ai_recommendation", entityId: null, metadata: { count: created.length, horizonDays: input.horizonDays, sampleDays: input.sampleDays } });
  return { generatedAt: now, count: created.length, recommendations: created };
}

export async function generateSalesAdvice(raw: unknown, actor: SessionUser) {
  if (!hasPermission(actor, "ai.manage") && !hasPermission(actor, "ai.analyst") && !hasPermission(actor, "ai.view")) throw new ForbiddenError();
  const input = z.object({ horizonDays: z.number().int().min(7).max(180).default(30), sampleDays: z.number().int().min(28).max(365).default(120) }).parse(raw ?? {});
  const now = new Date();
  const since = new Date(now.getTime() - (input.sampleDays - 1) * DAY);
  const scope = await getBranchScope(actor);
  const baseCurrency = await getBaseCurrency();
  const scopeFilter = scope.unrestricted ? undefined : sql`(${orders.branchId} is null or ${orders.branchId} = any(${scope.branchIds}::uuid[]))`;
  const dayExpression = sql`to_char(${orders.paidAt} at time zone 'Africa/Lagos', 'YYYY-MM-DD')`;
  // Order totals and item quantities are aggregated independently so a multi-line order is
  // counted once at its historical base-currency value, not once per item row.
  const [orderRows, unitRows] = await Promise.all([
    db
      .select({ day: sql<string>`${dayExpression}`, revenue: sql<number>`coalesce(sum(coalesce(${orders.baseTotal}, ${orders.total})), 0)::bigint` })
      .from(orders)
      .where(and(isNotNull(orders.paidAt), gte(orders.paidAt, since), sql`${orders.status} not in ('CANCELLED','REFUNDED')`, scopeFilter))
      .groupBy(dayExpression),
    db
      .select({ day: sql<string>`${dayExpression}`, units: sql<number>`coalesce(sum(oi.quantity), 0)::int` })
      .from(orders)
      .innerJoin(sql`order_items oi`, sql`oi.order_id = ${orders.id}`)
      .where(and(isNotNull(orders.paidAt), gte(orders.paidAt, since), sql`${orders.status} not in ('CANCELLED','REFUNDED')`, scopeFilter))
      .groupBy(dayExpression),
  ]);
  const revenueByDay = new Map(orderRows.map((r) => [r.day, Number(r.revenue)]));
  const unitsByDay = new Map(unitRows.map((r) => [r.day, Number(r.units)]));
  const series: number[] = [];
  const unitSeries: number[] = [];
  const weekday = new Map<number, number[]>();
  const unitWeekday = new Map<number, number[]>();
  for (let i = 0; i < input.sampleDays; i++) {
    const date = new Date(since.getTime() + i * DAY);
    const key = lagosDayKey(date);
    const revenue = revenueByDay.get(key) ?? 0;
    const units = unitsByDay.get(key) ?? 0;
    series.push(revenue);
    unitSeries.push(units);
    const wd = lagosWeekday(date);
    weekday.set(wd, [...(weekday.get(wd) ?? []), revenue]);
    unitWeekday.set(wd, [...(unitWeekday.get(wd) ?? []), units]);
  }
  const activeDays = series.filter((v) => v > 0).length;
  const trend = slope(series);
  const overall = average(series);
  const recent = average(series.slice(-28));
  const baseline = recent * 0.6 + overall * 0.4;
  const weekdayAvg = Array.from({ length: 7 }, (_, day) => average(weekday.get(day) ?? []));
  const unitWeekdayAvg = Array.from({ length: 7 }, (_, day) => average(unitWeekday.get(day) ?? []));
  const factors = overall > 0 ? weekdayAvg.map((v) => Math.max(0.5, Math.min(1.7, v / overall))) : weekdayAvg.map(() => 1);
  const unitFactors = average(unitSeries) > 0 ? unitWeekdayAvg.map((v) => Math.max(0.5, Math.min(1.7, v / average(unitSeries)))) : unitWeekdayAvg.map(() => 1);
  const unitTrend = slope(unitSeries);
  let expectedRevenue = 0;
  let expectedUnits = 0;
  for (let i = 1; i <= input.horizonDays; i++) {
    const day = new Date(now.getTime() + i * DAY);
    const wd = lagosWeekday(day);
    expectedRevenue += Math.max(0, (baseline + trend * i) * (factors[wd] ?? 1));
    expectedUnits += Math.max(0, (average(unitSeries) + unitTrend * i) * (unitFactors[wd] ?? 1));
  }
  const confidenceBps = activeDays >= 60 ? 8000 : activeDays >= 28 ? 6500 : activeDays >= 14 ? 4500 : 2000;
  const assumptions = `Base-currency revenue. Trend-aware blend of the recent 28 days (${Math.round(recent)} minor units/day) and full ${input.sampleDays}-day average (${Math.round(overall)}/day), with weekday seasonality and zero-sales days included.`;
  const limitations = "Projection is not a guarantee. Promotions, holidays, stockouts, FX movements and market changes are not fully modelled; the confidence score reflects available history.";
  const [row] = await db.insert(salesForecasts).values({ scopeType: scope.unrestricted ? "GLOBAL" : "BRANCH", scopeId: !scope.unrestricted && scope.branchIds.length === 1 ? scope.branchIds[0] ?? null : null, periodStart: new Date(now.getTime() + DAY), periodEnd: new Date(now.getTime() + input.horizonDays * DAY), expectedRevenue: Math.round(expectedRevenue), expectedUnits: Math.round(expectedUnits), confidence: confidenceBps >= 7000 ? "HIGH" : confidenceBps >= 4500 ? "MEDIUM" : "LOW", method: "TREND_WEEKDAY_BLEND_COMPLETE_CALENDAR", assumptions, payload: { baseCurrency: baseCurrency.code, limitations, confidenceBps, sampleDays: input.sampleDays, historyDays: activeDays, activeDays, branchIds: scope.branchIds }, generatedBy: actor.id }).returning();
  const [rec] = await db.insert(aiRecommendations).values({ domain: "SALES", kind: "SALES_FORECAST", title: "Sales forecast review", summary: `Expected base-currency revenue ${formatMoney(Math.round(expectedRevenue), baseCurrency.code)} and ${Math.round(expectedUnits)} units over ${input.horizonDays} days.`, recommendation: { forecastId: row!.id, expectedRevenue: Math.round(expectedRevenue), expectedUnits: Math.round(expectedUnits), horizonDays: input.horizonDays, assumptions, limitations, baseCurrency: baseCurrency.code }, confidenceBps, status: "PENDING", createdBy: actor.id }).returning();
  await audit({ actorId: actor.id, action: "ai.sales_advice_generated", entityType: "sales_forecast", entityId: row!.id, metadata: { horizonDays: input.horizonDays, sampleDays: input.sampleDays, expectedRevenue: Math.round(expectedRevenue), activeDays } });
  return { forecast: row!, recommendation: rec! };
}

export async function listAiRecommendations(filter: { domain?: string; status?: string } = {}) {
  return db
    .select({ id: aiRecommendations.id, domain: aiRecommendations.domain, kind: aiRecommendations.kind, entityType: aiRecommendations.entityType, entityId: aiRecommendations.entityId, title: aiRecommendations.title, summary: aiRecommendations.summary, recommendation: aiRecommendations.recommendation, confidenceBps: aiRecommendations.confidenceBps, status: aiRecommendations.status, decisionNote: aiRecommendations.decisionNote, createdAt: aiRecommendations.createdAt, decidedAt: aiRecommendations.decidedAt, decidedByName: users.name })
    .from(aiRecommendations)
    .leftJoin(users, eq(users.id, aiRecommendations.decidedBy))
    .where(and(filter.domain ? eq(aiRecommendations.domain, filter.domain as "INVENTORY" | "SALES" | "RISK" | "PRICING" | "CRM") : undefined, filter.status ? eq(aiRecommendations.status, filter.status as "PENDING" | "ACCEPTED" | "EDITED" | "REJECTED" | "EXPIRED") : undefined))
    .orderBy(desc(aiRecommendations.createdAt))
    .limit(300);
}

export async function decideAiRecommendation(id: string, actor: SessionUser, input: { decision: "ACCEPTED" | "EDITED" | "REJECTED"; note?: string; editedQuantity?: number; createDraftPurchase?: boolean }) {
  if (!hasPermission(actor, "ai.manage") && !hasPermission(actor, "ai.analyst") && !hasPermission(actor, "inventory.manage")) throw new ForbiddenError();
  const [rec] = await db.select().from(aiRecommendations).where(eq(aiRecommendations.id, id)).limit(1);
  if (!rec) throw new NotFoundError("Recommendation not found.", "AI_RECOMMENDATION_NOT_FOUND");
  if (rec.status !== "PENDING") throw new AppError("This recommendation has already been decided.", "AI_RECOMMENDATION_DECIDED", 409);
  const payload = rec.recommendation as Record<string, unknown>;
  const edited = input.decision === "EDITED";
  if (edited && (!Number.isInteger(input.editedQuantity) || (input.editedQuantity ?? 0) < 0)) throw new AppError("Enter the edited quantity as a whole number.", "AI_EDIT_INVALID", 400);
  let purchaseOrderId: string | null = null;
  if (input.createDraftPurchase && (input.decision === "ACCEPTED" || edited) && rec.domain === "INVENTORY") {
    if (!hasPermission(actor, "procurement.manage") && !hasPermission(actor, "suppliers.create")) throw new ForbiddenError("You need purchase-order permission to turn this into a draft.", "PROCUREMENT_FORBIDDEN");
    const quantity = edited ? input.editedQuantity! : Number(payload.recommendedQuantity ?? 0);
    if (quantity <= 0) throw new AppError("This recommendation does not suggest a purchase quantity.", "AI_NO_PURCHASE_QUANTITY", 409);
    if (!rec.entityId) throw new AppError("This recommendation is not linked to a product variant.", "AI_RECOMMENDATION_TARGET_MISSING", 409);
    const [preferred] = await db.select({ supplierId: supplierProducts.supplierId, unitCost: supplierProducts.unitCost, supplierName: suppliers.name }).from(supplierProducts).innerJoin(suppliers, eq(suppliers.id, supplierProducts.supplierId)).where(and(eq(supplierProducts.variantId, rec.entityId!), eq(suppliers.isActive, true))).orderBy(desc(supplierProducts.isPreferred)).limit(1);
    if (!preferred) throw new AppError("No active supplier is linked to this product. Link a supplier before creating a purchase order.", "AI_SUPPLIER_MISSING", 409);
    const po = await createPurchaseOrder({ supplierId: preferred.supplierId, lines: [{ variantId: rec.entityId, quantity: Math.max(quantity, 1), unitCost: (preferred.unitCost ?? 0) / 100 }], submit: false, notes: `Draft created from AI recommendation ${rec.id}. Review before submitting.` }, actor.id);
    purchaseOrderId = po.id;
  }
  const [row] = await db.update(aiRecommendations).set({ status: input.decision, decidedBy: actor.id, decidedAt: new Date(), decisionNote: input.note ?? null, recommendation: edited ? { ...payload, editedQuantity: input.editedQuantity } : payload }).where(eq(aiRecommendations.id, id)).returning();
  await audit({ actorId: actor.id, action: "ai.recommendation_decided", entityType: "ai_recommendation", entityId: id, metadata: { decision: input.decision, editedQuantity: input.editedQuantity ?? null, purchaseOrderId } });
  return { recommendation: row!, purchaseOrderId };
}

/* ───────────────────────────── Risk monitoring ───────────────────────────── */

export async function assessOrderRisk(orderId: string, actor: SessionUser | null = null) {
  if (!actor || (!hasPermission(actor, "orders.view") && !hasPermission(actor, "orders.manage") && !hasPermission(actor, "ai.manage") && !hasPermission(actor, "ai.analyst"))) throw new ForbiddenError();
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!order) throw new NotFoundError("Order not found.", "ORDER_NOT_FOUND");
  const signals: { code: string; detail: string; weightBps: number }[] = [];
  const add = (code: string, detail: string, weightBps: number) => signals.push({ code, detail, weightBps });
  if (order.total >= 100_000_000) add("HIGH_VALUE", `Order value ${order.currency} ${(order.total / 100).toFixed(2)} is unusually high.`, 2200);
  if (!order.userId) add("GUEST_CHECKOUT", "The order was placed without a signed-in account.", 500);
  const since = new Date(Date.now() - DAY);
  const [failed] = await db.select({ c: sql<number>`count(*)::int` }).from(payments).where(and(eq(payments.orderId, order.id), eq(payments.status, "FAILED"), gte(payments.createdAt, since)));
  if (Number(failed?.c ?? 0) >= 2) add("REPEATED_PAYMENT_FAILURES", `${failed!.c} payment attempt(s) failed in the last 24 hours.`, 1800);
  const [duplicateOrders] = await db.select({ c: sql<number>`count(*)::int` }).from(orders).where(and(eq(orders.phone, order.phone), gte(orders.createdAt, new Date(Date.now() - 3_600_000)), sql`${orders.id} <> ${order.id}`));
  if (Number(duplicateOrders?.c ?? 0) >= 2) add("RAPID_REPEAT_ORDERS", `${duplicateOrders!.c} other order(s) used this phone number in the last hour.`, 1600);
  if (order.userId) {
    const [refundCount] = await db.select({ c: sql<number>`count(*)::int` }).from(refunds).innerJoin(orders, eq(orders.id, refunds.orderId)).where(and(eq(orders.userId, order.userId), eq(refunds.status, "PROCESSED"), gte(refunds.processedAt, new Date(Date.now() - 90 * DAY))));
    if (Number(refundCount?.c ?? 0) >= 3) add("REPEATED_REFUNDS", `${refundCount!.c} refunds were processed for this customer in 90 days.`, 1800);
    const [past] = await db.select({ c: sql<number>`count(*)::int` }).from(orders).where(and(eq(orders.userId, order.userId), isNotNull(orders.paidAt), sql`${orders.id} <> ${order.id}`));
    if (Number(past?.c ?? 0) === 0 && order.total >= 50_000_000) add("FIRST_ORDER_HIGH_VALUE", "A first paid order with a high value needs routine verification.", 1500);
  }
  if (order.countryCode && order.countryCode !== "NG" && order.currency === "NGN") add("COUNTRY_CURRENCY_REVIEW", `Delivery country ${order.countryCode} uses NGN checkout; confirm shipping and settlement.`, 700);
  const scoreBps = Math.min(10_000, signals.reduce((sum, s) => sum + s.weightBps, 0));
  const level = scoreBps >= 6500 ? "HIGH" : scoreBps >= 3000 ? "MEDIUM" : "LOW";
  const explanation = signals.length ? `Review signals: ${signals.map((s) => s.detail).join(" ")}` : "No unusual payment or order patterns were detected by the current rules.";
  const [row] = await db
    .insert(riskAssessments)
    .values({ subjectType: "ORDER", subjectId: order.id, scoreBps, level, signals, explanation, requiresHumanReview: level !== "LOW" })
    .onConflictDoUpdate({ target: [riskAssessments.subjectType, riskAssessments.subjectId], set: { scoreBps, level, signals, explanation, requiresHumanReview: level !== "LOW", outcome: "OPEN", reviewedBy: null, reviewedAt: null } })
    .returning();
  if (level !== "LOW") {
    await db.insert(aiRecommendations).values({ domain: "RISK", kind: "ORDER_REVIEW", entityType: "order", entityId: order.id, title: `${level} risk review for ${order.number}`, summary: explanation, recommendation: { riskAssessmentId: row!.id, scoreBps, signals, action: "HUMAN_REVIEW_ONLY" }, confidenceBps: 5000, status: "PENDING", createdBy: actor?.id ?? null });
  }
  await audit({ actorId: actor?.id ?? null, action: "ai.risk_assessed", entityType: "risk_assessment", entityId: row!.id, metadata: { orderId: order.id, scoreBps, level, signalCount: signals.length } });
  return row!;
}

export async function reviewRiskAssessment(id: string, actor: SessionUser, outcome: "CLEARED" | "ESCALATED", note: string) {
  if (!hasPermission(actor, "orders.manage") && !hasPermission(actor, "finance.manage") && !hasPermission(actor, "ai.manage")) throw new ForbiddenError();
  if (note.trim().length < 5) throw new AppError("Record a short review note.", "RISK_REVIEW_NOTE_REQUIRED", 400);
  const [row] = await db.update(riskAssessments).set({ outcome, reviewedBy: actor.id, reviewedAt: new Date() }).where(eq(riskAssessments.id, id)).returning();
  if (!row) throw new NotFoundError("Risk assessment not found.", "RISK_NOT_FOUND");
  await audit({ actorId: actor.id, action: "ai.risk_reviewed", entityType: "risk_assessment", entityId: id, metadata: { outcome, note: note.trim() } });
  return row;
}

export async function listRiskAssessments(limit = 100) {
  return db.select().from(riskAssessments).orderBy(desc(riskAssessments.createdAt)).limit(Math.min(limit, 300));
}

/* ───────────────────────────── Pricing advisor ───────────────────────────── */

export async function generatePricingAdvice(actor: SessionUser, limit = 100) {
  if (!hasPermission(actor, "products.manage") && !hasPermission(actor, "products.edit")) throw new ForbiddenError();
  const since = new Date(Date.now() - 90 * DAY);
  const variantId = sql.raw('"product_variants"."id"');
  const rows = await db
    .select({
      variantId: productVariants.id,
      sku: productVariants.sku,
      productName: sql<string>`p.name`,
      price: productVariants.retailPrice,
      wholesalePrice: productVariants.wholesalePrice,
      cost: productVariants.costPrice,
      available: sql<number>`coalesce(${inventory.onHand} - ${inventory.reserved}, 0)::int`,
      reorderPoint: sql<number>`coalesce(${inventory.lowStockThreshold}, 5)::int`,
      units90: sql<number>`coalesce((select sum(oi.quantity)::int from order_items oi join orders o on o.id = oi.order_id where oi.variant_id = ${variantId} and o.paid_at >= ${since} and o.status not in ('CANCELLED','REFUNDED')), 0)`,
    })
    .from(productVariants)
    .innerJoin(sql`products p`, sql`p.id = ${productVariants.productId} and p.deleted_at is null`)
    .leftJoin(inventory, eq(inventory.variantId, productVariants.id))
    .where(and(sql`${productVariants.deletedAt} is null`, eq(productVariants.isActive, true)))
    .limit(Math.min(limit, 300));
  const created: (typeof pricingRecommendations.$inferSelect)[] = [];
  for (const row of rows) {
    if (!row.cost || row.cost <= 0) continue;
    const currentMarginBps = row.price > 0 ? Math.round(((row.price - row.cost) / row.price) * 10_000) : 0;
    const floorPrice = Math.ceil(row.cost * 1.15);
    let suggested: number | null = null;
    let reason = "";
    if (row.price < row.cost) {
      suggested = Math.ceil((row.cost * 1.2) / 100) * 100;
      reason = "Current price is below cost. Suggested price restores a 20% gross margin before any discount.";
    } else if (currentMarginBps < 1200) {
      suggested = Math.ceil((row.cost * 1.2) / 100) * 100;
      reason = `Margin is ${(currentMarginBps / 100).toFixed(1)}%. Suggested price restores a 20% gross margin.`;
    } else if (row.units90 < 3 && row.available > row.reorderPoint * 2) {
      suggested = Math.max(floorPrice, Math.floor((row.price * 0.95) / 100) * 100);
      reason = "Slow 90-day velocity with ample stock. A modest price test may improve sell-through while protecting a 15% margin floor.";
    } else if (row.units90 >= 20 && row.available <= row.reorderPoint) {
      suggested = Math.ceil((row.price * 1.05) / 100) * 100;
      reason = "Strong 90-day velocity with low available stock. Suggested price protects availability; no automatic increase is applied.";
    } else {
      reason = "Margin, stock and velocity are within the current review band.";
    }
    if (suggested != null && suggested < floorPrice) suggested = floorPrice;
    const suggestedMarginBps = suggested && suggested > 0 ? Math.round(((suggested - row.cost) / suggested) * 10_000) : null;
    const [rec] = await db.insert(pricingRecommendations).values({ variantId: row.variantId, currentPrice: row.price, suggestedPrice: suggested, unitCost: row.cost, currentMarginBps, suggestedMarginBps, reason, evidence: { sku: row.sku, product: row.productName, available: row.available, reorderPoint: row.reorderPoint, units90: row.units90, wholesalePrice: row.wholesalePrice, suggestedWholesalePrice: suggested && row.wholesalePrice ? Math.max(Math.ceil((row.cost * 1.08) / 100) * 100, suggested - 100) : null, currency: "NGN", advisoryOnly: true }, status: "PENDING" }).returning();
    created.push(rec!);
  }
  await audit({ actorId: actor.id, action: "ai.pricing_advice_generated", entityType: "pricing_recommendation", entityId: null, metadata: { count: created.length } });
  return { count: created.length, recommendations: created };
}

export async function listPricingRecommendations(limit = 150) {
  return db.select().from(pricingRecommendations).orderBy(desc(pricingRecommendations.createdAt)).limit(Math.min(limit, 300));
}

export async function decidePricingRecommendation(id: string, actor: SessionUser, input: { decision: "ACCEPTED" | "EDITED" | "REJECTED"; editedPrice?: number; note?: string }) {
  if (!hasPermission(actor, "products.manage") && !hasPermission(actor, "products.edit")) throw new ForbiddenError();
  const [rec] = await db.select().from(pricingRecommendations).where(eq(pricingRecommendations.id, id)).limit(1);
  if (!rec) throw new NotFoundError("Pricing recommendation not found.", "PRICING_RECOMMENDATION_NOT_FOUND");
  if (rec.status !== "PENDING") throw new AppError("This recommendation was already decided.", "PRICING_RECOMMENDATION_DECIDED", 409);
  if (input.decision === "EDITED" && (!Number.isInteger(input.editedPrice) || (input.editedPrice ?? 0) <= 0)) throw new AppError("Enter an edited price in minor units.", "PRICE_INVALID", 400);
  const [row] = await db.update(pricingRecommendations).set({ status: input.decision, decidedBy: actor.id, decidedAt: new Date(), suggestedPrice: input.decision === "EDITED" ? input.editedPrice! : rec.suggestedPrice, evidence: { ...rec.evidence, decisionNote: input.note ?? null } }).where(eq(pricingRecommendations.id, id)).returning();
  await audit({ actorId: actor.id, action: "ai.pricing_recommendation_decided", entityType: "pricing_recommendation", entityId: id, metadata: { decision: input.decision, price: row!.suggestedPrice } });
  return row!;
}

/** Explicit human publish step. Accepting a suggestion never changes the live catalogue on its own. */
export async function publishPricingRecommendation(id: string, actor: SessionUser, confirmation: string) {
  if (!hasPermission(actor, "products.manage") && !hasPermission(actor, "products.edit")) throw new ForbiddenError();
  if (confirmation !== "PUBLISH") throw new AppError("Type PUBLISH to confirm the live price change.", "PRICE_PUBLISH_CONFIRMATION_REQUIRED", 400);
  const [rec] = await db.select().from(pricingRecommendations).where(eq(pricingRecommendations.id, id)).limit(1);
  if (!rec || !rec.suggestedPrice || !["ACCEPTED", "EDITED"].includes(rec.status)) throw new AppError("Only an accepted or edited recommendation with a price can be published.", "PRICE_PUBLISH_NOT_ALLOWED", 409);
  const [variant] = await db.select().from(productVariants).where(eq(productVariants.id, rec.variantId)).limit(1);
  if (!variant) throw new NotFoundError("Product variant not found.", "VARIANT_NOT_FOUND");
  if (rec.suggestedPrice < (rec.unitCost ?? 0)) throw new AppError("Refusing to publish a price below cost.", "PRICE_BELOW_COST", 409);
  await db.transaction(async (tx) => {
    await tx.update(productVariants).set({ retailPrice: rec.suggestedPrice!, updatedAt: new Date() }).where(eq(productVariants.id, rec.variantId));
    await tx.insert(priceHistory).values({ variantId: rec.variantId, retailPrice: rec.suggestedPrice!, wholesalePrice: variant.wholesalePrice, changedBy: actor.id });
    await tx.update(pricingRecommendations).set({ evidence: { ...rec.evidence, publishedAt: new Date().toISOString(), publishedBy: actor.id } }).where(eq(pricingRecommendations.id, id));
    await audit({ actorId: actor.id, action: "pricing.recommendation_published", entityType: "product_variant", entityId: rec.variantId, metadata: { from: variant.retailPrice, to: rec.suggestedPrice, recommendationId: id } }, tx);
  });
  return { published: true, price: rec.suggestedPrice };
}

export { getBranchScope };
