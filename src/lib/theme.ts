/**
 * Theme preference helpers shared by the inline bootstrap script,
 * the theme provider/switcher and the server action that persists the choice.
 * Preferences: "light" | "dark" | "system" (follow the OS).
 *
 * New visitors get AVALON's signature dark theme. "System" is an explicit
 * choice, never a silent fallback that overrides a saved preference.
 */
export const THEME_COOKIE = "aurex_theme";
export const THEME_STORAGE_KEY = "aurex-theme";
export const THEME_PREFERENCES = ["light", "dark", "system"] as const;
export type ThemePreference = (typeof THEME_PREFERENCES)[number];
export type ResolvedTheme = "light" | "dark";
export const DEFAULT_THEME_PREFERENCE: ThemePreference = "dark";

export function parseThemePreference(
  value: string | null | undefined,
  fallback: ThemePreference = DEFAULT_THEME_PREFERENCE,
): ThemePreference {
  return THEME_PREFERENCES.includes(value as ThemePreference) ? (value as ThemePreference) : fallback;
}

/** Resolves a preference to the concrete theme to render. */
export function resolveTheme(preference: ThemePreference, systemPrefersDark: boolean): ResolvedTheme {
  if (preference === "light") return "light";
  if (preference === "dark") return "dark";
  return systemPrefersDark ? "dark" : "light";
}

function safePreference(value: string | null | undefined): ThemePreference | null {
  return value === "light" || value === "dark" || value === "system" ? value : null;
}

/**
 * Inline bootstrap script (runs before first paint to prevent a
 * flash of the wrong theme). Reads the signed-in account preference
 * first (when one was rendered on the server), then the cookie and
 * localStorage, and stamps `data-theme` / `data-theme-resolved` on <html>.
 */
export function themeBootstrapScript(accountPreference?: string | null): string {
  const account = safePreference(accountPreference);
  return `(function(){var el=document.documentElement;el.dataset.themeBooting="";var done=function(){delete el.dataset.themeBooting};try{var a=${JSON.stringify(account)};var p=null;var m=document.cookie.match(/(?:^|; )aurex_theme=([^;]*)/);if(m)p=decodeURIComponent(m[1]);if(p!=="light"&&p!=="dark"&&p!=="system")p=localStorage.getItem("aurex-theme");if(p!=="light"&&p!=="dark"&&p!=="system")p=a||"dark";if(a)p=a;var dark=p==="dark"||(p==="system"&&window.matchMedia("(prefers-color-scheme: dark)").matches);el.dataset.theme=p;el.dataset.themeResolved=dark?"dark":"light";el.style.colorScheme=dark?"dark":"light";}catch(e){}if(window.requestAnimationFrame)requestAnimationFrame(function(){requestAnimationFrame(done)});else setTimeout(done,0);})();`;
}

/** Backwards-compatible guest bootstrap (defaults to dark). */
export const THEME_BOOTSTRAP_SCRIPT = themeBootstrapScript();

export function themeCookieValue(value: string): string {
  return `${THEME_COOKIE}=${encodeURIComponent(value)}; path=/; max-age=${60 * 60 * 24 * 365}; SameSite=Lax`;
}
