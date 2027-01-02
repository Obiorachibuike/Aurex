"use client";

import { Bookmark, X } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";

type SavedView = { name: string; params: string };

const STORAGE_KEY = "aurex-product-views";
const BUILT_INS: SavedView[] = [
  { name: "Live but unbuyable", params: "status=ACTIVE&outOfStock=1&sort=stock&dir=asc" },
  { name: "Missing photos", params: "noImage=1" },
  { name: "₦1 placeholder drafts", params: "needsPrice=1" },
  { name: "Stale prices (90d+)", params: "status=ACTIVE&stalePrice=1" },
  { name: "Dead stock", params: "deadStock=1" },
];

/**
 * Named bookmarks for products-table filter combinations. Built-in
 * queues are always offered; staff-saved views live in this browser's
 * local storage (no server round-trip needed — the URL is the view).
 */
export function SavedViews({ currentParams }: { currentParams: string }) {
  const [views, setViews] = useState<SavedView[]>([]);
  const [name, setName] = useState("");

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as SavedView[];
        // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional localStorage hydration after mount
        if (Array.isArray(parsed)) setViews(parsed.filter((v) => v && typeof v.name === "string" && typeof v.params === "string"));
      }
    } catch {
      // Corrupt storage just means starting fresh.
    }
  }, []);

  const persist = useCallback((next: SavedView[]) => {
    setViews(next);
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Storage unavailable (private mode) — the chips still render for this visit.
    }
  }, []);

  const save = () => {
    const trimmed = name.trim().slice(0, 60);
    if (!trimmed) return;
    persist([...views.filter((v) => v.name.toLowerCase() !== trimmed.toLowerCase()), { name: trimmed, params: currentParams }].slice(0, 24));
    setName("");
  };

  const remove = (viewName: string) => persist(views.filter((v) => v.name !== viewName));

  const chip = (view: SavedView, builtin: boolean) => (
    <span key={`${builtin ? "b" : "u"}-${view.name}`} className="inline-flex items-center gap-1">
      <Link href={`/admin/products${view.params ? `?${view.params}` : ""}`} className="badge hover:bg-gold/20" data-testid={builtin ? "saved-view-builtin" : "saved-view"}>
        {view.name}
      </Link>
      {!builtin ? (
        <button type="button" onClick={() => remove(view.name)} aria-label={`Delete saved view ${view.name}`} className="text-faint hover:text-error">
          <X className="size-3.5" aria-hidden />
        </button>
      ) : null}
    </span>
  );

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2" data-testid="saved-views">
      <span className="inline-flex items-center gap-1 text-sm font-medium">
        <Bookmark className="size-4" aria-hidden /> Views:
      </span>
      {BUILT_INS.map((v) => chip(v, true))}
      {views.map((v) => chip(v, false))}
      <span className="inline-flex items-center gap-1">
        <input
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); save(); } }}
          placeholder="Name for current filters"
          aria-label="Name for current filter view"
          className="input w-44 py-1 text-sm"
          maxLength={60}
        />
        <button type="button" onClick={save} className="btn btn-ghost btn-sm" data-testid="save-view">
          Save current view
        </button>
      </span>
    </div>
  );
}
