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
export type DuplicateMode = "SKIP" | "UPDATE" | "FAIL";
export type ExecutionMode = "ATOMIC" | "PARTIAL";
