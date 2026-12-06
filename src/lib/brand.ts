/**
 * Central AVALON brand identity.
 *
 * Technical identifiers that predate the rebrand (SKU/order prefixes, cookie
 * names, encryption context, IndexedDB name and Cloudinary folder) intentionally
 * remain unchanged. They are compatibility contracts for existing databases,
 * customer links, encrypted settings and offline registers — not brand copy.
 */
export const BRAND = {
  name: "AVALON",
  shortName: "Avalon",
  descriptor: "Premium Commerce & Retail Management Platform",
  tagline: "Built for Performance.",
  company: "KodexTeck",
  legalName: "AVALON — A KodexTeck Company",
  supportEmail: "support@avalon.ng",
  fromEmail: "AVALON <orders@avalon.ng>",
  themeColor: "#000000",
} as const;

/** The exact AVALON brand palette. UI semantic tokens live in globals.css. */
export const BRAND_COLORS = {
  metallicGold: "#D4AF37",
  brightGold: "#FFD700",
  amberGold: "#FFA500",
  deepOrange: "#C65A0A",
  bronze: "#B45309",
  black: "#000000",
  white: "#FFFFFF",
  slate: "#171717",
} as const;

/**
 * Retained for backward compatibility. Do not rename these values without a
 * deliberate data migration; see docs/BRANDING.md.
 */
export const LEGACY_TECHNICAL_IDENTIFIERS = {
  skuPrefix: "AUR",
  orderPrefix: "AUR",
  sessionCookie: "aurex_session",
  cartCookie: "aurex_cart",
  chatCookie: "aurex_chat",
  themeCookie: "aurex_theme",
  themeStorageKey: "aurex-theme",
  posDatabase: "aurex-pos",
  cloudinaryFolder: "aurex/products",
  encryptionContext: "aurex-field-encryption",
  weakSecretEnv: "AUREX_ALLOW_WEAK_SECRET",
} as const;

export const BRAND_TITLE = `${BRAND.name} — ${BRAND.descriptor}`;
export const BRAND_DESCRIPTION =
  "AVALON unifies online storefront, point of sale, inventory, orders, payments, customers and reporting for modern retail teams.";