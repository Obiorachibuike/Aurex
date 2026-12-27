import { parseMinorMoney, slugify } from "./utils";

/**
 * Pure planning logic for the brand-corrected price list
 * (`data/brand-corrected-with-prices.csv`, received 2026-12-27 as
 * `DOC-20261227-WA0022_brand-corrected_with-prices.csv`).
 *
 * Unit warning — the source file stores prices in MINOR units (kobo):
 * `retail_price_minor` / `cost_price_minor` hold values like 20000 for a
 * ₦200 power flex, and `supplier_price_naira` holds the same amount in naira
 * (200.0). ₦ = minor ÷ 100. Feeding the minor column into a naira field
 * would make every price 100× too high, so conversion happens exactly once,
 * here, and is cross-checked against `supplier_price_naira`.
 *
 * Brand and category are per-row in this file, while Admin › Products ›
 * Import deliberately takes ONE selected category and ONE selected brand per
 * upload. `groupAdminImportRows` therefore splits the file into
 * one-category/one-brand CSVs that the existing import accepts unchanged.
 * Nothing here invents device compatibility, images or prices: rows with no
 * usable price are reported as `needsPrice`, rows that fail validation are
 * reported as `errors`, and both are excluded from the importable groups.
 */

export const BRAND_CORRECTED_CATEGORIES = [
  { name: "Charging Ports & Flex", slug: "charging-ports", fileSegment: "charging-ports" },
  { name: "Power & Volume Flex", slug: "button-flex", fileSegment: "power-volume-flex" },
] as const;

export type BrandCorrectedCategory = (typeof BRAND_CORRECTED_CATEGORIES)[number];

export interface BrandCorrectedRow {
  rowNumber: number;
  name: string;
  sku: string;
  barcode: string;
  category: string;
  categorySlug: string;
  brand: string;
  subBrand: string;
  /** Models this part also fits (from the CSV's compatibleDevices column), if known. */
  compatibleDevices: string;
  /** Marketing phone model behind the supplier code, e.g. "Tecno Spark 7" (derived; see derivePhoneModel). */
  phoneModel: string;
  description: string;
  /** Price in kobo (minor units), derived from retail/cost minor columns. */
  retailPriceMinor: number;
  costPriceMinor: number | null;
  supplierPriceNaira: number | null;
  stock: number;
  reserved: number;
  reorderLevel: number;
  status: "DRAFT" | "ACTIVE" | "ARCHIVED";
  priceMatchStatus: string;
}

export interface BrandCorrectedNeedsPrice {
  rowNumber: number;
  name: string;
  sku: string;
  phoneModel: string;
  category: string;
  brand: string;
  priceMatchStatus: string;
  problem: string;
}

export interface BrandCorrectedError {
  rowNumber: number;
  sku: string;
  problem: string;
}

export interface BrandCorrectedPlan {
  planned: BrandCorrectedRow[];
  needsPrice: BrandCorrectedNeedsPrice[];
  errors: BrandCorrectedError[];
  totalRows: number;
}

/** Columns Admin › Products › Import recognises (see FIELD_ALIASES in product-import.ts). */
export const ADMIN_IMPORT_COLUMNS = [
  "name",
  "sku",
  "barcode",
  "category",
  "brand",
  "subBrand",
  "retailPrice",
  "stock",
  "lowStockThreshold",
  "status",
  "compatibleDevices",
  "description",
] as const;

export interface AdminImportGroup {
  fileName: string;
  category: string;
  categorySlug: string;
  brand: string;
  rows: BrandCorrectedRow[];
}

/** Minimal quoted-field CSV reader (BOM-tolerant), kept dependency-free for tests and the CLI script. */
export function parseCsvText(text: string): Record<string, string>[] {
  const clean = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [[]];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i]!;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === "," || c === "\n") {
      rows.at(-1)!.push(cell);
      cell = "";
      if (c === "\n") rows.push([]);
    } else if (c !== "\r") cell += c;
  }
  if (cell || rows.at(-1)!.length) rows.at(-1)!.push(cell);
  const [header = [], ...body] = rows.filter((r) => r.some((v) => v.trim() !== ""));
  const headers = header.map((h) => h.trim().replace(/^\uFEFF/, ""));
  return body.map((r) => Object.fromEntries(headers.map((h, i) => [h, r[i] ?? ""])));
}

export function toCsv(columns: readonly string[], rows: readonly Record<string, string>[]): string {
  const cell = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replaceAll('"', '""')}"` : v);
  return [columns.join(","), ...rows.map((r) => columns.map((c) => cell(r[c] ?? "")).join(","))].join("\n") + "\n";
}

