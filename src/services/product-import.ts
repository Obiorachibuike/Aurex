import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { db, type DbOrTx } from "@/db";
import {
  brands,
  categories,
  deviceModels,
  inventory,
  inventoryMovements,
  orderItems,
  priceHistory,
  productCompatibility,
  productImages,
  productImportBatches,
  productImportRows,
  productVariants,
  products,
  users,
  type ImportIssue,
} from "@/db/schema";
import { sha256 } from "@/lib/crypto";
import { AppError, ImportValidationError, NotFoundError } from "@/lib/errors";
import { parseMoney, slugify } from "@/lib/utils";
import { audit } from "./audit";
import { clearCatalogCache } from "./catalog";
import { MAX_ORDER_TOTAL } from "./totals";
import { parseImportBuffer, type SupportedImportFormat } from "./product-import-parsers";

import {
  IMPORT_TARGET_FIELDS,
  type DuplicateMode,
  type ExecutionMode,
  type ImportTargetField,
} from "@/lib/import-fields";
export { IMPORT_TARGET_FIELDS, type DuplicateMode, type ExecutionMode, type ImportTargetField };

export type NormalizedImportRow = {
  name: string;
  sku: string;
  barcode: string | null;
  category: string;
  brand: string | null;
  retailPrice: number;
  compareAtPrice: number | null;
  wholesalePrice: number | null;
  minWholesaleQty: number;
  stock: number;
  stockProvided: boolean;
  lowStockThreshold: number;
  variantName: string;
  qualityGrade: string | null;
  warrantyMonths: number;
  status: "DRAFT" | "ACTIVE" | "ARCHIVED";
  isUniversal: boolean;
  deviceIds: string[];
  description: string;
  imageUrls: string[];
};

const FIELD_ALIASES: Record<ImportTargetField, string[]> = {
  name: ["name", "productname", "product_name", "title", "itemname", "item_name", "product", "partname"],
  sku: ["sku", "partnumber", "part_number", "partno", "itemcode", "item_code", "code", "productcode"],
  barcode: ["barcode", "ean", "ean13", "upc", "gtin", "scancode", "scan_code"],
  category: ["category", "categoryname", "category_name", "cat", "department", "group"],
  brand: ["brand", "brandname", "brand_name", "manufacturer", "make", "oem"],
  retailPrice: ["retailprice", "retail_price", "price", "sellingprice", "selling_price", "unitprice", "unit_price", "pricengn", "price_ngn", "amount"],
  compareAtPrice: ["compareatprice", "compare_at_price", "wasprice", "was_price", "listprice", "list_price", "msrp"],
  wholesalePrice: ["wholesaleprice", "wholesale_price", "tradeprice", "trade_price", "bulkprice", "bulk_price", "dealerprice"],
  minWholesaleQty: ["minwholesaleqty", "min_wholesale_qty", "moq", "minqty", "min_qty", "wholesale_moq"],
  stock: ["stock", "quantity", "qty", "onhand", "on_hand", "openingstock", "opening_stock", "inventory"],
  lowStockThreshold: ["lowstockthreshold", "low_stock_threshold", "lowstock", "low_stock", "reorderlevel", "reorder_level"],
  variantName: ["variantname", "variant_name", "variant", "option", "color", "colour"],
  qualityGrade: ["qualitygrade", "quality_grade", "grade", "quality"],
  warrantyMonths: ["warrantymonths", "warranty_months", "warranty"],
  status: ["status", "state", "visibility"],
  isUniversal: ["isuniversal", "is_universal", "universal"],
  compatibleDevices: ["compatibledevices", "compatible_devices", "devices", "models", "model", "compatibility", "fits"],
  description: ["description", "desc", "details", "summary", "notes"],
  imageUrl: ["imageurl", "image_url", "image", "images", "photo", "picture"],
};

function normHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function detectColumnMapping(headers: string[]): Partial<Record<ImportTargetField, string>> {
  const mapping: Partial<Record<ImportTargetField, string>> = {};
  const usedHeaders = new Set<string>();

  for (const field of IMPORT_TARGET_FIELDS) {
    const aliases = new Set(FIELD_ALIASES[field].map(normHeader));
    const match = headers.find((h) => !usedHeaders.has(h) && aliases.has(normHeader(h)));
    if (match) {
      mapping[field] = match;
      usedHeaders.add(match);
    }
  }
  return mapping;
}

export type PreviewImportOptions = {
  fileName: string;
  buffer: Buffer;
  actorId: string;
  duplicateMode?: DuplicateMode;
  executionMode?: ExecutionMode;
  autoCreateCategories?: boolean;
  autoCreateBrands?: boolean;
  autoGenerateSku?: boolean;
  columnMapping?: Record<string, string>;
};

function parseBool(val: string): boolean {
  return ["true", "1", "yes", "y", "universal"].includes(val.trim().toLowerCase());
}

function generateAutoSku(name: string, rowNumber: number, batchHash: string): string {
  const prefix = slugify(name || "ITEM")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 8) || "ITEM";
  return `AUR-${prefix}-${batchHash.slice(0, 4).toUpperCase()}${String(rowNumber).padStart(3, "0")}`;
}

