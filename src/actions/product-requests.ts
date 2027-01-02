"use server";

import { revalidatePath } from "next/cache";
import { kobo, optStr, runAction, str, type ActionState } from "@/lib/action";
import { AppError } from "@/lib/errors";
import { currentCartId, getViewer } from "@/lib/viewer";
import { requireAnyPermission } from "@/lib/auth/session";
import {
  createProductFromProductRequest,
  createProductRequest,
  linkProductRequestToOrder,
  linkProductRequestToProduct,
  notifyProductRequestCustomer,
  progressProductRequest,
  removeCartProductRequest,
  startProductRequestSourcing,
  trackProductRequest,
  updateCartProductRequest,
} from "@/services/product-requests";

export async function submitProductRequestAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { user } = await getViewer();
    // Requests added while shopping attach to the current cart and follow it into checkout.
    const attachToCart = str(fd, "attachToCart") === "true";
    const cartId = attachToCart ? await currentCartId(true) : null;
    const request = await createProductRequest(
      {
        customerName: str(fd, "customerName") || user?.name || "",
        email: str(fd, "email") || user?.email || "",
        phone: str(fd, "phone"),
        productName: str(fd, "productName"),
        description: str(fd, "description"),
        categoryId: str(fd, "categoryId"),
        brandId: str(fd, "brandId"),
        subBrandId: str(fd, "subBrandId"),
        modelNumber: str(fd, "modelNumber"),
        compatibility: str(fd, "compatibility"),
        specifications: str(fd, "specifications"),
        referenceImageUrl: str(fd, "referenceImageUrl"),
        productLink: str(fd, "productLink"),
        instructions: str(fd, "instructions"),
        quantity: Number(str(fd, "quantity") || 1),
        budget: str(fd, "budget") ? Number(str(fd, "budget")) : undefined,
        currency: str(fd, "currency") || "NGN",
        branchId: str(fd, "branchId"),
        cartId: cartId ?? undefined,
        source: "WEB",
      },
      user,
    );
    revalidatePath("/account/requests");
    revalidatePath("/cart");
    revalidatePath("/checkout");
    return { message: `Request ${request.requestNumber} received. We will contact you when sourcing starts.`, data: { requestNumber: request.requestNumber, id: request.id } };
  }, { scope: "product_request.submit" });
}

/** Edits a request that is still attached to the caller's cart (before checkout). */
export async function updateCartRequestAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { user } = await getViewer();
    const cartId = await currentCartId(true);
    if (!cartId) throw new AppError("Your shopping cart could not be loaded. Refresh the page and try again.", "CART_UNAVAILABLE", 409);
    await updateCartProductRequest(
      {
        id: str(fd, "id"),
        cartId,
        fields: {
          productName: str(fd, "productName"),
          description: str(fd, "description"),
          categoryId: str(fd, "categoryId"),
          brandId: str(fd, "brandId"),
          subBrandId: str(fd, "subBrandId"),
          modelNumber: str(fd, "modelNumber"),
          compatibility: str(fd, "compatibility"),
          specifications: str(fd, "specifications"),
          referenceImageUrl: str(fd, "referenceImageUrl"),
          productLink: str(fd, "productLink"),
          instructions: str(fd, "instructions"),
          quantity: Number(str(fd, "quantity") || 1),
          budget: str(fd, "budget") ? Number(str(fd, "budget")) : undefined,
          currency: str(fd, "currency") || "NGN",
        },
      },
      user,
    );
    revalidatePath("/cart");
    return { message: "Request updated." };
  }, { scope: "product_request.update" });
}

/** Removes a request from the caller's cart before the order is submitted. */
export async function removeCartRequestAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const { user } = await getViewer();
    const cartId = await currentCartId(true);
    if (!cartId) throw new AppError("Your shopping cart could not be loaded. Refresh the page and try again.", "CART_UNAVAILABLE", 409);
    await removeCartProductRequest({ id: str(fd, "id"), cartId }, user);
    revalidatePath("/cart");
    revalidatePath("/checkout");
    return { message: "Request removed from this cart." };
  }, { scope: "product_request.remove" });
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

/** One-click product creation from the request's own fields (name/category/brand/photo prefilled staff-side). */
export async function createProductFromRequestAction(_prev: ActionState, fd: FormData): Promise<ActionState> {
  return runAction(async () => {
    const actor = await requireAnyPermission("products.manage", "procurement.manage", "customers.manage");
    const price = kobo(fd, "retailPrice");
    if (price === null || Number.isNaN(price) || price <= 0) throw new AppError("Enter a retail price in Naira above ₦0 for the new product.", "INVALID_PRICE", 400);
    const result = await createProductFromProductRequest(
      {
        requestId: str(fd, "requestId"),
        name: str(fd, "name"),
        categoryId: str(fd, "categoryId"),
        brandId: optStr(fd, "brandId") ?? null,
        subBrandId: optStr(fd, "subBrandId") ?? null,
        retailPriceMinor: price,
        status: str(fd, "status") === "ACTIVE" ? "ACTIVE" : "DRAFT",
        note: str(fd, "note") || undefined,
      },
      actor,
    );
    revalidatePath("/admin/product-requests");
    revalidatePath("/", "layout");
    return { message: `Created the catalogue product and linked it to this request${result.productSlug ? ` (${result.productSlug})` : ""}. Publish it before notifying the customer.` };
  }, { scope: "product_request.create_product", audience: "admin" });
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
