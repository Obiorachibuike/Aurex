"use client";

import { Printer } from "lucide-react";

/** Prints the current page (used by the staff photo pick-list). */
export function PrintButton({ className }: { className?: string }) {
  return (
    <button type="button" className={className ?? "btn btn-outline"} onClick={() => window.print()}>
      <Printer className="size-4" aria-hidden /> Print list
    </button>
  );
}
