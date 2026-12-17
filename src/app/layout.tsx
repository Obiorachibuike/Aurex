import type { Metadata, Viewport } from "next";
import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import { ThemeProvider } from "@/components/theme/theme-provider";
import { ThemeToaster } from "@/components/theme/theme-toaster";
import { BRAND, BRAND_DESCRIPTION, BRAND_TITLE } from "@/lib/brand";
import { getCurrentUser } from "@/lib/auth/session";
import { env } from "@/lib/env";
import { getRegionalContext } from "@/services/regional";
import { themeBootstrapScript } from "@/lib/theme";
import { getSetting } from "@/services/settings";
import { cloudinaryLogoVariant } from "@/lib/branding";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  const store = await getSetting("store").catch(() => null);
  const fallbackIcon = "/avalon-mark.svg";
  const icon16 = cloudinaryLogoVariant(store?.logoUrl, 16) ?? fallbackIcon;
  const icon32 = cloudinaryLogoVariant(store?.logoUrl, 32) ?? fallbackIcon;
  const icon180 = cloudinaryLogoVariant(store?.logoUrl, 180) ?? fallbackIcon;
  return {
  metadataBase: new URL(env.appUrl),
  title: { default: BRAND_TITLE, template: `%s | ${BRAND.name}` },
  description: BRAND_DESCRIPTION,
  applicationName: BRAND.name,
  icons: { icon: [{ url: icon16, sizes: "16x16" }, { url: icon32, sizes: "32x32" }], shortcut: icon32, apple: [{ url: icon180, sizes: "180x180" }] },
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
}

export const viewport: Viewport = { themeColor: BRAND.themeColor, colorScheme: "light dark", width: "device-width", initialScale: 1 };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  let locale = "en-NG";
  let direction: "ltr" | "rtl" = "ltr";
  let accountTheme: Awaited<ReturnType<typeof getCurrentUser>> = null;
  try {
    const [regional, user] = await Promise.all([getRegionalContext(), getCurrentUser()]);
    locale = regional.locale === "en" ? "en-NG" : regional.locale;
    direction = regional.direction;
    accountTheme = user;
  } catch {
    // The safe default keeps the application renderable during build/configuration failures.
  }
  const preference = accountTheme?.themePreference ?? "dark";
  const initialResolved = preference === "light" ? "light" : "dark";
  return (
    <html
      lang={locale}
      dir={direction}
      className={`${GeistSans.variable} ${GeistMono.variable}`}
      data-theme={preference}
      data-theme-resolved={initialResolved}
      suppressHydrationWarning
    >
      <head>
        {/* Applies the saved Light/Dark/System preference before first paint (no theme flash). */}
        <script dangerouslySetInnerHTML={{ __html: themeBootstrapScript(accountTheme?.themePreference) }} />
      </head>
      <body className="min-h-dvh">
        <ThemeProvider accountPreference={accountTheme?.themePreference ?? null}>
          {children}
          <ThemeToaster />
        </ThemeProvider>
      </body>
    </html>
  );
}
