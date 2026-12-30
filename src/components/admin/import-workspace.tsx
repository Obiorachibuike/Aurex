"use client";

import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  History,
  Loader2,
  Play,
  RotateCcw,
  Upload,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { ErrorAlert, extractApiError, type StructuredUiError } from "@/components/ui/error-alert";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { cn, formatDate } from "@/lib/utils";
import { IMPORT_TARGET_FIELDS, MAX_IMPORT_ROWS, type DuplicateMode, type ExecutionMode, type ImportTargetField } from "@/lib/import-fields";

type ImportIssueItem = {
  field: string;
  code: string;
  problem: string;
  suggestedFix: string;
};

type PreviewRow = {
  rowNumber: number;
  status: "VALID" | "ERROR" | "CREATED" | "UPDATED" | "SKIPPED" | "ROLLED_BACK";
  action: "CREATE" | "UPDATE" | "SKIP" | "ERROR";
  sku: string | null;
  barcode: string | null;
  productName: string | null;
  issues: ImportIssueItem[];
  existingMatch?: { by: "sku" | "name" | "sku+name"; sku: string; productName: string } | null;
};

type PreviewResult = {
  batchId: string;
  fileName: string;
  format: string;
  headers: string[];
  columnMapping: Record<string, string>;
  duplicateMode: DuplicateMode;
  executionMode: ExecutionMode;
  categoryId: string | null;
  categoryName: string | null;
  brandId: string | null;
  brandName: string | null;
  subBrandId: string | null;
  subBrandName: string | null;
  totalRows: number;
  validRows: number;
  plannedCreates: number;
  plannedUpdates: number;
  plannedSkips: number;
  errorCount: number;
  warnings: string[];
  rows: PreviewRow[];
};

export type HistoryBatchItem = {
  id: string;
  fileName: string;
  fileFormat: string;
  status: string;
  duplicateMode: string;
  executionMode: string;
  totalRows: number;
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  errorCount: number;
  createdAt: string | Date;
  completedAt: string | Date | null;
  rolledBackAt: string | Date | null;
  actorName: string | null;
};

export type ImportCategoryOption = {
  id: string;
  name: string;
  slug: string;
  brandIds: string[];
};

export type ImportBrandOption = {
  id: string;
  name: string;
  slug: string;
  categoryIds: string[];
};
export type ImportSubBrandOption = {
  id: string;
  brandId: string;
  name: string;
};

type CategoryMode = "selected" | "fromFile";

const FIELD_LABELS: Record<ImportTargetField, string> = {
  name: "Product Name *",
  sku: "SKU (optional — generated automatically)",
  barcode: "Barcode / EAN / UPC (optional)",
  category: "Category in file (optional — must match the selected category in select-first mode, or used per row in file mode)",
  brand: "Brand in file (optional — selected brand wins in select-first mode, or used per row in file mode)",
  subBrand: "Sub-brand in file (optional — selected sub-brand wins in select-first mode, or used per row in file mode)",
  retailPrice: "Retail Price (₦) (optional — no price imports as Draft)",
  compareAtPrice: "Compare-At ('Was') Price (₦)",
  wholesalePrice: "Wholesale Price (₦)",
  minWholesaleQty: "Min Wholesale Qty",
  stock: "Stock Quantity",
  lowStockThreshold: "Low-Stock Threshold",
  variantName: "Variant Name",
  qualityGrade: "Quality Grade",
  warrantyMonths: "Warranty (Months)",
  status: "Status (ACTIVE/DRAFT/ARCHIVED)",
  isUniversal: "Universal Fit (true/false)",
  compatibleDevices: "Compatible Devices",
  description: "Description",
  imageUrl: "Image URL(s)",
};

