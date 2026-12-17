export type PdfTextLine = { text: string; size?: number; bold?: boolean; gap?: number };

function escapePdfText(value: string): string {
  // Built-in Helvetica uses WinAnsi; replace unsupported glyphs rather than corrupting the PDF.
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7E]/g, "?")
    .replace(/([\\()])/g, "\\$1");
}

/** Creates a small, standards-compliant PDF without adding a heavy runtime dependency. */
export function createPdf(lines: PdfTextLine[], meta: { title: string; author?: string } = { title: "AVALON document" }): Buffer {
  const pageWidth = 595;
  const pageHeight = 842;
  const margin = 48;
  const pages: string[] = [];
  let cursor = pageHeight - margin;
  let content = "";
  const flushPage = () => {
    pages.push(content);
    content = "";
    cursor = pageHeight - margin;
  };
  for (const line of lines) {
    const size = line.size ?? 10;
    const gap = line.gap ?? 4;
    const lineHeight = size + gap;
    if (cursor - lineHeight < margin) flushPage();
    const y = cursor;
    content += `BT /${line.bold ? "F2" : "F1"} ${size} Tf ${margin} ${y} Td (${escapePdfText(line.text).slice(0, 180)}) Tj ET\n`;
    cursor -= lineHeight;
  }
  if (!content && !pages.length) content = "BT /F1 10 Tf 48 794 Td (AVALON document) Tj ET\n";
  if (content) pages.push(content);

  const objects: string[] = [];
  const addObject = (body: string) => {
    objects.push(body);
    return objects.length;
  };
  const catalogId = addObject("");
  const pagesId = addObject("");
  const fontRegularId = addObject("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  const fontBoldId = addObject("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>");
  const infoId = addObject(`<< /Title (${escapePdfText(meta.title).slice(0, 120)}) /Author (${escapePdfText(meta.author ?? "AVALON")}) /Producer (AVALON) >>`);
  const pageIds: number[] = [];
  for (const pageContent of pages) {
    // Repeated, restrained metallic watermark on each A4 page; kept behind document copy.
    const watermark = "q 0.96 0.93 0.84 rg BT /F2 40 Tf 0.707 0.707 -0.707 0.707 165 390 Tm (AVALON) Tj ET Q\\n";
    const stream = Buffer.from(watermark + pageContent, "latin1");
    const contentId = addObject(`<< /Length ${stream.length} >>\nstream\n${pageContent}endstream`);
    const pageId = addObject(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R >> >> /Contents ${contentId} 0 R >>`);
    pageIds.push(pageId);
  }
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`;

  let pdf = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  const offsets: number[] = [0];
  for (const [index, body] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf, "latin1"));
    pdf += `${index + 1} 0 obj\n${body}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf, "latin1");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i++) pdf += `${String(offsets[i]).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(pdf, "latin1");
}

export function htmlEscape(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}