export async function previewProductImport(opts: PreviewImportOptions) {
  const duplicateMode: DuplicateMode = opts.duplicateMode ?? "SKIP";
  const executionMode: ExecutionMode = opts.executionMode ?? "ATOMIC";
  const autoCreateCategories = opts.autoCreateCategories ?? false;
  const autoCreateBrands = opts.autoCreateBrands ?? false;
  const autoGenerateSku = opts.autoGenerateSku ?? true;

  const sheet = parseImportBuffer(opts.fileName, opts.buffer);
  const fileHash = sha256(opts.buffer.toString("base64"));

  const detected = detectColumnMapping(sheet.headers);
  const mapping: Record<string, string> = { ...detected };
  if (opts.columnMapping) {
    for (const [target, sourceCol] of Object.entries(opts.columnMapping)) {
      if (IMPORT_TARGET_FIELDS.includes(target as ImportTargetField)) {
        if (sourceCol && sheet.headers.includes(sourceCol)) {
          mapping[target] = sourceCol;
        } else if (sourceCol === "") {
          delete mapping[target];
        }
      }
    }
  }

  const [catRows, brandRows, deviceRows, variantRows] = await Promise.all([
    db.select().from(categories),
    db.select().from(brands),
    db
      .select({ id: deviceModels.id, name: deviceModels.name, slug: deviceModels.slug, modelNumbers: deviceModels.modelNumbers, aliases: deviceModels.aliases, brandName: brands.name })
      .from(deviceModels)
      .innerJoin(brands, eq(brands.id, deviceModels.brandId)),
    db
      .select({
        id: productVariants.id,
        productId: productVariants.productId,
        sku: productVariants.sku,
        barcode: productVariants.barcode,
        retailPrice: productVariants.retailPrice,
        compareAtPrice: productVariants.compareAtPrice,
        wholesalePrice: productVariants.wholesalePrice,
        minWholesaleQty: productVariants.minWholesaleQty,
        lowStockThreshold: inventory.lowStockThreshold,
        deletedAt: productVariants.deletedAt,
        productName: products.name,
        categoryId: products.categoryId,
        status: products.status,
      })
      .from(productVariants)
      .innerJoin(products, eq(products.id, productVariants.productId))
      .leftJoin(inventory, eq(inventory.variantId, productVariants.id)),
  ]);

  const catLookup = new Map<string, { id: string; name: string }>();
  for (const c of catRows) {
    catLookup.set(c.name.toLowerCase(), c);
    catLookup.set(c.slug.toLowerCase(), c);
  }
  const brandLookup = new Map<string, { id: string; name: string }>();
  for (const b of brandRows) {
    brandLookup.set(b.name.toLowerCase(), b);
    brandLookup.set(b.slug.toLowerCase(), b);
  }

  const existingBySku = new Map<string, (typeof variantRows)[number]>();
  const activeByBarcode = new Map<string, (typeof variantRows)[number]>();
  for (const v of variantRows) {
    existingBySku.set(v.sku.toUpperCase(), v);
    if (v.barcode && !v.deletedAt) {
      activeByBarcode.set(v.barcode.toLowerCase(), v);
    }
  }

  const seenSkusInFile = new Map<string, number>();
  const seenBarcodesInFile = new Map<string, number>();

  const evaluatedRows: {
    rowNumber: number;
    status: "VALID" | "ERROR";
    action: "CREATE" | "UPDATE" | "SKIP" | "ERROR";
    sku: string | null;
    barcode: string | null;
    productName: string | null;
    rawData: Record<string, string>;
    normalizedData: NormalizedImportRow | null;
    issues: ImportIssue[];
  }[] = [];

  const readField = (raw: Record<string, string>, field: ImportTargetField): string => {
    const col = mapping[field];
    return col ? (raw[col] ?? "").trim() : "";
  };

  let validRows = 0;
  let plannedCreates = 0;
  let plannedUpdates = 0;
  let plannedSkips = 0;
  let errorCount = 0;
  const warnings = [...sheet.warnings];

  for (const row of sheet.rows) {
    const issues: ImportIssue[] = [];
    if (row.data.__invalid_entry) {
      issues.push({
        field: "row",
        code: "IMPORT_INVALID_ROW",
        problem: row.data.__invalid_entry,
        suggestedFix: "Ensure every item in the file is a structured row/object.",
      });
    }

    const rawName = readField(row.data, "name");
    let rawSku = readField(row.data, "sku").toUpperCase().replace(/\s+/g, "-");
    if (!rawSku && autoGenerateSku && rawName) {
      rawSku = generateAutoSku(rawName, row.rowNumber, fileHash);
    }
    const rawBarcode = readField(row.data, "barcode");
    const rawCat = readField(row.data, "category");
    const rawBrand = readField(row.data, "brand");
    const rawRetail = readField(row.data, "retailPrice");
    const rawCompare = readField(row.data, "compareAtPrice");
    const rawWholesale = readField(row.data, "wholesalePrice");
    const rawMoq = readField(row.data, "minWholesaleQty");
    const rawStock = readField(row.data, "stock");
    const rawLowStock = readField(row.data, "lowStockThreshold");
    const rawVariantName = readField(row.data, "variantName") || "Standard";
    const rawGrade = readField(row.data, "qualityGrade");
    const rawWarranty = readField(row.data, "warrantyMonths");
    const rawStatus = readField(row.data, "status").toUpperCase();
    const rawUniversal = readField(row.data, "isUniversal");
    const rawDevices = readField(row.data, "compatibleDevices");
    const rawDesc = readField(row.data, "description");
    const rawImages = readField(row.data, "imageUrl");

    // SKU validation & duplicate detection
    let existingVariant: (typeof variantRows)[number] | undefined;
    if (!rawSku) {
      issues.push({
        field: "sku",
        code: "IMPORT_SKU_MISSING",
        problem: "SKU is missing and could not be generated.",
        suggestedFix: "Provide a unique SKU (e.g. AUR-SCR-A154G) or enable automatic SKU generation with a valid product name.",
      });
    } else if (!/^[A-Z0-9._-]{2,64}$/.test(rawSku)) {
      issues.push({
        field: "sku",
        code: "IMPORT_SKU_INVALID",
        problem: `SKU "${rawSku}" contains invalid characters or length.`,
        suggestedFix: "Use 2–64 letters, numbers, dots, underscores, or hyphens.",
      });
    } else {
      const prevRow = seenSkusInFile.get(rawSku);
      if (prevRow !== undefined) {
        issues.push({
          field: "sku",
          code: "IMPORT_DUPLICATE_SKU_IN_FILE",
          problem: `SKU "${rawSku}" appears multiple times in this file (first seen on row ${prevRow}).`,
          suggestedFix: "Remove the duplicate row or assign a distinct SKU to each variant.",
        });
      } else {
        seenSkusInFile.set(rawSku, row.rowNumber);
      }
      existingVariant = existingBySku.get(rawSku);
      if (existingVariant?.deletedAt) {
        issues.push({
          field: "sku",
          code: "IMPORT_SKU_DELETED_CONFLICT",
          problem: `SKU "${rawSku}" belongs to a previously deleted variant.`,
          suggestedFix: "Assign a new SKU (e.g. append -V2) to keep historical order references intact.",
        });
      } else if (existingVariant && duplicateMode === "FAIL") {
        issues.push({
          field: "sku",
          code: "IMPORT_DUPLICATE_SKU",
          problem: `SKU "${rawSku}" already exists in the catalog (${existingVariant.productName}).`,
          suggestedFix: "Change Duplicate Handling to 'Update existing' or 'Skip duplicates', or use a new SKU.",
        });
      }
    }

    const isUpdate = Boolean(existingVariant && !existingVariant.deletedAt && duplicateMode === "UPDATE");
    const isSkip = Boolean(existingVariant && !existingVariant.deletedAt && duplicateMode === "SKIP");

    // Barcode validation & uniqueness
    const cleanBarcode = rawBarcode || null;
    if (cleanBarcode) {
      if (!/^[A-Za-z0-9._-]{4,64}$/.test(cleanBarcode)) {
        issues.push({
          field: "barcode",
          code: "IMPORT_BARCODE_INVALID",
          problem: `Barcode "${cleanBarcode}" is invalid.`,
          suggestedFix: "Use 4–64 alphanumeric characters (EAN/UPC/Code128) with no spaces.",
        });
      } else {
        const keyLower = cleanBarcode.toLowerCase();
        const prevBarcodeRow = seenBarcodesInFile.get(keyLower);
        if (prevBarcodeRow !== undefined) {
          issues.push({
            field: "barcode",
            code: "IMPORT_DUPLICATE_BARCODE_IN_FILE",
            problem: `Barcode "${cleanBarcode}" is duplicated within this file (first seen on row ${prevBarcodeRow}).`,
            suggestedFix: "Ensure every variant has a unique barcode.",
          });
        } else {
          seenBarcodesInFile.set(keyLower, row.rowNumber);
        }
        const barcodeOwner = activeByBarcode.get(keyLower);
        if (barcodeOwner && barcodeOwner.sku.toUpperCase() !== rawSku) {
          issues.push({
            field: "barcode",
            code: "IMPORT_BARCODE_CONFLICT",
            problem: `Barcode "${cleanBarcode}" is already assigned to SKU ${barcodeOwner.sku} (${barcodeOwner.productName}).`,
            suggestedFix: "Verify the item's barcode or clear the conflicting barcode before importing.",
          });
        }
      }
    }

    // Name validation
    const finalName = rawName || (isUpdate ? existingVariant!.productName : "");
    if (!isSkip && (!finalName || finalName.length < 2 || finalName.length > 160)) {
      issues.push({
        field: "name",
        code: "IMPORT_NAME_INVALID",
        problem: rawName ? "Product name must be between 2 and 160 characters." : "Product name is required.",
        suggestedFix: "Map the Product Name column and ensure every new product has a descriptive title.",
      });
    }

    // Category validation
    if (!isSkip && !isUpdate) {
      if (!rawCat) {
        issues.push({
          field: "category",
          code: "IMPORT_CATEGORY_MISSING",
          problem: "Category is required for new products.",
          suggestedFix: `Specify a category name (e.g. ${catRows.slice(0, 3).map((c) => c.name).join(", ") || "Screens & Displays"}).`,
        });
      } else if (!catLookup.has(rawCat.toLowerCase()) && !autoCreateCategories) {
        issues.push({
          field: "category",
          code: "IMPORT_CATEGORY_UNKNOWN",
          problem: `Category "${rawCat}" does not exist.`,
          suggestedFix: "Match an existing category name/slug or enable 'Auto-create missing categories'.",
        });
      }
    } else if (isUpdate && rawCat && !catLookup.has(rawCat.toLowerCase()) && !autoCreateCategories) {
      issues.push({
        field: "category",
        code: "IMPORT_CATEGORY_UNKNOWN",
        problem: `Category "${rawCat}" does not exist.`,
        suggestedFix: "Match an existing category or enable 'Auto-create missing categories'.",
      });
    }

    // Brand validation
    if (!isSkip && rawBrand && !brandLookup.has(rawBrand.toLowerCase()) && !autoCreateBrands) {
      issues.push({
        field: "brand",
        code: "IMPORT_BRAND_UNKNOWN",
        problem: `Brand "${rawBrand}" does not exist.`,
        suggestedFix: "Match an existing brand or enable 'Auto-create missing brands'.",
      });
    }

    // Price validation (Naira -> kobo)
    let retailPrice = existingVariant?.retailPrice ?? 0;
    if (!isSkip) {
      if (!rawRetail && !isUpdate) {
        issues.push({
          field: "retailPrice",
          code: "IMPORT_PRICE_MISSING",
          problem: "Retail price is required.",
          suggestedFix: "Provide a positive retail price in Naira (e.g. 18500).",
        });
      } else if (rawRetail) {
        const parsedPrice = parseMoney(rawRetail);
        if (parsedPrice === null || parsedPrice <= 0 || parsedPrice > MAX_ORDER_TOTAL) {
          issues.push({
            field: "retailPrice",
            code: "IMPORT_PRICE_INVALID",
            problem: `Retail price "${rawRetail}" is not a valid positive Naira amount.`,
            suggestedFix: "Enter a positive number without currency text errors (e.g. 18500 or 18500.00).",
          });
        } else {
          retailPrice = parsedPrice;
        }
      }
    }

    let compareAtPrice: number | null = isUpdate ? (existingVariant?.compareAtPrice ?? null) : null;
    if (!isSkip && rawCompare) {
      const parsedCompare = parseMoney(rawCompare);
      if (parsedCompare === null || parsedCompare <= 0) {
        issues.push({
          field: "compareAtPrice",
          code: "IMPORT_COMPARE_PRICE_INVALID",
          problem: `Compare-at price "${rawCompare}" is invalid.`,
          suggestedFix: "Enter a positive Naira amount greater than or equal to the retail price, or leave blank.",
        });
      } else if (retailPrice > 0 && parsedCompare < retailPrice) {
        issues.push({
          field: "compareAtPrice",
          code: "IMPORT_COMPARE_BELOW_RETAIL",
          problem: "Compare-at ('Was') price cannot be lower than the retail price.",
          suggestedFix: "Increase the compare-at price above retail price or clear the field.",
        });
      } else {
        compareAtPrice = parsedCompare;
      }
    }

    let wholesalePrice: number | null = isUpdate ? (existingVariant?.wholesalePrice ?? null) : null;
    if (!isSkip && rawWholesale) {
      const parsedWholesale = parseMoney(rawWholesale);
      if (parsedWholesale === null || parsedWholesale <= 0 || parsedWholesale > MAX_ORDER_TOTAL) {
        issues.push({
          field: "wholesalePrice",
          code: "IMPORT_WHOLESALE_PRICE_INVALID",
          problem: `Wholesale price "${rawWholesale}" is invalid.`,
          suggestedFix: "Enter a positive Naira trade price or leave empty.",
        });
      } else {
        wholesalePrice = parsedWholesale;
      }
    }

    // Integer fields: MOQ, Stock, LowStock, Warranty
    let minWholesaleQty = isUpdate ? (existingVariant?.minWholesaleQty ?? 1) : 1;
    if (!isSkip && rawMoq) {
      const n = Number(rawMoq);
      if (!Number.isInteger(n) || n < 1 || n > 10_000) {
        issues.push({
          field: "minWholesaleQty",
          code: "IMPORT_MOQ_INVALID",
          problem: `Minimum wholesale quantity "${rawMoq}" must be a whole number between 1 and 10,000.`,
          suggestedFix: "Enter a whole number >= 1 (e.g. 5).",
        });
      } else {
        minWholesaleQty = n;
      }
    }

    let stock = 0;
    const stockProvided = rawStock !== "";
    if (!isSkip && stockProvided) {
      const n = Number(rawStock.replace(/,/g, ""));
      if (!Number.isInteger(n) || n < 0 || n > 1_000_000) {
        issues.push({
          field: "stock",
          code: "IMPORT_STOCK_INVALID",
          problem: `Stock quantity "${rawStock}" must be a whole number >= 0.`,
          suggestedFix: "Enter a non-negative integer stock count (e.g. 25).",
        });
      } else {
        stock = n;
      }
    }

    let lowStockThreshold = isUpdate ? (existingVariant?.lowStockThreshold ?? 5) : 5;
    if (!isSkip && rawLowStock) {
      const n = Number(rawLowStock);
      if (!Number.isInteger(n) || n < 0 || n > 100_000) {
        issues.push({
          field: "lowStockThreshold",
          code: "IMPORT_LOW_STOCK_INVALID",
          problem: `Low-stock alert threshold "${rawLowStock}" is invalid.`,
          suggestedFix: "Enter a whole number >= 0 (default 5).",
        });
      } else {
        lowStockThreshold = n;
      }
    }

    let warrantyMonths = 0;
    if (!isSkip && rawWarranty) {
      const n = Number(rawWarranty.replace(/[^\d-]/g, ""));
      if (!Number.isInteger(n) || n < 0 || n > 120) {
        issues.push({
          field: "warrantyMonths",
          code: "IMPORT_WARRANTY_INVALID",
          problem: `Warranty months "${rawWarranty}" must be between 0 and 120.`,
          suggestedFix: "Enter warranty duration in months (0–120).",
        });
      } else {
        warrantyMonths = n;
      }
    }

    // Status
    let status: "DRAFT" | "ACTIVE" | "ARCHIVED" = isUpdate ? existingVariant!.status : "ACTIVE";
    if (!isSkip && rawStatus) {
      if (rawStatus === "ACTIVE" || rawStatus === "PUBLISHED" || rawStatus === "LIVE") status = "ACTIVE";
      else if (rawStatus === "DRAFT" || rawStatus === "HIDDEN") status = "DRAFT";
      else if (rawStatus === "ARCHIVED") status = "ARCHIVED";
      else {
        issues.push({
          field: "status",
          code: "IMPORT_STATUS_INVALID",
          problem: `Status "${rawStatus}" is not recognized.`,
          suggestedFix: "Use ACTIVE, DRAFT, or ARCHIVED.",
        });
      }
    }

    // Images
    const imageUrls: string[] = [];
    if (!isSkip && rawImages) {
      for (const part of rawImages.split(/[,;\s]+/).map((s) => s.trim()).filter(Boolean)) {
        if (!/^(https:\/\/|\/[a-zA-Z0-9])/.test(part)) {
          issues.push({
            field: "imageUrl",
            code: "IMPORT_IMAGE_URL_INVALID",
            problem: `Image URL "${part}" must start with https:// or /.`,
            suggestedFix: "Provide a secure https:// image URL.",
          });
        } else {
          imageUrls.push(part);
        }
      }
    }

    // Compatible devices resolution
    const deviceIds: string[] = [];
    const isUniversal = rawUniversal ? parseBool(rawUniversal) : !rawDevices;
    if (!isSkip && !isUniversal && rawDevices) {
      const tokens = rawDevices.split(/[;,|]+/).map((t) => t.trim()).filter(Boolean);
      for (const tok of tokens) {
        const lower = tok.toLowerCase();
        const found = deviceRows.find(
          (d) =>
            d.name.toLowerCase() === lower ||
            `${d.brandName} ${d.name}`.toLowerCase() === lower ||
            d.slug === slugify(tok) ||
            d.modelNumbers.some((mn) => mn.toLowerCase() === lower) ||
            d.aliases.some((al) => al.toLowerCase() === lower),
        );
        if (found && !deviceIds.includes(found.id)) {
          deviceIds.push(found.id);
        } else if (!found) {
          warnings.push(`Row ${row.rowNumber}: Device "${tok}" did not match an existing device model and was skipped.`);
        }
      }
    }

    const hasErrors = issues.length > 0;
    const action: "CREATE" | "UPDATE" | "SKIP" | "ERROR" = hasErrors
      ? "ERROR"
      : isSkip
        ? "SKIP"
        : isUpdate
          ? "UPDATE"
          : "CREATE";

    if (hasErrors) {
      errorCount++;
    } else {
      validRows++;
      if (action === "CREATE") plannedCreates++;
      else if (action === "UPDATE") plannedUpdates++;
      else if (action === "SKIP") plannedSkips++;
    }

    evaluatedRows.push({
      rowNumber: row.rowNumber,
      status: hasErrors ? "ERROR" : "VALID",
      action,
      sku: rawSku || null,
      barcode: cleanBarcode,
      productName: finalName || null,
      rawData: row.data,
      normalizedData: hasErrors
        ? null
        : {
            name: finalName,
            sku: rawSku,
            barcode: cleanBarcode,
            category: rawCat,
            brand: rawBrand || null,
            retailPrice,
            compareAtPrice,
            wholesalePrice,
            minWholesaleQty,
            stock,
            stockProvided,
            lowStockThreshold,
            variantName: rawVariantName.slice(0, 80),
            qualityGrade: rawGrade ? rawGrade.slice(0, 60) : null,
            warrantyMonths,
            status,
            isUniversal: deviceIds.length === 0 ? true : isUniversal,
            deviceIds,
            description: rawDesc.slice(0, 8000),
            imageUrls: imageUrls.slice(0, 12),
          },
      issues,
    });
  }

  const batch = await db.transaction(async (tx) => {
    const [createdBatch] = await tx
      .insert(productImportBatches)
      .values({
        fileName: opts.fileName.slice(0, 200),
        fileFormat: sheet.format,
        fileSize: opts.buffer.length,
        fileHash,
        status: "PREVIEW",
        duplicateMode,
        executionMode,
        autoCreateCategories,
        autoCreateBrands,
        columnMapping: mapping,
        totalRows: evaluatedRows.length,
        validRows,
        createdCount: plannedCreates,
        updatedCount: plannedUpdates,
        skippedCount: plannedSkips,
        errorCount,
        warnings: warnings.slice(0, 50),
        errorSummary: evaluatedRows
          .filter((r) => r.issues.length > 0)
          .slice(0, 50)
          .map((r) => `Row ${r.rowNumber}: ${r.issues.map((i) => i.problem).join("; ")}`),
        actorId: opts.actorId,
      })
      .returning();

    if (evaluatedRows.length > 0) {
      await tx.insert(productImportRows).values(
        evaluatedRows.map((r) => ({
          batchId: createdBatch!.id,
          rowNumber: r.rowNumber,
          status: r.status,
          action: r.action,
          sku: r.sku,
          barcode: r.barcode,
          productName: r.productName,
          rawData: r.rawData,
          normalizedData: r.normalizedData as unknown as Record<string, unknown> | null,
          issues: r.issues,
        })),
      );
    }
    return createdBatch!;
  });

  return {
    batchId: batch.id,
    fileName: batch.fileName,
    format: sheet.format as SupportedImportFormat,
    headers: sheet.headers,
    columnMapping: mapping,
    duplicateMode,
    executionMode,
    totalRows: batch.totalRows,
    validRows,
    plannedCreates,
    plannedUpdates,
    plannedSkips,
    errorCount,
    warnings: batch.warnings,
    rows: evaluatedRows,
  };
}

