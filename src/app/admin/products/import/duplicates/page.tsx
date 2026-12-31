import Link from "next/link";
import type { Metadata } from "next";
import { AdminHeader } from "@/components/admin/bits";
import { DuplicatesWorkspace } from "@/components/admin/duplicates-workspace";
import { requireStaffPage } from "@/lib/auth/session";
import { getDuplicateReview, listImportBatches } from "@/services/product-import";

export const metadata: Metadata = { title: "Update Duplicates" };
export const dynamic = "force-dynamic";

export default async function UpdateDuplicatesPage({ searchParams }: { searchParams: Promise<{ batchId?: string }> }) {
  await requireStaffPage("products.manage");
  const sp = await searchParams;
  const rows = await listImportBatches(30);
  const batches = rows.map(({ batch }) => ({
    id: batch.id,
    fileName: batch.fileName,
    status: batch.status,
    errorCount: batch.errorCount,
    createdAt: batch.createdAt.toISOString(),
  }));

  const requested = sp.batchId && batches.some((b) => b.id === sp.batchId) ? sp.batchId : undefined;
  const chosenId = requested ?? batches.find((b) => b.errorCount > 0)?.id ?? batches[0]?.id;
  const review = chosenId ? await getDuplicateReview(chosenId) : null;

  return (
    <>
      <AdminHeader
        title="Update Duplicates"
        description="This page loops every row of an import batch against the live catalog and shows duplicates whose file values differ from Avalon — field by field. Review what changed, then update the existing product from the file (or skip the item) per row, for your selection, or all changed rows at once."
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href="/admin/products/import" className="btn btn-outline btn-sm">
              Bulk import
            </Link>
            <Link href="/admin/products" className="btn btn-outline btn-sm">
              Back to products
            </Link>
          </div>
        }
      />
      <DuplicatesWorkspace batches={batches} review={review} />
    </>
  );
}
