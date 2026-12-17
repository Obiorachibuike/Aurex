import { describe, expect, it } from "vitest";
import { cloudinaryLogoVariant } from "@/lib/branding";

describe("versioned logo variants", () => {
  it("preserves the uploaded asset URL and derives square cache-versioned Cloudinary variants", () => {
    const original = "https://res.cloudinary.com/avalon/image/upload/v123/branding/mark.png";
    expect(cloudinaryLogoVariant(original, 192)).toBe("https://res.cloudinary.com/avalon/image/upload/c_pad,w_192,h_192,b_auto/v123/branding/mark.png");
    expect(original).toContain("/v123/");
  });
  it("does not treat arbitrary hosts or invalid URLs as generated brand derivatives", () => {
    expect(cloudinaryLogoVariant("https://attacker.invalid/logo.png", 32)).toBeNull();
    expect(cloudinaryLogoVariant("not a url", 32)).toBeNull();
    expect(cloudinaryLogoVariant(null, 32)).toBeNull();
  });
});
