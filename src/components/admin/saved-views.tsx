"use client";

import { Bookmark, X } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { deleteSavedViewAction, saveSavedViewAction } from "@/actions/admin";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";

export type SavedView = { id: string; name: string; params: string };

const BUILT_INS: { name: string; params: string }[] = [
  { name: "Live but unbuyable", params: "status=ACTIVE&outOfStock=1&sort=stock&dir=asc" },
  { name: "Missing photos", params: "noImage=1" },
  { name: "₦1 placeholder drafts", params: "needsPrice=1" },
  { name: "Stale prices (90d+)", params: "status=ACTIVE&stalePrice=1" },
  { name: "Dead stock", params: "deadStock=1" },
];

/**
 * Named bookmarks for products-table filter combinations. Built-in
 * queues are always offered; staff-saved views are shared server-side
 * per account (the URL is the view, so they work as shareable links).
 */
export function SavedViews({ currentParams, initialViews }: { currentParams: string; initialViews: SavedView[] }) {
  const router = useRouter();
  const refresh = () => router.refresh();

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2" data-testid="saved-views">
      <span className="inline-flex items-center gap-1 text-sm font-medium">
        <Bookmark className="size-4" aria-hidden /> Views:
      </span>
      {BUILT_INS.map((v) => (
        <Link key={v.name} href={`/admin/products?${v.params}`} className="badge hover:bg-gold/20" data-testid="saved-view-builtin">
          {v.name}
        </Link>
      ))}
      {initialViews.map((v) => (
        <span key={v.id} className="inline-flex items-center gap-1">
          <Link href={`/admin/products${v.params ? `?${v.params}` : ""}`} className="badge hover:bg-gold/20" data-testid="saved-view">
            {v.name}
          </Link>
          <ActionForm action={deleteSavedViewAction} onSuccess={refresh} className="inline">
            <input type="hidden" name="id" value={v.id} />
            <button type="submit" aria-label={`Delete saved view ${v.name}`} className="text-faint hover:text-red-600">
              <X className="size-3.5" aria-hidden />
            </button>
          </ActionForm>
        </span>
      ))}
      <ActionForm action={saveSavedViewAction} onSuccess={refresh} className="inline-flex items-center gap-1">
        <input type="hidden" name="params" value={currentParams} />
        <input name="name" required maxLength={60} placeholder="Name for current filters" aria-label="Name for current filter view" className="input w-44 py-1 text-sm" />
        <SubmitButton className="btn-ghost btn-sm" pendingLabel="Saving…">Save current view</SubmitButton>
      </ActionForm>
    </div>
  );
}
