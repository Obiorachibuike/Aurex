import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { abandonedCarts, cartRecoveryEvents, carts } from "@/db/schema";
import { cookieOptions } from "@/lib/cookies";
import { randomToken, sha256 } from "@/lib/crypto";
import { CART_COOKIE } from "@/lib/viewer";
import { getCurrentUser } from "@/lib/auth/session";
import { trackRecoveryToken } from "@/services/crm";

export const dynamic = "force-dynamic";

/** Signed-in email/WhatsApp recovery links are single-use analytics tokens, not authentication bypasses. */
export async function GET(req: Request) {
  const token = new URL(req.url).searchParams.get("token") ?? "";
  const tokenHash = sha256(token);
  const [event] = await db.select().from(cartRecoveryEvents).where(sql`${cartRecoveryEvents.token} in (${tokenHash}, ${token})`).limit(1);
  if (!event) return NextResponse.redirect(new URL("/cart?recovery=invalid", req.url));
  if (event.status === "EXPIRED" || event.status === "STOPPED") return NextResponse.redirect(new URL("/cart?recovery=expired", req.url));
  const [abandoned] = await db.select().from(abandonedCarts).where(eq(abandonedCarts.id, event.abandonedCartId)).limit(1);
  if (!abandoned) return NextResponse.redirect(new URL("/cart?recovery=invalid", req.url));
  if (abandoned.status === "EXPIRED") return NextResponse.redirect(new URL("/cart?recovery=expired", req.url));
  if (abandoned.status === "RECOVERED") return NextResponse.redirect(new URL("/cart?recovery=already", req.url));
  const [existingCart] = await db.select({ status: carts.status }).from(carts).where(eq(carts.id, abandoned.cartId)).limit(1);
  if (!existingCart || existingCart.status !== "ACTIVE") {
    await db.update(abandonedCarts).set({ status: "RECOVERED", recoveredAt: new Date(), updatedAt: new Date() }).where(eq(abandonedCarts.id, abandoned.id));
    return NextResponse.redirect(new URL("/cart?recovery=already", req.url));
  }
  const user = await getCurrentUser();
  if (user && abandoned.userId && user.id !== abandoned.userId) {
    // Do not hand one customer's cart to another signed-in account.
    return NextResponse.redirect(new URL("/cart?recovery=account", req.url));
  }
  await trackRecoveryToken(token, "CLICKED");
  if (abandoned.userId) {
    if (!user) return NextResponse.redirect(new URL(`/login?next=${encodeURIComponent("/cart?recovery=1")}`, req.url));
    return NextResponse.redirect(new URL("/cart?recovery=1", req.url));
  }
  // Restore a guest cart by rotating its browser token; the old token becomes invalid.
  const raw = randomToken();
  await db.update(carts).set({ tokenHash: sha256(raw), status: "ACTIVE", updatedAt: new Date() }).where(eq(carts.id, abandoned.cartId));
  const jar = await cookies();
  jar.set(CART_COOKIE, raw, cookieOptions(60));
  return NextResponse.redirect(new URL("/cart?recovery=1", req.url));
}
