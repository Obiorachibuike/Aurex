"use server";

import { revalidatePath } from "next/cache";
import { runAction, str, type ActionState } from "@/lib/action";
import { requireAnyPermission, requirePermission } from "@/lib/auth/session";
import { getProductRequest } from "@/services/product-requests";
import { randomToken } from "@/lib/crypto";
import {
  cancelRequisition,
  convertRequisitionToPurchaseOrder,
  createRequisition,
  reviewRequisition,
  submitRequisition,
} from "@/services/requisitions";

export async function createRequisitionAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("procurement.manage");
    let lines: unknown[] = [];
    try {
      lines = JSON.parse(str(fd, "lines") || "[]");
    } catch {
      lines = [];
    }
    await createRequisition(
      {
        branchId: str(fd, "branchId"),
        warehouseId: str(fd, "warehouseId"),
        supplierId: str(fd, "supplierId"),
        neededBy: str(fd, "neededBy"),
        notes: str(fd, "notes"),
        lines,
      },
      actor,
    );
    revalidatePath("/admin/requisitions");
    return { message: "Draft purchase requisition created." };
  }, { scope: "requisition.create", audience: "admin" });
}

export async function createRequisitionFromRequestAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("procurement.manage");
    const requestId = str(fd, "productRequestId");
    const request = await getProductRequest(requestId, actor);
    await createRequisition(
      {
        branchId: request.request.branchId ?? "",
        supplierId: str(fd, "supplierId"),
        warehouseId: str(fd, "warehouseId"),
        notes: str(fd, "notes") || "Created from a customer product request.",
        lines: [
          {
            variantId: str(fd, "variantId"),
            description: str(fd, "description"),
            quantity: Number(str(fd, "quantity") || 1),
            estimatedUnitCost: Number(str(fd, "estimatedUnitCost") || 0),
            supplierId: str(fd, "supplierId"),
            productRequestId: requestId,
          },
        ],
      },
      actor,
    );
    revalidatePath("/admin/product-requests");
    revalidatePath("/admin/requisitions");
    return { message: "Draft requisition created and linked to the customer request." };
  }, { scope: "requisition.create_from_request", audience: "admin" });
}

export async function submitRequisitionAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("procurement.manage");
    await submitRequisition(str(fd, "requisitionId"), actor);
    revalidatePath("/admin/requisitions");
    return { message: "Requisition submitted for approval." };
  }, { scope: "requisition.submit", audience: "admin" });
}

export async function reviewRequisitionAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("procurement.approve");
    await reviewRequisition(str(fd, "requisitionId"), str(fd, "decision") === "approve", str(fd, "note"), actor);
    revalidatePath("/admin/requisitions");
    return { message: `Requisition ${str(fd, "decision") === "approve" ? "approved" : "returned"}.` };
  }, { scope: "requisition.review", audience: "admin" });
}

export async function convertRequisitionAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requirePermission("procurement.manage");
    const result = await convertRequisitionToPurchaseOrder(str(fd, "requisitionId"), actor);
    revalidatePath("/admin/requisitions");
    revalidatePath("/admin/product-requests");
    return { message: `Purchase order ${result.purchaseOrder.number} created and submitted.` };
  }, { scope: "requisition.convert", audience: "admin" });
}

export async function cancelRequisitionAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("procurement.manage", "procurement.approve");
    await cancelRequisition(str(fd, "requisitionId"), str(fd, "reason") || `Cancelled ${randomToken(4)}`, actor);
    revalidatePath("/admin/requisitions");
    return { message: "Requisition cancelled." };
  }, { scope: "requisition.cancel", audience: "admin" });
}
