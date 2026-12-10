import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { orders, supportTickets, users } from "@/db/schema";
import { randomToken } from "@/lib/crypto";
import { formatMoney } from "@/lib/utils";
import { searchProducts } from "../catalog";
import { deviceLabel } from "../compatibility";
import { pricingContextFor } from "../pricing";

export type WhatsAppAssistantReply = {
  text: string;
  intent: "GREETING" | "PRODUCT_SEARCH" | "COMPATIBILITY" | "PRICE_STOCK" | "ORDER_STATUS" | "SUPPORT" | "OPT_OUT" | "UNKNOWN";
  evidence: Record<string, unknown>;
};

function customerGreeting(name?: string | null) {
  return `Hello${name ? ` ${name.split(" ")[0]}` : ""}, welcome to AVALON. Ask me about a phone model, a part, live price/stock, compatibility, or your order status.`;
}

function digits(value: string) {
  return value.replace(/\D/g, "");
}

/**
 * Deterministic database-grounded assistant. It never invents catalogue, stock, price or order
 * facts: every answer is generated from rows read through the same services as the storefront.
 */
export async function generateWhatsAppAssistantReply(input: { conversationId: string; phone: string; text: string }): Promise<WhatsAppAssistantReply> {
  const text = input.text.trim();
  const lower = text.toLowerCase();
  if (!text) return { text: customerGreeting(), intent: "GREETING", evidence: {} };
  if (/\b(stop|unsubscribe|opt\s*out)\b/i.test(text)) return { text: "You have been unsubscribed. Reply START to opt back in.", intent: "OPT_OUT", evidence: {} };
  if (/^(hi|hello|hey|good\s+(morning|afternoon|evening)|start)\b/i.test(text)) return { text: customerGreeting(), intent: "GREETING", evidence: {} };

  if (/\b(human|agent|support|complaint|refund|warranty claim)\b/i.test(text)) {
    const [existing] = await db.select().from(users).where(sql`regexp_replace(${users.phone}, '\\D', '', 'g') = ${digits(input.phone)}`).limit(1);
    const number = `SUP-${randomToken(5).replace(/[^a-zA-Z0-9]/g, "").slice(0, 6).toUpperCase()}`;
    await db.insert(supportTickets).values({
      number,
      userId: existing?.id ?? null,
      name: existing?.name ?? null,
      phone: input.phone,
      subject: "WhatsApp support request",
      message: text.slice(0, 2000),
      source: "AI_ESCALATION",
    });
    return {
      text: `I've asked our support team to follow up. Your reference is ${number}. Please include your order number if this is about an existing order.`,
      intent: "SUPPORT",
      evidence: { ticketNumber: number },
    };
  }

  const orderMatch = text.match(/AUR-[A-Z0-9-]+/i);
  if (orderMatch || /\b(order|delivery|where is my|track)\b/i.test(lower)) {
    if (!orderMatch) {
      return { text: "Please send the order number (for example AUR-250101-ABC123). For your privacy, I can only share an order with the phone number used at checkout.", intent: "ORDER_STATUS", evidence: { requiresOrderNumber: true } };
    }
    const number = orderMatch[0].toUpperCase();
    const [order] = await db
      .select({ id: orders.id, number: orders.number, status: orders.status, total: orders.total, currency: orders.currency, createdAt: orders.createdAt, paidAt: orders.paidAt, shippingMethod: orders.shippingMethod })
      .from(orders)
      .where(and(eq(orders.number, number), sql`regexp_replace(${orders.phone}, '\\D', '', 'g') = ${digits(input.phone)}`))
      .limit(1);
    if (!order) {
      return { text: "I couldn't find that order on this WhatsApp number. Please check the number or contact support — I won't guess an order status.", intent: "ORDER_STATUS", evidence: { orderNumber: number, matched: false } };
    }
    const label = order.status.replaceAll("_", " ").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
    return {
      text: `Order ${order.number} is ${label}. Total: ${formatMoney(order.total, order.currency)}. Delivery method: ${order.shippingMethod?.name ?? "not yet assigned"}. ${order.paidAt ? "Payment has been verified." : "Payment has not been verified yet."}`,
      intent: "ORDER_STATUS",
      evidence: { orderId: order.id, orderNumber: order.number, status: order.status, paid: !!order.paidAt },
    };
  }

  const query = text
    .replace(/\b(do you have|is|are|what is|what's|how much|price|stock|available|compatibility|compatible|fit|fits|for|my|the|a|an|please|quote|quotation)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!query || query.length < 2) return { text: "Tell me the phone model and the part you need — for example “iPhone 11 battery price”.", intent: "PRODUCT_SEARCH", evidence: { query } };

  const result = await searchProducts({ q: query, pageSize: 5 }, pricingContextFor(null));
  if (result.device.status === "ambiguous") {
    const candidates = result.device.candidates.slice(0, 5).map((d) => deviceLabel(d));
    return { text: `Which exact model do you have: ${candidates.join(", ")}? I need the exact model to confirm compatibility.`, intent: "COMPATIBILITY", evidence: { candidates } };
  }
  if (!result.items.length) {
    return {
      text: `I couldn't find a verified product matching “${query}” in our catalogue. Try the exact phone model or ask for a human to check.`,
      intent: "PRODUCT_SEARCH",
      evidence: { query, matched: 0 },
    };
  }

  const device = result.device.status === "exact" ? deviceLabel(result.device.device) : null;
  const lines = result.items.slice(0, 5).map((p, index) => {
    const variant = p.variants[0];
    const price = variant ? formatMoney(variant.price) : formatMoney(p.price);
    const stock = p.available > 0 ? `${p.available} available` : "out of stock";
    const fits = device ? ` Fits ${device} according to our compatibility records.` : "";
    return `${index + 1}. ${p.name}${p.qualityGrade ? ` (${p.qualityGrade})` : ""} — ${price}, ${stock}.${fits}`;
  });
  const intent = /\b(fit|fits|compatible|compatibility)\b/i.test(lower) ? "COMPATIBILITY" : /\b(price|stock|available|how much)\b/i.test(lower) ? "PRICE_STOCK" : "PRODUCT_SEARCH";
  return {
    text: `${device ? `Verified options for ${device}:` : "Verified catalogue matches:"}\n${lines.join("\n")}\n\nReply with the item number if you'd like a quotation, or ask for a human to confirm fitment.`,
    intent,
    evidence: { query, device, productIds: result.items.map((p) => p.id), variantIds: result.items.flatMap((p) => p.variants.map((v) => v.id)) },
  };
}