async function resolveCategoryTx(tx: DbOrTx, rawCategory: string, autoCreate: boolean): Promise<string> {
  const clean = rawCategory.trim();
  const slug = slugify(clean);
  const all = await tx.select().from(categories);
  const existing = all.find((c) => c.name.toLowerCase() === clean.toLowerCase() || c.slug.toLowerCase() === clean.toLowerCase() || c.slug === slug);
  if (existing) return existing.id;
  if (!autoCreate) {
    throw new ImportValidationError(`Category "${clean}" does not exist.`, "IMPORT_CATEGORY_UNKNOWN", 400);
  }
  const [created] = await tx
    .insert(categories)
    .values({ name: clean.slice(0, 80), slug: slug || `cat-${Date.now()}`, description: "" })
    .onConflictDoUpdate({ target: categories.slug, set: { name: clean.slice(0, 80) } })
    .returning({ id: categories.id });
  return created!.id;
}

async function resolveBrandTx(tx: DbOrTx, rawBrand: string | null, autoCreate: boolean): Promise<string | null> {
  if (!rawBrand?.trim()) return null;
  const clean = rawBrand.trim();
  const slug = slugify(clean);
  const all = await tx.select().from(brands);
  const existing = all.find((b) => b.name.toLowerCase() === clean.toLowerCase() || b.slug.toLowerCase() === clean.toLowerCase() || b.slug === slug);
  if (existing) return existing.id;
  if (!autoCreate) {
    throw new ImportValidationError(`Brand "${clean}" does not exist.`, "IMPORT_BRAND_UNKNOWN", 400);
  }
  const [created] = await tx
    .insert(brands)
    .values({ name: clean.slice(0, 80), slug: slug || `brand-${Date.now()}` })
    .onConflictDoUpdate({ target: brands.slug, set: { name: clean.slice(0, 80) } })
    .returning({ id: brands.id });
  return created!.id;
}

