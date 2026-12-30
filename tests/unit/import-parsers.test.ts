import { deflateRawSync, deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { MAX_IMPORT_ROWS, parseImportBuffer, sanitizeCellText } from "@/services/product-import-parsers";

/** Builds a minimal valid PKZIP buffer from filename -> uncompressed Buffer entries. */
function makeZip(files: Record<string, string | Buffer>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;
  const entries = Object.entries(files);

  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, "utf8");
    const uncomp = typeof content === "string" ? Buffer.from(content, "utf8") : content;
    const comp = deflateRawSync(uncomp);

    const local = Buffer.alloc(30 + nameBuf.length + comp.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt32LE(0, 14); // crc32 (not required by reader)
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(uncomp.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    nameBuf.copy(local, 30);
    comp.copy(local, 30 + nameBuf.length);

    const cd = Buffer.alloc(46 + nameBuf.length);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(uncomp.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    nameBuf.copy(cd, 46);

    localParts.push(local);
    cdParts.push(cd);
    offset += local.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

describe("multi-format bulk import parsers", () => {
  it("neutralizes spreadsheet formula injection while keeping negative numbers and phone numbers intact", () => {
    expect(sanitizeCellText("=CMD|' /C calc'!A0")).toBe("CMD|' /C calc'!A0");
    expect(sanitizeCellText("@SUM(A1:A5)")).toBe("SUM(A1:A5)");
    expect(sanitizeCellText("+2348031234567")).toBe("+2348031234567");
    expect(sanitizeCellText("-15")).toBe("-15");
  });

  it("parses UTF-8 BOM CSV with quoted commas and semicolon CSV", () => {
    const csv =
      '\uFEFFname,sku,category,retailPrice,stock\n"iPhone 13 Display, Soft OLED",AUR-IP13-OLED,Screens & Displays,48500,12\n';
    const res = parseImportBuffer("products.csv", Buffer.from(csv, "utf8"));
    expect(res.format).toBe("csv");
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0]!.data).toMatchObject({
      name: "iPhone 13 Display, Soft OLED",
      sku: "AUR-IP13-OLED",
      retailPrice: "48500",
      stock: "12",
    });

    const semi = "name;sku;retailPrice\nGalaxy A15 Battery;AUR-BAT-A15;14000\n";
    const res2 = parseImportBuffer("eu.csv", Buffer.from(semi, "utf8"));
    expect(res2.rows[0]!.data.sku).toBe("AUR-BAT-A15");
  });

  it("accepts a 9,094-row import file and enforces the raised row limit at its boundary", () => {
    const makeCsv = (count: number) =>
      [
        "name,sku,retailPrice",
        ...Array.from({ length: count }, (_, i) => `Item ${i + 1},AUR-${i + 1},1000`),
      ].join("\n");

    expect(MAX_IMPORT_ROWS).toBeGreaterThanOrEqual(9_094);
    const accepted = parseImportBuffer("catalog-9094.csv", Buffer.from(makeCsv(9_094), "utf8"));
    expect(accepted.rows).toHaveLength(9_094);
    expect(accepted.rows[9_093]!.data).toMatchObject({ name: "Item 9094", sku: "AUR-9094" });

    let caught: unknown;
    try {
      parseImportBuffer("catalog-too-large.csv", Buffer.from(makeCsv(MAX_IMPORT_ROWS + 1), "utf8"));
    } catch (e) {
      caught = e;
    }
    expect(caught).toMatchObject({ code: "IMPORT_TOO_MANY_ROWS" });
    expect((caught as Error).message).toContain(`${(MAX_IMPORT_ROWS + 1).toLocaleString()} rows`);
    expect((caught as Error).message).toContain(`${MAX_IMPORT_ROWS.toLocaleString()}-row`);
  });

  it("parses binary OpenXML .xlsx workbooks with sharedStrings, sparse cells, and blocks XXE", () => {
    const xlsx = makeZip({
      "xl/sharedStrings.xml":
        '<?xml version="1.0"?><sst><si><t>name</t></si><si><t>sku</t></si><si><t>retailPrice</t></si><si><t>Tecno Camon 20 Screen</t></si><si><t>AUR-TEC-C20</t></si></sst>',
      "xl/worksheets/sheet1.xml":
        '<?xml version="1.0"?><worksheet><sheetData>' +
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="s"><v>2</v></c></row>' +
        '<row r="2"><c r="A2" t="s"><v>3</v></c><c r="B2" t="s"><v>4</v></c><c r="C2"><v>24500</v></c></row>' +
        "</sheetData></worksheet>",
    });
    const parsed = parseImportBuffer("catalog.xlsx", xlsx);
    expect(parsed.format).toBe("xlsx");
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]!.data).toEqual({
      name: "Tecno Camon 20 Screen",
      sku: "AUR-TEC-C20",
      retailPrice: "24500",
    });

    const xxeZip = makeZip({
      "xl/worksheets/sheet1.xml": '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><worksheet/>',
    });
    expect(() => parseImportBuffer("evil.xlsx", xxeZip)).toThrowError(/disallowed/i);
  });

  it("parses SpreadsheetML .xls and JSON arrays/objects safely", () => {
    const xlsXml =
      '<Workbook><Worksheet><Table>' +
      "<Row><Cell><Data>name</Data></Cell><Cell><Data>sku</Data></Cell><Cell><Data>retailPrice</Data></Cell></Row>" +
      "<Row><Cell><Data>Infinix Note 30 Charging Port</Data></Cell><Cell><Data>AUR-INF-N30-CHG</Data></Cell><Cell><Data>6500</Data></Cell></Row>" +
      "</Table></Worksheet></Workbook>";
    const xlsRes = parseImportBuffer("legacy.xls", Buffer.from(xlsXml, "utf8"));
    expect(xlsRes.format).toBe("xls");
    expect(xlsRes.rows[0]!.data.sku).toBe("AUR-INF-N30-CHG");

    const json = JSON.stringify({
      products: [
        {
          name: "USB-C Cable",
          category: "Accessories",
          variants: [
            { sku: "AUR-CBL-1M", variantName: "1m", retailPrice: 3000, stock: 40 },
            { sku: "AUR-CBL-2M", variantName: "2m", retailPrice: 4500, stock: 25 },
          ],
        },
      ],
    });
    const jsonRes = parseImportBuffer("items.json", Buffer.from(json, "utf8"));
    expect(jsonRes.rows).toHaveLength(2);
    expect(jsonRes.rows[1]!.data.sku).toBe("AUR-CBL-2M");
  });

  it("parses structured .txt key-value blocks, .docx Word tables, and FlateDecode .pdf streams", () => {
    const kvTxt = [
      "Name: iPhone 14 Pro Battery",
      "SKU: AUR-BAT-IP14P",
      "Category: Batteries",
      "RetailPrice: 28000",
      "Stock: 15",
      "",
      "Name: iPhone 14 Pro Ear Speaker",
      "SKU: AUR-SPK-IP14P",
      "Category: Audio Parts",
      "RetailPrice: 9500",
      "Stock: 8",
    ].join("\n");
    const txtRes = parseImportBuffer("stock.txt", Buffer.from(kvTxt, "utf8"));
    expect(txtRes.rows).toHaveLength(2);
    expect(txtRes.rows[0]!.data.SKU).toBe("AUR-BAT-IP14P");

    const docx = makeZip({
      "word/document.xml":
        "<w:document><w:body><w:tbl>" +
        "<w:tr><w:tc><w:t>name</w:t></w:tc><w:tc><w:t>sku</w:t></w:tc><w:tc><w:t>retailPrice</w:t></w:tc></w:tr>" +
        "<w:tr><w:tc><w:t>B7000 Frame Adhesive</w:t></w:tc><w:tc><w:t>AUR-ADH-B7000</w:t></w:tc><w:tc><w:t>2500</w:t></w:tc></w:tr>" +
        "</w:tbl></w:body></w:document>",
    });
    const docxRes = parseImportBuffer("sheet.docx", docx);
    expect(docxRes.format).toBe("docx");
    expect(docxRes.rows[0]!.data.sku).toBe("AUR-ADH-B7000");

    // Minimal valid PDF with a FlateDecode content stream
    const pdfStreamText =
      "BT\n0 -14 Td\n(name | sku | category | retailPrice | stock) Tj\n0 -14 Td\n(Precision Screwdriver Kit | AUR-TOOL-24 | Repair Tools | 8500 | 30) Tj\nET";
    const deflated = deflateSync(Buffer.from(pdfStreamText, "latin1"));
    const pdfBuf = Buffer.concat([
      Buffer.from("%PDF-1.4\n1 0 obj\n<< /Filter /FlateDecode /Length " + deflated.length + " >>\nstream\n", "latin1"),
      deflated,
      Buffer.from("\nendstream\nendobj\n%%EOF", "latin1"),
    ]);
    const pdfRes = parseImportBuffer("pricelist.pdf", pdfBuf);
    expect(pdfRes.format).toBe("pdf");
    expect(pdfRes.rows[0]!.data.sku).toBe("AUR-TOOL-24");

    // Image-only / empty PDF is rejected with IMPORT_PDF_UNSTRUCTURED
    const emptyPdf = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF", "latin1");
    expect(() => parseImportBuffer("scan.pdf", emptyPdf)).toThrowError(/No machine-readable product table/i);
  });
});
