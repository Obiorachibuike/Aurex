"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { runAction, str, bool, type ActionState } from "@/lib/action";
import { requirePermission } from "@/lib/auth/session";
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
      phoneNumberId: str(fd, "phoneNumberId"),
      wabaId: str(fd, "wabaId"),
      displayPhone: str(fd, "displayPhone"),
      apiVersion: str(fd, "apiVersion") || "v23.0",
      webhookVerifyToken: str(fd, "webhookVerifyToken"),
      accessToken: str(fd, "accessToken"),
      appSecret: str(fd, "appSecret"),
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
