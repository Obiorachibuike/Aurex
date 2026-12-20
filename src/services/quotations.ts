import { asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/db";
import {
  brands,
  orderAdjustments,
  orderItems,
  orders,
  productImages,
  productRequests,
  productVariants,
  products,
  quotationItems,
  quotations,
  subBrands,
} from "@/db/schema";
import { AppError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { getMainAdminEmail } from "@/lib/auth/permissions";
import { audit } from "./audit";
import { hasPermission, type SessionUser } from "./auth";
import { getCanonicalInvoice, createOrderDocument } from "./documents";
import { postOrderSupplementChargeTx } from "./customer-finance";
import { reserveStock } from "./inventory";
import { getBranchScope, scopeAllowsBranch } from "./locations";
import { queueNotification } from "./notifications";
import { orderMoneyTx, orderUrl, recalculateOrderPaymentStateTx, recordStatus } from "./order-shared";
import { lockRequest, transitionRequestTx } from "./product-requests";
import { canViewOrder, getOrderFull, type Viewer } from "./orders";

/**
 * Quotation lifecycle for customer product requests (AVALON §12).
 *
 * Money is integer minor units everywhere; every total is computed server-side from
 * quoted quantities × unit prices — client-supplied totals are never trusted.
 * Internal cost and supplier fields are stripped for customer-facing reads.
 */

const optionalText = (max: number) => z.string().trim().max(max).optional().or(z.literal(""));

export const quotationLineSchema = z.object({
  productName: z.string().trim().min(2).max(240),
  description: optionalText(1000),
  brandId: z.string().uuid().optional().or(z.literal("")),
  subBrandId: z.string().uuid().optional().or(z.literal("")),
  modelNumber: optionalText(120),
  compatibility: optionalText(300),
  requestedQty: z.number().int().min(1).max(10_000).default(1),
  quotedQty: z.number().int().min(1).max(10_000).default(1),
  /** Selling price per unit shown to the customer (minor units). */
  unitPriceMinor: z.number().int().min(0).max(10_000_000_000),
  /** Internal purchase cost — staff only, never sent to customers (minor units). */
  internalCostMinor: z.number().int().min(0).max(10_000_000_000).optional(),
  supplierSku: optionalText(120),
  productId: z.string().uuid().optional().or(z.literal("")),
  variantId: z.string().uuid().optional().or(z.literal("")),
});

export const quotationSaveSchema = z.object({
  requestId: z.string().uuid(),
  customerNote: optionalText(2000),
  internalNote: optionalText(2000),
  supplierName: optionalText(160),
  supplierContact: optionalText(300),
  estimatedAvailability: optionalText(200),
  sourcingTimeframe: optionalText(200),
  /** Approved additional charges (sourcing/delivery), minor units. */
  chargesMinor: z.number().int().min(0).max(10_000_000_000).default(0),
  lines: z.array(quotationLineSchema).min(1, "Add at least one quoted line.").max(50),
});

export type QuotationSaveInput = z.input<typeof quotationSaveSchema>;

const QUOTABLE_REQUEST_STATUSES = [
  "REQUESTED", "REVIEWING", "SOURCING", "QUOTATION_READY", "AWAITING_APPROVAL", "APPROVED", "UNAVAILABLE",
] as const;

function requireQuotationsManage(actor: SessionUser) {
  if (!hasPermission(actor, "quotations.manage")) {
    throw new ForbiddenError("You are not authorised to prepare or decide quotations.", "QUOTATION_ACCESS_DENIED");
  }
}

async function lockQuotation(tx: DbOrTx, id: string) {
  const [row] = await tx.select().from(quotations).where(eq(quotations.id, id)).limit(1);
  if (!row) throw new NotFoundError("Quotation not found.", "QUOTATION_NOT_FOUND");
  return row;
}

async function validateLines(tx: DbOrTx, lines: z.infer<typeof quotationLineSchema>[]) {
  const brandIds = [...new Set(lines.map((l) => l.brandId).filter((v): v is string => !!v))];
  const subIds = [...new Set(lines.map((l) => l.subBrandId).filter((v): v is string => !!v))];
  if (brandIds.length) {
    const found = await tx.select({ id: brands.id }).from(brands).where(inArray(brands.id, brandIds));
    if (found.length !== brandIds.length) throw new AppError("One or more selected brands do not exist.", "INVALID_BRAND", 400);
  }
  if (subIds.length) {
    const found = await tx.select({ id: subBrands.id, brandId: subBrands.brandId }).from(subBrands).where(inArray(subBrands.id, subIds));
    if (found.length !== subIds.length) throw new AppError("One or more selected sub-brands do not exist.", "INVALID_SUBBRAND", 400);
    for (const line of lines) {
      if (!line.subBrandId) continue;
      const sub = found.find((f) => f.id === line.subBrandId)!;
      if (line.brandId && sub.brandId !== line.brandId) {
        throw new AppError(`Sub-brand on “${line.productName}” belongs to a different brand.`, "SUBBRAND_REQUIRES_BRAND", 400);
      }
    }
  }
  // Variant existence and stock are re-validated at add-to-order time against live rows.
}

function totalsFor(lines: z.infer<typeof quotationLineSchema>[], chargesMinor: number) {
  let subtotal = 0;
  for (const line of lines) {
    const lineTotal = line.quotedQty * line.unitPriceMinor;
    if (!Number.isSafeInteger(lineTotal)) throw new AppError(`Line total for “${line.productName}” is too large.`, "QUOTATION_TOTAL_INVALID", 400);
    subtotal += lineTotal;
  }
  const total = subtotal + chargesMinor;
  if (!Number.isSafeInteger(total)) throw new AppError("Quotation total is too large.", "QUOTATION_TOTAL_INVALID", 400);
  return { subtotal, total };
}

/**
 * Creates a new draft quotation (or updates the existing draft) for a product request.
 * Revising a submitted/approved quotation goes through `reviseQuotation` so history
 * is never rewritten.
 */
export async function saveQuotation(raw: QuotationSaveInput, actor: SessionUser) {
  requireQuotationsManage(actor);
  const v = quotationSaveSchema.parse(raw);
  const scope = await getBranchScope(actor);
  return db.transaction(async (tx) => {
    const request = await lockRequest(tx, v.requestId);
    if (!scopeAllowsBranch(scope, request.branchId)) throw new ForbiddenError("You do not have access to this request's branch.", "BRANCH_ACCESS_DENIED");
    if (!(QUOTABLE_REQUEST_STATUSES as readonly string[]).includes(request.status)) {
      throw new AppError(`A quotation cannot be prepared while the request is ${request.status.replace(/_/g, " ").toLowerCase()}.`, "QUOTATION_REQUEST_NOT_QUOTABLE", 409);
    }
    await validateLines(tx, v.lines);
    const { subtotal, total } = totalsFor(v.lines, v.chargesMinor);

    const [latest] = await tx
      .select()
      .from(quotations)
      .where(eq(quotations.requestId, v.requestId))
      .orderBy(desc(quotations.version))
      .limit(1);

    let quotationId: string;
    let version: number;
    if (latest && latest.status === "DRAFT") {
      quotationId = latest.id;
      version = latest.version;
      await tx
        .update(quotations)
        .set({
          orderId: request.orderId,
          currency: request.currency || "NGN",
          subtotalMinor: subtotal,
          chargesMinor: v.chargesMinor,
          totalMinor: total,
          supplierName: v.supplierName || null,
          supplierContact: v.supplierContact || null,
          internalNote: v.internalNote || null,
          customerNote: v.customerNote || null,
          estimatedAvailability: v.estimatedAvailability || null,
          sourcingTimeframe: v.sourcingTimeframe || null,
          updatedAt: new Date(),
        })
        .where(eq(quotations.id, quotationId));
      await tx.delete(quotationItems).where(eq(quotationItems.quotationId, quotationId));
    } else {
      version = (latest?.version ?? 0) + 1;
      const [created] = await tx
        .insert(quotations)
        .values({
          requestId: v.requestId,
          orderId: request.orderId,
          version,
          status: "DRAFT",
          currency: request.currency || "NGN",
          subtotalMinor: subtotal,
          chargesMinor: v.chargesMinor,
          totalMinor: total,
          supplierName: v.supplierName || null,
          supplierContact: v.supplierContact || null,
          internalNote: v.internalNote || null,
          customerNote: v.customerNote || null,
          estimatedAvailability: v.estimatedAvailability || null,
          sourcingTimeframe: v.sourcingTimeframe || null,
          createdBy: actor.id,
        })
        .returning({ id: quotations.id });
      quotationId = created!.id;
    }

    await tx.insert(quotationItems).values(
      v.lines.map((line, i) => ({
        quotationId,
        productName: line.productName,
        description: line.description || null,
        brandId: line.brandId || null,
        subBrandId: line.subBrandId || null,
        modelNumber: line.modelNumber || null,
        compatibility: line.compatibility || null,
        requestedQty: line.requestedQty,
        quotedQty: line.quotedQty,
        unitPriceMinor: line.unitPriceMinor,
        lineTotalMinor: line.quotedQty * line.unitPriceMinor,
        internalCostMinor: line.internalCostMinor ?? null,
        supplierSku: line.supplierSku || null,
        productId: line.productId || null,
        variantId: line.variantId || null,
        sortOrder: i,
      })),
    );

    await audit({ actorId: actor.id, action: "quotation.save", entityType: "quotation", entityId: quotationId, metadata: { requestId: v.requestId, version, totalMinor: total, lines: v.lines.length } }, tx);
    return { id: quotationId, version, subtotalMinor: subtotal, chargesMinor: v.chargesMinor, totalMinor: total };
  });
}

/** Sends a draft quotation to the customer and moves the request to AWAITING_APPROVAL. */
export async function submitQuotation(quotationId: string, actor: SessionUser) {
  requireQuotationsManage(actor);
  return db.transaction(async (tx) => {
    const quote = await lockQuotation(tx, quotationId);
    if (quote.status !== "DRAFT") {
      if (quote.status === "SUBMITTED") return quote; // idempotent re-submit
      throw new AppError(`Only draft quotations can be submitted (this one is ${quote.status.replace(/_/g, " ").toLowerCase()}).`, "QUOTATION_NOT_DRAFT", 409);
    }
    const [updated] = await tx
      .update(quotations)
      .set({ status: "SUBMITTED", submittedAt: new Date(), updatedAt: new Date() })
      .where(eq(quotations.id, quotationId))
      .returning();

    // Walk the request to AWAITING_APPROVAL through valid transitions only:
    // REQUESTED/SOURCING/UNAVAILABLE → REVIEWING → QUOTATION_READY → AWAITING_APPROVAL.
    let request = await lockRequest(tx, quote.requestId);
    if (["REQUESTED", "SOURCING", "UNAVAILABLE"].includes(request.status)) {
      request = await transitionRequestTx(tx, request, "REVIEWING", { actorId: actor.id, note: `Preparing quotation v${quote.version}.` });
    }
    if (request.status === "REVIEWING") {
      request = await transitionRequestTx(tx, request, "QUOTATION_READY", { actorId: actor.id, note: `Quotation v${quote.version} prepared.` });
    }
    if (request.status === "QUOTATION_READY") {
      await transitionRequestTx(tx, request, "AWAITING_APPROVAL", { actorId: actor.id, note: `Quotation v${quote.version} sent for customer approval.` });
    }

    if (request.email) {
      await queueNotification(
        {
          template: "crm_message",
          recipient: request.email,
          userId: request.userId,
          dedupeKey: `quotation-submitted:${quotationId}`,
          payload: {
            subject: `Quotation ready for your approval — ${request.requestNumber}`,
            message: `Hi ${request.customerName},\n\nWe've prepared a quotation for your requested product (${request.productName}) — total ${((updated?.totalMinor ?? 0) / 100).toLocaleString("en-NG", { style: "currency", currency: updated?.currency ?? "NGN" })}.\nPlease review and approve or reject it from your order page.`,
            url: request.orderId ? undefined : `${process.env.NEXT_PUBLIC_APP_URL ?? ""}/account/requests`,
            ctaLabel: "View request",
          },
        },
        tx,
      );
    }
    await audit({ actorId: actor.id, action: "quotation.submit", entityType: "quotation", entityId: quotationId, metadata: { requestId: quote.requestId, version: quote.version } }, tx);
    return updated!;
  });
}

async function resolveOwnOrder(request: { orderId: string | null; userId: string | null }, viewer: Viewer) {
  if (!request.orderId) {
    throw new AppError("This request is not attached to an order yet.", "QUOTATION_ORDER_NOT_ATTACHED", 409);
  }
  const order = await getOrderFull({ id: request.orderId });
  if (!order || !canViewOrder(order, viewer)) {
    // Same generic denial whether the order is missing or someone else's.
    throw new NotFoundError("Order not found.", "ORDER_NOT_FOUND");
  }
  if (request.userId && viewer.user && request.userId !== viewer.user.id) throw new NotFoundError("Order not found.", "ORDER_NOT_FOUND");
  return order;
}

/** Customer approves or rejects a submitted quotation from their order page. */
export async function decideQuotation(input: { quotationId: string; decision: "APPROVED" | "REJECTED" }, viewer: Viewer) {
  if (!viewer.user && !viewer.accessToken) throw new ForbiddenError("Sign in to review this quotation.", "AUTH_REQUIRED");
  return db.transaction(async (tx) => {
    const quote = await lockQuotation(tx, input.quotationId);
    if (quote.status === input.decision) return quote; // idempotent
    if (quote.status !== "SUBMITTED") {
      throw new AppError(`This quotation is no longer awaiting a decision (it is ${quote.status.replace(/_/g, " ").toLowerCase()}).`, "QUOTATION_NOT_SUBMITTED", 409);
    }
    const request = await lockRequest(tx, quote.requestId);
    const order = await resolveOwnOrder(request, viewer);
    if (request.orderId !== order.id) throw new NotFoundError("Order not found.", "ORDER_NOT_FOUND");

    const [updated] = await tx
      .update(quotations)
      .set({
        status: input.decision,
        approvalMethod: "CUSTOMER",
        decidedBy: viewer.user?.id ?? null,
        decidedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(quotations.id, input.quotationId))
      .returning();

    if (input.decision === "APPROVED") {
      await transitionRequestTx(tx, request, "APPROVED", { actorId: viewer.user?.id ?? null, note: `Customer approved quotation v${quote.version}.` });
    } else {
      // Rejected quotations go back to reviewing so the admin can revise and resubmit.
      await transitionRequestTx(tx, request, "REVIEWING", { actorId: viewer.user?.id ?? null, note: `Customer rejected quotation v${quote.version}.` });
    }

    await audit({ actorId: viewer.user?.id ?? null, action: `quotation.${input.decision.toLowerCase()}`, entityType: "quotation", entityId: input.quotationId, metadata: { requestId: request.id, version: quote.version, customerId: viewer.user?.id ?? null, orderId: order.id } }, tx);

    // Tell the team a decision arrived so they can add the item (or revise).
    const adminEmail = getMainAdminEmail();
    if (adminEmail) {
      await queueNotification(
        {
          template: "crm_message",
          recipient: adminEmail,
          dedupeKey: `quotation-decided:${input.quotationId}`,
          payload: {
            subject: `Quotation ${input.decision === "APPROVED" ? "approved" : "rejected"} by customer — ${request.requestNumber}`,
            message: `${request.customerName} ${input.decision === "APPROVED" ? "approved" : "rejected"} quotation v${quote.version} for ${request.productName}.\n${input.decision === "APPROVED" ? "You can now add it to order " + order.number + "." : "Revise and resubmit the quotation."}`,
            url: `${process.env.NEXT_PUBLIC_APP_URL ?? ""}/admin/product-requests`,
            ctaLabel: "Open request",
          },
        },
        tx,
      );
    }
    return updated!;
  });
}

/**
 * Permissioned override: adds an approved quotation to the customer's order without
 * waiting for their decision. Reason, actor and time are recorded and the customer
 * is notified — never silently.
 */
export async function overrideQuotation(input: { quotationId: string; reason: string }, actor: SessionUser) {
  if (!hasPermission(actor, "quotations.override")) {
    throw new ForbiddenError("Only administrators with quotation override permission can approve without customer decision.", "QUOTATION_OVERRIDE_DENIED");
  }
  const reason = input.reason.trim();
  if (reason.length < 10) throw new AppError("Give a reason of at least 10 characters for the override.", "OVERRIDE_REASON_REQUIRED", 400);
  return db.transaction(async (tx) => {
    const quote = await lockQuotation(tx, input.quotationId);
    if (quote.status === "APPROVED" && quote.approvalMethod === "ADMIN_OVERRIDE") return quote;
    if (!["SUBMITTED", "REJECTED"].includes(quote.status)) {
      throw new AppError(`Only submitted or rejected quotations can be overridden (this one is ${quote.status.replace(/_/g, " ").toLowerCase()}).`, "QUOTATION_NOT_OVERRIDABLE", 409);
    }
    const request = await lockRequest(tx, quote.requestId);
    const scope = await getBranchScope(actor);
    if (!scopeAllowsBranch(scope, request.branchId)) throw new ForbiddenError("You do not have access to this request's branch.", "BRANCH_ACCESS_DENIED");

    const [updated] = await tx
      .update(quotations)
      .set({
        status: "APPROVED",
        approvalMethod: "ADMIN_OVERRIDE",
        overrideReason: reason,
        overriddenBy: actor.id,
        overriddenAt: new Date(),
        decidedBy: actor.id,
        decidedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(quotations.id, input.quotationId))
      .returning();

    let current = request;
    if (current.status === "QUOTATION_READY") current = await transitionRequestTx(tx, current, "AWAITING_APPROVAL", { actorId: actor.id, note: "Override approval in progress." });
    if (current.status !== "APPROVED") {
      await transitionRequestTx(tx, current, "APPROVED", { actorId: actor.id, note: `Approved by administrator override: ${reason}` });
    }

    if (request.email) {
      await queueNotification(
        {
          template: "crm_message",
          recipient: request.email,
          userId: request.userId,
          dedupeKey: `quotation-override:${input.quotationId}`,
          payload: {
            subject: `Quotation approved for your order — ${request.requestNumber}`,
            message: `Hi ${request.customerName},\n\nOur team approved quotation v${quote.version} for ${request.productName} (${((quote.totalMinor) / 100).toLocaleString("en-NG", { style: "currency", currency: quote.currency })}).\nReason: ${reason}\n\nThe item will be added to your order ${request.orderId ? "shortly" : "once it is attached"}. You can review the change from your order page.`,
            url: request.orderId ? undefined : `${process.env.NEXT_PUBLIC_APP_URL ?? ""}/account/requests`,
            ctaLabel: "View details",
          },
        },
        tx,
      );
    }
    await audit({ actorId: actor.id, action: "quotation.override", entityType: "quotation", entityId: input.quotationId, metadata: { requestId: request.id, version: quote.version, reason } }, tx);
    return updated!;
  });
}

/** Revises a decided/submitted quotation as a NEW version; prior versions stay intact. */
export async function reviseQuotation(input: { quotationId: string } & QuotationSaveInput, actor: SessionUser) {
  requireQuotationsManage(actor);
  const { quotationId, ...fields } = input;
  const v = quotationSaveSchema.parse(fields);
  // The request always comes from the stored quotation — never from the client payload.
  const scope = await getBranchScope(actor);
  return db.transaction(async (tx) => {
    const quote = await lockQuotation(tx, quotationId);
    if (quote.status === "DRAFT") {
      // Drafts are edited in place through saveQuotation.
      throw new AppError("This quotation is still a draft — edit it directly instead of revising.", "QUOTATION_IS_DRAFT", 409);
    }
    if (!["SUBMITTED", "APPROVED", "REJECTED"].includes(quote.status)) {
      throw new AppError(`A ${quote.status.replace(/_/g, " ").toLowerCase()} quotation cannot be revised.`, "QUOTATION_NOT_REVISABLE", 409);
    }
    const request = await lockRequest(tx, quote.requestId);
    if (!scopeAllowsBranch(scope, request.branchId)) throw new ForbiddenError("You do not have access to this request's branch.", "BRANCH_ACCESS_DENIED");
    await validateLines(tx, v.lines);
    const { subtotal, total } = totalsFor(v.lines, v.chargesMinor);

    await tx.update(quotations).set({ status: "SUPERSEDED", updatedAt: new Date() }).where(eq(quotations.id, quotationId));
    const [latest] = await tx.select({ version: quotations.version }).from(quotations).where(eq(quotations.requestId, request.id)).orderBy(desc(quotations.version)).limit(1);
    const version = (latest?.version ?? quote.version) + 1;
    const [created] = await tx
      .insert(quotations)
      .values({
        requestId: request.id,
        orderId: quote.orderId ?? request.orderId,
        version,
        status: "DRAFT",
        currency: quote.currency,
        subtotalMinor: subtotal,
        chargesMinor: v.chargesMinor,
        totalMinor: total,
        supplierName: v.supplierName || null,
        supplierContact: v.supplierContact || null,
        internalNote: v.internalNote || null,
        customerNote: v.customerNote || null,
        estimatedAvailability: v.estimatedAvailability || null,
        sourcingTimeframe: v.sourcingTimeframe || null,
        createdBy: actor.id,
      })
      .returning({ id: quotations.id });
    await tx.insert(quotationItems).values(
      v.lines.map((line, i) => ({
        quotationId: created!.id,
        productName: line.productName,
        description: line.description || null,
        brandId: line.brandId || null,
        subBrandId: line.subBrandId || null,
        modelNumber: line.modelNumber || null,
        compatibility: line.compatibility || null,
        requestedQty: line.requestedQty,
        quotedQty: line.quotedQty,
        unitPriceMinor: line.unitPriceMinor,
        lineTotalMinor: line.quotedQty * line.unitPriceMinor,
        internalCostMinor: line.internalCostMinor ?? null,
        supplierSku: line.supplierSku || null,
        productId: line.productId || null,
        variantId: line.variantId || null,
        sortOrder: i,
      })),
    );

    // Send the request back for re-work so the new version can be submitted again.
    let current = request;
    if (current.status === "AWAITING_APPROVAL" || current.status === "APPROVED") {
      current = await transitionRequestTx(tx, current, "REVIEWING", { actorId: actor.id, note: `Quotation revised to v${version}.` });
    }

    await audit({ actorId: actor.id, action: "quotation.revise", entityType: "quotation", entityId: created!.id, metadata: { superseded: quotationId, requestId: request.id, version, totalMinor: total } }, tx);
    return { id: created!.id, version, subtotalMinor: subtotal, chargesMinor: v.chargesMinor, totalMinor: total };
  });
}

/**
 * THE critical workflow: adds an APPROVED quotation to the customer's existing order.
 * One transaction covers stock reservation, order items, totals, the adjustment row,
 * the customer-ledger charge, request/quotation status and audit — any failure rolls
 * everything back. A unique adjustment per quotation makes double-adds impossible.
 */
export async function addQuotationToOrder(quotationId: string, actor: SessionUser) {
  requireQuotationsManage(actor);
  const result = await db.transaction(async (tx) => {
    const quote = await lockQuotation(tx, quotationId);
    if (quote.status === "ADDED") {
      throw new AppError("This quotation has already been added to the order.", "QUOTATION_ALREADY_ADDED", 409);
    }
    if (quote.status !== "APPROVED") {
      throw new AppError("Only an approved quotation can be added to an order. Ask for customer approval or use the recorded override first.", "QUOTATION_NOT_APPROVED", 409);
    }
    const request = await lockRequest(tx, quote.requestId);
    const orderId = quote.orderId ?? request.orderId;
    if (!orderId) throw new AppError("This request is not attached to an order yet.", "QUOTATION_ORDER_NOT_ATTACHED", 409);
    if (request.status !== "APPROVED") {
      throw new AppError(`The product request must be approved before adding (it is ${request.status.replace(/_/g, " ").toLowerCase()}).`, "REQUEST_NOT_APPROVED", 409);
    }

    const [order] = await tx.select().from(orders).where(eq(orders.id, orderId)).for("update");
    if (!order) throw new NotFoundError("Order not found.", "ORDER_NOT_FOUND");
    if (order.status === "CANCELLED") throw new AppError("Items cannot be added to a cancelled order.", "ORDER_CANCELLED", 409);
    if (order.paymentState === "REFUNDED") throw new AppError("Items cannot be added to a fully refunded order.", "ORDER_REFUNDED", 409);
    if (quote.currency !== order.currency) {
      throw new AppError(`This quotation is in ${quote.currency} but the order is in ${order.currency}. Revise the quotation in the order currency before adding it.`, "QUOTATION_CURRENCY_MISMATCH", 409);
    }

    // DB-level duplicate guard (unique order_adjustments_quotation_id) plus an explicit check.
    const [existingAdjustment] = await tx.select({ id: orderAdjustments.id }).from(orderAdjustments).where(eq(orderAdjustments.quotationId, quotationId)).limit(1);
    if (existingAdjustment) throw new AppError("This quotation has already been added to the order.", "QUOTATION_ALREADY_ADDED", 409);

    const lines = await tx.select().from(quotationItems).where(eq(quotationItems.quotationId, quotationId)).orderBy(asc(quotationItems.sortOrder));
    if (!lines.length) throw new AppError("This quotation has no lines to add.", "QUOTATION_EMPTY", 409);

    // Reserve stock for sourced variants — failure aborts the whole transaction.
    const reservable = lines.filter((l) => l.variantId);
    if (reservable.length) {
      await reserveStock(
        tx,
        reservable.map((l) => ({ variantId: l.variantId!, quantity: l.quotedQty, productName: l.productName })),
        order.id,
        actor.id,
      );
    }

    // Snapshot per line: live product/variant data when linked, stable quoted data otherwise.
    const variantIds = [...new Set(lines.map((l) => l.variantId).filter((v): v is string => !!v))];
    const liveVariants = variantIds.length
      ? await tx
          .select({
            id: productVariants.id,
            sku: productVariants.sku,
            name: productVariants.name,
            productId: productVariants.productId,
            warrantyMonths: products.warrantyMonths,
            qualityGrade: products.qualityGrade,
            productSlug: products.slug,
            imageUrl: sql<string | null>`(select url from ${productImages} i where i.product_id = ${products.id} order by i.sort_order limit 1)`,
          })
          .from(productVariants)
          .leftJoin(products, eq(products.id, productVariants.productId))
          .where(inArray(productVariants.id, variantIds))
      : [];
    const variantById = new Map(liveVariants.map((v) => [v.id, v]));

    let itemsAdd = 0;
    const itemRows = lines.map((line, i) => {
      const lineTotal = line.lineTotalMinor;
      itemsAdd += lineTotal;
      const live = line.variantId ? variantById.get(line.variantId) : undefined;
      return {
        orderId: order.id,
        variantId: line.variantId,
        productId: line.productId ?? live?.productId ?? null,
        productName: line.productName,
        productSlug: live?.productSlug ?? null,
        variantName: line.modelNumber ? `${line.modelNumber}${line.compatibility ? ` · ${line.compatibility}` : ""}` : (live?.name ?? "Quoted item"),
        sku: live?.sku ?? `QTN-${order.number.slice(-6)}-${i + 1}`,
        imageUrl: live?.imageUrl ?? null,
        qualityGrade: live?.qualityGrade ?? null,
        warrantyMonths: live?.warrantyMonths ?? 0,
        unitPrice: line.unitPriceMinor,
        baseUnitPrice: null,
        baseUnitCost: null,
        listPrice: line.unitPriceMinor,
        quantity: line.quotedQty,
        lineTotal,
        source: "QUOTATION" as const,
        quotationItemId: line.id,
      };
    });
    await tx.insert(orderItems).values(itemRows);

    const charges = quote.chargesMinor;
    const totalAdd = itemsAdd + charges;
    const ratePpm = order.exchangeRatePpm || 1_000_000;
    const toBase = (minor: number) => Math.round((minor * ratePpm) / 1_000_000);
    const baseItemsAdd = toBase(itemsAdd);
    const baseChargesAdd = toBase(charges);
    const baseAdd = baseItemsAdd + baseChargesAdd;

    const [updatedOrder] = await tx
      .update(orders)
      .set({
        subtotal: order.subtotal + itemsAdd,
        shippingTotal: order.shippingTotal + charges,
        total: order.total + totalAdd,
        baseSubtotal: (order.baseSubtotal ?? order.subtotal) + baseItemsAdd,
        baseShippingTotal: (order.baseShippingTotal ?? order.shippingTotal) + baseChargesAdd,
        baseTotal: (order.baseTotal ?? order.total) + baseAdd,
        updatedAt: new Date(),
      })
      .where(eq(orders.id, order.id))
      .returning();

    await tx.insert(orderAdjustments).values({
      orderId: order.id,
      type: "QUOTATION_ADD",
      amountMinor: totalAdd,
      currency: order.currency,
      quotationId,
      description: `Approved quotation v${quote.version} — ${request.requestNumber}`,
      metadata: { itemsMinor: itemsAdd, chargesMinor: charges, requestId: request.id, requestNumber: request.requestNumber },
      createdBy: actor.id,
    });

    // Customer-ledger charge for the delta — own idempotency key per quotation.
    await postOrderSupplementChargeTx(tx, updatedOrder!, {
      quotationId,
      amountMinor: baseAdd,
      description: `Quotation addition (${request.requestNumber}) — order ${order.number}`,
      actorId: actor.id,
      branchId: order.branchId,
    });

    // Derived payment state: existing payments unchanged; a grown total may become PARTIALLY_PAID.
    await recalculateOrderPaymentStateTx(tx, order.id);

    // Order timeline note — fulfilment status deliberately unchanged.
    await recordStatus(tx, order, order.status, `Additional item(s) added from approved quotation v${quote.version} (${request.requestNumber}).`, actor.id);

    await tx.update(quotations).set({ status: "ADDED", addedToOrderAt: new Date(), addedBy: actor.id, orderId: order.id, updatedAt: new Date() }).where(eq(quotations.id, quotationId));
    await transitionRequestTx(tx, request, "ADDED_TO_ORDER", {
      actorId: actor.id,
      note: `Quotation v${quote.version} added to order ${order.number}.`,
      patch: { orderId: order.id },
    });

    await audit({ actorId: actor.id, action: "quotation.add_to_order", entityType: "quotation", entityId: quotationId, metadata: { orderId: order.id, orderNumber: order.number, requestId: request.id, totalMinor: totalAdd, itemsMinor: itemsAdd, chargesMinor: charges } }, tx);

    const money = await orderMoneyTx(tx, order.id);
    if (request.email) {
      await queueNotification(
        {
          template: "crm_message",
          recipient: request.email,
          userId: request.userId,
          dedupeKey: `quotation-added:${quotationId}`,
          payload: {
            subject: `Items added to your order ${order.number}`,
            message: `Hi ${request.customerName},\n\nYour approved quotation (v${quote.version}) has been added to order ${order.number}.\nNew order total: ${((updatedOrder!.total) / 100).toLocaleString("en-NG", { style: "currency", currency: order.currency })}\nPaid: ${(money.paid / 100).toLocaleString("en-NG", { style: "currency", currency: order.currency })}\nOutstanding balance: ${(money.outstanding / 100).toLocaleString("en-NG", { style: "currency", currency: order.currency })}\n\nYou can pay the balance from your order page.`,
            url: orderUrl(updatedOrder!),
            ctaLabel: "View order",
          },
        },
        tx,
      );
    }

    return {
      orderNumber: order.number,
      orderId: order.id,
      addedMinor: totalAdd,
      newTotal: updatedOrder!.total,
      paid: money.paid,
      outstanding: money.outstanding,
      currency: order.currency,
      requestNumber: request.requestNumber,
    };
  });

  // Supplementary invoice AFTER commit: a new issued document with its own AVL number.
  // The original invoice stays untouched; if invoice generation fails the order change
  // is already durable, so report it as an actionable warning instead of rolling back.
  let invoiceNumber: string | null = null;
  let invoiceWarning: string | null = null;
  try {
    const canonical = await getCanonicalInvoice(result.orderId);
    {
      const doc = await createOrderDocument(result.orderId, "INVOICE", actor.id, {
        issue: true,
        // First invoice for this order becomes the canonical one; later changes
        // (like this quotation add) are invoiced as supplementary documents.
        supplementary: Boolean(canonical),
        reason: canonical
          ? `Supplementary invoice — approved quotation added to order ${result.orderNumber}.`
          : `Invoice for order ${result.orderNumber} after the approved quotation was added.`,
      });
      invoiceNumber = doc.number;
    }
  } catch (e) {
    invoiceWarning = `The order was updated but the supplementary invoice could not be generated (${e instanceof Error ? e.message : "unknown error"}). Re-issue it from the order's documents.`;
  }

  return { ...result, invoiceNumber, invoiceWarning };
}

/* ───────────────────────── Reads (staff-full / customer-safe) ───────────────────────── */

function stripForCustomer<T extends Record<string, unknown>>(row: T) {
  const { supplierName: _s1, supplierContact: _s2, internalNote: _s3, overrideReason: _r, ...rest } = row;
  return rest;
}

/** Staff view: full quotation including internal costs and supplier details. */
export async function listQuotationsForRequest(requestId: string, actor: SessionUser) {
  if (!hasPermission(actor, "quotations.manage") && !hasPermission(actor, "customers.view") && !hasPermission(actor, "orders.view")) throw new ForbiddenError();
  const rows = await db.select().from(quotations).where(eq(quotations.requestId, requestId)).orderBy(asc(quotations.version));
  const ids = rows.map((r) => r.id);
  const items = ids.length
    ? await db.select().from(quotationItems).where(inArray(quotationItems.quotationId, ids)).orderBy(asc(quotationItems.sortOrder))
    : [];
  return rows.map((q) => ({ ...q, items: items.filter((i) => i.quotationId === q.id) }));
}

/**
 * Customer view for an order they can already access: selling prices and customer
 * notes only — internal costs, supplier details and override reasons are stripped.
 */
export async function listCustomerQuotations(orderId: string, viewer: Viewer) {
  const order = await getOrderFull({ id: orderId });
  if (!order || !canViewOrder(order, viewer)) throw new NotFoundError("Order not found.", "ORDER_NOT_FOUND");
  const rows = await db.select().from(quotations).where(eq(quotations.orderId, orderId)).orderBy(asc(quotations.version));
  const ids = rows.map((r) => r.id);
  const items = ids.length
    ? await db.select({
        id: quotationItems.id,
        quotationId: quotationItems.quotationId,
        productName: quotationItems.productName,
        description: quotationItems.description,
        brandId: quotationItems.brandId,
        subBrandId: quotationItems.subBrandId,
        modelNumber: quotationItems.modelNumber,
        compatibility: quotationItems.compatibility,
        requestedQty: quotationItems.requestedQty,
        quotedQty: quotationItems.quotedQty,
        unitPriceMinor: quotationItems.unitPriceMinor,
        lineTotalMinor: quotationItems.lineTotalMinor,
        sortOrder: quotationItems.sortOrder,
      })
      .from(quotationItems)
      .where(inArray(quotationItems.quotationId, ids))
      .orderBy(asc(quotationItems.sortOrder))
    : [];
  return rows.map((q) => ({ ...stripForCustomer(q), items: items.filter((i) => i.quotationId === q.id) }));
}

/** Product requests attached to an order (customer-safe field set is the row itself). */
export async function listRequestsForOrder(orderId: string, viewer: Viewer) {
  const order = await getOrderFull({ id: orderId });
  if (!order || !canViewOrder(order, viewer)) throw new NotFoundError("Order not found.", "ORDER_NOT_FOUND");
  return db.select().from(productRequests).where(eq(productRequests.orderId, orderId)).orderBy(asc(productRequests.createdAt));
}
