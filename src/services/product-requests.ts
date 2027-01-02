import { and, asc, desc, eq, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { db, type DbOrTx } from "@/db";
import {
  branches,
  brands,
  categories,
  categoryBrands,
  customerContacts,
  customerProfiles,
  orders,
  productRequestEvents,
  productRequests,
  products,
  productVariants,
  purchaseOrders,
  subBrands,
  suppliers,
  users,
} from "@/db/schema";
import { randomToken } from "@/lib/crypto";
import { getMainAdminEmail } from "@/lib/auth/permissions";
import { AppError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { audit } from "./audit";
import { hasPermission, type SessionUser } from "./auth";
import { getBranchScope, scopeAllowsBranch, type BranchScope } from "./locations";
import { queueNotification } from "./notifications";
import { recordCustomerActivity } from "./crm-directory";
import { saveProduct } from "./admin-catalog";

const REQUEST_STATUSES = [
  "REQUESTED", "REVIEWING", "SOURCING", "QUOTATION_READY", "AWAITING_APPROVAL", "APPROVED",
  "ADDED_TO_ORDER", "ORDERED", "PARTIALLY_SOURCED", "LISTED", "NOTIFIED", "FULFILLED",
  "UNAVAILABLE", "REJECTED", "CANCELLED",
] as const;
type RequestStatus = (typeof REQUEST_STATUSES)[number];

const TRANSITIONS: Record<RequestStatus, RequestStatus[]> = {
  REQUESTED: ["REVIEWING", "SOURCING", "REJECTED", "CANCELLED"],
  REVIEWING: ["SOURCING", "QUOTATION_READY", "REJECTED", "CANCELLED"],
  SOURCING: ["REVIEWING", "ORDERED", "LISTED", "UNAVAILABLE", "REJECTED", "CANCELLED"],
  QUOTATION_READY: ["AWAITING_APPROVAL", "REJECTED", "CANCELLED"],
  // REVIEWING is re-entered when a quotation is rejected or revised and needs re-work.
  AWAITING_APPROVAL: ["APPROVED", "QUOTATION_READY", "REVIEWING", "REJECTED", "CANCELLED"],
  APPROVED: ["ADDED_TO_ORDER", "REVIEWING", "CANCELLED"],
  ADDED_TO_ORDER: ["ORDERED", "FULFILLED", "CANCELLED"],
  ORDERED: ["PARTIALLY_SOURCED", "FULFILLED", "CANCELLED"],
  PARTIALLY_SOURCED: ["FULFILLED", "SOURCING", "CANCELLED"],
  // Legacy catalogue-flow statuses kept so existing requests continue to progress.
  LISTED: ["NOTIFIED", "FULFILLED", "CANCELLED"],
  NOTIFIED: ["FULFILLED", "CANCELLED"],
  UNAVAILABLE: ["REVIEWING", "SOURCING", "REJECTED", "CANCELLED"],
  FULFILLED: [],
  REJECTED: [],
  CANCELLED: [],
};

const optionalText = (max: number) => z.string().trim().max(max).optional().or(z.literal(""));

export const productRequestSchema = z.object({
  customerName: z.string().trim().min(2).max(160),
  email: z.string().trim().email().max(254).optional().or(z.literal("")),
  phone: optionalText(40),
  productName: z.string().trim().min(2).max(240),
  description: optionalText(2000),
  categoryId: z.string().uuid().optional().or(z.literal("")),
  brandId: z.string().uuid().optional().or(z.literal("")),
  subBrandId: z.string().uuid().optional().or(z.literal("")),
  modelNumber: optionalText(120),
  compatibility: optionalText(300),
  specifications: optionalText(4000),
  referenceImageUrl: optionalText(600).refine((v) => !v || /^(https:\/\/|\/)/.test(v), "Reference image must be an https URL or a local path."),
  productLink: optionalText(600),
  instructions: optionalText(2000),
  quantity: z.number().int().min(1).max(10_000).default(1),
  /** Major units, converted to minor units before storage. */
  budget: z.number().min(0).max(1_000_000_000).optional(),
  currency: z.string().trim().length(3).default("NGN"),
  branchId: z.string().uuid().optional().or(z.literal("")),
  /** Set while the request lives in a shopping cart; cleared when attached to an order. */
  cartId: z.string().uuid().optional().or(z.literal("")),
  source: z.enum(["WEB", "WHATSAPP", "ADMIN"]).default("WEB"),
});

export const productRequestProgressSchema = z.object({
  requestId: z.string().uuid(),
  status: z.enum(REQUEST_STATUSES),
  note: optionalText(1000),
  supplierId: z.string().uuid().optional().or(z.literal("")),
  assignedTo: z.string().uuid().optional().or(z.literal("")),
  expectedAt: optionalText(20),
  customerVisible: z.boolean().default(true),
});

export const productRequestLinkSchema = z.object({
  requestId: z.string().uuid(),
  productId: z.string().uuid(),
  variantId: z.string().uuid().optional().or(z.literal("")),
  note: optionalText(1000),
});

function requestNumber() {
  return `PR-${new Date().toISOString().slice(2, 10).replace(/-/g, "")}-${randomToken(6).replace(/[^a-z0-9]/gi, "").slice(0, 8).toUpperCase()}`;
}

function cleanEmail(value: string | null | undefined) {
  const email = (value ?? "").trim().toLowerCase();
  return email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null;
}

function cleanPhone(value: string | null | undefined) {
  const raw = (value ?? "").trim();
  if (!raw) return null;
  const digits = raw.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15 ? `+${digits}` : null;
}

function canView(actor: SessionUser) {
  if (!hasPermission(actor, "customers.view") && !hasPermission(actor, "products.manage") && !hasPermission(actor, "procurement.manage")) throw new ForbiddenError();
}

function canManage(actor: SessionUser) {
  if (!hasPermission(actor, "customers.manage") && !hasPermission(actor, "products.manage")) throw new ForbiddenError();
}

async function scopeFor(actor: SessionUser | null) {
  return getBranchScope(actor);
}

function assertScope(scope: BranchScope, branchId: string | null | undefined) {
  if (!scopeAllowsBranch(scope, branchId)) throw new AppError("You do not have access to this request's branch.", "BRANCH_ACCESS_DENIED", 403);
}

async function recordEvent(
  tx: DbOrTx,
  requestId: string,
  fromStatus: string | null,
  toStatus: RequestStatus,
  input: { note?: string | null; actorId?: string | null; customerVisible?: boolean },
) {
  await tx.insert(productRequestEvents).values({
    requestId,
    fromStatus,
    toStatus,
    note: input.note?.slice(0, 1000) || null,
    isCustomerVisible: input.customerVisible ?? true,
    actorId: input.actorId ?? null,
  });
}

export async function lockRequest(tx: DbOrTx, id: string) {
  const [row] = await tx.select().from(productRequests).where(eq(productRequests.id, id)).for("update").limit(1);
  if (!row) throw new NotFoundError("Product request not found.", "PRODUCT_REQUEST_NOT_FOUND");
  return row;
}

/**
 * Creates a demand request from a customer, guest or staff member. The resulting request is a
 * real procurement record, not a note: it can be assigned, sourced, converted to a requisition,
 * linked to a product and eventually to the customer's order.
 */
export async function createProductRequest(raw: unknown, actor: SessionUser | null = null) {
  const v = productRequestSchema.parse(raw);
  const email = cleanEmail(v.email);
  const phone = cleanPhone(v.phone);
  if (!actor && !email && !phone) throw new AppError("Leave an email address or phone number so we can update you.", "PRODUCT_REQUEST_CONTACT_REQUIRED", 400);
  const scope = await scopeFor(actor);
  assertScope(scope, v.branchId || null);
  if (v.subBrandId) {
    const [sub] = await db.select({ brandId: subBrands.brandId, name: subBrands.name }).from(subBrands).where(eq(subBrands.id, v.subBrandId)).limit(1);
    if (!sub) throw new AppError("Choose a valid sub-brand.", "INVALID_SUBBRAND", 400);
    if (!v.brandId || sub.brandId !== v.brandId) throw new AppError(`Sub-brand "${sub.name}" belongs to a different brand. Choose the matching brand first.`, "SUBBRAND_REQUIRES_BRAND", 400);
  }
  if (v.brandId) {
    const [brandRow] = await db.select({ id: brands.id }).from(brands).where(eq(brands.id, v.brandId)).limit(1);
    if (!brandRow) throw new AppError("Choose a valid brand.", "INVALID_BRAND", 400);
  }
  const contact = email || phone
    ? (await db
        .select({ id: customerContacts.id })
        .from(customerContacts)
        .where(and(eq(customerContacts.status, "ACTIVE"), or(email ? sql`lower(${customerContacts.email}) = ${email}` : undefined, phone ? eq(customerContacts.phone, phone) : undefined)))
        .limit(1))[0]
    : null;
  const [row] = await db
    .insert(productRequests)
    .values({
      requestNumber: requestNumber(),
      userId: actor?.id ?? null,
      contactId: contact?.id ?? null,
      customerName: actor?.name ?? v.customerName,
      email: actor?.email ?? email,
      phone: phone,
      productName: v.productName,
      description: v.description || null,
      categoryId: v.categoryId || null,
      brandId: v.brandId || null,
      subBrandId: v.subBrandId || null,
      modelNumber: v.modelNumber || null,
      compatibility: v.compatibility || null,
      specifications: v.specifications || null,
      referenceImageUrl: v.referenceImageUrl || null,
      productLink: v.productLink || null,
      instructions: v.instructions || null,
      cartId: v.cartId || null,
      quantity: v.quantity,
      budgetMinor: v.budget === undefined ? null : Math.round(v.budget * 100),
      currency: v.currency.toUpperCase(),
      source: actor ? v.source : "WEB",
      branchId: v.branchId || null,
    })
    .returning();
  await recordEvent(db, row!.id, null, "REQUESTED", { actorId: actor?.id ?? null, note: "Product request submitted." });
  // Notify the authorised administrators (spec K) — deduped by request id.
  const adminEmail = getMainAdminEmail();
  if (adminEmail) {
    await queueNotification({
      template: "crm_message",
      recipient: adminEmail,
      dedupeKey: `product-request-new:${row!.id}`,
      payload: {
        subject: `New product request ${row!.requestNumber}`,
        message: `${row!.customerName} requested ${row!.quantity} × ${row!.productName}${row!.brandId ? "" : ""}.\nOpen the requests desk to review, source and quote.`,
        url: `${process.env.NEXT_PUBLIC_APP_URL ?? ""}/admin/product-requests`,
        ctaLabel: "Open requests",
      },
    });
  }
  await recordCustomerActivity({
    contactId: row!.contactId,
    userId: row!.userId,
    type: "PRODUCT_REQUEST",
    title: `Product request ${row!.requestNumber}`,
    description: `${row!.quantity} × ${row!.productName}`,
    entityType: "product_request",
    entityId: row!.id,
    branchId: row!.branchId,
    actorId: actor?.id ?? null,
  });
  await audit({ actorId: actor?.id ?? null, action: "product_request.create", entityType: "product_request", entityId: row!.id, metadata: { requestNumber: row!.requestNumber, source: row!.source } });
  return row!;
}

/**
 * Moves a request to a new status inside an EXISTING transaction (caller holds the row
 * lock from `lockRequest`). Records the audit event, customer activity and history note.
 */
export async function transitionRequestTx(
  tx: DbOrTx,
  row: typeof productRequests.$inferSelect,
  toStatus: RequestStatus,
  input: { note?: string | null; actorId: string | null; customerVisible?: boolean; patch?: Partial<typeof productRequests.$inferInsert> },
) {
  if (row.status === toStatus) return row;
  if (!TRANSITIONS[row.status as RequestStatus]?.includes(toStatus)) {
    throw new AppError(`A request cannot move from ${row.status.replace(/_/g, " ")} to ${toStatus.replace(/_/g, " ")}.`, "PRODUCT_REQUEST_TRANSITION_INVALID", 409);
  }
  const [updated] = await tx
    .update(productRequests)
    .set({ status: toStatus, updatedAt: new Date(), ...(input.patch ?? {}) })
    .where(eq(productRequests.id, row.id))
    .returning();
  await recordEvent(tx, row.id, row.status, toStatus, { note: input.note, actorId: input.actorId, customerVisible: input.customerVisible });
  await recordCustomerActivity(
    {
      contactId: row.contactId,
      userId: row.userId,
      type: "PRODUCT_REQUEST",
      title: `Request ${row.requestNumber}: ${toStatus.replace(/_/g, " ").toLowerCase()}`,
      description: input.customerVisible === false ? null : input.note,
      entityType: "product_request",
      entityId: row.id,
      branchId: row.branchId,
      actorId: input.actorId,
    },
    tx,
  );
  await audit({ actorId: input.actorId, action: `product_request.${toStatus.toLowerCase()}`, entityType: "product_request", entityId: row.id, metadata: { from: row.status, to: toStatus } }, tx);
  return updated!;
}

/** Statuses a request may hold, for validation by quotation workflows. */
export type ProductRequestStatus = RequestStatus;
export const PRODUCT_REQUEST_STATUSES: readonly RequestStatus[] = REQUEST_STATUSES;

async function transitionProductRequest(
  id: string,
  toStatus: RequestStatus,
  actor: SessionUser,
  input: { note?: string | null; customerVisible?: boolean; patch?: Partial<typeof productRequests.$inferInsert> },
) {
  canManage(actor);
  return db.transaction(async (tx) => {
    const row = await lockRequest(tx, id);
    assertScope(await scopeFor(actor), row.branchId);
    return transitionRequestTx(tx, row, toStatus, { ...input, actorId: actor.id });
  });
}

export async function progressProductRequest(raw: unknown, actor: SessionUser) {
  const v = productRequestProgressSchema.parse(raw);
  return transitionProductRequest(v.requestId, v.status, actor, {
    note: v.note,
    customerVisible: v.customerVisible,
    patch: {
      ...(v.supplierId ? { supplierId: v.supplierId } : {}),
      ...(v.assignedTo ? { assignedTo: v.assignedTo } : {}),
      ...(v.expectedAt ? { expectedAt: new Date(`${v.expectedAt}T00:00:00+01:00`) } : {}),
      ...(v.status === "REJECTED" ? { staffNote: v.note || null } : {}),
    },
  });
}

/** Assigns sourcing without moving backwards through the public workflow. */
export async function startProductRequestSourcing(
  requestId: string,
  input: { supplierId?: string | null; assignedTo?: string | null; expectedAt?: string | null; note: string },
  actor: SessionUser,
) {
  if (!hasPermission(actor, "procurement.manage") && !hasPermission(actor, "products.manage") && !hasPermission(actor, "customers.manage")) throw new ForbiddenError();
  const note = input.note.trim();
  if (note.length < 3) throw new AppError("Add a sourcing note so the next staff member knows what is happening.", "SOURCING_NOTE_REQUIRED", 400);
  return db.transaction(async (tx) => {
    const row = await lockRequest(tx, requestId);
    assertScope(await scopeFor(actor), row.branchId);
    if (!["REQUESTED", "REVIEWING", "SOURCING"].includes(row.status)) throw new AppError("Only requested, reviewing or sourcing requests can be assigned for sourcing.", "PRODUCT_REQUEST_NOT_SOURCEABLE", 409);
    if (input.supplierId) {
      const [supplier] = await tx.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, input.supplierId)).limit(1);
      if (!supplier) throw new NotFoundError("Supplier not found.", "SUPPLIER_NOT_FOUND");
    }
    const [updated] = await tx
      .update(productRequests)
      .set({
        status: "SOURCING",
        supplierId: input.supplierId || row.supplierId,
        assignedTo: input.assignedTo || row.assignedTo,
        expectedAt: input.expectedAt ? new Date(`${input.expectedAt}T00:00:00+01:00`) : row.expectedAt,
        updatedAt: new Date(),
      })
      .where(eq(productRequests.id, requestId))
      .returning();
    if (row.status !== "SOURCING") await recordEvent(tx, requestId, row.status, "SOURCING", { note, actorId: actor.id });
    else await tx.insert(productRequestEvents).values({ requestId, fromStatus: "SOURCING", toStatus: "SOURCING", note, actorId: actor.id });
    await recordCustomerActivity({ contactId: row.contactId, userId: row.userId, type: "PRODUCT_REQUEST", title: `Request ${row.requestNumber}: sourcing started`, description: note, entityType: "product_request", entityId: requestId, branchId: row.branchId, actorId: actor.id }, tx);
    await audit({ actorId: actor.id, action: "product_request.sourcing", entityType: "product_request", entityId: requestId, metadata: { supplierId: input.supplierId || null, assignedTo: input.assignedTo || null } }, tx);
    return updated!;
  });
}