export function ImportWorkspace({
  initialBatches,
  categories,
  brands,
  subBrands = [],
}: {
  initialBatches: HistoryBatchItem[];
  categories: ImportCategoryOption[];
  brands: ImportBrandOption[];
  subBrands?: ImportSubBrandOption[];
}) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);

  const [categoryId, setCategoryId] = useState("");
  const [brandId, setBrandId] = useState("");
  const [subBrandId, setSubBrandId] = useState("");
  // How categories are chosen: "selected" = pick the category first and
  // apply it to every row; "fromFile" = just upload a sheet that already
  // contains Category/Brand columns and file each row from its own values.
  const [categoryMode, setCategoryMode] = useState<CategoryMode>("selected");
  const taxonomyFromColumns = categoryMode === "fromFile";
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [duplicateMode, setDuplicateMode] = useState<DuplicateMode>("SKIP");
  const [executionMode, setExecutionMode] = useState<ExecutionMode>("ATOMIC");
  const [autoGenerateSku, setAutoGenerateSku] = useState(true);
  const [mappingOverrides, setMappingOverrides] = useState<Record<string, string>>({});

  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [rowFilter, setRowFilter] = useState<"ALL" | "ERROR" | "CREATE" | "UPDATE" | "SKIP" | "EXISTS">("ALL");
  const [busy, setBusy] = useState<"preview" | "execute" | "rollback" | null>(null);
  const [error, setError] = useState<StructuredUiError | null>(null);
  const [completedSummary, setCompletedSummary] = useState<{
    fileName: string;
    createdCount: number;
    updatedCount: number;
    skippedCount: number;
    errorCount: number;
  } | null>(null);
  const [rollbackTarget, setRollbackTarget] = useState<{ id: string; fileName: string } | null>(null);

  // Only Product Name is compulsory in the sheet. In "fromFile" mode no
  // category selection is needed at all; in "selected" mode a category
  // must be picked first because it applies to every row.

  async function runPreview(customMapping?: Record<string, string>, overrideDuplicateMode?: DuplicateMode) {
    if (!categoryId && !taxonomyFromColumns) {
      setError({ message: "Select a category first — or switch to “Just upload my file” above and upload without selecting one.", code: "IMPORT_CATEGORY_REQUIRED" });
      return;
    }
    if (!selectedFile) {
      setError({ message: "Select a file (.csv, .xlsx, .xls, .json, .txt, .docx, .doc, or .pdf) first." });
      return;
    }
    setBusy("preview");
    setError(null);
    setCompletedSummary(null);
    try {
      const fd = new FormData();
      fd.set("file", selectedFile);
      fd.set("categoryId", categoryId);
      fd.set("taxonomyFromColumns", String(taxonomyFromColumns));
      fd.set("categoryMode", categoryMode);
      if (brandId) fd.set("brandId", brandId);
      if (brandId && subBrandId) fd.set("subBrandId", subBrandId);
      const effectiveDuplicateMode = overrideDuplicateMode ?? duplicateMode;
      if (overrideDuplicateMode) setDuplicateMode(overrideDuplicateMode);
      fd.set("duplicateMode", effectiveDuplicateMode);
      fd.set("executionMode", executionMode);
      fd.set("autoGenerateSku", String(autoGenerateSku));
      if (customMapping && Object.keys(customMapping).length > 0) {
        fd.set("columnMapping", JSON.stringify(customMapping));
      }

      const res = await fetch("/api/admin/imports", { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.preview) {
        setError(extractApiError(data, "Could not parse and preview the uploaded file."));
        return;
      }
      const p = data.preview as PreviewResult;
      setPreview(p);
      setMappingOverrides(p.columnMapping);
      setRowFilter(p.errorCount > 0 ? "ERROR" : "ALL");
      toast.success(`Dry-run preview ready: ${p.validRows} valid row(s), ${p.errorCount} error(s).`);
      router.refresh();
    } catch {
      setError({ message: "Network error while uploading the import file. Check your connection and try again." });
    } finally {
      setBusy(null);
    }
  }

  function switchToUpdateExisting() {
    setDuplicateMode("UPDATE");
    void runPreview(mappingOverrides, "UPDATE");
  }

  // Large batches execute in server-side chunks (one bounded request per
  // chunk). The server returns the batch in PREVIEW while more chunks
  // remain; keep calling execute — it resumes from the first unfinished
  // row — until the batch reports COMPLETED.
  async function executeBatchToCompletion(batchId: string): Promise<{
    fileName: string;
    status: string;
    createdCount: number;
    updatedCount: number;
    skippedCount: number;
    errorCount: number;
  } | null> {
    for (let attempt = 0; attempt < 100; attempt++) {
      const res = await fetch("/api/admin/imports", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "execute", batchId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.batch) {
        setError(extractApiError(data, "Import execution failed."));
        return null;
      }
      if (data.batch.status === "COMPLETED") return data.batch;
      if (data.batch.status === "PREVIEW" || data.batch.status === "PROCESSING") continue;
      setError({ message: `Import stopped with status ${data.batch.status}. Check Import History to resume or roll back.` });
      return null;
    }
    setError({ message: "Import is still running in chunks. Check Import History to resume." });
    return null;
  }

  function summarizeCompletedBatch(batch: { fileName: string; createdCount: number; updatedCount: number; skippedCount: number; errorCount: number }) {
    setCompletedSummary({
      fileName: batch.fileName,
      createdCount: batch.createdCount,
      updatedCount: batch.updatedCount,
      skippedCount: batch.skippedCount,
      errorCount: batch.errorCount,
    });
    toast.success(`Import completed: ${batch.createdCount} created, ${batch.updatedCount} updated.`);
  }

  async function runExecute() {
    if (!preview) return;
    setBusy("execute");
    setError(null);
    try {
      const batch = await executeBatchToCompletion(preview.batchId);
      if (!batch) return;
      summarizeCompletedBatch(batch);
      setPreview(null);
      setSelectedFile(null);
      if (fileRef.current) fileRef.current.value = "";
      router.refresh();
    } catch {
      setError({ message: "Network error during import execution. Check Import History below before retrying." });
    } finally {
      setBusy(null);
    }
  }

  async function resumeBatch(batchId: string) {
    setBusy("execute");
    setError(null);
    try {
      const batch = await executeBatchToCompletion(batchId);
      if (!batch) {
        router.refresh();
        return;
      }
      summarizeCompletedBatch(batch);
      if (preview?.batchId === batchId) {
        setPreview(null);
        setSelectedFile(null);
        if (fileRef.current) fileRef.current.value = "";
      }
      router.refresh();
    } catch {
      setError({ message: "Network error during import execution. Check Import History below before retrying." });
    } finally {
      setBusy(null);
    }
  }

  async function runRollback(batchId: string, fileName: string) {
    setBusy("rollback");
    setError(null);
    try {
      const res = await fetch("/api/admin/imports", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "rollback", batchId }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(extractApiError(data, "Batch rollback failed."));
        return;
      }
      toast.success(`Rolled back import batch "${fileName}".`);
      router.refresh();
    } catch {
      setError({ message: "Network error while rolling back batch." });
    } finally {
      setBusy(null);
    }
  }

  function downloadErrorsCsv() {
    if (!preview) return;
    const errRows = preview.rows.filter((r) => r.issues.length > 0);
    const lines = [
      "row_number,sku,product_name,field,error_code,problem,suggested_fix",
      ...errRows.flatMap((r) =>
        r.issues.map((iss) =>
          [
            r.rowNumber,
            `"${(r.sku ?? "").replace(/"/g, '""')}"`,
            `"${(r.productName ?? "").replace(/"/g, '""')}"`,
            `"${iss.field}"`,
            `"${iss.code}"`,
            `"${iss.problem.replace(/"/g, '""')}"`,
            `"${iss.suggestedFix.replace(/"/g, '""')}"`,
          ].join(","),
        ),
      ),
    ];
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `avalon-import-errors-${preview.batchId.slice(0, 8)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const existingMatchCount = preview ? preview.rows.filter((r) => r.existingMatch).length : 0;
  const filteredRows = preview
    ? preview.rows.filter((r) => (rowFilter === "ALL" ? true : rowFilter === "EXISTS" ? Boolean(r.existingMatch) : r.action === rowFilter))
    : [];

  return (
    <div className="space-y-6">
      {error ? <ErrorAlert error={error} /> : null}

      {completedSummary ? (
        <section className="rounded-xl border border-success/40 bg-success/10 p-5" role="status" data-testid="import-complete">
          <div className="flex items-start gap-3">
            <CheckCircle2 className="mt-0.5 size-5 shrink-0 text-success" aria-hidden />
            <div>
              <h2 className="font-semibold text-success-ink">Bulk import completed — {completedSummary.fileName}</h2>
              <p className="mt-1 text-sm text-muted">
                <strong>{completedSummary.createdCount}</strong> product variant(s) created ·{" "}
                <strong>{completedSummary.updatedCount}</strong> updated ·{" "}
                <strong>{completedSummary.skippedCount}</strong> skipped ·{" "}
                <strong>{completedSummary.errorCount}</strong> error(s).
              </p>
            </div>
          </div>
        </section>
      ) : null}

      <section className="panel p-5" aria-labelledby="imp-category-h" data-testid="import-category-panel">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 id="imp-category-h" className="flex items-center gap-2 text-lg font-semibold">
              <FileSpreadsheet className="size-5 text-gold-bright" aria-hidden /> 1. Category: select it first, or use the file&apos;s categories
            </h2>
            <p className="mt-1 text-sm text-muted">
              {taxonomyFromColumns
                ? "Upload without selecting anything: each row is filed under the Category, Brand and Sub-brand named in the file itself. The dropdowns below are only optional defaults for blank cells."
                : "Pick the Category, Brand and Sub-brand below and every row imports under that selection. Product Name is still the only compulsory column in your file — everything else stays optional."}
            </p>
          </div>
        </div>

        <div className="mt-5" role="radiogroup" aria-label="How categories are chosen">
          <p className="label">How should categories be chosen?</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className={cn("flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition-colors", categoryMode === "selected" ? "border-gold bg-gold/5" : "border-line bg-card/40 hover:border-gold/60")}>
              <input
                type="radio"
                name="import-category-mode"
                className="check mt-0.5"
                checked={categoryMode === "selected"}
                data-testid="import-category-mode-selected"
                onChange={() => {
                  setCategoryMode("selected");
                  setPreview(null);
                  setMappingOverrides({});
                }}
              />
              <span>
                <span className="block text-sm font-medium">Select categories first</span>
                <span className="mt-0.5 block text-xs text-muted">
                  Pick the category (and optionally brand/sub-brand) below — it applies to every row. If your
                  file has a Category column, its values must match the selected category.
                </span>
              </span>
            </label>
            <label className={cn("flex cursor-pointer items-start gap-3 rounded-xl border p-4 transition-colors", categoryMode === "fromFile" ? "border-gold bg-gold/5" : "border-line bg-card/40 hover:border-gold/60")}>
              <input
                type="radio"
                name="import-category-mode"
                className="check mt-0.5"
                checked={categoryMode === "fromFile"}
                data-testid="import-taxonomy-from-columns"
                onChange={() => {
                  setCategoryMode("fromFile");
                  setPreview(null);
                  setMappingOverrides({});
                }}
              />
              <span>
                <span className="block text-sm font-medium">Just upload my file — it already contains categories</span>
                <span className="mt-0.5 block text-xs text-muted">
                  No selection needed. Each row uses the Category / Brand / Sub-brand in its own columns. The
                  dropdowns below only fill blanks; unknown names fall back to “Uncategorised” / unassigned with a warning.
                </span>
              </span>
            </label>
          </div>
          {categoryMode === "selected" && !categoryId ? (
            <p className="hint text-warning" role="status">
              Choose a category below to continue in this mode — or pick “Just upload my file…” above.
            </p>
          ) : null}
        </div>

        <div className="mt-5 grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="import-category" className="label">
              {taxonomyFromColumns ? "Default category" : "Category"}{" "}
              <span className="text-faint">({taxonomyFromColumns ? "optional" : "required in this mode"})</span>
            </label>
            <select
              id="import-category"
              value={categoryId}
              onChange={(e) => {
                setCategoryId(e.target.value);
                setPreview(null);
                setMappingOverrides({});
              }}
              className="input"
              data-testid="import-category-select"
            >
              <option value="">{taxonomyFromColumns ? "No default — blank rows go to “Uncategorised”" : "Select a product category…"}</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            {!categories.length ? (
              <p className="hint text-warning" role="status">
                No categories are available yet. <a href="/admin/catalog" className="link">Create a category</a> before importing products
                {taxonomyFromColumns ? " — until then, file rows land under “Uncategorised”." : "."}
              </p>
            ) : taxonomyFromColumns ? (
              <p className="hint">Optional default — used only for rows whose category column is blank (those then fall back to “Uncategorised”).</p>
            ) : (
              <p className="hint">Required in this mode — applied to every imported row.</p>
            )}
          </div>

          <div>
            <label htmlFor="import-brand" className="label">
              {taxonomyFromColumns ? "Default brand" : "Brand"} <span className="text-faint">(optional)</span>
            </label>
            <select
              id="import-brand"
              value={brandId}
              onChange={(e) => {
                setBrandId(e.target.value);
                setSubBrandId("");
                setPreview(null);
                setMappingOverrides({});
              }}
              className="input"
              data-testid="import-brand-select"
            >
              <option value="">No brand — leave products unassigned</option>
              {(categoryId && categories.find((c) => c.id === categoryId)?.brandIds.length
                ? brands.filter((b) => categories.find((c) => c.id === categoryId)?.brandIds.includes(b.id))
                : brands
              ).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
            <p className="hint">
              {taxonomyFromColumns
                ? "Optional default brand for rows with a blank brand column."
                : categoryId
                  ? "Optional — brands are limited to the selected category."
                  : "Optional — select a category first to limit brands to that category."}
            </p>
          </div>

          <div>
            <label htmlFor="import-subbrand" className="label">
              {taxonomyFromColumns ? "Default sub-brand" : "Sub-brand"} <span className="text-faint">(optional)</span>
            </label>
            <select
              id="import-subbrand"
              value={subBrandId}
              disabled={!brandId}
              onChange={(e) => {
                setSubBrandId(e.target.value);
                setPreview(null);
                setMappingOverrides({});
              }}
              className="input"
              data-testid="import-subbrand-select"
            >
              <option value="">{brandId ? "No sub-brand" : "Choose a brand first"}</option>
              {subBrands
                .filter((sb) => sb.brandId === brandId)
                .map((sb) => (
                  <option key={sb.id} value={sb.id}>
                    {sb.name}
                  </option>
                ))}
            </select>
            <p className="hint">
              {brandId
                ? "Optional — sub-brands of the chosen brand only (Category → Brand → Sub-brand)."
                : "Select a brand first to see its sub-brands."}
            </p>
          </div>
        </div>

      </section>

      <section className="panel p-5" aria-labelledby="imp-upload-h">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 id="imp-upload-h" className="flex items-center gap-2 text-lg font-semibold">
              <Upload className="size-5 text-gold-bright" aria-hidden /> 2. Upload & configure dry-run
            </h2>
            <p className="mt-1 text-sm text-muted">
              Upload a product list (CSV works great) — only Product Name is compulsory. SKU, barcode, stock and price are optional; missing SKUs are generated automatically and rows without a price import as Draft. Prices are Naira only — enter ₦ or NGN amounts, never $/USD. {taxonomyFromColumns ? "Each row lands under the category/brand in its own columns — no selection needed." : "Every row lands under the category you selected in step 1."} Supports CSV, Excel, JSON, text, Word, and text-based PDF (up to 10 MB / {MAX_IMPORT_ROWS.toLocaleString()} rows).
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <a href="/api/admin/imports?template=csv" className="btn btn-outline btn-sm">
              <Download className="size-3.5" aria-hidden /> CSV template
            </a>
            <a href="/api/admin/imports?template=json" className="btn btn-outline btn-sm">
              <Download className="size-3.5" aria-hidden /> JSON template
            </a>
          </div>
        </div>

        <div className="mt-5 grid gap-4 lg:grid-cols-3">
          <div className="lg:col-span-3">
            <label
              htmlFor="import-file"
              className={cn(
                "flex flex-col items-center justify-center rounded-xl border-2 border-dashed border-line bg-card/40 px-6 py-7 text-center transition-colors",
                "cursor-pointer hover:border-gold",
              )}
            >
              <Upload className="size-7 text-gold-bright" aria-hidden />
              <span className="mt-2 text-sm font-medium">
                {selectedFile
                  ? `${selectedFile.name} (${(selectedFile.size / 1024).toFixed(1)} KB)`
                  : "Click to choose a catalog file"}
              </span>
              <span className="mt-1 text-xs text-faint">.csv, .xlsx, .xls, .json, .txt, .docx, .doc, .pdf</span>
              <input
                ref={fileRef}
                id="import-file"
                type="file"
                accept=".csv,.xlsx,.xls,.json,.txt,.tsv,.docx,.doc,.pdf"
                className="sr-only"
                onChange={(e) => {
                  const f = e.target.files?.[0] ?? null;
                  setSelectedFile(f);
                  setPreview(null);
                  setMappingOverrides({});
                }}
              />
            </label>
          </div>

          <div>
            <label htmlFor="dup-mode" className="label">
              If an item already exists (SKU or Product Name)
            </label>
            <select
              id="dup-mode"
              value={duplicateMode}
              onChange={(e) => setDuplicateMode(e.target.value as DuplicateMode)}
              className="input"
            >
              <option value="SKIP">Skip existing items (safe default)</option>
              <option value="UPDATE">Update existing items (prices, details & stock)</option>
              <option value="FAIL">Flag existing items as errors</option>
            </select>
            <p className="hint">Every row is checked against the database by SKU and by Product Name. Matches are flagged red in the preview — switch to “Update existing items” there (or here and re-run) to update them.</p>
          </div>

          <div>
            <label htmlFor="exec-mode" className="label">
              Execution mode
            </label>
            <select
              id="exec-mode"
              value={executionMode}
              onChange={(e) => setExecutionMode(e.target.value as ExecutionMode)}
              className="input"
            >
              <option value="ATOMIC">Atomic — abort entire batch if any row has errors</option>
              <option value="PARTIAL">Partial — import valid rows & skip invalid rows</option>
            </select>
          </div>

          <div className="space-y-2 pt-1 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                className="check"
                checked={autoGenerateSku}
                onChange={(e) => setAutoGenerateSku(e.target.checked)}
              />
              Auto-generate missing SKUs
            </label>
            <p className="text-xs text-faint">
              {taxonomyFromColumns
                ? "Categories come from your file in this mode; the step 1 dropdowns only fill blanks, then “Uncategorised” (unknown names warn and fall back — nothing is created). Product Name is compulsory; price and other fields are optional (no price → Draft). Prices must be Naira (NGN)."
                : "Every row imports under the category selected in step 1. Product Name is the only compulsory column in the file; price, image and the rest are optional (no price → Draft at a ₦1.00 placeholder). Prices must be Naira (NGN)."}
            </p>
          </div>
        </div>

        <div className="mt-5 flex flex-wrap items-center justify-end gap-3">
          <button
            type="button"
            disabled={!selectedFile || busy !== null}
            onClick={() => runPreview()}
            className="btn btn-gold"
            data-testid="import-preview-btn"
          >
            {busy === "preview" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <FileSpreadsheet className="size-4" aria-hidden />}
            {busy === "preview" ? "Validating rows…" : "Run Dry-Run Preview"}
          </button>
        </div>
      </section>

      {preview ? (
        <section className="panel space-y-5 p-5" aria-labelledby="imp-preview-h" data-testid="import-preview-panel">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <h2 id="imp-preview-h" className="text-lg font-semibold">
                3. Dry-Run Preview — {preview.fileName} ({preview.format.toUpperCase()})
              </h2>
              <p className="mt-1 text-sm text-muted">
                No database product changes have been written yet. Review column mappings and row validations below.
              </p>
              <p className="mt-1.5 text-xs text-muted">
                Category: <strong className="text-ink">{preview.categoryName ?? (taxonomyFromColumns ? "Per row from your file — “Uncategorised” if blank/unknown" : "“Uncategorised” if blank")}</strong>
                <span className="mx-2 text-faint">·</span>
                Brand: <strong className="text-ink">{preview.brandName ?? (taxonomyFromColumns ? "Per row from your file — unassigned if blank/unknown" : "None (unassigned)")}</strong>
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {preview.errorCount > 0 ? (
                <button type="button" onClick={downloadErrorsCsv} className="btn btn-outline btn-sm">
                  <Download className="size-3.5" aria-hidden /> Export error report (CSV)
                </button>
              ) : null}
              <button
                type="button"
                disabled={
                  busy !== null ||
                  preview.validRows === 0 ||
                  (preview.executionMode === "ATOMIC" && preview.errorCount > 0)
                }
                onClick={runExecute}
                className="btn btn-gold"
                data-testid="import-execute-btn"
              >
                {busy === "execute" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Play className="size-4" aria-hidden />}
                {busy === "execute"
                  ? "Importing products…"
                  : `Confirm & Import (${preview.plannedCreates + preview.plannedUpdates} item${preview.plannedCreates + preview.plannedUpdates === 1 ? "" : "s"})`}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <div className="rounded-xl border border-line bg-card/50 p-3">
              <p className="text-xs text-faint">Total rows</p>
              <p className="mt-1 text-xl font-semibold tabular-nums">{preview.totalRows}</p>
            </div>
            <div className="rounded-xl border border-success/30 bg-success/5 p-3">
              <p className="text-xs text-muted">Will create</p>
              <p className="mt-1 text-xl font-semibold text-success tabular-nums">{preview.plannedCreates}</p>
            </div>
            <div className="rounded-xl border border-gold/30 bg-gold/5 p-3">
              <p className="text-xs text-muted">Will update</p>
              <p className="mt-1 text-xl font-semibold text-gold-bright tabular-nums">{preview.plannedUpdates}</p>
            </div>
            <div className="rounded-xl border border-line bg-card/50 p-3">
              <p className="text-xs text-muted">Duplicates skipped</p>
              <p className="mt-1 text-xl font-semibold tabular-nums">{preview.plannedSkips}</p>
            </div>
            <div className={cn("rounded-xl border p-3", preview.errorCount > 0 ? "border-danger/40 bg-danger/10" : "border-line bg-card/50")}>
              <p className="text-xs text-muted">Row errors</p>
              <p className={cn("mt-1 text-xl font-semibold tabular-nums", preview.errorCount > 0 && "text-danger")}>{preview.errorCount}</p>
            </div>
          </div>

          {existingMatchCount > 0 ? (
            <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-danger/40 bg-danger/10 p-3.5 text-sm" role="alert">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
                <p className="text-danger-ink">
                  <strong>{existingMatchCount} row(s) already exist in the database</strong> (matched by SKU and/or Product Name) — flagged red below.{" "}
                  {preview.duplicateMode === "UPDATE"
                    ? "They will update the existing items when you confirm."
                    : preview.duplicateMode === "FAIL"
                      ? "Fix them, or switch Duplicate Handling (step 2) to Update/Skip and re-run the preview."
                      : "They will be skipped — use the button to update them instead."}
                </p>
              </div>
              {preview.duplicateMode !== "UPDATE" ? (
                <button type="button" disabled={busy !== null} onClick={switchToUpdateExisting} className="btn btn-outline btn-sm">
                  Update existing items instead
                </button>
              ) : null}
            </div>
          ) : null}

          {preview.executionMode === "ATOMIC" && preview.errorCount > 0 ? (
            <div className="flex items-start gap-2.5 rounded-xl border border-warning/40 bg-warning/10 p-3.5 text-sm text-warning-ink" role="alert">
              <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
              <p>
                <strong>Atomic mode is active:</strong> {preview.errorCount} row(s) have validation errors, so execution is locked until errors are fixed or Execution Mode is switched to <strong>Partial</strong> and re-previewed.
              </p>
            </div>
          ) : null}

          {preview.warnings.length > 0 ? (
            <details className="rounded-xl border border-line bg-card/30 p-3.5 text-xs text-muted">
              <summary className="cursor-pointer font-medium text-ink">{preview.warnings.length} non-blocking warning(s)</summary>
              <ul className="mt-2 list-disc space-y-1 pl-5">
                {preview.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            </details>
          ) : null}

          <details className="rounded-xl border border-line bg-card/40 p-4">
            <summary className="cursor-pointer text-sm font-medium">
              Column mapping ({Object.keys(preview.columnMapping).length} mapped from {preview.headers.length} file columns)
            </summary>
            <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {IMPORT_TARGET_FIELDS.map((field) => (
                <div key={field}>
                  <label className="label text-xs" htmlFor={`map-${field}`}>
                    {FIELD_LABELS[field]}
                  </label>
                  <select
                    id={`map-${field}`}
                    value={mappingOverrides[field] ?? ""}
                    onChange={(e) => setMappingOverrides((prev) => ({ ...prev, [field]: e.target.value }))}
                    className="input text-xs"
                  >
                    <option value="">— Not mapped —</option>
                    {preview.headers.map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
            <div className="mt-4 flex justify-end">
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => runPreview(mappingOverrides)}
                className="btn btn-outline btn-sm"
              >
                Re-validate with updated mapping
              </button>
            </div>
          </details>

          <div className="flex flex-wrap items-center gap-2">
            {(["ALL", "EXISTS", "ERROR", "CREATE", "UPDATE", "SKIP"] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setRowFilter(f)}
                className={cn("btn btn-sm", rowFilter === f ? "btn-gold" : "btn-outline")}
              >
                {f === "ALL" ? `All (${preview.rows.length})` : f === "EXISTS" ? `Exists (${existingMatchCount})` : `${f} (${preview.rows.filter((r) => r.action === f).length})`}
              </button>
            ))}
          </div>

          <div className="max-h-[28rem] overflow-auto rounded-xl border border-line">
            <table className="table">
              <thead>
                <tr>
                  <th>Row</th>
                  <th>Action</th>
                  <th>SKU</th>
                  <th>Product</th>
                  <th>Validation & Suggested Fix</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.slice(0, 300).map((r) => (
                  <tr key={r.rowNumber} className={r.existingMatch ? "bg-danger/10" : undefined}>
                    <td className="font-mono text-xs text-muted">#{r.rowNumber}</td>
                    <td>
                      <span
                        className={cn(
                          "badge",
                          r.action === "CREATE" && "badge-green",
                          r.action === "UPDATE" && !r.existingMatch && "badge-gold",
                          (r.action === "ERROR" || r.existingMatch) && "badge-red",
                        )}
                      >
                        {r.action}
                      </span>
                    </td>
                    <td className="font-mono text-xs">{r.sku ?? <span className="text-gold-bright">Auto-generated on import</span>}</td>
                    <td className="max-w-xs text-sm">
                      <span className="block truncate">{r.productName ?? "—"}</span>
                      {r.existingMatch ? (
                        <span className="mt-1 block text-xs text-danger-ink">
                          <span className="badge badge-red">Exists in database</span>{" "}
                          {r.existingMatch.by === "name"
                            ? `Matched by Product Name — existing SKU ${r.existingMatch.sku}`
                            : r.existingMatch.by === "sku+name"
                              ? `Matched by SKU & Product Name (${r.existingMatch.sku})`
                              : `Matched by SKU ${r.existingMatch.sku} — “${r.existingMatch.productName}”`}
                        </span>
                      ) : null}
                    </td>
                    <td className="text-xs">
                      {r.issues.length === 0 ? (
                        r.existingMatch ? (
                          <span className="text-danger-ink">
                            {preview.duplicateMode === "UPDATE" ? "Will update the existing item." : "Will be skipped — already in the database."}
                          </span>
                        ) : (
                          <span className="text-success">Ready</span>
                        )
                      ) : (
                        <ul className="space-y-1">
                          {r.issues.map((iss, idx) => (
                            <li key={idx} className="text-danger-ink">
                              <strong className="font-mono">[{iss.field}]</strong> {iss.problem}{" "}
                              <span className="text-muted">Fix: {iss.suggestedFix}</span>
                            </li>
                          ))}
                        </ul>
                      )}
                      {r.existingMatch && preview.duplicateMode !== "UPDATE" ? (
                        <button type="button" disabled={busy !== null} onClick={switchToUpdateExisting} className="btn btn-outline btn-sm mt-1.5">
                          Update this existing item
                        </button>
                      ) : null}
                    </td>
                  </tr>
                ))}
                {!filteredRows.length ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-sm text-muted">
                      No rows match this filter.
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <section className="panel" aria-labelledby="imp-hist-h">
        <div className="flex items-center justify-between border-b border-line px-5 py-4">
          <h2 id="imp-hist-h" className="flex items-center gap-2 font-semibold">
            <History className="size-4 text-gold-bright" aria-hidden /> Import history & batch rollback
          </h2>
          <span className="text-xs text-muted">{initialBatches.length} recent batch(es)</span>
        </div>
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table">
            <thead>
              <tr>
                <th>When</th>
                <th>File</th>
                <th>Mode</th>
                <th>Status</th>
                <th className="text-right">Created</th>
                <th className="text-right">Updated</th>
                <th className="text-right">Skipped</th>
                <th className="text-right">Errors</th>
                <th>Actor</th>
                <th><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {initialBatches.map((b) => (
                <tr key={b.id}>
                  <td className="whitespace-nowrap text-xs text-muted">{formatDate(new Date(b.createdAt), true)}</td>
                  <td>
                    <span className="font-medium">{b.fileName}</span>
                    <span className="ml-1.5 badge">{b.fileFormat.toUpperCase()}</span>
                  </td>
                  <td className="text-xs text-muted">
                    {b.executionMode} · {b.duplicateMode}
                  </td>
                  <td>
                    <span
                      className={cn(
                        "badge",
                        b.status === "COMPLETED" && "badge-green",
                        (b.status === "PREVIEW" || b.status === "PROCESSING") && "badge-amber",
                        b.status === "FAILED" && "badge-red",
                      )}
                    >
                      {b.status}
                    </span>
                  </td>
                  <td className="text-right tabular-nums">{b.createdCount}</td>
                  <td className="text-right tabular-nums">{b.updatedCount}</td>
                  <td className="text-right tabular-nums text-muted">{b.skippedCount}</td>
                  <td className={cn("text-right tabular-nums", b.errorCount > 0 ? "text-danger" : "text-muted")}>{b.errorCount}</td>
                  <td className="text-xs text-muted">{b.actorName ?? "Staff"}</td>
                  <td className="text-right whitespace-nowrap">
                    {b.status === "PREVIEW" || b.status === "PROCESSING" || b.status === "FAILED" ? (
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => void resumeBatch(b.id)}
                        className="btn btn-outline btn-sm"
                      >
                        <Play className="size-3.5" aria-hidden /> Resume
                      </button>
                    ) : null}
                    {(b.status === "COMPLETED" || b.status === "FAILED") && (b.createdCount > 0 || b.updatedCount > 0) ? (
                      <button
                        type="button"
                        disabled={busy !== null}
                        onClick={() => setRollbackTarget({ id: b.id, fileName: b.fileName })}
                        className="btn btn-outline btn-sm text-danger"
                      >
                        <RotateCcw className="size-3.5" aria-hidden /> Roll back
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
              {!initialBatches.length ? (
                <tr>
                  <td colSpan={10} className="py-8 text-center text-sm text-muted">
                    No bulk imports recorded yet.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>

      <ConfirmDialog
        open={rollbackTarget !== null}
        onOpenChange={(open) => (!open ? setRollbackTarget(null) : undefined)}
        title="Roll back this import batch?"
        description={
          rollbackTarget
            ? `Batch "${rollbackTarget.fileName}" will be reversed. Created products without orders will be removed and stock adjustments restored.`
            : ""
        }
        confirmLabel="Roll back batch"
        busy={busy === "rollback"}
        onConfirm={() => {
          if (rollbackTarget) void runRollback(rollbackTarget.id, rollbackTarget.fileName);
          setRollbackTarget(null);
        }}
      />
    </div>
  );
}
