import { readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { METALLIC_VARIANTS, MetallicText } from "@/components/ui/metallic-text";

describe("MetallicText", () => {
  it("exposes every metallic variant as an independent reusable class", () => {
    expect(METALLIC_VARIANTS).toEqual([
      "metallic-gold",
      "metallic-linear",
      "metallic-radial",
      "metallic-shimmer",
      "metallic-liquid",
      "metallic-glow",
      "metallic-pulse",
      "metallic-sweep",
      "metallic-3d",
      "metallic-aurora",
    ]);
    const css = readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");
    for (const variant of METALLIC_VARIANTS) {
      expect(css).toContain(`.${variant} {`);
      expect(renderToStaticMarkup(createElement(MetallicText, { variant }, "AVALON"))).toContain(`metallic-text ${variant}`);
    }
  });

  it("renders semantic HTML, accessibility attributes and configurable CSS variables", () => {
    const html = renderToStaticMarkup(
      createElement(
        MetallicText,
        {
          as: "h1",
          variant: "metallic-radial",
          animationSpeed: 12,
          glowIntensity: 0.55,
          gradientDirection: 135,
          gradientPosition: "25% 30%",
          gradientSize: "140% 120%",
          id: "hero-title",
          "aria-label": "AVALON premium technology",
        },
        "AVALON",
      ),
    );
    expect(html).toContain("<h1");
    expect(html).toContain('id="hero-title"');
    expect(html).toContain('aria-label="AVALON premium technology"');
    expect(html).toContain('data-metallic-variant="metallic-radial"');
    expect(html).toContain("--metallic-duration:12s");
    expect(html).toContain("--metallic-glow:0.55");
    expect(html).toContain("--metallic-angle:135deg");
    expect(html).toContain("--metallic-radial-position:25% 30%");
    expect(html).toContain("--metallic-radial-size:140% 120%");
    expect(html).toContain(">AVALON</h1>");
  });

  it("forwards element-specific props when rendered as a link", () => {
    const html = renderToStaticMarkup(createElement(MetallicText, { as: "a", href: "/products", variant: "metallic-gold" }, "Shop premium parts"));
    expect(html).toContain("<a");
    expect(html).toContain('href="/products"');
    expect(html).toContain("Shop premium parts");
  });

  it("supports static mode without changing the element's text content", () => {
    const html = renderToStaticMarkup(createElement(MetallicText, { variant: "metallic-liquid", static: true }, "Premium Technology"));
    expect(html).toContain("metallic-static");
    expect(html).toContain('data-metallic-static="true"');
    expect(html).toContain("Premium Technology");
  });

  it("declares reduced-motion and forced-color fallbacks", () => {
    const css = readFileSync(path.join(process.cwd(), "src/app/globals.css"), "utf8");
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css).toContain("@media (forced-colors: active)");
    expect(css).toMatch(/prefers-reduced-motion: reduce\)\s*\{\s*\.metallic-text\s*\{\s*animation: none !important;/);
    expect(css).toContain("background-clip: text");
    expect(css).toContain("-webkit-background-clip: text");
  });
});