import { describe, expect, it } from "vitest";
import { DEFAULT_THEME_PREFERENCE, parseThemePreference, resolveTheme, themeBootstrapScript } from "@/lib/theme";
import { assertValidSku, AUTO_SKU_RE, deriveSkuPrefix, formatSku, isValidSku, normalizeSkuPrefix } from "@/services/sku";

describe("SKU prefix derivation", () => {
  it("prefers the admin-configured prefix", () => {
    expect(deriveSkuPrefix({ name: "Screens & Displays", slug: "screens", skuPrefix: "scr" })).toBe("SCR");
  });

  it("maps well-known categories to their familiar codes", () => {
    expect(deriveSkuPrefix({ name: "Phones", slug: "phones" })).toBe("PHN");
    expect(deriveSkuPrefix({ name: "Accessories", slug: "accessories" })).toBe("ACC");
    expect(deriveSkuPrefix({ name: "Charging Ports & Flex", slug: "charging-ports" })).toBe("CHG");
    expect(deriveSkuPrefix({ name: "Motherboards & Components", slug: "components" })).toBe("CMP");
    expect(deriveSkuPrefix({ name: "Batteries", slug: "batteries" })).toBe("BAT");
    expect(deriveSkuPrefix({ name: "Camera Modules", slug: "cameras" })).toBe("CAM");
  });

  it("falls back to a 3-letter code derived from the name", () => {
    const prefix = deriveSkuPrefix({ name: "Zebra Gadgets", slug: "zebra-gadgets" });
    expect(prefix).toMatch(/^[A-Z0-9]{3}$/);
  });

  it("normalises configured prefixes and rejects unusable ones", () => {
    expect(normalizeSkuPrefix(" scr-")).toBe("SCR");
    expect(normalizeSkuPrefix("a")).toBeNull();
    expect(normalizeSkuPrefix("")).toBeNull();
    expect(normalizeSkuPrefix(null)).toBeNull();
  });
});

describe("SKU formatting and validation", () => {
  it("formats AUR-{PREFIX}-{6 digits}", () => {
    expect(formatSku("PHN", 1)).toBe("AUR-PHN-000001");
    expect(formatSku("ACC", 42)).toBe("AUR-ACC-000042");
    expect(formatSku("SCR", 123456)).toBe("AUR-SCR-123456");
    expect(AUTO_SKU_RE.test(formatSku("PHN", 7))).toBe(true);
  });

  it("accepts manual SKUs and rejects invalid ones with a specific error", () => {
    expect(isValidSku("AUR-SCR-000123")).toBe(true);
    expect(isValidSku("my-sku_1.2")).toBe(true);
    expect(isValidSku("has space")).toBe(false);
    expect(isValidSku("")).toBe(false);
    expect(assertValidSku(" aur-scr-1 ")).toBe("AUR-SCR-1");
    expect(() => assertValidSku("")).toThrowError(expect.objectContaining({ code: "SKU_REQUIRED" }));
    expect(() => assertValidSku("bad sku!")).toThrowError(expect.objectContaining({ code: "SKU_INVALID" }));
  });
});

describe("theme preference helpers", () => {
  it("parses known preferences and defaults new visitors to dark", () => {
    expect(DEFAULT_THEME_PREFERENCE).toBe("dark");
    expect(parseThemePreference("light")).toBe("light");
    expect(parseThemePreference("dark")).toBe("dark");
    expect(parseThemePreference("system")).toBe("system");
    expect(parseThemePreference("neon")).toBe("dark");
    expect(parseThemePreference(null)).toBe("dark");
    expect(parseThemePreference(undefined)).toBe("dark");
  });

  it("embeds only a valid account preference in the first-paint bootstrap", () => {
    expect(themeBootstrapScript("light")).toContain('var a="light"');
    expect(themeBootstrapScript("system")).toContain('var a="system"');
    expect(themeBootstrapScript("neon")).toContain("var a=null");
    expect(themeBootstrapScript()).toContain('p=a||"dark"');
    expect(themeBootstrapScript()).toContain('dataset.themeBooting');
  });

  it("resolves system from the OS preference", () => {
    expect(resolveTheme("light", true)).toBe("light");
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });
});
