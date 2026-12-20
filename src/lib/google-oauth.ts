import { createHash } from "node:crypto";
import { env } from "@/lib/env";

export function googleOAuthConfig() {
  return { clientId: env.google.clientId, clientSecret: env.google.clientSecret, redirectUri: env.google.redirectUri, configured: env.google.configured };
}

export function googlePkceChallenge(verifier: string) {
  return createHash("sha256").update(verifier).digest("base64url");
}
