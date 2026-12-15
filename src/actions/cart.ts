"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { runAction, type ActionState } from "@/lib/action";
import { getClientIp } from "@/lib/auth/session";
import { NotFoundError } from "@/lib/errors";
import { enforceRateLimit } from "@/lib/rate-limit";
import { currentCartId, getViewer } from "@/lib/viewer";
import { addCartItem, getCartView, removeCartItem, setCartCoupon, setCartItemQuantity, type CartView } from "@/services/cart";

const id = z.string().uuid();
const qty = z.number().int().min(1).max(10_000);

async function view(cartId: string): Promise<CartView> {
  const { user, pricing } = await getViewer();
  return getCartView(cartId, pricing, { userId: user?.id, email: user?.email });
}
async function existingCart(): Promise<string> {
  const cartId = await currentCartId(false);
  if (!cartId) throw new NotFoundError("Your cart is empty.");
  return cartId;
}

export async function addToCartAction(variantId: string, quantity = 1): Promise<ActionState<{ itemCount: number }>> {
  return runAction(async () => {
    await enforceRateLimit(`cart:${await getClientIp()}`, 120, 60);
    const cartId = await currentCartId(true);
    const res = await addCartItem(cartId!, id.parse(variantId), qty.parse(quantity));
    const cart = await view(cartId!);
    revalidatePath("/", "layout");
    return { message: `${res.productName} added to your cart`, data: { itemCount: cart.itemCount } };
  });
}

export async function setQuantityAction(variantId: string, quantity: number): Promise<ActionState> {
  return runAction(async () => {
    const cartId = await existingCart();
    if (quantity <= 0) await removeCartItem(cartId, id.parse(variantId));
    else await setCartItemQuantity(cartId, id.parse(variantId), qty.parse(quantity));
    revalidatePath("/", "layout");
  });
}

export async function removeItemAction(variantId: string): Promise<ActionState> {
  return runAction(async () => {
    await removeCartItem(await existingCart(), id.parse(variantId));
    revalidatePath("/", "layout");
    return { message: "Item removed" };
  });
}

export async function applyCouponAction(code: string | null): Promise<ActionState> {
  return runAction(async () => {
    await enforceRateLimit(`coupon:${await getClientIp()}`, 15, 300, "Too many coupon attempts. Please wait a few minutes.");
    const cartId = await existingCart();
    const clean = code ? z.string().trim().min(2).max(40).parse(code).toUpperCase() : null;
    await setCartCoupon(cartId, clean);
    revalidatePath("/", "layout");
    if (!clean) return { message: "Coupon removed" };
    const cart = await view(cartId);
    if (cart.coupon && !cart.coupon.valid) {
      await setCartCoupon(cartId, null);
      throw new NotFoundError(cart.coupon.message ?? "That coupon cannot be applied to this order.");
    }
    return { message: `Coupon ${clean} applied` };
  });
}

export async function saveGuestCartRecoveryAction(_prev: import("@/lib/action").ActionState, fd: FormData): Promise<import("@/lib/action").ActionState> {
  const { runAction, str, bool } = await import("@/lib/action");
  const { currentCartId } = await import("@/lib/viewer");
  const { getCurrentUser } = await import("@/lib/auth/session");
  const { db } = await import("@/db");
  const { carts } = await import("@/db/schema");
  const { and, eq, isNull } = await import("drizzle-orm");
  const { AppError } = await import("@/lib/errors");
  const { revalidatePath } = await import("next/cache");
  return runAction(async () => {
    const user = await getCurrentUser();
    if (user) return { message: "Signed-in cart reminders use the marketing preferences on your account." };
    const email = str(fd, "email").toLowerCase();
    const phone = str(fd, "phone");
    const emailOptIn = bool(fd, "emailOptIn");
    const whatsappOptIn = bool(fd, "whatsappOptIn");
    if (emailOptIn && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new AppError("Enter a valid email address for cart reminders.", "CART_RECOVERY_EMAIL_INVALID", 400);
    if (whatsappOptIn && !/^[+\d][\d\s()-]{6,24}$/.test(phone)) throw new AppError("Enter a valid WhatsApp number for cart reminders.", "CART_RECOVERY_PHONE_INVALID", 400);
    if (!emailOptIn && !whatsappOptIn) throw new AppError("Choose at least one reminder channel.", "CART_RECOVERY_CHANNEL_REQUIRED", 400);
    const cartId = await currentCartId(true);
    if (!cartId) throw new AppError("Your cart could not be found.", "CART_NOT_FOUND", 404);
    await db.update(carts).set({
      guestEmail: emailOptIn ? email : null,
      guestPhone: whatsappOptIn ? phone : null,
      recoveryEmailOptIn: emailOptIn,
      recoveryWhatsappOptIn: whatsappOptIn,
      updatedAt: new Date(),
    }).where(and(eq(carts.id, cartId), isNull(carts.userId)));
    revalidatePath("/cart");
    return { message: "Cart reminder preference saved. You can unsubscribe from any message." };
  }, { scope: "cart.recovery.consent", audience: "customer" });
}
