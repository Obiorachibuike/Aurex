"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";

export type BranchOption = { id: string; name: string };

/**
 * Branch filter used by the admin reports.
 *
 * Reports are Server Components, and a Server Component cannot receive an event
 * handler, so the interactive part of the filter lives here: it rewrites the
 * `branchId` search param and lets the router refetch the page. Every other
 * filter on these pages stays a plain link so the page is still reachable
 * without JavaScript.
 */
export function BranchFilter({ branches, basePath, label = "Branch" }: { branches: BranchOption[]; basePath: string; label?: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const current = searchParams.get("branchId") ?? "";

  if (!branches.length) return null;

  const apply = (next: string) => {
    const params = new URLSearchParams(searchParams.toString());
    if (next) params.set("branchId", next);
    else params.delete("branchId");
    const query = params.toString();
    router.push(`${pathname ?? basePath}${query ? `?${query}` : ""}`);
  };

  return (
    <select className="input w-auto" value={current} aria-label={label} onChange={(event) => apply(event.target.value)}>
      <option value="">All branches</option>
      {branches.map((branch) => (
        <option key={branch.id} value={branch.id}>
          {branch.name}
        </option>
      ))}
    </select>
  );
}
