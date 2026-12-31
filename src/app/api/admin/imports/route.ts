import { revalidatePath } from "next/cache";
import { NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/auth/session";
import { AppError, ForbiddenError, ImportValidationError } from "@/lib/errors";
import { getRequestReferenceId, isSameOrigin, jsonError } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import { listTaxonomy } from "@/services/admin-catalog";
import {
  applyDuplicateRowUpdates,
  executeProductImport,
  getDuplicateReview,
  getImportBatch,
  getImportBatchForReview,
  listImportBatches,
  previewProductImport,
  rollbackImportBatch,
  skipImportPreviewRows,
  updateImportPreviewRow,
  type DuplicateMode,
  type ExecutionMode,
} from "@/services/product-import";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const CSV_TEMPLATE = [
  "name,brand,subBrand,retailPrice,stock",
  "\"Samsung Galaxy A15 4G Display Assembly\",Samsung,Display,36500,20",
  "\"Type-C Fast Charging Cable 1m\",, ,3500,100",
].join("\n");

const JSON_TEMPLATE = JSON.stringify(
  [
    { name: "Samsung Galaxy A15 4G Display Assembly", retailPrice: 36500, stock: 20 },
    { name: "Type-C Fast Charging Cable 1m", retailPrice: 3500, stock: 100 },
  ],
  null,
  2,
);

export async function GET(req: Request) {
  const referenceId = getRequestReferenceId(req);
  try {
    await requirePermission("products.manage");
    const url = new URL(req.url);
    const tpl = url.searchParams.get("template");
    if (tpl === "csv") {
      return new NextResponse(CSV_TEMPLATE, {
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": 'attachment; filename="avalon-product-import-template.csv"',
          "X-Reference-Id": referenceId,
        },
      });
    }
    if (tpl === "json") {
      return new NextResponse(JSON_TEMPLATE, {
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": 'attachment; filename="avalon-product-import-template.json"',
          "X-Reference-Id": referenceId,
        },
      });
    }
    if (url.searchParams.get("taxonomy") === "1") {
      const taxonomy = await listTaxonomy();
      return NextResponse.json(
        {
          success: true,
          referenceId,
          categories: taxonomy.categories
            .filter((c) => c.isActive)
            .map((c) => ({ id: c.id, name: c.name, slug: c.slug, brandIds: c.brandIds })),
          brands: taxonomy.brands
            .filter((b) => b.isActive)
            .map((b) => ({ id: b.id, name: b.name, slug: b.slug, categoryIds: b.categoryIds })),
          subBrands: taxonomy.subBrands
            .filter((sb) => sb.isActive)
            .map((sb) => ({ id: sb.id, brandId: sb.brandId, name: sb.name })),
        },
        { headers: { "X-Reference-Id": referenceId, "Cache-Control": "no-store" } },
      );
    }
    const batchId = url.searchParams.get("batchId");
    if (batchId) {
      const id = z.string().uuid().parse(batchId);
      const batch =
        url.searchParams.get("duplicates") === "1"
          ? await getDuplicateReview(id)
          : url.searchParams.get("review") === "1"
            ? await getImportBatchForReview(id)
            : await getImportBatch(id);
      return NextResponse.json({ success: true, referenceId, batch }, { headers: { "X-Reference-Id": referenceId, "Cache-Control": "no-store" } });
    }
    const batches = await listImportBatches(30);
    return NextResponse.json({ success: true, referenceId, batches }, { headers: { "X-Reference-Id": referenceId, "Cache-Control": "no-store" } });
  } catch (e) {
    return jsonError(e, "api.admin.imports.get", { req, audience: "admin" });
  }
}