export async function linkProductRequestToProduct(raw: unknown, actor: SessionUser) {
  const v = productRequestLinkSchema.parse(raw);
  canManage(actor);
  return db.transaction(async (tx) => {
    const row = await lockRequest(tx, v.requestId);
    assertScope(await scopeFor(actor), row.branchId);
    const [product] = await tx.select({ id: products.id, name: products.name, status: products.status }).from(products).where(and(eq(products.id, v.productId), isNull(products.deletedAt))).limit(1);
    if (!product) throw new NotFoundError("Product not found.", "PRODUCT_NOT_FOUND");
    if (v.variantId) {
      const [variant] = await tx.select({ id: productVariants.id }).from(productVariants).where(and(eq(productVariants.id, v.variantId), eq(productVariants.productId, v.productId), isNull(productVariants.deletedAt))).limit(1);
      if (!variant) throw new AppError("That variant does not belong to the selected product.", "PRODUCT_VARIANT_MISMATCH", 400);
    }
    const nextStatus: RequestStatus = ["FULFILLED", "REJECTED", "CANCELLED"].includes(row.status) ? (row.status as RequestStatus) : "LISTED";
    const [updated] = await tx
      .update(productRequests)
      .set({ productId: v.productId, status: nextStatus, updatedAt: new Date() })
      .where(eq(productRequests.id, row.id))
      .returning();
    if (nextStatus !== row.status) await recordEvent(tx, row.id, row.status, "LISTED", { note: v.note || `Linked to catalogue product: ${product.name}`, actorId: actor.id });
    await recordCustomerActivity({ contactId: row.contactId, userId: row.userId, type: "PRODUCT_REQUEST", title: `Request ${row.requestNumber}: product listed`, description: product.name, entityType: "product_request", entityId: row.id, branchId: row.branchId, actorId: actor.id }, tx);
    await audit({ actorId: actor.id, action: "product_request.linked_product", entityType: "product_request", entityId: row.id, metadata: { productId: v.productId, variantId: v.variantId || null } }, tx);
    return updated!;
  });
}

