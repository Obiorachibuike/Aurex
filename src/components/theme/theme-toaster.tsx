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
        style: theme === "light" ? { background: "#FFFFFF", border: "1px solid #E2E2DD", color: "#171717" } : { background: "#171717", border: "1px solid #2C2C2C", color: "#FFFFFF" },
        actionButtonStyle: { background: "#D4AF37", color: "#000000", fontWeight: 600 },
      }}
    />
  );
}
