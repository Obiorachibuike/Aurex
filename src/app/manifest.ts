import type { MetadataRoute } from "next";
import { BRAND, BRAND_COLORS, BRAND_DESCRIPTION } from "@/lib/brand";
import { getSetting } from "@/services/settings";

export default async function manifest(): Promise<MetadataRoute.Manifest> {
  const store = await getSetting("store").catch(() => null);
  const logo = store?.logoUrl || "/avalon-mark.svg";
  const logoType = /\.svg(?:$|[?#])/i.test(logo) ? "image/svg+xml" : /\.webp(?:$|[?#])/i.test(logo) ? "image/webp" : /\.jpe?g(?:$|[?#])/i.test(logo) ? "image/jpeg" : "image/png";
  return {
    name: `${BRAND.name} — ${BRAND.descriptor}`,
    short_name: BRAND.name,
    description: BRAND_DESCRIPTION,
    start_url: "/",
    display: "standalone",
    background_color: BRAND_COLORS.black,
    theme_color: BRAND_COLORS.black,
    icons: [
      { src: logo, sizes: "any", type: logoType, purpose: "any" },
      { src: logo, sizes: "512x512", type: logoType, purpose: "maskable" },
    ],
  };
}