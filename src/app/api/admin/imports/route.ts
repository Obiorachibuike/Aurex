import { NextResponse } from "next/server";
import { z } from "zod";
import { requirePermission } from "@/lib/auth/session";
import { AppError, ForbiddenError } from "@/lib/errors";
import { getRequestReferenceId, isSameOrigin, jsonError } from "@/lib/http";
import { enforceRateLimit } from "@/lib/rate-limit";
import {
  executeProductImport,
  getImportBatch,
  listImportBatches,
  previewProductImport,
  rollbackImportBatch,
  type DuplicateMode,
  type ExecutionMode,
} from "@/services/product-import";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const CSV_TEMPLATE = [
  "name,sku,barcode,category,brand,retailPrice,compareAtPrice,wholesalePrice,minWholesaleQty,stock,lowStockThreshold,variantName,qualityGrade,warrantyMonths,status,compatibleDevices,description",
  "\"Samsung Galaxy A15 4G Display Assembly\",\"AUR-SCR-A154G-OEM\",\"6901234567890\",\"Screens & Displays\",\"Samsung\",36500,40000,32500,5,20,4,\"Standard\",\"OEM\",6,\"ACTIVE\",\"Galaxy A15 4G\",\"OLED replacement display assembly tested before dispatch.\"",
  "\"Type-C Fast Charging Cable 1m\",\"AUR-ACC-USBC-1M\",\"6901234567891\",\"Accessories\",\"AUREX\",3500,,2500,10,100,15,\"Black\",\"Original\",3,\"ACTIVE\",\"\",\"Universal braided USB-C cable.\"",
].join("\n");

const JSON_TEMPLATE = JSON.stringify(
  [
    {
      name: "Samsung Galaxy A15 4G Display Assembly",
      sku: "AUR-SCR-A154G-OEM",
      barcode: "6901234567890",
      category: "Screens & Displays",
      brand: "Samsung",
      retailPrice: 36500,
      wholesalePrice: 32500,
      minWholesaleQty: 5,
      stock: 20,
      qualityGrade: "OEM",
      warrantyMonths: 6,
      status: "ACTIVE",
      compatibleDevices: ["Galaxy A15 4G"],
      description: "OLED replacement display assembly.",
    },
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
          "Content-Disposition": 'attachment; filename="aurex-product-import-template.csv"',
          "X-Reference-Id": referenceId,
        },
      });
    }
    if (tpl === "json") {
      return new NextResponse(JSON_TEMPLATE, {
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": 'attachment; filename="aurex-product-import-template.json"',
          "X-Reference-Id": referenceId,
        },
      });
    }
    const batchId = url.searchParams.get("batchId");
    if (batchId) {
      const id = z.string().uuid().parse(batchId);
      const batch = await getImportBatch(id);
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
    await enforceRateLimit(`import:${actor.id}`, 30, 600);

    const contentType = req.headers.get("content-type") ?? "";
    if (contentType.includes("multipart/form-data")) {
      const fd = await req.formData();
      const file = fd.get("file");
      if (!(file instanceof File)) {
        throw new AppError("Choose a product catalog file (.csv, .xlsx, .xls, .json, .txt, .docx, .pdf) to preview.", "IMPORT_FILE_MISSING", 400);
      }
      const duplicateMode = z.enum(["SKIP", "UPDATE", "FAIL"]).default("SKIP").parse(fd.get("duplicateMode") ?? "SKIP") as DuplicateMode;
      const executionMode = z.enum(["ATOMIC", "PARTIAL"]).default("ATOMIC").parse(fd.get("executionMode") ?? "ATOMIC") as ExecutionMode;
      const autoCreateCategories = fd.get("autoCreateCategories") === "true" || fd.get("autoCreateCategories") === "on";
      const autoCreateBrands = fd.get("autoCreateBrands") === "true" || fd.get("autoCreateBrands") === "on";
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
        duplicateMode,
        executionMode,
        autoCreateCategories,
        autoCreateBrands,
        autoGenerateSku,
        columnMapping,
      });

      return NextResponse.json(
        { success: true, referenceId, preview },
        { headers: { "X-Reference-Id": referenceId, "Cache-Control": "no-store" } },
      );
    }

    const body = (await req.json().catch(() => ({}))) as { action?: string; batchId?: string };
    const batchId = z.string().uuid().parse(body.batchId);
    if (body.action === "execute") {
      const batch = await executeProductImport(batchId, actor.id);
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
