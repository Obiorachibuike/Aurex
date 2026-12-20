import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { randomToken } from "@/lib/crypto";
import { cookieOptions } from "@/lib/cookies";
import { safeNext } from "@/lib/auth/session";
import { googleOAuthConfig, googlePkceChallenge } from "@/lib/google-oauth";

export const dynamic = "force-dynamic";
const COOKIE_TTL_SECONDS = 600;

export async function GET(req: Request) {
  const config = googleOAuthConfig();
  if (!config.configured) return NextResponse.redirect(new URL("/login?reason=google-config", req.url));
  const state = randomToken(32);
  const verifier = randomToken(48);
  const next = safeNext(new URL(req.url).searchParams.get("next") ?? undefined, "");
  const jar = await cookies();
  const options = { ...cookieOptions(1), maxAge: COOKIE_TTL_SECONDS };
  jar.set("avalon_google_state", state, options);
  jar.set("avalon_google_verifier", verifier, options);
  jar.set("avalon_google_next", next, options);
  const authorize = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  authorize.search = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state,
    code_challenge: googlePkceChallenge(verifier),
    code_challenge_method: "S256",
    include_granted_scopes: "true",
    prompt: "select_account",
  }).toString();
  return NextResponse.redirect(authorize);
}
