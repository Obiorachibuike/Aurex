import { describe, expect, it } from "vitest";
import { googlePkceChallenge } from "@/lib/google-oauth";

describe("Google OAuth PKCE", () => {
  it("derives the base64url SHA-256 challenge from the verifier", () => {
    expect(googlePkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")).toBe("E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  });
  it("does not expose or reuse the raw verifier as a challenge", () => {
    const verifier = "secure-random-verifier-value";
    expect(googlePkceChallenge(verifier)).not.toBe(verifier);
    expect(googlePkceChallenge(verifier)).toBe(googlePkceChallenge(verifier));
  });
});
