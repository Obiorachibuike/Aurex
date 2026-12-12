"use client";

import { Check, Monitor, Moon, Sun } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useTheme } from "@/components/theme/theme-provider";
import { cn } from "@/lib/utils";
import { THEME_PREFERENCES, type ThemePreference } from "@/lib/theme";

const OPTIONS: { value: ThemePreference; label: string; hint: string; icon: typeof Sun }[] = [
  { value: "light", label: "Light", hint: "Bright, clean surfaces", icon: Sun },
  { value: "dark", label: "Dark", hint: "AVALON obsidian, easy at night", icon: Moon },
  { value: "system", label: "System", hint: "Follows your device appearance", icon: Monitor },
];

/** Compact Light / Dark / System selector for storefront and admin navigation. */
export function ThemeSwitcher({ className, align = "end" }: { className?: string; align?: "start" | "end" }) {
  const { preference, setTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    const onClose = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && open) {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("mousedown", onClose);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClose);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const items = menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]');
    const selected = menuRef.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]');
    (selected ?? items?.[0])?.focus();
  }, [open]);

  const onMenuKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const items = Array.from(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? []);
    if (!items.length) return;
    event.preventDefault();
    const current = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : event.key === "ArrowDown" ? (current + 1) % items.length : (current - 1 + items.length) % items.length;
    items[next]?.focus();
  };

  const ActiveIcon = OPTIONS.find((option) => option.value === preference)?.icon ?? Moon;

  return (
    <div
      ref={ref}
      className={cn("relative", className)}
      onBlur={(event) => {
        if (open && !event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`Theme: ${preference}. Change theme`}
        className="btn btn-ghost btn-icon"
      >
        <ActiveIcon className="size-5" aria-hidden />
      </button>
      {open ? (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label="Choose theme"
          onKeyDown={onMenuKeyDown}
          className={cn("card absolute z-50 mt-2 w-64 max-w-[calc(100vw-2rem)] p-1.5 shadow-xl", align === "end" ? "right-0" : "left-0")}
        >
          {OPTIONS.map((option) => (
            <button
              key={option.value}
              type="button"
              role="menuitemradio"
              tabIndex={-1}
              aria-checked={preference === option.value}
              onClick={() => {
                setTheme(option.value);
                setOpen(false);
                triggerRef.current?.focus();
              }}
              className={cn(
                "flex min-h-11 w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-colors",
                preference === option.value ? "bg-raised font-medium text-gold-bright" : "text-muted hover:bg-raised hover:text-ink",
              )}
            >
              <option.icon className="size-4 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block">{option.label}</span>
                <span className="block text-xs text-faint">{option.hint}</span>
              </span>
              {preference === option.value ? <Check className="size-4 shrink-0" aria-hidden /> : null}
            </button>
          ))}
          <p className="px-3 pt-2 pb-1 text-[11px] text-faint">Saved on this device and to your account when signed in.</p>
        </div>
      ) : null}
    </div>
  );
}

/** Full labelled radio group for account and admin settings pages. */
export function ThemePreferencePicker({ className }: { className?: string }) {
  const { preference, setTheme } = useTheme();
  const groupId = useId();
  return (
    <fieldset className={cn("min-w-0", className)}>
      <legend className="label">Appearance</legend>
      <p id={`${groupId}-hint`} className="hint mb-3">
        Choose Light, Dark, or match your device. Changes apply immediately across the storefront, account and admin.
      </p>
      <div role="radiogroup" aria-describedby={`${groupId}-hint`} className="grid gap-2 sm:grid-cols-3">
        {OPTIONS.map((option) => {
          const checked = preference === option.value;
          return (
            <label
              key={option.value}
              className={cn(
                "flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border px-3.5 py-3 text-sm transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-gold-bright",
                checked ? "border-gold bg-gold/10 text-gold-bright" : "border-line bg-card text-muted hover:border-faint hover:text-ink",
              )}
            >
              <input
                type="radio"
                name={`${groupId}-theme`}
                value={option.value}
                checked={checked}
                onChange={() => setTheme(option.value)}
                className="check"
              />
              <option.icon className="size-4 shrink-0" aria-hidden />
              <span className="min-w-0">
                <span className="block font-medium">{option.label}</span>
                <span className="block text-xs text-faint">{option.hint}</span>
              </span>
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

export { THEME_PREFERENCES };
