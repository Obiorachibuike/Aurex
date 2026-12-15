import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { closeDb, db } from "@/db";
import { orders, shippingMethods, shippingZones, whatsappConversations, whatsappMessages } from "@/db/schema";
import { createWhatsAppAccount, ensureWhatsAppConversationForPhone } from "@/services/whatsapp/service";
import { createWhatsAppOrder, linkWhatsAppConversationCustomer, searchWhatsAppProducts } from "@/services/whatsapp/commerce";
import { installFakeGateways } from "../helpers/fake-gateway";
import { LAGOS_ADDRESS, makeProduct, makeUser, stockOf, uniq } from "../helpers/fixtures";

let lagosStandard: string;
beforeAll(async () => {
  const methods = await db.select({ id: shippingMethods.id, name: shippingMethods.name }).from(shippingMethods).innerJoin(shippingZones, eq(shippingZones.id, shippingMethods.zoneId));
  lagosStandard = methods.find((m) => m.name === "Lagos Standard Delivery")!.id;
});
beforeEach(() => {
  installFakeGateways();
  // Keep the gateway fake for payment initialisation and emulate a successful Meta send.
  const gatewayFetch = globalThis.fetch;
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (url.host === "graph.facebook.com") {
      return new Response(JSON.stringify({ messages: [{ id: uniq("wamid") }] }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return gatewayFetch(input, init);
  });
});
afterAll(async () => {
  vi.unstubAllGlobals();
  await closeDb();
});

describe("WhatsApp assisted commerce", () => {
  it("links a customer and creates a real order with payment and secure tracking links", async () => {
    const agent = await makeUser({ role: "support_agent" });
    const customer = await makeUser();
    const { variant } = await makeProduct({ stock: 8, retail: 750_000 });
    const account = await createWhatsAppAccount({
      name: "WhatsApp test",
      phoneNumberId: uniq("wa-phone"),
      webhookVerifyToken: "verify-token",
      accessToken: "access-token",
      appSecret: "app-secret",
    }, agent.id);
    const conversation = await ensureWhatsAppConversationForPhone({
      accountId: account.id,
      phone: "+2348031234567",
      contactName: "WhatsApp Buyer",
    });
    await db.update(whatsappConversations).set({ serviceWindowExpiresAt: new Date(Date.now() + 60_000) }).where(eq(whatsappConversations.id, conversation.id));

    await linkWhatsAppConversationCustomer(conversation.id, customer.id, agent);
    const products = await searchWhatsAppProducts(variant.sku, agent);
    expect(products.some((product) => product.variantId === variant.id)).toBe(true);

    const result = await createWhatsAppOrder({
      conversationId: conversation.id,
      customerId: customer.id,
      contactName: customer.name,
      email: customer.email,
      phone: "+2348031234567",
      address: { ...LAGOS_ADDRESS, fullName: customer.name, country: "NG" },
      shippingMethodId: lagosStandard,
      lines: [{ variantId: variant.id, quantity: 2 }],
    }, agent);

    expect(result.order).toMatchObject({ source: "WHATSAPP", userId: customer.id, status: "AWAITING_PAYMENT", subtotal: 1_500_000 });
    expect(result.paymentUrl).toContain("checkout.paystack.test");
    expect(result.trackingUrl).toContain(`/orders/${result.order.number}?t=`);
    expect(result.messageSent).toBe(true);
    expect(await stockOf(variant.id)).toEqual({ onHand: 8, reserved: 2, available: 6 });

    const stored = await db.select().from(orders).where(eq(orders.id, result.order.id));
    expect(stored[0]).toMatchObject({ source: "WHATSAPP", userId: customer.id });
    const [message] = await db.select().from(whatsappMessages).where(eq(whatsappMessages.conversationId, conversation.id));
    expect(message?.body).toContain(result.order.number);
    expect(message?.body).toContain(result.paymentUrl!);
    expect(message?.body).toContain(result.trackingUrl);

    const [updatedConversation] = await db.select().from(whatsappConversations).where(eq(whatsappConversations.id, conversation.id));
    expect(updatedConversation?.customerId).toBe(customer.id);
  });

  it("supports guest orders and refuses to create orders for an unprivileged customer", async () => {
    const agent = await makeUser({ role: "support_agent" });
    const customer = await makeUser();
    const { variant } = await makeProduct({ stock: 3, retail: 500_000 });
    const account = await createWhatsAppAccount({
      name: "Guest WhatsApp line",
      phoneNumberId: uniq("wa-phone"),
      webhookVerifyToken: "verify-token",
      accessToken: "access-token",
      appSecret: "app-secret",
    }, agent.id);
    const conversation = await ensureWhatsAppConversationForPhone({ accountId: account.id, phone: "+2348037654321", contactName: "Guest Buyer" });
    await db.update(whatsappConversations).set({ serviceWindowExpiresAt: new Date(Date.now() + 60_000) }).where(eq(whatsappConversations.id, conversation.id));

    await expect(createWhatsAppOrder({
      conversationId: conversation.id,
      contactName: "Guest Buyer",
      email: `${uniq("guest")}@example.com`,
      phone: "+2348037654321",
      address: { ...LAGOS_ADDRESS, fullName: "Guest Buyer", country: "NG" },
      shippingMethodId: lagosStandard,
      lines: [{ variantId: variant.id, quantity: 1 }],
    }, customer)).rejects.toMatchObject({ status: 403 });

    const result = await createWhatsAppOrder({
      conversationId: conversation.id,
      contactName: "Guest Buyer",
      email: `${uniq("guest")}@example.com`,
      phone: "+2348037654321",
      address: { ...LAGOS_ADDRESS, fullName: "Guest Buyer", country: "NG" },
      shippingMethodId: lagosStandard,
      lines: [{ variantId: variant.id, quantity: 1 }],
    }, agent);
    expect(result.order.userId).toBeNull();
    expect(result.order.source).toBe("WHATSAPP");
    expect(result.order.total).toBeGreaterThan(0);
  });
});
