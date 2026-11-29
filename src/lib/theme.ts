/**
 * Theme preference helpers shared by the inline bootstrap script,
 * the theme switcher and the server action that persists the choice.
 * Preferences: "light" | "dark" | "system" (follow the OS).
 */
export const THEME_COOKIE = "aurex_theme";
export const THEME_STORAGE_KEY = "aurex-theme";
export const THEME_PREFERENCES = ["light", "dark", "system"] as const;
export type ThemePreference = (typeof THEME_PREFERENCES)[number];
export type ResolvedTheme = "light" | "dark";

export function parseThemePreference(value: string | null | undefined): ThemePreference {
  return THEME_PREFERENCES.includes(value as ThemePreference) ? (value as ThemePreference) : "system";
}

/** Resolves a preference to the concrete theme to render. */
export function resolveTheme(preference: ThemePreference, systemPrefersDark: boolean): ResolvedTheme {
  if (preference === "light") return "light";
  if (preference === "dark") return "dark";
  return systemPrefersDark ? "dark" : "light";
}

/**
 * Inline bootstrap script (runs before first paint to prevent a
 * flash of the wrong theme). Reads the cookie, then localStorage,
 * and stamps `data-theme` / `data-theme-resolved` on <html>.
 */
export const THEME_BOOTSTRAP_SCRIPT = `(function(){try{var p=null;var m=document.cookie.match(/(?:^|; )aurex_theme=([^;]*)/);if(m)p=decodeURIComponent(m[1]);if(!p)p=localStorage.getItem("aurex-theme");if(p!=="light"&&p!=="dark"&&p!=="system")p="system";var dark=p==="dark"||(p==="system"&&window.matchMedia("(prefers-color-scheme: dark)").matches);var el=document.documentElement;el.dataset.theme=p;el.dataset.themeResolved=dark?"dark":"light";el.style.colorScheme=dark?"dark":"light";}catch(e){}})();`;
