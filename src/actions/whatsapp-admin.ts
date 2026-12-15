"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { runAction, str, bool, type ActionState } from "@/lib/action";
import { requireAnyPermission, requirePermission } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import {
  createWhatsAppAccount,
  dispatchWhatsAppQueue,
  sendConversationMessage,
  setWhatsAppMarketingConsent,
  setWhatsAppOptOut,
  syncWhatsAppTemplates,
  testWhatsAppConnection,
  updateWhatsAppConversation,
} from "@/services/whatsapp/service";
import { updateSetting } from "@/services/settings";

export async function saveWhatsAppAccountAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("configuration.manage");
    await createWhatsAppAccount({
      name: str(fd, "name"),
      provider: str(fd, "provider") || "META",
      phoneNumberId: str(fd, "phoneNumberId"),
      wabaId: str(fd, "wabaId"),
      displayPhone: str(fd, "displayPhone"),
      apiVersion: str(fd, "apiVersion") || "v23.0",
      webhookVerifyToken: str(fd, "webhookVerifyToken"),
      accessToken: str(fd, "accessToken"),
      appSecret: str(fd, "appSecret"),
      baseUrl: str(fd, "baseUrl"),
      sessionId: str(fd, "sessionId"),
      apiKey: str(fd, "apiKey"),
      webhookSecret: str(fd, "webhookSecret"),
      autoReply: bool(fd, "autoReply"),
      aiAssistant: bool(fd, "aiAssistant"),
      welcomeMessage: str(fd, "welcomeMessage"),
      businessHours: str(fd, "businessHours"),
    }, actor.id);
    revalidatePath("/admin/whatsapp");
    return { message: "WhatsApp account saved. Secrets are encrypted and never shown again." };
  });
}

export async function saveWhatsAppSettingsAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("configuration.manage");
    await updateSetting("whatsappCommerce", {
      enabled: bool(fd, "enabled"),
      autoReplyEnabled: bool(fd, "autoReplyEnabled"),
      aiAssistantEnabled: bool(fd, "aiAssistantEnabled"),
      abandonedCartEnabled: bool(fd, "abandonedCartEnabled"),
      marketingRequiresOptIn: bool(fd, "marketingRequiresOptIn"),
      serviceWindowHours: Number(str(fd, "serviceWindowHours") || 24),
      maxRetries: Number(str(fd, "maxRetries") || 5),
      welcomeMessage: str(fd, "welcomeMessage"),
      awayMessage: str(fd, "awayMessage"),
    }, actor.id);
    revalidatePath("/admin/whatsapp");
    return { message: "WhatsApp commerce settings saved." };
  });
}

export async function testWhatsAppAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("configuration.manage");
    const health = await testWhatsAppConnection(str(fd, "accountId") || null, actor.id);
    revalidatePath("/admin/whatsapp");
    return { message: `Connected to ${String(health.verifiedName ?? health.displayPhoneNumber ?? "WhatsApp")}.` };
  });
}

export async function saveWhatsAppTemplateAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("configuration.manage");
    const { saveWhatsAppTemplate } = await import("@/services/whatsapp/service");
    await saveWhatsAppTemplate({
      accountId: str(fd, "accountId"),
      name: str(fd, "name"),
      language: str(fd, "language") || "en",
      category: str(fd, "category") || "UTILITY",
      body: str(fd, "body"),
    }, actor.id);
    revalidatePath("/admin/whatsapp");
    return { message: "Template approved for this OpenWA account." };
  });
}

export async function syncWhatsAppTemplatesAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("whatsapp.configure");
    const result = await syncWhatsAppTemplates(str(fd, "accountId") || null, actor.id);
    revalidatePath("/admin/whatsapp");
    return { message: `Synced ${result.count} template(s) from Meta.` };
  });
}

export async function retryWhatsAppQueueAction(): Promise<ActionState> {
  return runAction(async () => {
    await requirePermission("whatsapp.manage");
    const result = await dispatchWhatsAppQueue(50);
    revalidatePath("/admin/whatsapp");
    return { message: `Queue processed: ${result.sent} sent, ${result.queued} waiting, ${result.failed} failed.` };
  });
}

