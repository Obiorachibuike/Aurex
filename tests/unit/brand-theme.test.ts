import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { BRAND, BRAND_COLORS, BRAND_DESCRIPTION, BRAND_TITLE, LEGACY_TECHNICAL_IDENTIFIERS } from "@/lib/brand";
import { THEME_BOOTSTRAP_SCRIPT, THEME_COOKIE, THEME_STORAGE_KEY } from "@/lib/theme";

describe("AVALON brand identity", () => {
  it("uses the premium commerce descriptor everywhere from one source", () => {
    expect(BRAND.name).toBe("AVALON");
    expect(BRAND.descriptor).toBe("Premium Commerce & Retail Management Platform");
    expect(BRAND_TITLE).toBe("AVALON — Premium Commerce & Retail Management Platform");
    expect(BRAND_DESCRIPTION).toMatch(/storefront, point of sale, inventory, orders, payments, customers and reporting/i);
  });

  it("defines the exact gold/orange/black/white/slate palette", () => {
    expect(BRAND_COLORS).toEqual({
      metallicGold: "#D4AF37",
      brightGold: "#FFD700",
      amberGold: "#FFA500",
      deepOrange: "#C65A0A",
      bronze: "#B45309",
      black: "#000000",
      white: "#FFFFFF",
      slate: "#171717",
    });
  });

  it("declares every brand colour in the design tokens", () => {
    const css = readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");
    for (const [token, hex] of Object.entries(BRAND_COLORS)) {
      expect(css.toLowerCase()).toContain(hex.toLowerCase());
      expect(css).toContain(`--color-brand-${token === "metallicGold" ? "gold" : token === "brightGold" ? "bright-gold" : token === "amberGold" ? "amber" : token === "deepOrange" ? "orange" : token}`);
    }
    expect(css).not.toMatch(/purple|violet|lavender/i);
  });

  it("retains technical identifiers so existing data and sessions survive the rebrand", () => {
    expect(LEGACY_TECHNICAL_IDENTIFIERS).toMatchObject({
      skuPrefix: "AUR",
      orderPrefix: "AUR",
      sessionCookie: "aurex_session",
      posDatabase: "aurex-pos",
      encryptionContext: "aurex-field-encryption",
    });
    expect(THEME_COOKIE).toBe("aurex_theme");
    expect(THEME_STORAGE_KEY).toBe("aurex-theme");
    expect(THEME_BOOTSTRAP_SCRIPT).toContain("aurex_theme");
  });
});