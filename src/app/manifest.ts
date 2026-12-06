import type { MetadataRoute } from "next";
import { BRAND, BRAND_COLORS, BRAND_DESCRIPTION } from "@/lib/brand";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: `${BRAND.name} — ${BRAND.descriptor}`,
    short_name: BRAND.name,
    description: BRAND_DESCRIPTION,
    start_url: "/",
    display: "standalone",
    background_color: BRAND_COLORS.black,
    theme_color: BRAND_COLORS.black,
    icons: [
      { src: "/avalon-mark.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
      { src: "/avalon-mark.svg", sizes: "512x512", type: "image/svg+xml", purpose: "maskable" },
    ],
  };
}