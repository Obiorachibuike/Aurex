export const IMPORT_TARGET_FIELDS = [
  "name",
  "sku",
  "barcode",
  "category",
  "brand",
  "subBrand",
  "retailPrice",
  "compareAtPrice",
  "wholesalePrice",
  "minWholesaleQty",
  "stock",
  "lowStockThreshold",
  "variantName",
  "qualityGrade",
  "warrantyMonths",
  "status",
  "isUniversal",
  "compatibleDevices",
  "description",
  "imageUrl",
] as const;

export type ImportTargetField = (typeof IMPORT_TARGET_FIELDS)[number];

/** Maximum number of product rows accepted in a single import batch. */
export const MAX_IMPORT_ROWS = 10_000;
export type DuplicateMode = "SKIP" | "UPDATE" | "FAIL";
export type ExecutionMode = "ATOMIC" | "PARTIAL";