export async function replyWhatsAppAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("whatsapp.create");
    const conversationId = z.string().uuid().parse(str(fd, "conversationId"));
    const body = str(fd, "body");
    const templateName = str(fd, "templateName");
    const language = str(fd, "language") || "en";
    if (!body && !templateName) throw new AppError("Type a reply or select an approved template.", "WHATSAPP_MESSAGE_EMPTY", 400);
    const result = await sendConversationMessage({
      conversationId,
      body: body || undefined,
      kind: "SERVICE",
      template: templateName ? { name: templateName, language, bodyParameters: [body || ""] } : undefined,
      allowOutsideWindow: false,
    });
    if (result.status === "FAILED") throw new AppError("The message could not be sent.", "WHATSAPP_SEND_FAILED", 502);
    await updateWhatsAppConversation(conversationId, { status: "PENDING", markRead: true }, actor.id);
    revalidatePath(`/admin/whatsapp/${conversationId}`);
    return { message: result.status === "QUEUED" ? "Message queued for retry." : "Message sent." };
  });
}

export async function updateWhatsAppConversationAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("whatsapp.edit");
    await updateWhatsAppConversation(z.string().uuid().parse(str(fd, "conversationId")), {
      status: (str(fd, "status") || undefined) as "OPEN" | "PENDING" | "RESOLVED" | "ARCHIVED" | undefined,
      aiEnabled: bool(fd, "aiEnabled"),
      markRead: bool(fd, "markRead"),
    }, actor.id);
    revalidatePath("/admin/whatsapp");
    return { message: "Conversation updated." };
  });
}

export async function saveWhatsAppConsentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requirePermission("whatsapp.manage");
    const phone = str(fd, "phone");
    const action = str(fd, "action");
    if (action === "opt_out") await setWhatsAppOptOut(phone, true, "ADMIN");
    else if (action === "marketing_opt_in") await setWhatsAppMarketingConsent(phone, true, "ADMIN");
    else await setWhatsAppOptOut(phone, false, "ADMIN");
    revalidatePath("/admin/whatsapp");
    return { message: "WhatsApp consent updated." };
  });
}

export async function searchWhatsAppCustomersAction(query: string): Promise<ActionState<{ customers: { id: string; name: string; email: string; phone: string | null }[] }>> {
  return runAction(async () => {
    const actor = await requirePermission("whatsapp.view");
    const { searchWhatsAppCustomers } = await import("@/services/whatsapp/commerce");
    return { data: { customers: await searchWhatsAppCustomers(query, actor) } };
  }, { scope: "whatsapp.customer_search", audience: "admin" });
}

export async function linkWhatsAppCustomerAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("whatsapp.edit", "whatsapp.create", "customers.edit", "customers.manage");
    const { linkWhatsAppConversationCustomer } = await import("@/services/whatsapp/commerce");
    const conversationId = z.string().uuid().parse(str(fd, "conversationId"));
    const rawCustomer = str(fd, "customerId");
    const customerId = rawCustomer ? z.string().uuid().parse(rawCustomer) : null;
    await linkWhatsAppConversationCustomer(conversationId, customerId, actor);
    revalidatePath(`/admin/whatsapp/${conversationId}`);
    return { message: customerId ? "Customer linked to this conversation." : "Customer unlinked from this conversation." };
  }, { scope: "whatsapp.customer_link", audience: "admin" });
}

export async function searchWhatsAppProductsAction(query: string): Promise<ActionState<{ products: Awaited<ReturnType<typeof import("@/services/whatsapp/commerce").searchWhatsAppProducts>> }>> {
  return runAction(async () => {
    const actor = await requireAnyPermission("whatsapp.view", "orders.view");
    const { searchWhatsAppProducts } = await import("@/services/whatsapp/commerce");
    return { data: { products: await searchWhatsAppProducts(query, actor) } };
  }, { scope: "whatsapp.product_search", audience: "admin" });
}

export async function createWhatsAppOrderAction(_prev: ActionState, fd: FormData): Promise<ActionState<{ orderNumber: string; trackingUrl: string; paymentUrl: string | null; messageSent: boolean }>> {
  return runAction(async () => {
    const actor = await requireAnyPermission("whatsapp.create", "orders.create", "orders.manage");
    const payload = JSON.parse(str(fd, "payload") || "{}");
    const { createWhatsAppOrder } = await import("@/services/whatsapp/commerce");
    const result = await createWhatsAppOrder(payload, actor);
    revalidatePath(`/admin/whatsapp/${String(payload.conversationId)}`);
    revalidatePath("/admin/orders");
    const sent = result.messageSent ? " The payment and tracking links were sent in the conversation." : ` Order created, but WhatsApp did not send: ${result.messageError ?? "unknown error"}`;
    return {
      message: `Order ${result.order.number} created.${sent}`,
      data: { orderNumber: result.order.number, trackingUrl: result.trackingUrl, paymentUrl: result.paymentUrl, messageSent: result.messageSent },
    };
  }, { scope: "whatsapp.order_create", audience: "admin" });
}
