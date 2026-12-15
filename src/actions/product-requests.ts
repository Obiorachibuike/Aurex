"use server";

import { revalidatePath } from "next/cache";
import { runAction, str, type ActionState } from "@/lib/action";
import { getViewer } from "@/lib/viewer";
import { requireAnyPermission } from "@/lib/auth/session";
import {
  createProductRequest,
  linkProductRequestToOrder,
  linkProductRequestToProduct,
  notifyProductRequestCustomer,
  progressProductRequest,
  startProductRequestSourcing,
  trackProductRequest,
} from "@/services/product-requests";

export async function submitProductRequestAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { user } = await getViewer();
    const request = await createProductRequest(
      {
        customerName: str(fd, "customerName") || user?.name || "",
        email: str(fd, "email") || user?.email || "",
        phone: str(fd, "phone"),
        productName: str(fd, "productName"),
        description: str(fd, "description"),
        categoryId: str(fd, "categoryId"),
        quantity: Number(str(fd, "quantity") || 1),
        budget: str(fd, "budget") ? Number(str(fd, "budget")) : undefined,
        currency: str(fd, "currency") || "NGN",
        branchId: str(fd, "branchId"),
        source: "WEB",
      },
      user,
    );
    revalidatePath("/account/requests");
    return { message: `Request ${request.requestNumber} received. We will contact you when sourcing starts.`, data: { requestNumber: request.requestNumber, id: request.id } };
  }, { scope: "product_request.submit" });
}

export async function trackProductRequestAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const result = await trackProductRequest(str(fd, "requestNumber"), str(fd, "email"));
    if (!result) return { message: "No product request matches that number and email address.", data: null };
    return { message: "Request found.", data: result };
  }, { scope: "product_request.track" });
}

export async function startSourcingAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("procurement.manage", "products.manage", "customers.manage");
    await startProductRequestSourcing(
      str(fd, "requestId"),
      {
        supplierId: str(fd, "supplierId") || null,
        assignedTo: str(fd, "assignedTo") || null,
        expectedAt: str(fd, "expectedAt") || null,
        note: str(fd, "note"),
      },
      actor,
    );
    revalidatePath("/admin/product-requests");
    return { message: "Sourcing assignment saved." };
  }, { scope: "product_request.sourcing", audience: "admin" });
}

export async function progressProductRequestAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("procurement.manage", "products.manage", "customers.manage");
    await progressProductRequest(
      {
        requestId: str(fd, "requestId"),
        status: str(fd, "status"),
        note: str(fd, "note"),
        customerVisible: str(fd, "customerVisible") !== "false",
      },
      actor,
    );
    revalidatePath("/admin/product-requests");
    return { message: "Request status updated." };
  }, { scope: "product_request.progress", audience: "admin" });
}

export async function linkProductRequestProductAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("procurement.manage", "products.manage", "customers.manage");
    await linkProductRequestToProduct(
      { requestId: str(fd, "requestId"), productId: str(fd, "productId"), variantId: str(fd, "variantId"), note: str(fd, "note") },
      actor,
    );
    revalidatePath("/admin/product-requests");
    return { message: "Catalogue product linked. You can now notify the customer." };
  }, { scope: "product_request.link_product", audience: "admin" });
}

export async function notifyProductRequestAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("procurement.manage", "products.manage", "customers.manage");
    const result = await notifyProductRequestCustomer(str(fd, "requestId"), actor, str(fd, "note"));
    revalidatePath("/admin/product-requests");
    return { message: `Availability notification queued via ${result.channels.join(" and ")}.` };
  }, { scope: "product_request.notify", audience: "admin" });
}

export async function linkProductRequestOrderAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("procurement.manage", "products.manage", "customers.manage");
    await linkProductRequestToOrder(str(fd, "requestId"), str(fd, "orderId"), actor);
    revalidatePath("/admin/product-requests");
    return { message: "Customer order linked. The request is now fulfilled." };
  }, { scope: "product_request.link_order", audience: "admin" });
}
