export type PdfTextLine = { text: string; size?: number; bold?: boolean; gap?: number };

function escapePdfText(value: string): string {
  // Built-in Helvetica uses WinAnsi; replace unsupported glyphs rather than corrupting the PDF.
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7E]/g, "?")
    .replace(/([\\()])/g, "\\$1");
}

function jpegDimensions(bytes: Buffer): { width: number; height: number } | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < bytes.length) {
    if (bytes[i] !== 0xff) { i++; continue; }
    const marker = bytes[i + 1]!;
    i += 2;
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    const length = bytes.readUInt16BE(i);
    if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker)) {
      return { height: bytes.readUInt16BE(i + 3), width: bytes.readUInt16BE(i + 5) };
    }
    i += length;
  }
  return null;
}

/** Creates a compact standards-compliant PDF and can embed a validated, server-fetched JPEG logo. */
export function createPdf(lines: PdfTextLine[], meta: { title: string; author?: string; logoJpeg?: Buffer } = { title: "AVALON document" }): Buffer {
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
    const maxChars = Math.max(22, Math.floor((pageWidth - 2 * margin) / (size * 0.52)));
    const words = escapePdfText(line.text).split(/\s+/);
    const wrapped: string[] = [];
    let current = "";
    for (const word of words) {
      if (!word) continue;
      if (word.length > maxChars) {
        if (current) wrapped.push(current);
        current = "";
        for (let i = 0; i < word.length; i += maxChars) wrapped.push(word.slice(i, i + maxChars));
        continue;
      }
      const candidate = current ? `${current} ${word}` : word;
      if (candidate.length > maxChars) { wrapped.push(current); current = word; }
      else current = candidate;
    }
    if (current || !wrapped.length) wrapped.push(current);
    wrapped.forEach((text, index) => {
      const lineHeight = size + (index === wrapped.length - 1 ? gap : 2);
      if (cursor - lineHeight < margin) flushPage();
      content += `BT /${line.bold ? "F2" : "F1"} ${size} Tf ${margin} ${cursor} Td (${text}) Tj ET\n`;
      cursor -= lineHeight;
    });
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
  const dimensions = meta.logoJpeg ? jpegDimensions(meta.logoJpeg) : null;
  const logoId = dimensions && dimensions.width > 0 && dimensions.height > 0
    ? addObject(`<< /Type /XObject /Subtype /Image /Width ${dimensions.width} /Height ${dimensions.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${meta.logoJpeg!.length} >>\nstream\n${meta.logoJpeg!.toString("latin1")}\nendstream`)
    : null;
  const pageIds: number[] = [];
  for (const pageContent of pages) {
    // Repeated, restrained metallic watermark on each A4 page; kept behind document copy.
    const watermark = "q 0.96 0.93 0.84 rg BT /F2 40 Tf 0.707 0.707 -0.707 0.707 165 390 Tm (AVALON) Tj ET Q\n";
    const logoScale = dimensions ? Math.min(128 / dimensions.width, 46 / dimensions.height) : 0;
    const logoDraw = logoId && dimensions ? `q ${Math.round(dimensions.width * logoScale)} 0 0 ${Math.round(dimensions.height * logoScale)} ${pageWidth - margin - Math.round(dimensions.width * logoScale)} ${pageHeight - margin - Math.round(dimensions.height * logoScale)} cm /Logo Do Q\n` : "";
    const stream = Buffer.from(watermark + logoDraw + pageContent, "latin1");
    const contentId = addObject(`<< /Length ${stream.length} >>\nstream\n${stream.toString("latin1")}\nendstream`);
    const xObjectResource = logoId ? ` /XObject << /Logo ${logoId} 0 R >>` : "";
    const pageId = addObject(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R >>${xObjectResource} >> /Contents ${contentId} 0 R >>`);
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
