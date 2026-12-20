import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { googleAccounts, users } from "@/db/schema";
import { adoptGuestCart } from "@/lib/viewer";
import { randomToken, safeEqual } from "@/lib/crypto";
import { safeNext, startSession } from "@/lib/auth/session";
import { googleOAuthConfig } from "@/lib/google-oauth";
import { reportError } from "@/lib/monitoring";
import { audit } from "@/services/audit";
import { createUser, getUserContext } from "@/services/auth";

export const dynamic = "force-dynamic";
type GoogleProfile = { sub?: string; email?: string; email_verified?: boolean; name?: string; picture?: string };
type GoogleTokenResponse = { access_token?: string; error?: string };

function fail(req: Request, reason: string) {
  return NextResponse.redirect(new URL(`/login?reason=${encodeURIComponent(reason)}`, req.url));
}

export async function GET(req: Request) {
  const jar = await cookies();
  const stateCookie = jar.get("avalon_google_state")?.value ?? "";
  const verifier = jar.get("avalon_google_verifier")?.value ?? "";
  const next = safeNext(jar.get("avalon_google_next")?.value, "");
  const clearOauthCookies = () => {
    for (const name of ["avalon_google_state", "avalon_google_verifier", "avalon_google_next"]) jar.delete(name);
  };
  try {
    const url = new URL(req.url);
    const state = url.searchParams.get("state") ?? "";
    const code = url.searchParams.get("code") ?? "";
    if (url.searchParams.has("error")) { clearOauthCookies(); return fail(req, "google-denied"); }
    if (!state || !stateCookie || !safeEqual(state, stateCookie) || !verifier || !code) {
      clearOauthCookies(); return fail(req, "google-state");
    }
    const config = googleOAuthConfig();
    if (!config.configured) { clearOauthCookies(); return fail(req, "google-config"); }
    const tokenResponse = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code, client_id: config.clientId, client_secret: config.clientSecret, redirect_uri: config.redirectUri, grant_type: "authorization_code", code_verifier: verifier }),
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
    const tokens = await tokenResponse.json() as GoogleTokenResponse;
    if (!tokenResponse.ok || !tokens.access_token) { clearOauthCookies(); return fail(req, "google-exchange"); }
    const profileResponse = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { Authorization: `Bearer ${tokens.access_token}` }, cache: "no-store", signal: AbortSignal.timeout(8_000),
    });
    const profile = await profileResponse.json() as GoogleProfile;
    const email = profile.email?.trim().toLowerCase() ?? "";
    if (!profileResponse.ok || !profile.sub || !email || profile.email_verified !== true || !profile.name?.trim()) {
      clearOauthCookies(); return fail(req, "google-unverified");
    }
    const pictureUrl = profile.picture && /^https:\/\//i.test(profile.picture) ? profile.picture.slice(0, 1000) : null;
    const user = await db.transaction(async (tx) => {
      const [linked] = await tx.select({ userId: googleAccounts.userId }).from(googleAccounts).where(eq(googleAccounts.subject, profile.sub!)).limit(1);
      if (linked) {
        const [existing] = await tx.select().from(users).where(eq(users.id, linked.userId)).limit(1);
        if (!existing || existing.deletedAt || existing.isSuspended) return null;
        return existing;
      }
      // Only link to an existing account after Google has asserted this email is verified.
      const [byEmail] = await tx.select().from(users).where(sql`lower(${users.email}) = ${email}`).for("update").limit(1);
      if (byEmail?.deletedAt || byEmail?.isSuspended) return null;
      const account = byEmail ?? await createUser({ name: profile.name!.trim().slice(0, 120), email, password: randomToken(64), emailVerified: true }, tx);
      await tx.insert(googleAccounts).values({ userId: account.id, subject: profile.sub!, email, pictureUrl }).onConflictDoNothing();
      const [linkedAfterInsert] = await tx.select({ userId: googleAccounts.userId }).from(googleAccounts).where(eq(googleAccounts.subject, profile.sub!)).limit(1);
      if (linkedAfterInsert?.userId !== account.id) return null;
      const [result] = await tx.select().from(users).where(eq(users.id, account.id)).limit(1);
      return result ?? null;
    });
    clearOauthCookies();
    if (!user) return fail(req, "google-account");
    await startSession(user.id);
    await adoptGuestCart(user.id);
    await db.update(users).set({ lastLoginAt: new Date() }).where(eq(users.id, user.id));
    const context = await getUserContext(user.id);
    await audit({ actorId: user.id, action: "auth.google_login", entityType: "user", entityId: user.id, metadata: { provider: "google" } });
    return NextResponse.redirect(new URL(next || (context?.isStaff ? "/admin" : "/account"), req.url));
  } catch (error) {
    clearOauthCookies();
    reportError(error, { where: "auth.google.callback" });
    return fail(req, "google-failed");
  }
}
