"use client";

import { useEffect, useState } from "react";
import { Toaster } from "sonner";
import type { ResolvedTheme } from "@/lib/theme";

/** Toasts that follow the resolved theme (light/dark) instead of always rendering dark. */
export function ThemeToaster() {
  const [theme, setTheme] = useState<ResolvedTheme>(() => (typeof document !== "undefined" && document.documentElement.dataset.themeResolved === "light" ? "light" : "dark"));

  useEffect(() => {
    const sync = () => setTheme(document.documentElement.dataset.themeResolved === "light" ? "light" : "dark");
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme-resolved"] });
    window.addEventListener("aurex:theme", sync);
    return () => {
      observer.disconnect();
      window.removeEventListener("aurex:theme", sync);
    };
  }, []);

  return (
    <Toaster
      theme={theme}
      position="top-center"
      toastOptions={{
        style: theme === "light" ? { background: "#ffffff", border: "1px solid #e3e3de", color: "#161616" } : { background: "#181818", border: "1px solid #292929", color: "#fff" },
        actionButtonStyle: { background: "#D6A64C", color: "#080808", fontWeight: 600 },
      }}
    />
  );
}
