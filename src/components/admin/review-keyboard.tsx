"use client";

import { useEffect } from "react";

/**
 * Keyboard flow for the Ready-to-check queue: ↑/↓ (or j/k) moves between
 * cards, A approves the focused card, R rejects it, X ticks it for bulk
 * approval. Ignored while typing in any field or with modifiers held.
 * The focused card is ringed and scrolled into view; after an action the
 * page refreshes and the same position gives the next card, so a run of
 * A/↓ presses clears the queue without touching the mouse.
 */
export function ReviewKeyboard() {
  useEffect(() => {
    let index = -1;
    const cards = () => [...document.querySelectorAll<HTMLElement>('[data-testid="catalogue-review-card"]')];
    const focus = (next: number) => {
      const list = cards();
      if (!list.length) return;
      index = Math.max(0, Math.min(next, list.length - 1));
      list.forEach((card, i) => {
        card.classList.toggle("ring-2", i === index);
        card.classList.toggle("ring-amber-500", i === index);
      });
      list[index]?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable)) return;
      const list = cards();
      if (!list.length) return;
      const key = e.key.toLowerCase();
      if (e.key === "ArrowDown" || key === "j") {
        e.preventDefault();
        focus(index + 1);
      } else if (e.key === "ArrowUp" || key === "k") {
        e.preventDefault();
        focus(index - 1);
      } else if (index >= 0 && index < list.length && e.key.length === 1) {
        if (key === "a") list[index]?.querySelector<HTMLButtonElement>('button[name="decision"][value="APPROVED"]')?.click();
        else if (key === "r") list[index]?.querySelector<HTMLButtonElement>('button[name="decision"][value="REJECTED"]')?.click();
        else if (key === "x") list[index]?.querySelector<HTMLInputElement>('input[type="checkbox"][name="sku"]')?.click();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  return null;
}
