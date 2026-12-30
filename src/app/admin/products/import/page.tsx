import Link from "next/link";
import type { Metadata } from "next";
import { AdminHeader } from "@/components/admin/bits";
import { ImportWorkspace } from "@/components/admin/import-workspace";
import { requireStaffPage } from "@/lib/auth/session";
import { listTaxonomy } from "@/services/admin-catalog";
import { listImportBatches } from "@/services/product-import";

export const metadata: Metadata = { title: "Bulk Product Import" };
export const dynamic = "force-dynamic";

export default async function ProductImportPage() {
  await requireStaffPage("products.manage");
  const [rows, taxonomy] = await Promise.all([listImportBatches(30), listTaxonomy()]);
  const categoryOptions = taxonomy.categories
    .filter((c) => c.isActive)
    .map((c) => ({ id: c.id, name: c.name, slug: c.slug, brandIds: c.brandIds }));
  const brandOptions = taxonomy.brands
    .filter((b) => b.isActive)
    .map((b) => ({ id: b.id, name: b.name, slug: b.slug, categoryIds: b.categoryIds }));
  const subBrandOptions = taxonomy.subBrands
    .filter((sb) => sb.isActive)
    .map((sb) => ({ id: sb.id, brandId: sb.brandId, name: sb.name }));
  const batches = rows.map(({ batch, actorName }) => ({
    id: batch.id,
    fileName: batch.fileName,
    fileFormat: batch.fileFormat,
    status: batch.status,
    duplicateMode: batch.duplicateMode,
    executionMode: batch.executionMode,
    totalRows: batch.totalRows,
    createdCount: batch.createdCount,
    updatedCount: batch.updatedCount,
    skippedCount: batch.skippedCount,
    errorCount: batch.errorCount,
    createdAt: batch.createdAt,
    completedAt: batch.completedAt,
    rolledBackAt: batch.rolledBackAt,
    actorName,
  }));

  return (
    <>
      <AdminHeader
        title="Bulk Product Import"
        description="Product Name is the only compulsory column — category, brand, price, image and the rest are optional (no category → “Uncategorised”; no price → imported as Draft). Choose to select the category first (it applies to every row) or upload a file that already contains categories (each row is filed under the category/brand named in the file, no selection needed), then upload CSV, spreadsheets, JSON, structured text, Word, or PDF catalogs with dry-run validation, column mapping, Naira-only prices, atomic/partial execution, one-click batch rollback, and red-flagging of items that already exist by SKU or Product Name — with a one-click option to update them instead."
        actions={
          <Link href="/admin/products" className="btn btn-outline btn-sm">
            Back to products
          </Link>
        }
      />
      <ImportWorkspace initialBatches={batches} categories={categoryOptions} brands={brandOptions} subBrands={subBrandOptions} />
    </>
  );
}
