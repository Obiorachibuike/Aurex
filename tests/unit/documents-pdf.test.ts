import { describe, expect, it } from "vitest";
import { createPdf } from "@/services/documents/pdf";

// Minimal SOF0 JPEG header (1x1 RGB) used to exercise the embedded-image XObject path.
const tinyJpeg = Buffer.from([0xff,0xd8,0xff,0xc0,0x00,0x11,0x08,0x00,0x01,0x00,0x01,0x03,0x01,0x11,0x00,0x02,0x11,0x00,0x03,0x11,0x00,0xff,0xd9]);

describe("invoice PDF rendering", () => {
  it("creates valid PDF pages with a repeated AVALON watermark", () => {
    const pdf = createPdf(Array.from({ length: 100 }, (_, i) => ({ text: `Invoice line ${i}` })), { title: "Long invoice" });
    const raw = pdf.toString("latin1");
    expect(raw.startsWith("%PDF-1.4")).toBe(true);
    expect(raw).toMatch(/\/Count [2-9]/);
    expect(raw.match(/\(AVALON\) Tj/g)?.length).toBeGreaterThan(1);
  });

  it("wraps long descriptions instead of truncating them", () => {
    const description = "LongDescription".repeat(30);
    const raw = createPdf([{ text: description }]).toString("latin1");
    expect(raw).toContain(description.slice(-25));
  });

  it("embeds the supplied validated JPEG as a PDF image and draws it in the header", () => {
    const pdf = createPdf([{ text: "Tax invoice" }], { title: "AVL-000001", logoJpeg: tinyJpeg });
    const raw = pdf.toString("latin1");
    expect(raw).toContain("/Subtype /Image /Width 1 /Height 1");
    expect(raw).toContain("/Logo Do");
  });
});
