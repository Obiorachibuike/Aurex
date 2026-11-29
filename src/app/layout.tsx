import type { Metadata, Viewport } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import { ThemeToaster } from "@/components/theme/theme-toaster";
import { env } from "@/lib/env";
import { THEME_BOOTSTRAP_SCRIPT } from "@/lib/theme";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(env.appUrl),
  title: { default: "AUREX — Phone Replacement Parts & Components | Built for Performance", template: "%s | AUREX" },
  description: "Tested mobile phone replacement parts and electronic components — screens, batteries, charging ports, cameras and more. Fast delivery across Nigeria, retail and wholesale.",
  applicationName: "AUREX",
  openGraph: { type: "website", siteName: "AUREX", locale: "en_NG", title: "AUREX — Built for Performance", description: "Tested phone replacement parts and electronic components, delivered across Nigeria." },
  twitter: { card: "summary_large_image" },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = { themeColor: "#080808", colorScheme: "light dark", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-NG" className={`${GeistSans.variable} ${GeistMono.variable}`} data-theme="system" data-theme-resolved="dark" suppressHydrationWarning>
      <body className="min-h-dvh">
        {/* Applies the saved Light/Dark/System preference before first paint (no theme flash). */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP_SCRIPT }} />
        {children}
        <ThemeToaster />
      </body>
    </html>
  );
}
