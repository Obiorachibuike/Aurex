import type { NextConfig } from "next";

const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" },
];

// Preview/iframe embedding is only relaxed when explicitly requested (never set this in production).
const allowEmbed = process.env.ALLOW_IFRAME_EMBED === "true";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  reactStrictMode: true,
  serverExternalPackages: ["pg"],
  // Fonts and watermark are read from disk when a catalogue image is rendered.
  outputFileTracingIncludes: {
    "/api/admin/catalogue-image": ["./assets/catalogue/**/*"],
    "/api/admin/catalogue-image/source": ["./data/catalogue-research/progress.csv", "./data/catalogue-sources/**/*"],
    "/admin/products/images": ["./assets/catalogue/**/*", "./data/catalogue-research/*", "./data/catalogue-sources/**/*"],
  },
  // Pages only check these folders at build time; bundling them would pass the server function size limit.
  outputFileTracingExcludes: { "/*": ["./public/**/*", "./.cache/**/*", "./tests/**/*", "./docs/**/*"] },
  allowedDevOrigins: ["*.e2b.app"],
  images: {
    formats: ["image/avif", "image/webp"],
    remotePatterns: [{ protocol: "https", hostname: "res.cloudinary.com" }],
  },
  experimental: {
    serverActions: {
      bodySizeLimit: "6mb",
      allowedOrigins: process.env.SERVER_ACTION_ALLOWED_ORIGINS?.split(",").map((s) => s.trim()).filter(Boolean),
    },
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders.filter((h) => !(allowEmbed && h.key === "X-Frame-Options")),
      },
    ];
  },
  async redirects() {
    return [
      { source: "/shipping", destination: "/policies/shipping", permanent: true },
      { source: "/returns", destination: "/policies/returns", permanent: true },
      { source: "/warranty", destination: "/policies/warranty", permanent: true },
      { source: "/privacy", destination: "/policies/privacy", permanent: true },
      { source: "/terms", destination: "/policies/terms", permanent: true },
    ];
  },
};

export default nextConfig;
