"use server";

import { revalidatePath } from "next/cache";
import { runAction, str, bool, type ActionState } from "@/lib/action";
import { requirePermission } from "@/lib/auth/session";
import { AppError } from "@/lib/errors";
import {
  createDocument,
  createFinancialCorrection,
  createOrderDocument,
  listDocuments,
  DOCUMENT_TYPES,
  issueDocument,
  reviseDocument,
  shareDocument,
  voidDocument,
  type DocumentSnapshot,
} from "@/services/documents";

export async function createDocumentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("documents.create");
    const type = str(fd, "type");
    if (!(DOCUMENT_TYPES as readonly string[]).includes(type)) throw new AppError("Choose a valid document type.", "DOCUMENT_TYPE_INVALID", 400);
    const linesRaw = str(fd, "lines");
    const lines = linesRaw
      ? linesRaw.split("\n").map((line) => line.trim()).filter(Boolean).map((line) => {
          const [description, amount] = line.split("|").map((x) => x.trim());
          const minor = Math.round(Number(amount || 0) * 100);
          return { description: description || "Item", quantity: 1, amount: Number.isFinite(minor) ? minor : 0 };
        })
      : [];
    const total = lines.reduce((sum, line) => sum + (line.amount ?? 0), 0);
    const currency = str(fd, "currency") || "NGN";
    const locale = str(fd, "locale") || "en-NG";
    const snapshot: DocumentSnapshot = {
      title: str(fd, "title"),
      currency,
      locale,
      lines,
      total,
      notes: str(fd, "notes") || null,
      references: { createdFrom: "admin" },
    };
    await createDocument({
      type,
      title: str(fd, "title"),
      category: str(fd, "category") || undefined,
      entityType: str(fd, "entityType") || undefined,
      entityId: str(fd, "entityId") || undefined,
      customerId: str(fd, "customerId") || undefined,
      supplierId: str(fd, "supplierId") || undefined,
      currency,
      amount: total,
      locale,
      notes: str(fd, "notes") || undefined,
      issue: bool(fd, "issue"),
      immutable: type !== "AGREEMENT" || !bool(fd, "editable"),
      snapshot: snapshot as unknown as Record<string, unknown>,
    }, actor.id);
    revalidatePath("/admin/documents");
    return { message: "Document created." };
  });
}

export async function issueOrderInvoiceAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("orders.manage");
    const orderId = str(fd, "orderId");
    const existing = await listDocuments({ type: "INVOICE", entityType: "order", entityId: orderId, limit: 1 });
    if (existing[0]) return { message: `Invoice ${existing[0].number} already exists.` };
    let invoice: Awaited<ReturnType<typeof createOrderDocument>>;
    try {
      invoice = await createOrderDocument(orderId, "INVOICE", actor.id, { issue: true });
    } catch (error) {
      // A concurrent issue request may win the unique order-invoice index race.
      const raced = await listDocuments({ type: "INVOICE", entityType: "order", entityId: orderId, limit: 1 });
      const racedInvoice = raced[0];
      if (!racedInvoice) throw error;
      invoice = racedInvoice;
    }
    revalidatePath(`/admin/orders/${orderId}`);
    revalidatePath("/admin/documents");
    return { message: `Invoice ${invoice.number} issued.` };
  });
}

export async function issueDocumentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("documents.approve");
    await issueDocument(str(fd, "documentId"), actor);
    revalidatePath("/admin/documents");
    return { message: "Document issued and locked." };
  });
}

export async function voidDocumentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("documents.approve");
    await voidDocument(str(fd, "documentId"), str(fd, "reason"), actor);
    revalidatePath("/admin/documents");
    return { message: "Document voided with an audit trail." };
  });
}

export async function reviseAgreementAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("documents.create");
    const snapshot: DocumentSnapshot = { title: str(fd, "title"), currency: str(fd, "currency") || "NGN", locale: str(fd, "locale") || "en-NG", lines: [], notes: str(fd, "notes") || null };
    await reviseDocument(str(fd, "documentId"), { snapshot, changeNote: str(fd, "changeNote"), notes: str(fd, "notes") || undefined }, actor);
    revalidatePath("/admin/documents");
    return { message: "New document version created." };
  });
}

export async function financialCorrectionAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("documents.create");
    const amount = Math.round(Number(str(fd, "amount")) * 100);
    if (!Number.isFinite(amount) || amount <= 0) throw new AppError("Enter a valid correction amount.", "DOCUMENT_AMOUNT_INVALID", 400);
    await createFinancialCorrection({ originalDocumentId: str(fd, "documentId"), type: str(fd, "type") === "DEBIT_NOTE" ? "DEBIT_NOTE" : "CREDIT_NOTE", amount, reason: str(fd, "reason") }, actor);
    revalidatePath("/admin/documents");
    return { message: "Credit/debit note issued. The original document was not changed." };
  });
}

export async function shareDocumentAction(_p: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("documents.export");
    const channel = str(fd, "channel") === "WHATSAPP" ? "WHATSAPP" : "EMAIL";
    await shareDocument(str(fd, "documentId"), channel, str(fd, "recipient"), actor);
    revalidatePath("/admin/documents");
    return { message: `Secure ${channel === "EMAIL" ? "email" : "WhatsApp"} share link created.` };
  });
}