async function uniqueProductSlugTx(tx: DbOrTx, name: string): Promise<string> {
  const base = slugify(name) || "product";
  for (let n = 1; n < 500; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    const [found] = await tx.select({ id: products.id }).from(products).where(eq(products.slug, candidate)).limit(1);
    if (!found) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

async function applyImportRowTx(
  tx: DbOrTx,
  row: typeof productImportRows.$inferSelect,
  batch: typeof productImportBatches.$inferSelect,
  actorId: string,
  batchProductsByName: Map<string, string>,
): Promise<{ status: "CREATED" | "UPDATED" | "SKIPPED" }> {
  if (row.action === "SKIP") {
    await tx.update(productImportRows).set({ status: "SKIPPED" }).where(eq(productImportRows.id, row.id));
    return { status: "SKIPPED" };
  }

  const data = row.normalizedData as unknown as NormalizedImportRow | null;
  if (!data) {
    throw new ImportValidationError(`Row ${row.rowNumber} has no validated payload.`, "IMPORT_ROW_INVALID", 400);
  }

  if (row.action === "CREATE") {
    const categoryId = await resolveCategoryTx(tx, data.category, batch.autoCreateCategories);
    const brandId = await resolveBrandTx(tx, data.brand, batch.autoCreateBrands);

    // Group multiple variants sharing the exact same product title within the same import batch
    const groupKey = `${categoryId}:${data.name.toLowerCase()}`;
    let productId = batchProductsByName.get(groupKey);
    let isFirstVariant = false;

    if (!productId) {
      const slug = await uniqueProductSlugTx(tx, data.name);
      const [createdProduct] = await tx
        .insert(products)
        .values({
          name: data.name,
          slug,
          description: data.description,
          categoryId,
          brandId,
          qualityGrade: data.qualityGrade,
          warrantyMonths: data.warrantyMonths,
          status: data.status,
          isUniversal: data.isUniversal,
        })
        .returning({ id: products.id });
      productId = createdProduct!.id;
      batchProductsByName.set(groupKey, productId);
      isFirstVariant = true;

      if (data.imageUrls.length > 0) {
        await tx.insert(productImages).values(
          data.imageUrls.map((url, idx) => ({
            productId: productId!,
            url,
            alt: data.name,
            sortOrder: idx,
          })),
        );
      }
      if (!data.isUniversal && data.deviceIds.length > 0) {
        await tx
          .insert(productCompatibility)
          .values(data.deviceIds.map((deviceModelId) => ({ productId: productId!, deviceModelId })))
          .onConflictDoNothing();
      }
    }

    const [createdVariant] = await tx
      .insert(productVariants)
      .values({
        productId,
        sku: data.sku,
        barcode: data.barcode,
        name: data.variantName,
        retailPrice: data.retailPrice,
        compareAtPrice: data.compareAtPrice,
        wholesalePrice: data.wholesalePrice,
        minWholesaleQty: data.minWholesaleQty,
        isDefault: isFirstVariant,
        isActive: true,
      })
      .returning({ id: productVariants.id });

    await tx.insert(inventory).values({
      variantId: createdVariant!.id,
      onHand: data.stock,
      lowStockThreshold: data.lowStockThreshold,
    });

    if (data.stock > 0) {
      await tx.insert(inventoryMovements).values({
        variantId: createdVariant!.id,
        type: "RECEIVE",
        quantity: data.stock,
        actorId,
        note: `Bulk import (${batch.fileName})`,
      });
    }

    await tx
      .update(productImportRows)
      .set({
        status: "CREATED",
        productId,
        variantId: createdVariant!.id,
        stockDelta: data.stock,
      })
      .where(eq(productImportRows.id, row.id));

    return { status: "CREATED" };
  }

  // UPDATE existing variant by SKU (lock variant+product first; PostgreSQL forbids FOR UPDATE on LEFT JOIN)
  const [existing] = await tx
    .select({
      variant: productVariants,
      product: products,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(and(eq(productVariants.sku, data.sku), isNull(productVariants.deletedAt)))
    .for("update");

  if (!existing) {
    throw new ImportValidationError(`Variant SKU "${data.sku}" was removed before import executed.`, "IMPORT_VARIANT_GONE", 409);
  }

  const [existingInv] = await tx
    .select()
    .from(inventory)
    .where(eq(inventory.variantId, existing.variant.id))
    .for("update");

  const prevSnapshot = {
    retailPrice: existing.variant.retailPrice,
    compareAtPrice: existing.variant.compareAtPrice,
    wholesalePrice: existing.variant.wholesalePrice,
    minWholesaleQty: existing.variant.minWholesaleQty,
    barcode: existing.variant.barcode,
    variantName: existing.variant.name,
    productName: existing.product.name,
    status: existing.product.status,
    onHand: existingInv?.onHand ?? 0,
    lowStockThreshold: existingInv?.lowStockThreshold ?? 5,
  };

  if (existing.variant.retailPrice !== data.retailPrice || existing.variant.wholesalePrice !== data.wholesalePrice) {
    await tx.insert(priceHistory).values({
      variantId: existing.variant.id,
      retailPrice: data.retailPrice,
      wholesalePrice: data.wholesalePrice,
      changedBy: actorId,
    });
  }

  await tx
    .update(productVariants)
    .set({
      barcode: data.barcode ?? existing.variant.barcode,
      name: data.variantName || existing.variant.name,
      retailPrice: data.retailPrice,
      compareAtPrice: data.compareAtPrice,
      wholesalePrice: data.wholesalePrice,
      minWholesaleQty: data.minWholesaleQty,
    })
    .where(eq(productVariants.id, existing.variant.id));

  const productPatch: Record<string, unknown> = {
    name: data.name || existing.product.name,
    status: data.status,
  };
  if (data.category) {
    productPatch.categoryId = await resolveCategoryTx(tx, data.category, batch.autoCreateCategories);
  }
  if (data.brand) {
    productPatch.brandId = await resolveBrandTx(tx, data.brand, batch.autoCreateBrands);
  }
  if (data.description) productPatch.description = data.description;
  if (data.qualityGrade) productPatch.qualityGrade = data.qualityGrade;
  await tx.update(products).set(productPatch).where(eq(products.id, existing.product.id));

  let stockDelta = 0;
  if (data.stockProvided && existingInv) {
    const targetOnHand = Math.max(existingInv.reserved, data.stock);
    stockDelta = targetOnHand - existingInv.onHand;
    await tx
      .update(inventory)
      .set({ onHand: targetOnHand, lowStockThreshold: data.lowStockThreshold })
      .where(eq(inventory.variantId, existing.variant.id));
    if (stockDelta !== 0) {
      await tx.insert(inventoryMovements).values({
        variantId: existing.variant.id,
        type: stockDelta > 0 ? "RECEIVE" : "ADJUST",
        quantity: stockDelta,
        actorId,
        note: `Bulk import update (${batch.fileName})`,
      });
    }
  } else if (data.stockProvided && !existingInv) {
    stockDelta = data.stock;
    await tx.insert(inventory).values({
      variantId: existing.variant.id,
      onHand: data.stock,
      lowStockThreshold: data.lowStockThreshold,
    });
    if (stockDelta > 0) {
      await tx.insert(inventoryMovements).values({
        variantId: existing.variant.id,
        type: "RECEIVE",
        quantity: stockDelta,
        actorId,
        note: `Bulk import update (${batch.fileName})`,
      });
    }
  } else if (existingInv && data.lowStockThreshold !== existingInv.lowStockThreshold) {
    await tx.update(inventory).set({ lowStockThreshold: data.lowStockThreshold }).where(eq(inventory.variantId, existing.variant.id));
  }

  await tx
    .update(productImportRows)
    .set({
      status: "UPDATED",
      productId: existing.product.id,
      variantId: existing.variant.id,
      previousSnapshot: prevSnapshot,
      stockDelta,
    })
    .where(eq(productImportRows.id, row.id));

  return { status: "UPDATED" };
}

export async function executeProductImport(batchId: string, actorId: string) {
  const [batch] = await db.select().from(productImportBatches).where(eq(productImportBatches.id, batchId));
  if (!batch) throw new NotFoundError("Import preview batch not found.", "IMPORT_BATCH_NOT_FOUND");
  if (batch.status !== "PREVIEW") {
    throw new AppError(`This import batch has already been ${batch.status.toLowerCase()}.`, "IMPORT_BATCH_ALREADY_PROCESSED", 409);
  }

  if (batch.executionMode === "ATOMIC" && batch.errorCount > 0) {
    throw new ImportValidationError(
      `Atomic import blocked: ${batch.errorCount} row(s) have validation errors.`,
      "IMPORT_ATOMIC_HAS_ERRORS",
      409,
      { errorCount: batch.errorCount },
      {
        description: "In Atomic mode, no products are imported if any row contains validation errors.",
        action: "Fix the reported row errors and upload again, or preview in Partial mode to import valid rows while skipping invalid rows.",
      },
    );
  }

  const rows = await db
    .select()
    .from(productImportRows)
    .where(eq(productImportRows.batchId, batchId))
    .orderBy(asc(productImportRows.rowNumber));

  const actionableRows = rows.filter((r) => r.status === "VALID");
  if (actionableRows.length === 0) {
    throw new ImportValidationError("There are no valid rows to import in this batch.", "IMPORT_NO_VALID_ROWS", 400);
  }

  await db.update(productImportBatches).set({ status: "PROCESSING" }).where(eq(productImportBatches.id, batchId));

  let createdCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;
  let runtimeErrors = batch.errorCount;

  try {
    if (batch.executionMode === "ATOMIC") {
      await db.transaction(async (tx) => {
        const batchProductsByName = new Map<string, string>();
        for (const r of actionableRows) {
          const outcome = await applyImportRowTx(tx, r, batch, actorId, batchProductsByName);
          if (outcome.status === "CREATED") createdCount++;
          else if (outcome.status === "UPDATED") updatedCount++;
          else skippedCount++;
        }
        await tx
          .update(productImportBatches)
          .set({
            status: "COMPLETED",
            createdCount,
            updatedCount,
            skippedCount,
            completedAt: new Date(),
          })
          .where(eq(productImportBatches.id, batchId));
        await audit(
          {
            actorId,
            action: "product.bulk_import",
            entityType: "product_import_batch",
            entityId: batchId,
            metadata: { fileName: batch.fileName, mode: "ATOMIC", createdCount, updatedCount, skippedCount },
          },
          tx,
        );
      });
    } else {
      // PARTIAL mode: each valid row runs in its own transaction so row-level DB conflicts don't abort other valid rows.
      const batchProductsByName = new Map<string, string>();
      for (const r of actionableRows) {
        try {
          const outcome = await db.transaction((tx) => applyImportRowTx(tx, r, batch, actorId, batchProductsByName));
          if (outcome.status === "CREATED") createdCount++;
          else if (outcome.status === "UPDATED") updatedCount++;
          else skippedCount++;
        } catch (e) {
          runtimeErrors++;
          const msg = e instanceof Error ? e.message : "Failed to save row.";
          await db
            .update(productImportRows)
            .set({
              status: "ERROR",
              action: "ERROR",
              issues: [
                ...r.issues,
                {
                  field: "row",
                  code: "IMPORT_ROW_EXECUTION_FAILED",
                  problem: msg.slice(0, 240),
                  suggestedFix: "Review SKU/barcode uniqueness and field values, then retry.",
                },
              ],
            })
            .where(eq(productImportRows.id, r.id));
        }
      }
      await db
        .update(productImportBatches)
        .set({
          status: "COMPLETED",
          createdCount,
          updatedCount,
          skippedCount,
          errorCount: runtimeErrors,
          completedAt: new Date(),
        })
        .where(eq(productImportBatches.id, batchId));
      await audit({
        actorId,
        action: "product.bulk_import",
        entityType: "product_import_batch",
        entityId: batchId,
        metadata: { fileName: batch.fileName, mode: "PARTIAL", createdCount, updatedCount, skippedCount, errorCount: runtimeErrors },
      });
    }
  } catch (e) {
    await db.update(productImportBatches).set({ status: "FAILED" }).where(eq(productImportBatches.id, batchId));
    throw e;
  }

  clearCatalogCache();
  return getImportBatch(batchId);
}

/**
 * Safely rolls back a completed import batch:
 * - Newly created variants without orders are soft-deleted/archived and their opening stock reversed.
 * - Newly created variants that already have order history are archived without deleting order references.
 * - Updated variants have their previous prices/barcode and stock delta restored safely.
 */
export async function rollbackImportBatch(batchId: string, actorId: string) {
  const [batch] = await db.select().from(productImportBatches).where(eq(productImportBatches.id, batchId));
  if (!batch) throw new NotFoundError("Import batch not found.", "IMPORT_BATCH_NOT_FOUND");
  if (batch.status !== "COMPLETED") {
    throw new AppError(
      batch.status === "ROLLED_BACK" ? "This import batch has already been rolled back." : "Only completed import batches can be rolled back.",
      "IMPORT_ROLLBACK_INVALID_STATE",
      409,
    );
  }

  const rows = await db
    .select()
    .from(productImportRows)
    .where(and(eq(productImportRows.batchId, batchId), inArray(productImportRows.status, ["CREATED", "UPDATED"])))
    .orderBy(desc(productImportRows.rowNumber));

  let revertedCreated = 0;
  let revertedUpdated = 0;

  await db.transaction(async (tx) => {
    const createdProductIds = new Set<string>();

    for (const r of rows) {
      if (r.status === "CREATED" && r.variantId) {
        const [inv] = await tx.select().from(inventory).where(eq(inventory.variantId, r.variantId)).for("update");
        const [hasOrders] = await tx
          .select({ id: orderItems.id })
          .from(orderItems)
          .where(eq(orderItems.variantId, r.variantId))
          .limit(1);

        if (inv && inv.onHand > inv.reserved) {
          const removeQty = inv.onHand - inv.reserved;
          await tx.update(inventory).set({ onHand: inv.reserved }).where(eq(inventory.variantId, r.variantId));
          await tx.insert(inventoryMovements).values({
            variantId: r.variantId,
            type: "ADJUST",
            quantity: -removeQty,
            actorId,
            note: `Rollback of import batch (${batch.fileName})`,
          });
        }

        if (hasOrders) {
          await tx.update(productVariants).set({ isActive: false }).where(eq(productVariants.id, r.variantId));
        } else {
          await tx
            .update(productVariants)
            .set({ isActive: false, deletedAt: new Date(), barcode: null })
            .where(eq(productVariants.id, r.variantId));
        }
        if (r.productId) createdProductIds.add(r.productId);
        revertedCreated++;
      } else if (r.status === "UPDATED" && r.variantId && r.previousSnapshot) {
        const snap = r.previousSnapshot as {
          retailPrice?: number;
          compareAtPrice?: number | null;
          wholesalePrice?: number | null;
          minWholesaleQty?: number;
          barcode?: string | null;
          variantName?: string;
          status?: "DRAFT" | "ACTIVE" | "ARCHIVED";
          lowStockThreshold?: number;
        };
        await tx
          .update(productVariants)
          .set({
            retailPrice: snap.retailPrice,
            compareAtPrice: snap.compareAtPrice ?? null,
            wholesalePrice: snap.wholesalePrice ?? null,
            minWholesaleQty: snap.minWholesaleQty ?? 1,
            barcode: snap.barcode ?? null,
            ...(snap.variantName ? { name: snap.variantName } : {}),
          })
          .where(eq(productVariants.id, r.variantId));

        if (r.productId && snap.status) {
          await tx.update(products).set({ status: snap.status }).where(eq(products.id, r.productId));
        }

        if (r.stockDelta !== 0) {
          const [inv] = await tx.select().from(inventory).where(eq(inventory.variantId, r.variantId)).for("update");
          if (inv) {
            const target = Math.max(inv.reserved, inv.onHand - r.stockDelta);
            const delta = target - inv.onHand;
            await tx.update(inventory).set({ onHand: target }).where(eq(inventory.variantId, r.variantId));
            if (delta !== 0) {
              await tx.insert(inventoryMovements).values({
                variantId: r.variantId,
                type: "ADJUST",
                quantity: delta,
                actorId,
                note: `Rollback of import batch (${batch.fileName})`,
              });
            }
          }
        }
        revertedUpdated++;
      }

      await tx.update(productImportRows).set({ status: "ROLLED_BACK" }).where(eq(productImportRows.id, r.id));
    }

    // Archive/soft-delete parent products whose variants are all inactive/deleted
    for (const pid of createdProductIds) {
      const liveVars = await tx
        .select({ id: productVariants.id })
        .from(productVariants)
        .where(and(eq(productVariants.productId, pid), isNull(productVariants.deletedAt), eq(productVariants.isActive, true)))
        .limit(1);
      if (!liveVars.length) {
        const [orderedProduct] = await tx.select({ id: orderItems.id }).from(orderItems).where(eq(orderItems.productId, pid)).limit(1);
        await tx
          .update(products)
          .set({ status: "ARCHIVED", ...(orderedProduct ? {} : { deletedAt: new Date() }) })
          .where(eq(products.id, pid));
      }
    }

    await tx
      .update(productImportBatches)
      .set({
        status: "ROLLED_BACK",
        rolledBackBy: actorId,
        rolledBackAt: new Date(),
      })
      .where(eq(productImportBatches.id, batchId));

    await audit(
      {
        actorId,
        action: "product.bulk_import.rollback",
        entityType: "product_import_batch",
        entityId: batchId,
        metadata: { fileName: batch.fileName, revertedCreated, revertedUpdated },
      },
      tx,
    );
  });

  clearCatalogCache();
  return getImportBatch(batchId);
}

export async function listImportBatches(limit = 30) {
  return db
    .select({
      batch: productImportBatches,
      actorName: users.name,
    })
    .from(productImportBatches)
    .leftJoin(users, eq(users.id, productImportBatches.actorId))
    .orderBy(desc(productImportBatches.createdAt))
    .limit(limit);
}

export async function getImportBatch(batchId: string) {
  const [row] = await db
    .select({ batch: productImportBatches, actorName: users.name })
    .from(productImportBatches)
    .leftJoin(users, eq(users.id, productImportBatches.actorId))
    .where(eq(productImportBatches.id, batchId));
  if (!row) return null;
  const rows = await db
    .select()
    .from(productImportRows)
    .where(eq(productImportRows.batchId, batchId))
    .orderBy(asc(productImportRows.rowNumber))
    .limit(1000);
  return { ...row.batch, actorName: row.actorName, rows };
}
