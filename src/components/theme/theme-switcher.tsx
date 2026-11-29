"use client";

import { Check, Monitor, Moon, Sun } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { saveThemeAction } from "@/actions/theme";
import { cn } from "@/lib/utils";
import { THEME_COOKIE, THEME_PREFERENCES, THEME_STORAGE_KEY, parseThemePreference, resolveTheme, type ThemePreference } from "@/lib/theme";

const OPTIONS: { value: ThemePreference; label: string; hint: string; icon: typeof Sun }[] = [
  { value: "light", label: "Light", hint: "Bright, clean surfaces", icon: Sun },
  { value: "dark", label: "Dark", hint: "Easy on the eyes at night", icon: Moon },
  { value: "system", label: "System", hint: "Follows your device setting", icon: Monitor },
];

function applyTheme(preference: ThemePreference) {
  const systemDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const resolved = resolveTheme(preference, systemDark);
  const el = document.documentElement;
  el.dataset.theme = preference;
  el.dataset.themeResolved = resolved;
  el.style.colorScheme = resolved;
  document.cookie = `${THEME_COOKIE}=${preference}; path=/; max-age=${60 * 60 * 24 * 365}; SameSite=Lax`;
  try {
    localStorage.setItem(THEME_STORAGE_KEY, preference);
  } catch {
    /* storage unavailable — the cookie still persists the choice */
  }
  window.dispatchEvent(new CustomEvent("aurex:theme", { detail: { preference, resolved } }));
}

/** Light / Dark / System switcher. Persists to a cookie (instant, flash-free), localStorage and the signed-in user's account. */
export function ThemeSwitcher({ className, align = "end" }: { className?: string; align?: "start" | "end" }) {
  const [open, setOpen] = useState(false);
  const [preference, setPreference] = useState<ThemePreference>("system");
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const cookie = document.cookie.match(/(?:^|; )aurex_theme=([^;]*)/)?.[1];
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional cookie/localStorage hydration after mount
    setPreference(parseThemePreference(cookie ? decodeURIComponent(cookie) : localStorage.getItem(THEME_STORAGE_KEY)));
    const onChange = (e: Event) => setPreference((e as CustomEvent<{ preference: ThemePreference }>).detail.preference);
    const onClose = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onSystem = () => {
      if (preference === "system") applyTheme("system");
    };
    window.addEventListener("aurex:theme", onChange);
    document.addEventListener("mousedown", onClose);
    document.addEventListener("keydown", onKey);
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    mq.addEventListener("change", onSystem);
    return () => {
      window.removeEventListener("aurex:theme", onChange);
      document.removeEventListener("mousedown", onClose);
      document.removeEventListener("keydown", onKey);
      mq.removeEventListener("change", onSystem);
    };
  }, [preference]);

  const choose = (value: ThemePreference) => {
    setPreference(value);
    applyTheme(value);
    setOpen(false);
    void saveThemeAction(value);
  };

  const ActiveIcon = OPTIONS.find((o) => o.value === preference)?.icon ?? Monitor;

  return (
    <div ref={ref} className={cn("relative", className)}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Theme: ${preference}. Change theme`}
        className="btn btn-ghost btn-icon"
      >
        <ActiveIcon className="size-5" aria-hidden />
      </button>
      {open ? (
        <div role="menu" aria-label="Choose theme" className={cn("card absolute z-50 mt-2 w-64 p-1.5 shadow-xl", align === "end" ? "right-0" : "left-0")}>
          {OPTIONS.map((o) => (
            <button
              key={o.value}
              type="button"
              role="menuitemradio"
              aria-checked={preference === o.value}
              onClick={() => choose(o.value)}
              className={cn("flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm transition-colors", preference === o.value ? "bg-card font-medium text-gold-bright" : "text-muted hover:bg-card/70 hover:text-ink")}
            >
              <o.icon className="size-4 shrink-0" aria-hidden />
              <span className="min-w-0 flex-1">
                <span className="block">{o.label}</span>
                <span className="block text-xs text-faint">{o.hint}</span>
              </span>
              {preference === o.value ? <Check className="size-4 shrink-0" aria-hidden /> : null}
            </button>
          ))}
          <p className="px-3 pt-2 pb-1 text-[11px] text-faint">Your choice is saved on this device{""} and your account.</p>
        </div>
      ) : null}
    </div>
  );
}

export { THEME_PREFERENCES };
