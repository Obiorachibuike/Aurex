import type { Metadata, Viewport } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import { ThemeToaster } from "@/components/theme/theme-toaster";
import { BRAND, BRAND_DESCRIPTION, BRAND_TITLE } from "@/lib/brand";
import { env } from "@/lib/env";
import { getRegionalContext } from "@/services/regional";
import { THEME_BOOTSTRAP_SCRIPT } from "@/lib/theme";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(env.appUrl),
  title: { default: BRAND_TITLE, template: `%s | ${BRAND.name}` },
  description: BRAND_DESCRIPTION,
  applicationName: BRAND.name,
  authors: [{ name: BRAND.company }],
  creator: BRAND.company,
  publisher: BRAND.company,
  keywords: ["AVALON", "commerce platform", "retail management", "point of sale", "inventory", "Nigeria", "Paystack", "Flutterwave"],
  openGraph: {
    type: "website",
    siteName: BRAND.name,
    locale: "en_NG",
    title: BRAND_TITLE,
    description: "One premium platform for storefront, POS, inventory, orders, payments, customers and reporting.",
    images: [{ url: "/avalon-mark.svg", width: 512, height: 512, alt: "AVALON monogram" }],
  },
  twitter: { card: "summary_large_image", title: BRAND.name, description: BRAND_DESCRIPTION },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = { themeColor: BRAND.themeColor, colorScheme: "light dark", width: "device-width", initialScale: 1 };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  let locale = "en-NG";
  let direction: "ltr" | "rtl" = "ltr";
  try {
    const regional = await getRegionalContext();
    locale = regional.locale === "en" ? "en-NG" : regional.locale;
    direction = regional.direction;
  } catch {
    // The safe default keeps the application renderable during build/configuration failures.
  }
  return (
    <html lang={locale} dir={direction} className={`${GeistSans.variable} ${GeistMono.variable}`} data-theme="system" data-theme-resolved="dark" suppressHydrationWarning>
      <body className="min-h-dvh">
        {/* Applies the saved Light/Dark/System preference before first paint (no theme flash). */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOTSTRAP_SCRIPT }} />
        {children}
        <ThemeToaster />
      </body>
    </html>
  );
}
