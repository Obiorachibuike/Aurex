"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { saveThemeAction } from "@/actions/theme";
import {
  THEME_COOKIE,
  THEME_STORAGE_KEY,
  parseThemePreference,
  resolveTheme,
  themeCookieValue,
  type ResolvedTheme,
  type ThemePreference,
} from "@/lib/theme";

type ThemeContextValue = {
  preference: ThemePreference;
  resolved: ResolvedTheme;
  setTheme: (preference: ThemePreference) => void;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

function readStoredPreference(): ThemePreference {
  const fromRoot = document.documentElement.dataset.theme;
  if (fromRoot === "light" || fromRoot === "dark" || fromRoot === "system") return fromRoot;
  try {
    return parseThemePreference(localStorage.getItem(THEME_STORAGE_KEY));
  } catch {
    return "dark";
  }
}

function applyTheme(preference: ThemePreference): ResolvedTheme {
  const resolved = resolveTheme(preference, window.matchMedia("(prefers-color-scheme: dark)").matches);
  const root = document.documentElement;
  root.dataset.theme = preference;
  root.dataset.themeResolved = resolved;
  root.style.colorScheme = resolved;
  return resolved;
}

/**
 * Single application-wide theme owner. The early bootstrap script in the root
 * layout handles first paint; this provider keeps every theme control, browser
 * tab, the OS preference and the signed-in account in sync afterwards.
 */
export function ThemeProvider({
  children,
  accountPreference,
}: {
  children: ReactNode;
  accountPreference?: ThemePreference | null;
}) {
  const [preference, setPreference] = useState<ThemePreference>(accountPreference ?? "dark");
  const [resolved, setResolved] = useState<ResolvedTheme>(() =>
    accountPreference === "light" ? "light" : accountPreference === "dark" ? "dark" : "dark",
  );

  const persistLocal = useCallback((next: ThemePreference) => {
    document.cookie = themeCookieValue(next);
    try {
      localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      /* storage unavailable — cookie persistence still works */
    }
  }, []);

  const setTheme = useCallback(
    (next: ThemePreference) => {
      setPreference(next);
      setResolved(applyTheme(next));
      persistLocal(next);
      window.dispatchEvent(new CustomEvent("aurex:theme", { detail: { preference: next } }));
      void saveThemeAction(next);
    },
    [persistLocal],
  );

  useEffect(() => {
    const initial = accountPreference ?? readStoredPreference();
    // The bootstrap script has already selected the actual first-paint theme.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional client/localStorage/account hydration
    setPreference(initial);
    setResolved(applyTheme(initial));
    if (accountPreference) persistLocal(initial);

    const onChange = (event: Event) => {
      const next = (event as CustomEvent<{ preference?: ThemePreference }>).detail?.preference;
      if (next !== "light" && next !== "dark" && next !== "system") return;
      setPreference(next);
      setResolved(resolveTheme(next, window.matchMedia("(prefers-color-scheme: dark)").matches));
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== THEME_STORAGE_KEY) return;
      const next = parseThemePreference(event.newValue);
      setPreference(next);
      setResolved(applyTheme(next));
      document.cookie = themeCookieValue(next);
    };
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const onSystem = () => {
      const current = readStoredPreference();
      if (current === "system") setResolved(applyTheme("system"));
    };
    window.addEventListener("aurex:theme", onChange);
    window.addEventListener("storage", onStorage);
    media.addEventListener("change", onSystem);
    return () => {
      window.removeEventListener("aurex:theme", onChange);
      window.removeEventListener("storage", onStorage);
      media.removeEventListener("change", onSystem);
    };
  }, [accountPreference, persistLocal]);

  const value = useMemo(() => ({ preference, resolved, setTheme }), [preference, resolved, setTheme]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) {
    // Components remain renderable in isolation (tests/storybook) without a provider.
    return {
      preference: "dark",
      resolved: "dark",
      setTheme: () => undefined,
    };
  }
  return context;
}

export { THEME_COOKIE };