const productFromRequestSchema = z.object({
  requestId: z.string().uuid(),
  name: z.string().trim().min(3).max(160),
  categoryId: z.string().uuid(),
  brandId: z.string().uuid().nullable().optional(),
  subBrandId: z.string().uuid().nullable().optional(),
  retailPriceMinor: z.number().int().positive().max(2_000_000_000),
  status: z.enum(["DRAFT", "ACTIVE"]).default("DRAFT"),
  note: z.string().trim().max(1000).optional(),
});

/**
 * One-click catalogue product from a customer request: builds a product
 * from the request's own fields (name, description, specifications,
 * model number, customer-stated compatibility, reference photo and its
 * category/brand when staff confirm them) so nobody retypes the form,
 * then links the request to the new product exactly like the manual
 * link flow. The product starts as a draft unless staff choose live —
 * publish it before notifying the customer.
 */
export async function createProductFromProductRequest(raw: unknown, actor: SessionUser) {
  const v = productFromRequestSchema.parse(raw);
  canManage(actor);
  const [row] = await db.select().from(productRequests).where(eq(productRequests.id, v.requestId)).limit(1);
  if (!row) throw new NotFoundError("Product request not found.", "PRODUCT_REQUEST_NOT_FOUND");
  assertScope(await scopeFor(actor), row.branchId);
  if (row.productId) throw new AppError("This request is already linked to a catalogue product.", "PRODUCT_REQUEST_ALREADY_LINKED", 409);
  if (["FULFILLED", "REJECTED", "CANCELLED"].includes(row.status)) throw new AppError("This request is already closed.", "PRODUCT_REQUEST_CLOSED", 409);

  const descriptionParts: string[] = [];
  if (row.description?.trim()) descriptionParts.push(row.description.trim());
  if (row.compatibility?.trim()) descriptionParts.push(`Customer-stated compatibility: ${row.compatibility.trim()}. Please confirm your device model before ordering.`);
  if (row.instructions?.trim()) descriptionParts.push(row.instructions.trim());
  const specs: Record<string, string> = {};
  if (row.modelNumber?.trim()) specs["Model number"] = row.modelNumber.trim().slice(0, 300);
  if (row.specifications?.trim()) specs["Customer specifications"] = row.specifications.trim().slice(0, 300);
  const refImage = row.referenceImageUrl?.trim();
  const images = refImage && refImage.length <= 600 && (refImage.startsWith("/") || /^https:\/\//i.test(refImage))
    ? [{ url: refImage, alt: v.name }]
    : [];

  const saved = await saveProduct(
    {
      name: v.name,
      description: descriptionParts.join("\n\n").slice(0, 8000),
      categoryId: v.categoryId,
      brandId: v.brandId ?? row.brandId ?? null,
      subBrandId: v.subBrandId ?? row.subBrandId ?? null,
      status: v.status,
      specs,
      images,
      deviceIds: [],
      variants: [{ sku: "", name: "Standard", retailPrice: v.retailPriceMinor, minWholesaleQty: 1, stock: 0, lowStockThreshold: 5 }],
    },
    actor.id,
  );
  const linked = await linkProductRequestToProduct(
    { requestId: row.id, productId: saved.id, note: v.note || `Catalogue product created from request ${row.requestNumber}` },
    actor,
  );
  await audit({ actorId: actor.id, action: "product_request.created_product", entityType: "product_request", entityId: row.id, metadata: { productId: saved.id, status: v.status, priceMinor: v.retailPriceMinor } });
  return { productId: saved.id, productSlug: saved.slug, request: linked };
}

export async function linkProductRequestToPurchaseOrder(requestId: string, purchaseOrderId: string, actor: SessionUser) {
  if (!hasPermission(actor, "procurement.manage")) throw new ForbiddenError();
  return db.transaction(async (tx) => {
    const row = await lockRequest(tx, requestId);
    assertScope(await scopeFor(actor), row.branchId);
    const [po] = await tx.select().from(purchaseOrders).where(eq(purchaseOrders.id, purchaseOrderId)).limit(1);
    if (!po) throw new NotFoundError("Purchase order not found.", "PURCHASE_ORDER_NOT_FOUND");
    if (["FULFILLED", "REJECTED", "CANCELLED"].includes(row.status)) throw new AppError("This request is already closed.", "PRODUCT_REQUEST_CLOSED", 409);
    const [updated] = await tx
      .update(productRequests)
      .set({ purchaseOrderId, supplierId: po.supplierId, status: "ORDERED", expectedAt: po.expectedAt, branchId: row.branchId ?? po.branchId, updatedAt: new Date() })
      .where(eq(productRequests.id, requestId))
      .returning();
    await recordEvent(tx, requestId, row.status, "ORDERED", { note: `Purchase order ${po.number} raised with supplier.`, actorId: actor.id });
    await recordCustomerActivity({ contactId: row.contactId, userId: row.userId, type: "PRODUCT_REQUEST", title: `Request ${row.requestNumber}: ordered from supplier`, description: `Purchase order ${po.number}.`, entityType: "product_request", entityId: requestId, branchId: row.branchId ?? po.branchId, actorId: actor.id }, tx);
    await audit({ actorId: actor.id, action: "product_request.purchase_ordered", entityType: "product_request", entityId: requestId, metadata: { purchaseOrderId, purchaseOrderNumber: po.number } }, tx);
    return updated!;
  });
}

/** Sends a transactional availability update. Never treated as marketing. */
export async function notifyProductRequestCustomer(requestId: string, actor: SessionUser, note?: string | null) {
  canManage(actor);
  return db.transaction(async (tx) => {
    const row = await lockRequest(tx, requestId);
    assertScope(await scopeFor(actor), row.branchId);
    if (!["LISTED", "NOTIFIED"].includes(row.status)) throw new AppError("Link the request to an available product before notifying the customer.", "PRODUCT_REQUEST_NOT_LISTED", 409);
    if (!row.email && !row.phone) throw new AppError("This request has no customer contact channel.", "PRODUCT_REQUEST_CONTACT_MISSING", 409);
    const [product] = row.productId ? await tx.select({ name: products.name, slug: products.slug }).from(products).where(eq(products.id, row.productId)).limit(1) : [];
    const productUrl = product ? `${process.env.NEXT_PUBLIC_APP_URL ?? ""}/products/${product.slug}` : null;
    const [whatsappConsent] = row.phone
      ? await tx
          .select({ whatsappOptIn: customerProfiles.whatsappOptIn })
          .from(customerProfiles)
          .where(row.userId ? eq(customerProfiles.userId, row.userId) : sql`false`)
          .limit(1)
      : [];
    const [contactConsent] = row.phone && row.contactId
      ? await tx.select({ whatsappOptIn: customerContacts.whatsappOptIn }).from(customerContacts).where(eq(customerContacts.id, row.contactId)).limit(1)
      : [];
    const whatsappAllowed = Boolean(whatsappConsent?.whatsappOptIn || contactConsent?.whatsappOptIn);
    if (!row.email && !whatsappAllowed) {
      throw new AppError("This customer has no consented notification channel. Email the customer directly or record their WhatsApp opt-in first.", "PRODUCT_REQUEST_CONSENT_REQUIRED", 409);
    }
    if (row.email) {
      await queueNotification({
        template: "crm_message",
        recipient: row.email,
        userId: row.userId,
        payload: {
          subject: `Your requested product is available — ${row.requestNumber}`,
          message: `Good news, ${row.customerName}. ${product?.name ?? row.productName} is now available at AVALON.${note ? `\n\n${note}` : ""}`,
          url: productUrl,
          ctaLabel: "View product",
        },
        dedupeKey: `product-request:${row.id}:email:${row.productId ?? "listed"}`,
      }, tx);
    }
    if (row.phone && whatsappAllowed) {
      await queueNotification({
        template: "crm_message",
        recipient: row.phone,
        userId: row.userId,
        channel: "WHATSAPP",
        payload: {
          subject: `Your requested product is available`,
          message: `Good news, ${row.customerName}. ${product?.name ?? row.productName} is now available at AVALON.${note ? ` ${note}` : ""}`,
          url: productUrl,
          ctaLabel: "View product",
        },
        dedupeKey: `product-request:${row.id}:whatsapp:${row.productId ?? "listed"}`,
      }, tx);
    }
    const [updated] = await tx.update(productRequests).set({ status: "NOTIFIED", updatedAt: new Date() }).where(eq(productRequests.id, requestId)).returning();
    await recordEvent(tx, requestId, row.status, "NOTIFIED", { note: note || "Customer notified that the product is available.", actorId: actor.id });
    await recordCustomerActivity({ contactId: row.contactId, userId: row.userId, type: "PRODUCT_REQUEST", title: `Request ${row.requestNumber}: customer notified`, description: note, entityType: "product_request", entityId: requestId, branchId: row.branchId, actorId: actor.id }, tx);
    await audit({ actorId: actor.id, action: "product_request.notified", entityType: "product_request", entityId: requestId, metadata: { email: Boolean(row.email), whatsapp: Boolean(row.phone && whatsappAllowed) } }, tx);
    return { request: updated!, channels: [row.email ? "EMAIL" : null, row.phone && whatsappAllowed ? "WHATSAPP" : null].filter(Boolean) as string[] };
  });
}

export async function linkProductRequestToOrder(requestId: string, orderId: string, actor: SessionUser) {
  canManage(actor);
  return db.transaction(async (tx) => {
    const row = await lockRequest(tx, requestId);
    assertScope(await scopeFor(actor), row.branchId);
    const [order] = await tx.select({ id: orders.id, number: orders.number, userId: orders.userId, email: orders.email }).from(orders).where(eq(orders.id, orderId)).limit(1);
    if (!order) throw new NotFoundError("Order not found.", "ORDER_NOT_FOUND");
    if (["REJECTED", "CANCELLED"].includes(row.status)) throw new AppError("A rejected or cancelled request cannot be fulfilled.", "PRODUCT_REQUEST_CLOSED", 409);
    if (row.userId && order.userId && row.userId !== order.userId) throw new AppError("This order belongs to a different customer account.", "PRODUCT_REQUEST_ORDER_CUSTOMER_MISMATCH", 409);
    const [updated] = await tx.update(productRequests).set({ orderId, status: "FULFILLED", userId: row.userId ?? order.userId, updatedAt: new Date() }).where(eq(productRequests.id, requestId)).returning();
    await recordEvent(tx, requestId, row.status, "FULFILLED", { note: `Fulfilled through order ${order.number}.`, actorId: actor.id });
    await recordCustomerActivity({ contactId: row.contactId, userId: row.userId ?? order.userId, type: "PRODUCT_REQUEST", title: `Request ${row.requestNumber}: fulfilled`, description: `Customer order ${order.number}.`, entityType: "product_request", entityId: requestId, branchId: row.branchId, actorId: actor.id }, tx);
    await audit({ actorId: actor.id, action: "product_request.fulfilled", entityType: "product_request", entityId: requestId, metadata: { orderId, orderNumber: order.number } }, tx);
    return updated!;
  });
}

export async function listProductRequests(actor: SessionUser, opts: { status?: string; q?: string; brandId?: string; subBrandId?: string; orderId?: string; limit?: number } = {}) {
  canView(actor);
  const scope = await scopeFor(actor);
  const q = opts.q?.trim();
  const rows = await db
    .select({
      request: productRequests,
      supplierName: suppliers.name,
      branchName: branches.name,
      productName: products.name,
      productSlug: products.slug,
      orderNumber: orders.number,
      assignedName: sql<string | null>`au.name`,
    })
    .from(productRequests)
    .leftJoin(suppliers, eq(suppliers.id, productRequests.supplierId))
    .leftJoin(branches, eq(branches.id, productRequests.branchId))
    .leftJoin(products, eq(products.id, productRequests.productId))
    .leftJoin(orders, eq(orders.id, productRequests.orderId))
    .leftJoin(sql`users au`, sql`au.id = ${productRequests.assignedTo}`)
    .where(
      and(
        opts.status && opts.status !== "ALL" ? eq(productRequests.status, opts.status as RequestStatus) : undefined,
        opts.brandId ? eq(productRequests.brandId, opts.brandId) : undefined,
        opts.subBrandId ? eq(productRequests.subBrandId, opts.subBrandId) : undefined,
        opts.orderId ? eq(productRequests.orderId, opts.orderId) : undefined,
        q ? or(sql`${productRequests.requestNumber} ilike ${`%${q}%`}`, sql`${productRequests.productName} ilike ${`%${q}%`}`, sql`${productRequests.customerName} ilike ${`%${q}%`}`, sql`${productRequests.email} ilike ${`%${q}%`}`) : undefined,
        scope.unrestricted ? undefined : or(isNull(productRequests.branchId), sql`${productRequests.branchId} in (${sql.join(scope.branchIds.map((id) => sql`${id}`), sql`, `)})`),
      ),
    )
    .orderBy(desc(productRequests.createdAt))
    .limit(Math.min(Math.max(opts.limit ?? 200, 1), 500));
  return rows;
}

export async function getProductRequest(id: string, actor: SessionUser) {
  canView(actor);
  const [row] = await db
    .select({
      request: productRequests,
      supplierName: suppliers.name,
      branchName: branches.name,
      productName: products.name,
      productSlug: products.slug,
      orderNumber: orders.number,
      purchaseOrderNumber: purchaseOrders.number,
      assignedName: sql<string | null>`au.name`,
    })
    .from(productRequests)
    .leftJoin(suppliers, eq(suppliers.id, productRequests.supplierId))
    .leftJoin(branches, eq(branches.id, productRequests.branchId))
    .leftJoin(products, eq(products.id, productRequests.productId))
    .leftJoin(orders, eq(orders.id, productRequests.orderId))
    .leftJoin(purchaseOrders, eq(purchaseOrders.id, productRequests.purchaseOrderId))
    .leftJoin(sql`users au`, sql`au.id = ${productRequests.assignedTo}`)
    .where(eq(productRequests.id, id))
    .limit(1);
  if (!row) throw new NotFoundError("Product request not found.", "PRODUCT_REQUEST_NOT_FOUND");
  assertScope(await scopeFor(actor), row.request.branchId);
  const events = await db
    .select({ event: productRequestEvents, actorName: users.name })
    .from(productRequestEvents)
    .leftJoin(users, eq(users.id, productRequestEvents.actorId))
    .where(eq(productRequestEvents.requestId, id))
    .orderBy(asc(productRequestEvents.createdAt));
  return { ...row, events };
}

/** Fields a customer may edit while the request is still attached to their cart. */
const cartEditable = productRequestSchema.pick({
  productName: true, description: true, categoryId: true, brandId: true, subBrandId: true,
  modelNumber: true, compatibility: true, specifications: true, referenceImageUrl: true,
  productLink: true, instructions: true, quantity: true, budget: true, currency: true,
});

/**
 * Edits a product request while it is still in the shopping cart. Ownership is the
 * cart itself: the row must be attached to the caller's cart and still REQUESTED,
 * so a customer can never touch another order's or another cart's requests.
 */
export async function updateCartProductRequest(input: { id: string; cartId: string; fields: unknown }, actor: SessionUser | null) {
  const v = cartEditable.parse(input.fields);
  const [row] = await db.select().from(productRequests).where(eq(productRequests.id, input.id)).limit(1);
  if (!row || row.cartId !== input.cartId || row.status !== "REQUESTED") {
    throw new NotFoundError("Product request not found.", "PRODUCT_REQUEST_NOT_FOUND");
  }
  if (actor && row.userId && row.userId !== actor.id) throw new ForbiddenError("This request belongs to another customer.", "REQUEST_OWNERSHIP_DENIED");
  if (v.subBrandId) {
    const [sub] = await db.select({ brandId: subBrands.brandId, name: subBrands.name }).from(subBrands).where(eq(subBrands.id, v.subBrandId)).limit(1);
    if (!sub) throw new AppError("Choose a valid sub-brand.", "INVALID_SUBBRAND", 400);
    if (!v.brandId || sub.brandId !== v.brandId) throw new AppError(`Sub-brand "${sub.name}" belongs to a different brand. Choose the matching brand first.`, "SUBBRAND_REQUIRES_BRAND", 400);
  }
  const [updated] = await db
    .update(productRequests)
    .set({
      productName: v.productName,
      description: v.description || null,
      categoryId: v.categoryId || null,
      brandId: v.brandId || null,
      subBrandId: v.subBrandId || null,
      modelNumber: v.modelNumber || null,
      compatibility: v.compatibility || null,
      specifications: v.specifications || null,
      referenceImageUrl: v.referenceImageUrl || null,
      productLink: v.productLink || null,
      instructions: v.instructions || null,
      quantity: v.quantity,
      budgetMinor: v.budget === undefined ? row.budgetMinor : Math.round(v.budget * 100),
      updatedAt: new Date(),
    })
    .where(eq(productRequests.id, input.id))
    .returning();
  return updated!;
}

/** Removes a not-yet-submitted request from the caller's cart. */
export async function removeCartProductRequest(input: { id: string; cartId: string }, actor: SessionUser | null) {
  const [row] = await db.select().from(productRequests).where(eq(productRequests.id, input.id)).limit(1);
  if (!row || row.cartId !== input.cartId || row.status !== "REQUESTED") {
    throw new NotFoundError("Product request not found.", "PRODUCT_REQUEST_NOT_FOUND");
  }
  if (actor && row.userId && row.userId !== actor.id) throw new ForbiddenError("This request belongs to another customer.", "REQUEST_OWNERSHIP_DENIED");
  await db.delete(productRequestEvents).where(eq(productRequestEvents.requestId, row.id));
  await db.delete(productRequests).where(eq(productRequests.id, row.id));
  return { id: row.id };
}

/** Requests attached to a shopping cart (checkout review + cart management). */
export async function listCartProductRequests(cartId: string) {
  if (!cartId) return [];
  return db.select().from(productRequests).where(eq(productRequests.cartId, cartId)).orderBy(asc(productRequests.createdAt));
}

/** Minimal taxonomy for the storefront request forms (Category → Brand → Sub-brand). */
export async function listRequestTaxonomy() {
  const [cats, brs, subs, links] = await Promise.all([
    db.select({ id: categories.id, name: categories.name }).from(categories).where(eq(categories.isActive, true)).orderBy(asc(categories.name)),
    db.select({ id: brands.id, name: brands.name }).from(brands).where(eq(brands.isActive, true)).orderBy(asc(brands.name)),
    db.select({ id: subBrands.id, brandId: subBrands.brandId, name: subBrands.name }).from(subBrands).where(eq(subBrands.isActive, true)).orderBy(asc(subBrands.name)),
    db.select({ categoryId: categoryBrands.categoryId, brandId: categoryBrands.brandId }).from(categoryBrands),
  ]);
  const brandIdsByCategory = new Map<string, string[]>();
  for (const l of links) brandIdsByCategory.set(l.categoryId, [...(brandIdsByCategory.get(l.categoryId) ?? []), l.brandId]);
  return {
    categories: cats.map((c) => ({ ...c, brandIds: brandIdsByCategory.get(c.id) ?? [] })),
    brands: brs,
    subBrands: subs,
  };
}

export async function listMyProductRequests(userId: string) {
  const rows = await db
    .select({ request: productRequests, productName: products.name, productSlug: products.slug, orderNumber: orders.number })
    .from(productRequests)
    .leftJoin(products, eq(products.id, productRequests.productId))
    .leftJoin(orders, eq(orders.id, productRequests.orderId))
    .where(eq(productRequests.userId, userId))
    .orderBy(desc(productRequests.createdAt))
    .limit(100);
  return rows;
}

/** Request-number + email lookup for guests; the response never exposes staff notes. */
export async function trackProductRequest(requestNumberRaw: string, emailRaw: string) {
  const number = requestNumberRaw.trim().toUpperCase();
  const email = cleanEmail(emailRaw);
  if (!number || !email) return null;
  const [row] = await db
    .select({
      id: productRequests.id,
      requestNumber: productRequests.requestNumber,
      productName: productRequests.productName,
      quantity: productRequests.quantity,
      status: productRequests.status,
      createdAt: productRequests.createdAt,
      updatedAt: productRequests.updatedAt,
      expectedAt: productRequests.expectedAt,
      listedProductName: products.name,
      listedProductSlug: products.slug,
      orderNumber: orders.number,
    })
    .from(productRequests)
    .leftJoin(products, eq(products.id, productRequests.productId))
    .leftJoin(orders, eq(orders.id, productRequests.orderId))
    .where(and(eq(productRequests.requestNumber, number), sql`lower(${productRequests.email}) = ${email}`))
    .limit(1);
  if (!row) return null;
  const events = await db
    .select({ toStatus: productRequestEvents.toStatus, note: productRequestEvents.note, createdAt: productRequestEvents.createdAt })
    .from(productRequestEvents)
    .where(and(eq(productRequestEvents.requestId, row.id), eq(productRequestEvents.isCustomerVisible, true)))
    .orderBy(asc(productRequestEvents.createdAt));
  const { id: _id, ...publicRow } = row;
  return { ...publicRow, events };
}

/** Used by customer-facing pages to avoid leaking another account's request id. */
export async function getMyProductRequest(id: string, userId: string) {
  const [row] = await db
    .select({ request: productRequests, productName: products.name, productSlug: products.slug, orderNumber: orders.number })
    .from(productRequests)
    .leftJoin(products, eq(products.id, productRequests.productId))
    .leftJoin(orders, eq(orders.id, productRequests.orderId))
    .where(and(eq(productRequests.id, id), eq(productRequests.userId, userId)))
    .limit(1);
  if (!row) throw new NotFoundError("Product request not found.", "PRODUCT_REQUEST_NOT_FOUND");
  const events = await db
    .select({ toStatus: productRequestEvents.toStatus, note: productRequestEvents.note, createdAt: productRequestEvents.createdAt })
    .from(productRequestEvents)
    .where(and(eq(productRequestEvents.requestId, id), eq(productRequestEvents.isCustomerVisible, true)))
    .orderBy(asc(productRequestEvents.createdAt));
  return { ...row, events };
}