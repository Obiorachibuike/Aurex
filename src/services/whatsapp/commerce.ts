import { and, desc, eq, ilike, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { cartItems, carts, orders, roles, users, whatsappConversations } from "@/db/schema";
import { AppError, ForbiddenError, NotFoundError } from "@/lib/errors";
import { escapeLike } from "@/lib/utils";
import { getUserContext, hasPermission, type SessionUser } from "../auth";
import { loadCartLines } from "../cart";
import { orderUrl, type OrderRow } from "../order-shared";
import { placeOrder } from "../orders";
import { pricingContextFor } from "../pricing";
import { searchPosProducts } from "../pos";
import { audit } from "../audit";
import { sendConversationMessage } from "./service";

export const whatsappOrderSchema = z.object({
  conversationId: z.string().uuid(),
  customerId: z.string().uuid().nullish(),
  contactName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(254),
  phone: z.string().trim().min(7).max(40),
  address: z.object({
    fullName: z.string().trim().min(2).max(120),
    line1: z.string().trim().min(3).max(200),
    line2: z.string().trim().max(200).optional().or(z.literal("")),
    city: z.string().trim().min(2).max(100),
    state: z.string().trim().min(2).max(100),
    country: z.string().trim().length(2).default("NG"),
    postalCode: z.string().trim().max(20).optional().or(z.literal("")),
  }),
  shippingMethodId: z.string().uuid(),
  notes: z.string().trim().max(500).optional().or(z.literal("")),
  provider: z.enum(["PAYSTACK", "FLUTTERWAVE"]).optional(),
  lines: z
    .array(z.object({ variantId: z.string().uuid(), quantity: z.number().int().min(1).max(10_000) }))
    .min(1)
    .max(100),
});

export type WhatsAppOrderInput = z.input<typeof whatsappOrderSchema>;

function assertCanWorkConversations(actor: SessionUser) {
  if (!hasPermission(actor, "whatsapp.view") && !hasPermission(actor, "orders.view")) throw new ForbiddenError();
}

function assertCanLinkCustomer(actor: SessionUser) {
  if (!hasPermission(actor, "whatsapp.edit") && !hasPermission(actor, "whatsapp.create") && !hasPermission(actor, "customers.edit") && !hasPermission(actor, "customers.manage")) {
    throw new ForbiddenError();
  }
}

function assertCanCreateOrder(actor: SessionUser) {
  if (!hasPermission(actor, "whatsapp.create") && !hasPermission(actor, "orders.create") && !hasPermission(actor, "orders.manage")) {
    throw new ForbiddenError("You do not have permission to create an order from a conversation.", "WHATSAPP_ORDER_FORBIDDEN");
  }
}

/** Search customer accounts only; financial/credit fields never leave the server in this path. */
export async function searchWhatsAppCustomers(query: string, actor: SessionUser) {
  assertCanWorkConversations(actor);
  const q = query.trim().slice(0, 120);
  const like = q ? `%${escapeLike(q)}%` : null;
  return db
    .select({ id: users.id, name: users.name, email: users.email, phone: users.phone })
    .from(users)
    .innerJoin(roles, eq(roles.id, users.roleId))
    .where(
      and(
        eq(roles.isStaff, false),
        isNull(users.deletedAt),
        like ? or(ilike(users.name, like), ilike(users.email, like), ilike(users.phone, like)) : undefined,
      ),
    )
    .orderBy(users.name)
    .limit(12);
}

export async function getWhatsAppCustomer(customerId: string, actor: SessionUser) {
  assertCanWorkConversations(actor);
  const [customer] = await db
    .select({ id: users.id, name: users.name, email: users.email, phone: users.phone })
    .from(users)
    .innerJoin(roles, eq(roles.id, users.roleId))
    .where(and(eq(users.id, customerId), eq(roles.isStaff, false), isNull(users.deletedAt)))
    .limit(1);
  return customer ?? null;
}

/** Links or unlinks the account a conversation belongs to; no identity merge is implied. */
export async function linkWhatsAppConversationCustomer(conversationId: string, customerId: string | null, actor: SessionUser) {
  assertCanLinkCustomer(actor);
  const [conversation] = await db.select().from(whatsappConversations).where(eq(whatsappConversations.id, conversationId)).limit(1);
  if (!conversation) throw new NotFoundError("Conversation not found.", "WHATSAPP_CONVERSATION_NOT_FOUND");
  if (customerId) {
    const customer = await getWhatsAppCustomer(customerId, actor);
    if (!customer) throw new NotFoundError("That customer account no longer exists.", "CUSTOMER_NOT_FOUND");
  }
  const [updated] = await db
    .update(whatsappConversations)
    .set({ customerId, ...(customerId ? { contactName: conversation.contactName || undefined } : {}), updatedAt: new Date() })
    .where(eq(whatsappConversations.id, conversationId))
    .returning();
  await audit({
    actorId: actor.id,
    action: customerId ? "whatsapp.customer_linked" : "whatsapp.customer_unlinked",
    entityType: "whatsapp_conversation",
    entityId: conversationId,
    metadata: { customerId, phone: conversation.phone },
  });
  return updated!;
}

export async function searchWhatsAppProducts(query: string, actor: SessionUser) {
  assertCanCreateOrder(actor);
  return searchPosProducts(query.trim().slice(0, 120));
}

export type WhatsAppOrderResult = {
  order: OrderRow;
  paymentUrl: string | null;
  trackingUrl: string;
  paymentError: string | null;
  messageSent: boolean;
  messageError: string | null;
};

/**
 * Creates a real, stock-reserved order from a WhatsApp conversation using the normal order
 * service. Prices, stock, shipping, tax, payment attempts and the secure guest token are all
 * produced server-side; the browser only supplies intent.
 */
export async function createWhatsAppOrder(raw: unknown, actor: SessionUser): Promise<WhatsAppOrderResult> {
  assertCanCreateOrder(actor);
  const input = whatsappOrderSchema.parse(raw);
  const [conversation] = await db.select().from(whatsappConversations).where(eq(whatsappConversations.id, input.conversationId)).limit(1);
  if (!conversation) throw new NotFoundError("Conversation not found.", "WHATSAPP_CONVERSATION_NOT_FOUND");

  const linkedCustomerId = input.customerId ?? conversation.customerId;
  const customer = linkedCustomerId ? await getUserContext(linkedCustomerId) : null;
  if (linkedCustomerId && (!customer || customer.isStaff)) {
    throw new AppError("The linked customer account is not available. Unlink it or choose another customer.", "WHATSAPP_CUSTOMER_INVALID", 409);
  }
  if (linkedCustomerId && conversation.customerId !== linkedCustomerId) {
    await linkWhatsAppConversationCustomer(conversation.id, linkedCustomerId, actor);
  }

  // Aggregate duplicate variant rows so the cart cannot hide one row's quantity behind another.
  const quantities = new Map<string, number>();
  for (const line of input.lines) quantities.set(line.variantId, (quantities.get(line.variantId) ?? 0) + line.quantity);
  const lines = [...quantities.entries()].map(([variantId, quantity]) => ({ variantId, quantity }));

  // A dedicated server-owned cart avoids touching the customer's own active web cart.
  const [cart] = await db
    .insert(carts)
    .values({ userId: null, guestEmail: input.email.trim().toLowerCase(), guestPhone: input.phone.trim() })
    .returning();
  const cartId = cart!.id;
  try {
    await db.insert(cartItems).values(lines.map((line) => ({ cartId, variantId: line.variantId, quantity: line.quantity })));
    const priced = await loadCartLines(cartId, pricingContextFor(customer));
    if (!priced.length) throw new AppError("Add at least one available product to the WhatsApp order.", "WHATSAPP_ORDER_EMPTY", 400);
    const unavailable = priced.find((line) => line.issue);
    if (unavailable) {
      throw new AppError(`${unavailable.name}: ${unavailable.issue}`, "WHATSAPP_PRODUCT_UNAVAILABLE", 409);
    }

    const result = await placeOrder({
      cartId,
      user: customer,
      contact: { name: input.contactName, email: input.email, phone: input.phone },
      address: {
        fullName: input.address.fullName,
        phone: input.phone,
        line1: input.address.line1,
        line2: input.address.line2 || null,
        city: input.address.city,
        state: input.address.state,
        country: input.address.country.toUpperCase(),
        postalCode: input.address.postalCode || null,
      },
      shippingMethodId: input.shippingMethodId,
      notes: input.notes || `Order created from WhatsApp conversation ${conversation.phone}.`,
      provider: input.provider ?? null,
      source: "WHATSAPP",
      currency: "NGN",
      locale: `en-${input.address.country.toUpperCase()}`,
      country: input.address.country.toUpperCase(),
    });

    const trackingUrl = orderUrl(result.order);
    const paymentUrl = result.authorizationUrl;
    const total = new Intl.NumberFormat("en-NG", { style: "currency", currency: result.order.currency }).format(result.order.total / 100);
    const body = [
      `Your AVALON order ${result.order.number} is ready.`,
      `Total: ${total}.`,
      paymentUrl ? `Pay securely: ${paymentUrl}` : `Pay on your secure order page: ${trackingUrl}`,
      `Order and tracking link: ${trackingUrl}`,
      "We will only prepare the order after your payment is verified.",
    ].join("\n");

    let messageSent = false;
    let messageError: string | null = null;
    try {
      const sent = await sendConversationMessage({
        conversationId: conversation.id,
        body,
        kind: "SERVICE",
        allowOutsideWindow: false,
        payload: { orderId: result.order.id, orderNumber: result.order.number, paymentUrl, trackingUrl },
      });
      messageSent = sent.status !== "FAILED";
      if (!messageSent) messageError = "The WhatsApp provider rejected the order message.";
    } catch (error) {
      messageError = error instanceof Error ? error.message : "The WhatsApp message could not be sent.";
    }

    await audit({
      actorId: actor.id,
      action: "whatsapp.order_created",
      entityType: "order",
      entityId: result.order.id,
      metadata: { number: result.order.number, conversationId: conversation.id, messageSent },
    });

    return { order: result.order, paymentUrl, trackingUrl, paymentError: result.paymentError, messageSent, messageError };
  } catch (error) {
    // If order creation did not commit, remove the dedicated cart instead of leaving orphan rows.
    await db.delete(carts).where(and(eq(carts.id, cartId), eq(carts.status, "ACTIVE"))).catch(() => undefined);
    throw error;
  }
}

/** Recent WhatsApp-sourced orders for the shared inbox, derived from actual order rows. */
export async function listRecentWhatsAppOrders(limit = 20) {
  return db
    .select({ id: orders.id, number: orders.number, customerName: orders.customerName, total: orders.total, currency: orders.currency, status: orders.status, createdAt: orders.createdAt })
    .from(orders)
    .where(eq(orders.source, "WHATSAPP"))
    .orderBy(desc(orders.createdAt))
    .limit(Math.min(Math.max(limit, 1), 100));
}
