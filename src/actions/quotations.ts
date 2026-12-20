"use server";

import { revalidatePath } from "next/cache";
import { runAction, str, type ActionState } from "@/lib/action";
import { AppError } from "@/lib/errors";
import { requireAnyPermission } from "@/lib/auth/session";
import { getViewer } from "@/lib/viewer";
import {
  addQuotationToOrder,
  decideQuotation,
  overrideQuotation,
  reviseQuotation,
  saveQuotation,
  submitQuotation,
} from "@/services/quotations";

/** Parses the line rows the quotation builder serialises into a hidden field. */
function parseLines(raw: string) {
  try {
    const parsed = JSON.parse(raw || "[]");
    if (!Array.isArray(parsed)) throw new Error("not an array");
    return parsed;
  } catch {
    throw new AppError("The quotation lines could not be read. Re-enter them and try again.", "QUOTATION_LINES_INVALID", 400);
  }
}

/** Saves a draft quotation (create or update of the current draft). */
export async function saveQuotationAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("quotations.manage");
    const result = await saveQuotation(
      {
        requestId: str(fd, "requestId"),
        customerNote: str(fd, "customerNote"),
        internalNote: str(fd, "internalNote"),
        supplierName: str(fd, "supplierName"),
        supplierContact: str(fd, "supplierContact"),
        estimatedAvailability: str(fd, "estimatedAvailability"),
        sourcingTimeframe: str(fd, "sourcingTimeframe"),
        chargesMinor: Number(str(fd, "chargesMinor") || 0),
        lines: parseLines(str(fd, "lines")),
      },
      actor,
    );
    revalidatePath("/admin/product-requests");
    return { message: `Draft quotation v${result.version} saved (total ${(result.totalMinor / 100).toLocaleString("en-NG", { style: "currency", currency: "NGN" })}).`, data: result };
  }, { scope: "quotation.save", audience: "admin" });
}

/** Sends the draft quotation to the customer for approval. */
export async function submitQuotationAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("quotations.manage");
    await submitQuotation(str(fd, "quotationId"), actor);
    revalidatePath("/admin/product-requests");
    return { message: "Quotation submitted to the customer for approval." };
  }, { scope: "quotation.submit", audience: "admin" });
}

/** Creates a new draft version of a decided/submitted quotation (history preserved). */
export async function reviseQuotationAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("quotations.manage");
    const quotationId = str(fd, "quotationId");
    const result = await reviseQuotation(
      {
        quotationId,
        requestId: str(fd, "requestId"),
        customerNote: str(fd, "customerNote"),
        internalNote: str(fd, "internalNote"),
        supplierName: str(fd, "supplierName"),
        supplierContact: str(fd, "supplierContact"),
        estimatedAvailability: str(fd, "estimatedAvailability"),
        sourcingTimeframe: str(fd, "sourcingTimeframe"),
        chargesMinor: Number(str(fd, "chargesMinor") || 0),
        lines: parseLines(str(fd, "lines")),
      },
      actor,
    );
    revalidatePath("/admin/product-requests");
    return { message: `Created quotation v${result.version} as a new draft (the previous version is preserved).`, data: result };
  }, { scope: "quotation.revise", audience: "admin" });
}

/** Permissioned override: approve without the customer's decision, reason required. */
export async function overrideQuotationAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("quotations.override");
    await overrideQuotation({ quotationId: str(fd, "quotationId"), reason: str(fd, "reason") }, actor);
    revalidatePath("/admin/product-requests");
    return { message: "Quotation approved by override. The customer has been notified." };
  }, { scope: "quotation.override", audience: "admin" });
}

/** Adds an APPROVED quotation to the customer's existing order (single transaction). */
export async function addQuotationToOrderAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("quotations.manage");
    const result = await addQuotationToOrder(str(fd, "quotationId"), actor);
    revalidatePath("/admin/product-requests");
    revalidatePath(`/admin/orders/${result.orderId}`);
    return {
      message: result.invoiceWarning
        ? `Added to order ${result.orderNumber}. Warning: ${result.invoiceWarning}`
        : `Added to order ${result.orderNumber}. New total ${(result.newTotal / 100).toLocaleString("en-NG", { style: "currency", currency: result.currency })}; outstanding ${(result.outstanding / 100).toLocaleString("en-NG", { style: "currency", currency: result.currency })}.${result.invoiceNumber ? ` Supplementary invoice ${result.invoiceNumber} issued.` : ""}`,
      data: result,
    };
  }, { scope: "quotation.add_to_order", audience: "admin" });
}

/** Customer approves or rejects a submitted quotation from their order page. */
export async function decideQuotationAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { user } = await getViewer();
    const decision = str(fd, "decision");
    if (decision !== "APPROVED" && decision !== "REJECTED") {
      throw new AppError("Choose approve or reject.", "QUOTATION_DECISION_INVALID", 400);
    }
    await decideQuotation(
      { quotationId: str(fd, "quotationId"), decision },
      { user, accessToken: str(fd, "t") || null },
    );
    revalidatePath("/checkout");
    return { message: decision === "APPROVED" ? "Quotation approved — thank you! We'll add the items to your order." : "Quotation rejected. We'll review sourcing and come back with a revised quote." };
  }, { scope: "quotation.decide" });
}
