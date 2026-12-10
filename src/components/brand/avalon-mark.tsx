import { useId } from "react";
import { MetallicText } from "@/components/ui/metallic-text";
import { cn } from "@/lib/utils";

/**
 * AVALON monogram: a precise, architectural "A" in metallic gold.
 * Kept as inline SVG so it stays sharp at every size and inherits theme colours.
 */
export function AvalonMark({ className, title = "AVALON" }: { className?: string; title?: string }) {
  const gradientId = `avalon-gold-${useId().replace(/:/g, "")}`;
  return (
    <svg viewBox="0 0 48 48" role="img" aria-label={title} className={cn("size-8 shrink-0", className)}>
      <defs>
        <linearGradient id={gradientId} x1="8" y1="4" x2="40" y2="44" gradientUnits="userSpaceOnUse">
          <stop stopColor="#FFD700" />
          <stop offset="0.48" stopColor="#D4AF37" />
          <stop offset="1" stopColor="#B45309" />
        </linearGradient>
      </defs>
      <path d="M24 3.5 44.5 43h-9.1L24 19.3 12.6 43H3.5L24 3.5Z" fill={`url(#${gradientId})`} />
      <path d="m14.2 29.5 9.8-15.7 9.8 15.7h-5.4L24 20.9l-4.4 8.6h-5.4Z" fill="#000000" fillOpacity="0.58" />
      <path d="M7.2 43h33.6" stroke="#FFA500" strokeOpacity="0.55" strokeWidth="1.25" />
    </svg>
  );
}

export function AvalonWordmark({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2.5", className)}>
      <AvalonMark className="size-8 sm:size-9" />
      <span className="flex flex-col leading-none">
        <MetallicText variant="metallic-gold" className="text-[1.2rem] font-extrabold tracking-[0.25em] sm:text-[1.35rem]">AVALON</MetallicText>
        <span className="mt-1 hidden text-[0.46rem] font-semibold tracking-[0.22em] text-muted uppercase sm:block">Premium Commerce · KodexTeck</span>
      </span>
    </span>
  );
}