function normKey(header: string): string {
  return header.trim().replace(/^\uFEFF/, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function fieldOf(raw: Record<string, string>, aliases: string[]): string {
  for (const [k, v] of Object.entries(raw)) {
    if (aliases.includes(normKey(k))) return (v ?? "").trim();
  }
  return "";
}

function parseWholeNumber(value: string): number | null {
  const s = value.replace(/,\s?/g, "").trim();
  if (s === "") return null;
  const n = Number(s);
  return Number.isInteger(n) ? n : null;
}

function parseDecimal(value: string): number | null {
  const s = value.replace(/,/g, "").trim();
  if (s === "") return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function categoryByName(name: string): BrandCorrectedCategory | undefined {
  const lower = name.trim().toLowerCase();
  return BRAND_CORRECTED_CATEGORIES.find((c) => c.name.toLowerCase() === lower || c.slug === lower);
}

/**
 * Brand decoding for supplier rows whose product name is prefixed "Realme "
 * (the supplier labelled a whole mixed batch as Realme). Rules confirmed by
 * the shop owner on 2026-12-27, checked against the model codes in the name
 * once the "Realme " prefix is removed:
 *   POCO …            → Xiaomi  (Poco is Xiaomi's sub-brand; a POCO X3 is
 *                                not an Infinix X-code — web-confirmed)
 *   … ITEL …          → Itel
 *   iPhone …          → iPhone
 *   HW …              → Huawei
 *   OP …              → OPPO
 *   RMI… / RIM…       → Redmi   (incl. attached forms RMI13, RMIK30P-5G)
 *   X + 3–4 digits    → Infinix (X650, X672, (X6526), X6857B-5G …)
 *   2 letters + digit → Tecno   (BD3, CA7, CK7N, CL8, KE5 …)
 *   P33(+ )           → Itel    (already recorded in the catalogue research)
 * Anything else (e.g. "A32 power") returns null and keeps the file's brand.
 */
export function deriveBrandFromProductName(product: string): string | null {
  const rest = product.replace(/^realme\s+/i, "").trim();
  const up = rest.toUpperCase();
  if (/\bPOCO\b/.test(up)) return "Xiaomi";
  if (up.includes("ITEL")) return "Itel";
  if (/\bIPHONE\b/.test(up)) return "iPhone";
  if (/^HW\b/.test(up)) return "Huawei";
  if (/^OP\b/.test(up)) return "OPPO";
  if (/^R(?:MI|IM)(?=$|[\s\d(])/.test(up) || /^R(?:MI|IM)[A-Z0-9]/.test(up)) return "Redmi";
  if (/\bX\d{3,4}(?!\d)/.test(up) || /\(X\d{3,4}\)/.test(up)) return "Infinix";
  if (/^[A-Z]{2}\d/.test(up)) return "Tecno";
  if (/^P33\+?(?=$|\s)/.test(up)) return "Itel";
  return null;
}

/**
 * Removes the supplier's leading "Realme " from a product name and puts the
 * corrected brand in front — unless the remainder already starts with the
 * brand word ("ITEL A70 board", "Iphone XR board" stay as they are).
 * "Realme X670 board" → "Infinix X670 board"; "Realme POCO X3 board" →
 * "Xiaomi POCO X3 board" (Poco stays visible as the sub-brand).
 * Any further standalone "Realme" token is then stripped whenever the
 * corrected brand is not Realme ("OPPO OP REALME NOTE50 board" →
 * "OPPO OP NOTE50 board"); a genuine Realme product keeps its name.
 */
export function cleanSupplierProductName(product: string, brand: string): string {
  let name = product;
  if (/^realme\s+/i.test(name)) {
    const rest = name.replace(/^realme\s+/i, "").trim();
    name = rest.toLowerCase().startsWith(brand.toLowerCase()) ? rest : `${brand} ${rest}`;
  }
  if (brand.toLowerCase() !== "realme") {
    name = name.replace(/\brealme\b/gi, "").replace(/\s{2,}/g, " ").trim();
  }
  return name;
}

/**
 * Marketing phone model behind a supplier model code, e.g. KF6 -> "Tecno
 * Spark 7", X6511 -> "Infinix Smart 6", BD2 -> "Tecno Pop 5". Sources:
 * APEX model-check tables (checked against Google Play's device list:
 * apexrepairinglab.com/infinix-model-check and /tecno-model-check),
 * GSMArena model-number listings, and the GSM Mart Transsion combo list
 * for older codes. Keys are upper-case model-code tokens; lookup also
 * tries the token without a trailing -5G/-4G, without a leading
 * RMI/RIM supplier prefix, and without one trailing variant letter.
 */
const CODE_PHONE_MODELS: Record<string, string> = {
  // Infinix
  X606: "Infinix Hot 6", X612: "Infinix Smart HD 2021", X612B: "Infinix Smart HD 2021",
  X622: "Infinix Hot S3X", X623: "Infinix Hot 6X", X625: "Infinix Hot 7 Pro",
  X626: "Infinix S4", X627: "Infinix Smart 3 Plus", X650: "Infinix Hot 8",
  X6511: "Infinix Smart 6", X6512: "Infinix Smart 6 HD", X6515: "Infinix Smart 7",
  X6516: "Infinix Smart 7 HD", X6517: "Infinix Smart 7 Plus", X652: "Infinix S5",
  X6525: "Infinix Smart 8", X6525B: "Infinix Smart 8 Pro", X6526: "Infinix Smart 8 Plus",
  X6528: "Infinix Hot 40i", X653: "Infinix Smart 4", X653C: "Infinix Smart 4",
  X6531: "Infinix Hot 50i", X655: "Infinix Hot 9", X656: "Infinix Note 7 Lite",
  X657: "Infinix Smart 5", X658: "Infinix Hot 10i", X658B: "Infinix Hot 10i",
  X659: "Infinix Hot 10i", X662: "Infinix Hot 11", X663: "Infinix Note 11",
  X666: "Infinix Hot 20 5G", X666B: "Infinix Hot 20 5G", X668: "Infinix Hot 12 Pro",
  X669: "Infinix Hot 30i", X669C: "Infinix Hot 30i", X670: "Infinix Note 12",
  X671: "Infinix Note 12 5G", X6710: "Infinix Note 30 VIP", X6711: "Infinix Note 30 5G",
  X6716: "Infinix Note 30i", X672: "Infinix Note 12 VIP", X6720: "Infinix Hot 50 5G",
  X6725: "Infinix Smart 10", X6725B: "Infinix Smart 10 Plus", X6726B: "Infinix Hot 60 5G",
  X6728: "Infinix Hot 60i", X6731: "Infinix Zero 30 5G", X6731B: "Infinix Zero 30",
  X675: "Infinix Hot 11 2022", X676: "Infinix Note 12 Pro", X678B: "Infinix Note 30 Pro",
  X6810: "Infinix Zero X Neo", X6811: "Infinix Zero X Pro", X6812: "Infinix Hot 11S",
  X6815C: "Infinix Zero 5G 2023", X6816: "Infinix Hot 12 Play", X6816C: "Infinix Hot 12 Play",
  X6817: "Infinix Hot 12", X682: "Infinix Hot 10", X6823: "Infinix Hot 11",
  X6825: "Infinix Hot 20 Play", X6826: "Infinix Hot 20", X6827: "Infinix Hot 20S",
  X6831: "Infinix Hot 30", X6832: "Infinix Hot 30 5G", X6833B: "Infinix Note 30",
  X6835B: "Infinix Hot 30 Play", X6837: "Infinix Hot 40 Pro", X6838: "Infinix Note 40X 5G",
  X6850: "Infinix Note 40 Pro", X6850B: "Infinix Note 40S", X6851: "Infinix Note 40 Pro 5G",
  X6852: "Infinix Note 40 5G", X6855: "Infinix Note 50 Pro", X6856: "Infinix Note 50 Pro+ 5G",
  X6857B: "Infinix Note 50X 5G", X6860: "Infinix Zero 40", X6861: "Infinix Zero 40 5G",
  X6870: "Infinix Note 50S 5G", X6873: "Infinix GT 30 Pro", X6879: "Infinix Note 60",
  X6880: "Infinix Hot 50 Pro+", X6881: "Infinix Hot 50 Pro", X6882: "Infinix Hot 50",
  X6885: "Infinix Hot 60 Pro", X688B: "Infinix Hot 10 Play", X688C: "Infinix Hot 10 Play",
  X689: "Infinix Hot 10S", X689F: "Infinix Hot 10S", X6891: "Infinix GT 50 Pro",
  X6895: "Infinix Hot 70", X680: "Infinix Hot 9 Play", X6835: "Infinix Hot 30 Play", X690: "Infinix Note 7", X692: "Infinix Note 8",
  X693: "Infinix Note 10", X695: "Infinix Note 10 Pro", X697: "Infinix Note 10 Pro",
  X687: "Infinix Zero 8i", X6700: "Infinix Note 12",
  X620: "Infinix Zero 6", X620B: "Infinix Zero 6 Pro",
  // Tecno Pop / Spark Go (B series)
  BA2: "Tecno Pop 2 Plus", BC1: "Tecno Pop 4 Lite", BC1S: "Tecno Pop 4 Lite",
  BC2: "Tecno Pop 4", BC3: "Tecno Pop 4 Pro", BD1: "Tecno Pop 5", BD2: "Tecno Pop 5",
  BD3: "Tecno Pop 5", BD4J: "Tecno Pop 5 Pro", BE6: "Tecno Pop 6", BE6J: "Tecno Pop 6",
  BE7: "Tecno Pop 6", BE8: "Tecno Pop 6 Pro", BF6: "Tecno Pop 7", BF7: "Tecno Pop 7 Pro",
  BG6: "Tecno Spark Go 2024", BG6M: "Tecno Spark Go 2024", BG7: "Tecno Spark 20C",
  // Tecno Camon (C series)
  CA7: "Tecno Camon X", CE7: "Tecno Camon 16", CG7: "Tecno Camon 17P",
  CH6: "Tecno Camon 18", CH6I: "Tecno Camon 19 Neo", CH9: "Tecno Camon 18 Premier",
  CI6N: "Tecno Camon 19", CI7N: "Tecno Camon 19 Pro 5G", CK6N: "Tecno Camon 20",
  CK7N: "Tecno Camon 20 Pro", CK8N: "Tecno Camon 20 Pro 5G", CL6: "Tecno Camon 30",
  CL7: "Tecno Camon 30 5G", CL8: "Tecno Camon 30 Pro 5G", CL9: "Tecno Camon 30 Premier 5G",
  CM5: "Tecno Camon 40", CM6: "Tecno Camon 40 Pro", CM7: "Tecno Camon 40 Pro 5G",
  CM8: "Tecno Camon 40 Premier 5G", CF7: "Tecno Camon i2", CF8: "Tecno Camon i2X",
  // Tecno Spark (K series)
  KA7: "Tecno Spark 4", KB7: "Tecno Spark 4 Lite", KC6: "Tecno Spark Go",
  KD6: "Tecno Spark 6 Air", KE5: "Tecno Spark 6 Go", KF6: "Tecno Spark 7",
  KF6I: "Tecno Spark 7T", KG5: "Tecno Spark Go 2022", KG6: "Tecno Spark 8",
  KG6K: "Tecno Spark 8C", KG5K: "Tecno Spark 8C", KG7: "Tecno Spark 8P", KG8: "Tecno Spark 8 Pro",
  KH6: "Tecno Spark 9T", KH7: "Tecno Spark 9 Pro", KH7N: "Tecno Spark 9 Pro",
  KI5K: "Tecno Spark 10C", KI5LITE: "Tecno Spark 10C", KI7: "Tecno Spark 10 Pro",
  KI8: "Tecno Spark 10 5G", KJ5: "Tecno Spark 20", KJ6: "Tecno Spark 20 Pro",
  KL4: "Tecno Pop 9", KL5: "Tecno Spark 30C", KL6: "Tecno Spark 30",
  KL7: "Tecno Spark 30 Pro", KL8: "Tecno Spark 30 5G", KM4: "Tecno Pop 10",
  KM5: "Tecno Spark 40", KM6: "Tecno Spark 40 Pro", KM7: "Tecno Spark 40 Pro+",
  KM8: "Tecno Spark 40 5G",
  // Tecno Pova (L series)
  LD7: "Tecno Pova", LE6: "Tecno Pova Neo", LE7: "Tecno Pova 2", LE8: "Tecno Pova 2",
  LF7: "Tecno Pova 3", LG6: "Tecno Pova 4", LG6N: "Tecno Pova 4", LG7N: "Tecno Pova 4",
  LI6: "Tecno Pova 6 Neo", LI7: "Tecno Pova 6", LI9: "Tecno Pova 6 Pro 5G",
  LJ7: "Tecno Pova 7 5G", LJ8: "Tecno Pova 7 Pro 5G", LJ9: "Tecno Pova 7 Ultra 5G",
  LC7: "Tecno Pouvoir 4",
  // Tecno Phantom (A series, folding)
  AD10: "Tecno Phantom V Fold", AD11: "Tecno Phantom V Flip",
  // Tecno marketing tokens found on other brands' rows
  SPK6: "Tecno Spark 6", SPK20P: "Tecno Spark 20 Pro", SPK40P: "Tecno Spark 40 Pro",
  SPK50: "Tecno Spark 50", SPKGO3: "Tecno Spark Go 3", SPARK20: "Tecno Spark 20",
  SPARK20C: "Tecno Spark 20C",
  // Redmi marketing tokens
  NOTE7: "Redmi Note 7", NOTE8: "Redmi Note 8", NOTE8PRO: "Redmi Note 8 Pro",
  NOTE9S: "Redmi Note 9S", NOTE10: "Redmi Note 10", NOTE10S: "Redmi Note 10S",
  NOTE10P: "Redmi Note 10 Pro", NOTE11S: "Redmi Note 11S", NOTE12PRO: "Redmi Note 12 Pro",
  NOTE13P: "Redmi Note 13 Pro", NOTE14P: "Redmi Note 14 Pro",
  K30: "Redmi K30", K30P: "Redmi K30 Pro", K70E: "Redmi K70E", K80: "Redmi K80",
  NOTE50: "Infinix Note 50",
  // Xiaomi / Samsung / Vivo / Huawei specials
  XM9: "Xiaomi 9", "XM12LITE-5G": "Xiaomi 12 Lite 5G", "XM13P-5G": "Xiaomi 13 Pro 5G",
  X3: "Poco X3", A146B: "Samsung Galaxy A14 5G", A226B: "Samsung Galaxy A22 5G",
  A52S: "Samsung Galaxy A52s 5G", Y300I: "Vivo Y300i", Z9Q: "Vivo iQOO Z9",
  Z9X: "Vivo iQOO Z9x", NOVA2I: "Huawei Nova 2i", NOVA3I: "Huawei Nova 3i",
  "6PRO": "Redmi 6 Pro",
};

/** Phrase-level phone-model matches checked before code lookup. */
const PHONE_MODEL_PATTERNS: { pattern: RegExp; model: string }[] = [
  { pattern: /X625\/X650/i, model: "Infinix Hot 8" },
  { pattern: /X680\/X688/i, model: "Infinix Hot 10 Play" },
  { pattern: /\bNOTE10\s*5G\b/i, model: "Redmi Note 10 5G" },
  { pattern: /\bNOTE\s*11T\s*PRO\b/i, model: "Redmi Note 11T Pro" },
  { pattern: /\bNOTE\s*12\s*PRO\s*PULS\b/i, model: "Redmi Note 12 Pro" },
  { pattern: /\bNOTE\s*13\s*PRO\s*PLUS/i, model: "Redmi Note 13 Pro Plus 5G" },
  { pattern: /\bNOTE\s*14\s*PRO\b/i, model: "Redmi Note 14 Pro" },
  { pattern: /\b11promax\b/i, model: "iPhone 11 Pro Max" },
  { pattern: /\b11pro\b/i, model: "iPhone 11 Pro" },
  { pattern: /\b12mini\b/i, model: "iPhone 12 mini" },
  { pattern: /\b13pro\b/i, model: "iPhone 13 Pro" },
  { pattern: /\b13mini\b/i, model: "iPhone 13 mini" },
  { pattern: /\bip\s*11(?![0-9])/i, model: "iPhone 11" },
  { pattern: /\bip\s*12(?![0-9])/i, model: "iPhone 12" },
  { pattern: /\bip\s*13(?![0-9])/i, model: "iPhone 13" },
  { pattern: /\bxr\b/i, model: "iPhone XR" },
  { pattern: /\b7p\b/i, model: "iPhone 7 Plus" },
  { pattern: /\b7g\b/i, model: "iPhone 7" },
  { pattern: /\b8g\b/i, model: "iPhone 8" },
  { pattern: /\bip x\b/i, model: "iPhone X" },
  { pattern: /\bNK\s*3\.2\b/i, model: "Nokia 3.2" },
  { pattern: /\bNK\s*4\.2\b/i, model: "Nokia 4.2" },
  { pattern: /\bNK\s*6\.1\b/i, model: "Nokia 6.1" },
  { pattern: /\bNK\s*7\.2\b/i, model: "Nokia 7.2" },
];

function lookupCodePhoneModel(token: string): string | null {
  const t = token.toUpperCase();
  const candidates = [
    t,
    t.replace(/-(?:5G|4G)$/, ""),
    t.replace(/^(?:RMI|RIM)/, ""),
    t.replace(/^(?:RMI|RIM)/, "").replace(/-(?:5G|4G)$/, ""),
  ];
  if (/[A-Z]$/.test(t) && t.length > 3) candidates.push(t.slice(0, -1));
  for (const c of candidates) {
    const hit = CODE_PHONE_MODELS[c];
    if (hit) return hit;
  }
  return null;
}

/**
 * Derives the marketing phone model for a product from its model code
 * (KF6 -> "Tecno Spark 7", X6511 -> "Infinix Smart 6") or, when no code
 * mapping exists, from the marketing token already in the name
 * ("OPPO OP A15 board" -> "OPPO A15", "Samsung A12 board" ->
 * "Samsung Galaxy A12"). Unknown codes fall back to "<Brand> <CODE>"
 * rather than a guessed name.
 */
export function derivePhoneModel(product: string, brand: string): string {
  for (const { pattern, model } of PHONE_MODEL_PATTERNS) {
    if (pattern.test(product)) return model;
  }
  const tokens = product.toUpperCase().match(/[A-Z]{1,6}\d{1,4}[A-Z]{0,5}(?:-[A-Z0-9]+)?/g) ?? [];
  for (const token of tokens) {
    const hit = lookupCodePhoneModel(token);
    if (hit) return hit;
  }
  let rest = product
    .replace(/[-\s]*(board|power)\s*$/i, "")
    .replace(/\s*\([^)]*\)\s*$/, "")
    .replace(/\s+(OLD|NEW)\s*$/i, "")
    .trim();
  const prefixStrip = new RegExp(`^(${brand}|OP|HW|RMI|RIM|NK|XM|IP)\\s+`, "i");
  let prev = "";
  while (prev !== rest) {
    prev = rest;
    rest = rest.replace(prefixStrip, "").trim();
  }
  rest = rest
    .replace(/\bCORE\b/g, "Core").replace(/\bPLUS\b/g, "Plus")
    .replace(/\bLITE\b/g, "Lite").replace(/\bHONOR\b/g, "Honor")
    .replace(/\bRENO\b/g, "Reno").replace(/\bsmart\b/i, "Smart")
    .replace(/-(5G|4G)\b/g, " $1").trim();
  if (/^ITEL\s+/i.test(rest)) return `Itel ${rest.replace(/^ITEL\s+/i, "")}`;
  if (/^POCO\s+/i.test(rest)) return rest.replace(/^POCO/i, "Poco");
  if (brand.toLowerCase() === "samsung" && /^[A-Z]\d/.test(rest)) return `Samsung Galaxy ${rest}`;
  return rest ? `${brand} ${rest}` : brand;
}

/**
 * Derives the models a part is compatible with from its product name when
 * the CSV has no explicit compatibleDevices value. Slash-named boards list
 * both models ("Infinix X625/X650 board" fits X625 and X650,
 * "Infinix X680/X688 board" fits X680 and X688). The Infinix X650 charging
 * board additionally follows the shop owner's rule: the green-board X650
 * is the same board as the X626, and the blue-board X650 is the same as
 * the X655 — the SKU does not state its board colour, so both models are
 * listed and staff should confirm which board is held (the source row's
 * description carries the green/blue note; the column itself stays clean
 * model codes because Admin › Products › Import matches each comma token
 * against existing devices).
 * Parenthetical codes ("OPPO BF6(POP7) power") are alternate names for the
 * same model, not other models, so they are not listed.
 *
 * Cross-brand downboard groups are owner-supplied: the same charging board
 * is sometimes sold under Infinix, Tecno and Itel model codes (e.g. the
 * Infinix X6511 board is the same downboard as the Tecno KG5K and the
 * Itel S17). Groups apply to board products only, never to power flexes,
 * and only to the exact model codes listed (KG5K, not KG5).
 */
const SAME_DOWNBOARD_GROUPS: string[][] = [
  ["X6511", "KG5K", "S17"],
];

/**
 * Further compatibility groups from web research (Dec 2026) — spare-part
 * listings that sell ONE board/flex for several models. Full source URLs,
 * confidence notes and rejected candidates (variant-menu listings,
 * display-combo lists, single-model listings) live in
 * data/brand-corrected-import/COMPATIBILITY-RESEARCH.md. Board groups only
 * ever apply to board products, power groups only to power products.
 */
interface CompatGroup {
  /** Matches the model token in a product name, e.g. /\bNOTE10S?\b/i. */
  pattern: RegExp;
  /** Compatible-model tokens written to compatibleDevices, in display order. */
  tokens: string[];
}

const BOARD_COMPAT_GROUPS: CompatGroup[] = [
  // One charging board for Redmi Note 10 / Note 10S / Poco M5s (GadgetParts).
  { pattern: /\bNOTE10S?\b(?!\s*5G)/i, tokens: ["Redmi Note 10", "Redmi Note 10S", "Poco M5s"] },
  // Daraz seller's single OPPO charging flex for the A-series list.
  {
    pattern: /\bOP A(12 2020|15|16|1K|3S|5S|7X)\b/i,
    tokens: ["OPPO A16", "OPPO A16s", "OPPO A15", "OPPO A15s", "OPPO A12", "OPPO A1k", "OPPO AX7", "OPPO A7", "OPPO A7x", "OPPO A5s", "OPPO AX5", "OPPO AX5s", "OPPO A3s", "OPPO A3"],
  },
  // AK Info Tools: one Vivo charging flex for Y11/Y12/Y15/Y17/U10.
  { pattern: /\bY15\b/i, tokens: ["Vivo Y11", "Vivo Y12", "Vivo Y15", "Vivo Y17", "Vivo U10"] },
  // Indonesian spare-part sellers: one Hot 8-family board (X625/X627/X650/X652/X655/X656).
  { pattern: /\b(X625|X650|X656)\b/i, tokens: ["X625", "X626", "X627", "X650", "X652", "X655", "X656"] },
  // Genuine Huawei service pack 02351XJG: Y5 2018 / Y5 Prime 2018 / Honor 7S.
  { pattern: /\bY5 2018\b/i, tokens: ["Huawei Y5 2018", "Huawei Y5 Prime 2018", "Honor 7S"] },
  // eBay/Alibaba guide: Tecno Spark 8/8C board is the same for KG6 and KG6K.
  { pattern: /\bKG6K?\b/i, tokens: ["KG6", "KG6K"] },
  // AK Info Tools: Vivo Y21/Y21 2021/Y33s share one charging board.
  { pattern: /\bY33S\b/i, tokens: ["Vivo Y21", "Vivo Y21 2021", "Vivo Y33s"] },
  // NGS (Malaysia) sells one charging board for this OPPO A-series list.
  {
    pattern: /\bOP A(57 NEW|60 4G|77 4G|78 5G|78-4G)\b/i,
    tokens: ["OPPO A57 4G", "OPPO A57 5G", "OPPO A77 4G", "OPPO A77 5G", "OPPO A77s 4G", "OPPO A58 5G", "OPPO A78 4G", "OPPO A78 5G", "OPPO A60 4G", "OPPO A3 Pro 5G"],
  },
  // Lazada seller: Infinix Hot 10 board covers X682/X682B/X682C variants.
  { pattern: /\bX682\b/i, tokens: ["X682", "X682B", "X682C"] },
  // Patriot Jaya/Lazada: Hot 9 Play/10 Play/11 Play board (X680/X688/X688B).
  { pattern: /\b(X680|X688)\b/i, tokens: ["X680", "X688", "X688B"] },
  // Partsivo + Flipkart sellers: Y90/Y91/Y91i/Y93/Y95/V11 share one sub-board.
  { pattern: /\bY93\b/i, tokens: ["Vivo Y90", "Vivo Y91", "Vivo Y91i", "Vivo Y93", "Vivo Y95", "Vivo V11"] },
  // eBay/AliExpress: one flex for Huawei Y7 2019 / Y7 Prime 2019.
  { pattern: /\bY7-2019\b|\bY7PRO 2019\b/i, tokens: ["Huawei Y7 2019", "Huawei Y7 Prime 2019"] },
  // iGadget: iPhone 8 charging port also fits iPhone SE 2020 (same chassis).
  { pattern: /\bip 8G\b/i, tokens: ["iPhone 8", "iPhone SE 2020"] },
  // Indonesian sellers extend the owner's X6511 board to Smart 6 HD (X6512)
  // and Hot 12i/20i (X665/X665B/X665C). Keyed on X6511 only, so the KG5K/S17
  // rows keep the owner's trio without inheriting this extension.
  { pattern: /\bX6511\b/i, tokens: ["X6511", "KG5K", "S17", "X6512", "X665", "X665B", "X665C"] },
];

const POWER_COMPAT_GROUPS: CompatGroup[] = [
  // RepairBase OEM flex: Redmi 9A/9AT/9C/Poco C3 (+10A per AK Info Tools).
  { pattern: /\b9A\b/i, tokens: ["Redmi 9A", "Redmi 9AT", "Redmi 9C", "Redmi 10A", "Poco C3"] },
  // Tokopedia sellers: Hot 9/10/11 Play share one on/off+volume flex.
  { pattern: /\bX680\b/i, tokens: ["X680", "X688", "X688B"] },
  // Lazada seller: Hot 12 / Hot 12 Play share one on/off+volume flex.
  { pattern: /\bX6817\b/i, tokens: ["X6816", "X6817"] },
  // Shopee/BigGo sellers: Spark Go 2022 / Spark 8C share one power flex.
  { pattern: /\b(KG5|KG6)\b/i, tokens: ["Spark Go 2022", "Spark 8C"] },
  // Lazada sellers: Itel A60/A60S share one on/off+volume flex.
  { pattern: /\bITEL A60\b/i, tokens: ["Itel A60", "Itel A60s"] },
  // Alibaba (Guangzhou Hanhang) single power-flex listing for older Itels.
  {
    pattern: /\bITEL (S16|S17|A36|A37|P36P)\b/i,
    tokens: ["Itel S16", "Itel P13", "Itel S13", "Itel S15", "Itel S16 Pro", "Itel S17", "Itel P36", "Itel A36", "Itel A37", "Itel A56", "Itel A58"],
  },
  // Tokopedia seller: Hot 50 Pro 4G (X6881) / Itel S25 / Spark 30 Pro power flex.
  { pattern: /\bX6881\b/i, tokens: ["X6881", "Itel S25", "Spark 30 Pro"] },
];
export function deriveCompatibleDevices(product: string): string {
  const models: string[] = [];
  const add = (model: string) => {
    const clean = model.trim();
    if (clean && !models.some((m) => m.toUpperCase() === clean.toUpperCase())) models.push(clean);
  };
  for (const match of product.matchAll(/\b([A-Za-z]{1,3}\d{2,4}(?:-[A-Za-z0-9]+)?)\s*\/\s*([A-Za-z]{1,3}\d{2,4}(?:-[A-Za-z0-9]+)?)/g)) {
    if (match[1]) add(match[1]);
    if (match[2]) add(match[2]);
  }
  if (/\bX650\b/i.test(product) && /\bboard\b/i.test(product)) {
    add("X626");
    add("X655");
  }
  if (/\bboard\b/i.test(product)) {
    for (const group of SAME_DOWNBOARD_GROUPS) {
      const own = group.find((code) => new RegExp(`\\b${code}\\b`, "i").test(product));
      if (own) for (const code of group) add(code);
    }
    for (const group of BOARD_COMPAT_GROUPS) {
      if (group.pattern.test(product)) for (const token of group.tokens) add(token);
    }
  }
  if (/\bpower\b/i.test(product)) {
    for (const group of POWER_COMPAT_GROUPS) {
      if (group.pattern.test(product)) for (const token of group.tokens) add(token);
    }
  }
  return models.join(", ");
}

/**
 * Validates every source row and splits it into importable planned rows,
 * rows held back for a missing price, and hard validation errors.
 * Price consistency is enforced: retail minor, cost minor and
 * supplier naira × 100 must agree wherever more than one is present.
 */
export function planBrandCorrectedRows(records: Record<string, string>[]): BrandCorrectedPlan {
  const planned: BrandCorrectedRow[] = [];
  const needsPrice: BrandCorrectedNeedsPrice[] = [];
  const errors: BrandCorrectedError[] = [];
  const seenSkus = new Map<string, number>();

  records.forEach((raw, index) => {
    const rowNumber = index + 2; // header is row 1 in the spreadsheet
    const rawName = fieldOf(raw, ["product", "name"]);
    const sku = fieldOf(raw, ["sku"]).toUpperCase().replace(/\s+/g, "-");
    const categoryName = fieldOf(raw, ["category"]);
    // Supplier rows prefixed "Realme " carry their real brand in the model
    // code (see deriveBrandFromProductName); the decoded brand wins over the
    // file's brand column, and the name/description are cleaned to match.
    const supplierPrefixed = /^realme\s+/i.test(rawName);
    const brand = (supplierPrefixed ? deriveBrandFromProductName(rawName) : null) ?? fieldOf(raw, ["brand"]);
    // Clean when the name carries the supplier prefix, or any stray
    // "Realme" token that contradicts the (non-Realme) brand.
    const needsCleaning = supplierPrefixed || (brand.toLowerCase() !== "realme" && /\brealme\b/i.test(rawName));
    const name = needsCleaning && brand ? cleanSupplierProductName(rawName, brand) : rawName;
    // Compatible models: explicit column from the CSV wins; otherwise derive
    // from a slash-named product ("Infinix X625/X650 board" fits X625 and X650).
    const compatibleDevices =
      fieldOf(raw, ["compatibledevices", "compatiblemodels", "compatiblewith", "compatible"]) ||
      deriveCompatibleDevices(name);
    // Marketing phone model (e.g. "Tecno Spark 7" for a KF6 board): explicit
    // CSV column wins, otherwise decoded from the model code in the name.
    const phoneModel =
      fieldOf(raw, ["phonemodel"]) || derivePhoneModel(name, brand);
    const rawDescription = fieldOf(raw, ["description"]);
    const description = needsCleaning
      ? rawDescription.replace(rawName, name).replace(/Brand:\s*[^|]+/, `Brand: ${brand}`)
      : rawDescription;
    const priceMatchStatus = fieldOf(raw, ["pricematchstatus"]);

    const fail = (problem: string) => errors.push({ rowNumber, sku: sku || "(missing)", problem });

    if (!name || name.length < 2 || name.length > 160) return fail(`Product name "${name}" must be 2–160 characters.`);
    if (!/^[A-Z0-9][A-Z0-9._-]{1,63}$/.test(sku)) return fail(`SKU "${sku}" is missing or invalid.`);
    const firstSeen = seenSkus.get(sku);
    if (firstSeen !== undefined) return fail(`SKU "${sku}" duplicates row ${firstSeen}.`);
    seenSkus.set(sku, rowNumber);

    const category = categoryByName(categoryName);
    if (!category) return fail(`Category "${categoryName}" is not Charging Ports & Flex or Power & Volume Flex.`);
    if (!brand) return fail("Brand is missing.");

    const stock = parseWholeNumber(fieldOf(raw, ["availablequantity", "stock"]));
    const reserved = parseWholeNumber(fieldOf(raw, ["reservedquantity", "reserved"])) ?? 0;
    const reorderLevel = parseWholeNumber(fieldOf(raw, ["reorderlevel", "lowstockthreshold"])) ?? 5;
    if (stock === null || stock < 0) return fail(`available_quantity "${fieldOf(raw, ["availablequantity", "stock"])}" must be a whole number ≥ 0.`);
    if (reserved < 0 || reorderLevel < 0) return fail("reserved_quantity / reorder_level must be ≥ 0.");
    if (reserved > stock) return fail(`reserved_quantity ${reserved} exceeds available_quantity ${stock}.`);

    const retailMinor = parseMinorMoney(fieldOf(raw, ["retailpriceminor", "priceminor"]));
    const costMinor = parseMinorMoney(fieldOf(raw, ["costpriceminor"]));
    const supplierNaira = parseDecimal(fieldOf(raw, ["supplierpricenaira"]));
    const supplierMinor = supplierNaira === null ? null : Math.round(supplierNaira * 100);

    const present = [
      retailMinor !== null ? `retail_price_minor=${retailMinor}` : null,
      costMinor !== null ? `cost_price_minor=${costMinor}` : null,
      supplierMinor !== null ? `supplier_price_naira×100=${supplierMinor}` : null,
    ].filter(Boolean);
    const distinct = new Set([retailMinor, costMinor, supplierMinor].filter((v) => v !== null));
    if (distinct.size > 1) return fail(`Price columns disagree (${present.join(", ")}); ₦ should equal minor ÷ 100 exactly once.`);

    // The matched supplier price (cost minor / supplier naira) is authoritative.
    // A lone retail_price_minor on an unmatched row is NOT trusted: the
    // Realme A32 power row carries retail 18000 but empty cost/supplier
    // columns with price_match_status = "not found", and importing it would
    // invent a ₦180 price nobody confirmed.
    const effectiveMinor = costMinor ?? supplierMinor ?? (priceMatchStatus.toLowerCase() === "matched" ? retailMinor : null);
    if (effectiveMinor === null || effectiveMinor <= 0) {
      needsPrice.push({
        rowNumber,
        name,
        sku,
        phoneModel,
        category: category.name,
        brand,
        priceMatchStatus,
        problem:
          priceMatchStatus.toLowerCase() === "not found"
            ? "No matched supplier price (price_match_status = not found; cost_price_minor and supplier_price_naira are empty), so any lone retail_price_minor is not trusted."
            : "No usable price in cost_price_minor / supplier_price_naira / retail_price_minor.",
      });
      return;
    }

    const rawStatus = fieldOf(raw, ["status"]).toUpperCase();
    const status: BrandCorrectedRow["status"] =
      rawStatus === "ACTIVE" || rawStatus === "PUBLISHED" ? "ACTIVE" : rawStatus === "ARCHIVED" ? "ARCHIVED" : "DRAFT";

    planned.push({
      rowNumber,
      name,
      sku,
      barcode: fieldOf(raw, ["barcode"]),
      category: category.name,
      categorySlug: category.slug,
      brand,
      subBrand: fieldOf(raw, ["subbrand"]),
      compatibleDevices,
      phoneModel,
      description,
      retailPriceMinor: effectiveMinor,
      costPriceMinor: costMinor ?? effectiveMinor,
      supplierPriceNaira: supplierNaira,
      stock,
      reserved,
      reorderLevel,
      status,
      priceMatchStatus,
    });
  });

  return { planned, needsPrice, errors, totalRows: records.length };
}

export function planBrandCorrectedText(text: string): BrandCorrectedPlan {
  return planBrandCorrectedRows(parseCsvText(text));
}

/**
 * One Admin-Import-ready record. `retailPrice` is in Naira major units —
 * the importer multiplies by 100 to store kobo — so a ₦500 part is "500",
 * never the minor value 50000.
 */
export function toAdminImportRow(row: BrandCorrectedRow): Record<string, string> {
  const naira = row.retailPriceMinor % 100 === 0 ? String(row.retailPriceMinor / 100) : (row.retailPriceMinor / 100).toFixed(2);
  return {
    name: row.name,
    sku: row.sku,
    barcode: row.barcode,
    category: row.category,
    brand: row.brand,
    subBrand: row.subBrand,
    retailPrice: naira,
    stock: String(row.stock),
    lowStockThreshold: String(row.reorderLevel),
    status: row.status,
    compatibleDevices: row.compatibleDevices ?? "",
    description: row.description,
  };
}

/** Groups planned rows into one file per (category, brand) — the shape Admin › Products › Import accepts. */
export function groupAdminImportRows(planned: readonly BrandCorrectedRow[]): AdminImportGroup[] {
  const groups = new Map<string, AdminImportGroup>();
  for (const row of planned) {
    const category = BRAND_CORRECTED_CATEGORIES.find((c) => c.slug === row.categorySlug)!;
    const key = `${row.categorySlug}--${slugify(row.brand)}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        fileName: `${category.fileSegment}--${slugify(row.brand)}.csv`,
        category: row.category,
        categorySlug: row.categorySlug,
        brand: row.brand,
        rows: [],
      };
      groups.set(key, group);
    }
    group.rows.push(row);
  }
  // Within each file: phone model first, then product name, so staff can
  // find a part by the phone it fits (Spark 7, Smart 5, ...) without
  // knowing supplier codes.
  for (const group of groups.values()) {
    group.rows.sort(
      (a, b) => a.phoneModel.localeCompare(b.phoneModel) || a.name.localeCompare(b.name),
    );
  }
  return [...groups.values()].sort((a, b) => a.fileName.localeCompare(b.fileName));
}