export async function POST(req: Request) {
  const referenceId = getRequestReferenceId(req);
  try {
    if (!isSameOrigin(req)) {
      throw new ForbiddenError("Cross-site import requests are not allowed.", "CSRF_REJECTED", { referenceId });
    }
    const actor = await requirePermission("products.manage");

    const contentType = req.headers.get("content-type") ?? "";
    if (contentType.includes("multipart/form-data")) {
      await enforceRateLimit(`import:${actor.id}`, 30, 600);
      const fd = await req.formData();

      // Category selection is optional (a default for blank rows); with
      // no selection the file's columns are parsed as data and rows left
      // without a category fall back to "Uncategorised" at execution.
      // Explicit choice: "selected" (pick category first) or "fromFile"
      // (the file already contains categories). Falls back to the legacy
      // taxonomyFromColumns flag for older clients.
      const rawCategoryMode = fd.get("categoryMode");
      const categoryMode =
        rawCategoryMode === "fromFile" || rawCategoryMode === "selected" ? rawCategoryMode : undefined;
      const taxonomyFromColumns = categoryMode
        ? categoryMode === "fromFile"
        : fd.get("taxonomyFromColumns") === "true";
      const rawCategoryId = fd.get("categoryId");
      const categoryId = typeof rawCategoryId === "string" ? rawCategoryId.trim() : "";
      if (categoryId && !z.string().uuid().safeParse(categoryId).success) {
        throw new ImportValidationError("Please select a valid product category.", "INVALID_CATEGORY", 400);
      }
      const rawBrandId = fd.get("brandId");
      const brandIdValue = typeof rawBrandId === "string" ? rawBrandId.trim() : "";
      if (brandIdValue && !z.string().uuid().safeParse(brandIdValue).success) {
        throw new ImportValidationError("Please select a valid brand.", "INVALID_BRAND", 400);
      }
      const brandId = brandIdValue || null;
      const rawSubBrandId = fd.get("subBrandId");
      const subBrandIdValue = typeof rawSubBrandId === "string" ? rawSubBrandId.trim() : "";
      if (subBrandIdValue && !z.string().uuid().safeParse(subBrandIdValue).success) {
        throw new ImportValidationError("Please select a valid sub-brand.", "IMPORT_SUBBRAND_INVALID", 400);
      }
      const subBrandId = subBrandIdValue || null;
      if (subBrandId && !brandId) {
        throw new ImportValidationError("A sub-brand requires a selected brand. Choose the main brand first.", "IMPORT_SUBBRAND_REQUIRES_BRAND", 400);
      }

      const file = fd.get("file");
      if (!(file instanceof File)) {
        throw new AppError("Choose a product catalog file (.csv, .xlsx, .xls, .json, .txt, .docx, .pdf) to preview.", "IMPORT_FILE_MISSING", 400);
      }
      const duplicateMode = z.enum(["SKIP", "UPDATE", "FAIL"]).default("SKIP").parse(fd.get("duplicateMode") ?? "SKIP") as DuplicateMode;
      const executionMode = z.enum(["ATOMIC", "PARTIAL"]).default("ATOMIC").parse(fd.get("executionMode") ?? "ATOMIC") as ExecutionMode;
      const autoGenerateSku = fd.get("autoGenerateSku") !== "false";

      let columnMapping: Record<string, string> | undefined;
      const rawMapping = fd.get("columnMapping");
      if (typeof rawMapping === "string" && rawMapping.trim()) {
        try {
          columnMapping = JSON.parse(rawMapping) as Record<string, string>;
        } catch {
          throw new AppError("Column mapping configuration is not valid JSON.", "IMPORT_MAPPING_INVALID", 400);
        }
      }

      const buffer = Buffer.from(await file.arrayBuffer());
      const preview = await previewProductImport({
        fileName: file.name,
        buffer,
        actorId: actor.id,
        categoryId: categoryId || null,
        taxonomyFromColumns,
        categoryMode,
        brandId,
        subBrandId,
        duplicateMode,
        executionMode,
        autoGenerateSku,
        columnMapping,
      });

      return NextResponse.json(
        { success: true, referenceId, preview },
        { headers: { "X-Reference-Id": referenceId, "Cache-Control": "no-store" } },
      );
    }

    // Execute/resume calls arrive in chunks for large batches, so this
    // action gets a higher allowance than file-upload previews.
    await enforceRateLimit(`import-execute:${actor.id}`, 180, 600);
    const body = (await req.json().catch(() => ({}))) as { action?: string; batchId?: string; rowNumber?: number; rowNumbers?: number[]; updates?: unknown };
    const batchId = z.string().uuid().parse(body.batchId);
    if (body.action === "applyDuplicateUpdates") {
      const rowNumbers = z.array(z.number().int().positive()).min(1).max(10_000).parse(body.rowNumbers ?? []);
      const result = await applyDuplicateRowUpdates({ batchId, rowNumbers, actorId: actor.id });
      return NextResponse.json({ success: true, referenceId, ...result }, { headers: { "X-Reference-Id": referenceId, "Cache-Control": "no-store" } });
    }
    if (body.action === "skipRows") {
      const rowNumbers = z.array(z.number().int().positive()).min(1).max(10_000).parse(body.rowNumbers ?? []);
      const result = await skipImportPreviewRows({ batchId, rowNumbers, actorId: actor.id });
      return NextResponse.json({ success: true, referenceId, updatedRows: result.rows, counts: result }, { headers: { "X-Reference-Id": referenceId, "Cache-Control": "no-store" } });
    }
    if (body.action === "updateRow") {
      const rowNumber = z.number().int().positive().parse(body.rowNumber);
      const updates = z
        .object({
          name: z.string().trim().min(1).max(160).optional(),
          sku: z.string().trim().max(64).optional(),
          categoryId: z.string().trim().max(80).optional().nullable(),
          brandId: z.string().trim().max(80).optional().nullable(),
          subBrandId: z.string().trim().max(80).optional().nullable(),
          skip: z.boolean().optional(),
        })
        .parse(body.updates ?? {});
      const result = await updateImportPreviewRow({ batchId, rowNumber, updates, actorId: actor.id });
      return NextResponse.json({ success: true, referenceId, updatedRow: result.row, counts: result }, { headers: { "X-Reference-Id": referenceId, "Cache-Control": "no-store" } });
    }
    if (body.action === "execute") {
      const batch = await executeProductImport(batchId, actor.id);
      // Keep the product list, inventory views, and storefront in sync with
      // the newly imported products before the client refreshes.
      revalidatePath("/admin/products");
      revalidatePath("/admin/products/import");
      revalidatePath("/admin/inventory");
      revalidatePath("/", "layout");
      return NextResponse.json(
        { success: true, referenceId, batch },
        { headers: { "X-Reference-Id": referenceId, "Cache-Control": "no-store" } },
      );
    }
    if (body.action === "rollback") {
      const batch = await rollbackImportBatch(batchId, actor.id);
      return NextResponse.json(
        { success: true, referenceId, batch },
        { headers: { "X-Reference-Id": referenceId, "Cache-Control": "no-store" } },
      );
    }

    throw new AppError("Unsupported import action. Use 'execute' or 'rollback'.", "IMPORT_ACTION_UNKNOWN", 400);
  } catch (e) {
    return jsonError(e, "api.admin.imports.post", { req, audience: "admin" });
  }
}
