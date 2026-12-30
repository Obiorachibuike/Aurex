import { inflateRawSync, inflateSync } from "node:zlib";
import { ImportValidationError } from "@/lib/errors";
import { MAX_IMPORT_ROWS } from "@/lib/import-fields";

export { MAX_IMPORT_ROWS };
export const MAX_IMPORT_FILE_BYTES = 10 * 1024 * 1024; // 10 MB
export const MAX_UNCOMPRESSED_BYTES = 25 * 1024 * 1024; // 25 MB zip-bomb ceiling

export type SupportedImportFormat = "csv" | "xlsx" | "xls" | "json" | "txt" | "docx" | "doc" | "pdf";

export type ParsedImportSheet = {
  format: SupportedImportFormat;
  headers: string[];
  rows: { rowNumber: number; data: Record<string, string> }[];
  warnings: string[];
};

const FORMULA_PREFIX_RE = /^[=+\-@]/;

/** Neutralizes spreadsheet formula payloads while preserving legitimate negative numbers or phone numbers. */
export function sanitizeCellText(raw: unknown): string {
  if (raw === null || raw === undefined) return "";
  const str = String(raw).replace(/\u0000/g, "").trim();
  if (!str) return "";
  if (FORMULA_PREFIX_RE.test(str) && !/^[+-]?\d+(\.\d+)?$/.test(str) && !/^\+\d[\d\s()-]{6,}$/.test(str)) {
    return str.replace(/^[=+\-@]+/, "").trim();
  }
  return str;
}

export function detectImportFormat(fileName: string, buffer: Buffer): SupportedImportFormat {
  const ext = fileName.toLowerCase().split(".").pop() ?? "";
  if (ext === "csv") return "csv";
  if (ext === "tsv" || ext === "txt") return "txt";
  if (ext === "json") return "json";
  if (ext === "xlsx") return "xlsx";
  if (ext === "xls") return "xls";
  if (ext === "docx") return "docx";
  if (ext === "doc") return "doc";
  if (ext === "pdf") return "pdf";

  // Fallback magic-byte sniffing
  if (buffer.subarray(0, 5).toString("ascii") === "%PDF-") return "pdf";
  if (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04) {
    return "xlsx";
  }
  if (buffer.length >= 8 && buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0) {
    return "xls";
  }
  const head = buffer.subarray(0, 64).toString("utf8").trimStart();
  if (head.startsWith("[") || head.startsWith("{")) return "json";
  throw new ImportValidationError(
    `Unsupported import file type ".${ext || "unknown"}".`,
    "IMPORT_UNSUPPORTED_FORMAT",
    400,
    undefined,
    {
      description: "Supported bulk import formats are CSV (.csv), Excel (.xlsx, .xls), JSON (.json), Structured Text (.txt), Word (.docx, .doc), and text-based PDF (.pdf).",
      action: "Save or export your product sheet as .csv, .xlsx, or .json and upload again.",
    },
  );
}

export function parseImportBuffer(fileName: string, buffer: Buffer): ParsedImportSheet {
  if (!buffer || buffer.length === 0) {
    throw new ImportValidationError("The uploaded file is empty.", "IMPORT_FILE_EMPTY", 400, undefined, {
      action: "Upload a non-empty product file containing at least a header row and one product row.",
    });
  }
  if (buffer.length > MAX_IMPORT_FILE_BYTES) {
    throw new ImportValidationError(
      `File exceeds the 10 MB maximum upload limit (${(buffer.length / (1024 * 1024)).toFixed(1)} MB).`,
      "IMPORT_FILE_TOO_LARGE",
      413,
      undefined,
      {
        action: `Split large catalogs into batches under 10 MB (up to ${MAX_IMPORT_ROWS.toLocaleString()} rows per batch).`,
      },
    );
  }

  const format = detectImportFormat(fileName, buffer);
  let parsed: ParsedImportSheet;
  switch (format) {
    case "csv":
      parsed = parseDelimitedSheet(buffer.toString("utf8"), "csv");
      break;
    case "json":
      parsed = parseJsonSheet(buffer.toString("utf8"));
      break;
    case "txt":
      parsed = parseStructuredTextSheet(buffer.toString("utf8"), "txt");
      break;
    case "xlsx":
      parsed = parseXlsxBuffer(buffer);
      break;
    case "xls":
      parsed = parseXlsBuffer(buffer);
      break;
    case "docx":
      parsed = parseDocxBuffer(buffer);
      break;
    case "doc":
      parsed = parseDocBuffer(buffer);
      break;
    case "pdf":
      parsed = parsePdfBuffer(buffer);
      break;
  }

  if (parsed.rows.length === 0) {
    throw new ImportValidationError(
      "No product rows were found in the uploaded file.",
      "IMPORT_NO_ROWS",
      400,
      undefined,
      {
        description: "The file was parsed, but it contained zero non-empty product rows.",
        action: "Verify the file includes a header row followed by at least one product row.",
      },
    );
  }
  if (parsed.rows.length > MAX_IMPORT_ROWS) {
    throw new ImportValidationError(
      `File contains ${parsed.rows.length.toLocaleString()} rows, exceeding the ${MAX_IMPORT_ROWS.toLocaleString()}-row per-batch limit.`,
      "IMPORT_TOO_MANY_ROWS",
      400,
      undefined,
      {
        action: `Split the file into batches of ${MAX_IMPORT_ROWS.toLocaleString()} rows or fewer.`,
      },
    );
  }
  return parsed;
}

/* ─────────────────────────── CSV / TSV / Delimited ─────────────────────────── */

function detectDelimiter(sample: string): string {
  const firstLine = sample.split(/\r?\n/).find((l) => l.trim().length > 0) ?? "";
  const counts: [string, number][] = [
    ["\t", (firstLine.match(/\t/g) ?? []).length],
    [",", (firstLine.match(/,/g) ?? []).length],
    [";", (firstLine.match(/;/g) ?? []).length],
    ["|", (firstLine.match(/\|/g) ?? []).length],
  ];
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0]![1] > 0 ? counts[0]![0] : ",";
}

export function parseCsvMatrix(rawText: string, explicitDelimiter?: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, "");
  const delimiter = explicitDelimiter ?? detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(sanitizeCellText(cell));
      cell = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(sanitizeCellText(cell));
      cell = "";
      if (row.some((v) => v !== "")) rows.push(row);
      row = [];
    } else {
      cell += ch;
    }
  }
  row.push(sanitizeCellText(cell));
  if (row.some((v) => v !== "")) rows.push(row);
  return rows;
}

function matrixToSheet(matrix: string[][], format: SupportedImportFormat, warnings: string[] = []): ParsedImportSheet {
  // Trim markdown outer pipe empty columns if pipe-delimited table (`| Name | SKU |`)
  const cleaned = matrix
    .map((r) => {
      if (r.length >= 3 && r[0] === "" && r[r.length - 1] === "") return r.slice(1, -1);
      return r;
    })
    .filter((r) => !r.every((c) => /^[-:]+$/.test(c) || c === ""));

  if (cleaned.length < 2) {
    return { format, headers: cleaned[0] ?? [], rows: [], warnings };
  }
  const rawHeaders = cleaned[0]!;
  const headers = rawHeaders.map((h, idx) => h || `column_${idx + 1}`);
  const rows = cleaned.slice(1).map((vals, i) => {
    const data: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      data[headers[c]!] = sanitizeCellText(vals[c] ?? "");
    }
    return { rowNumber: i + 2, data };
  });
  return { format, headers, rows, warnings };
}

function parseDelimitedSheet(text: string, format: SupportedImportFormat): ParsedImportSheet {
  return matrixToSheet(parseCsvMatrix(text), format);
}

/* ─────────────────────────────── JSON ─────────────────────────────── */

function stripDangerousKeys(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === "__proto__" || k === "constructor" || k === "prototype") continue;
    out[k] = v;
  }
  return out;
}

function parseJsonSheet(text: string): ParsedImportSheet {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new ImportValidationError(
      "The JSON file contains invalid syntax.",
      "IMPORT_INVALID_JSON",
      400,
      undefined,
      {
        description: "JSON.parse rejected the uploaded file.",
        action: "Validate the JSON structure (expected an array of product objects or { \"products\": [...] }).",
      },
    );
  }

  let list: unknown[] | null = null;
  if (Array.isArray(parsed)) {
    list = parsed;
  } else if (parsed && typeof parsed === "object") {
    const rec = parsed as Record<string, unknown>;
    for (const key of ["products", "items", "rows", "data"]) {
      if (Array.isArray(rec[key])) {
        list = rec[key] as unknown[];
        break;
      }
    }
  }
  if (!list) {
    throw new ImportValidationError(
      "JSON import must be an array of product objects or contain a 'products' array.",
      "IMPORT_JSON_SHAPE_INVALID",
      400,
      undefined,
      {
        action: "Wrap product objects in a top-level JSON array: [{ \"name\": \"...\", \"sku\": \"...\", \"retailPrice\": 15000 }].",
      },
    );
  }

  const headerSet = new Set<string>();
  const rows: { rowNumber: number; data: Record<string, string> }[] = [];

  list.forEach((entry, idx) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      headerSet.add("__invalid_entry");
      rows.push({ rowNumber: idx + 1, data: { __invalid_entry: "Row is not a JSON object" } });
      return;
    }
    const safe = stripDangerousKeys(entry as Record<string, unknown>);
    // Support nested variants array inside a JSON product object
    if (Array.isArray(safe.variants) && safe.variants.length > 0) {
      const { variants, ...parent } = safe;
      for (const v of variants) {
        if (!v || typeof v !== "object") continue;
        const merged = { ...parent, ...stripDangerousKeys(v as Record<string, unknown>) };
        const flat = flattenJsonRow(merged, headerSet);
        rows.push({ rowNumber: idx + 1, data: flat });
      }
    } else {
      const flat = flattenJsonRow(safe, headerSet);
      rows.push({ rowNumber: idx + 1, data: flat });
    }
  });

  return { format: "json", headers: [...headerSet], rows, warnings: [] };
}

function flattenJsonRow(obj: Record<string, unknown>, headerSet: Set<string>): Record<string, string> {
  const data: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    headerSet.add(k);
    if (Array.isArray(v)) {
      data[k] = sanitizeCellText(v.map((item) => (typeof item === "object" && item && "url" in item ? (item as { url: string }).url : String(item))).join(", "));
    } else if (v && typeof v === "object") {
      data[k] = sanitizeCellText(JSON.stringify(v));
    } else {
      data[k] = sanitizeCellText(v);
    }
  }
  return data;
}

/* ────────────────────── Structured Text (TXT / Key-Value) ────────────────────── */

function parseStructuredTextSheet(rawText: string, format: SupportedImportFormat, warnings: string[] = []): ParsedImportSheet {
  const text = rawText.replace(/^\uFEFF/, "").trim();
  if (!text) return { format, headers: [], rows: [], warnings };

  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const kvLineCount = lines.filter((l) => /^[A-Za-z][A-Za-z0-9 _/-]{1,32}\s*:\s*.+/.test(l.trim())).length;

  // Key: Value blocks separated by blank lines (or repeated first key)
  if (kvLineCount >= 2 && kvLineCount >= lines.length * 0.5) {
    const blocks = text.split(/\r?\n\s*\r?\n+/).map((b) => b.trim()).filter(Boolean);
    const headerSet = new Set<string>();
    const rows: { rowNumber: number; data: Record<string, string> }[] = [];
    blocks.forEach((block, idx) => {
      const data: Record<string, string> = {};
      for (const line of block.split(/\r?\n/)) {
        const m = line.match(/^([A-Za-z][A-Za-z0-9 _/-]{1,40})\s*:\s*(.*)$/);
        if (m) {
          const key = m[1]!.trim();
          headerSet.add(key);
          data[key] = sanitizeCellText(m[2]);
        }
      }
      if (Object.keys(data).length > 0) {
        rows.push({ rowNumber: idx + 1, data });
      }
    });
    return { format, headers: [...headerSet], rows, warnings };
  }

  return matrixToSheet(parseCsvMatrix(text), format, warnings);
}

/* ─────────────────── Safe ZIP Reader + XML Helpers (XLSX / DOCX) ─────────────────── */

function readZipEntries(buffer: Buffer): Map<string, Buffer> {
  // Locate End of Central Directory (EOCD) signature 0x06054b50
  let eocdOffset = -1;
  const minPos = Math.max(0, buffer.length - 65_557);
  for (let i = buffer.length - 22; i >= minPos; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new ImportValidationError(
      "File is not a valid OpenXML (.xlsx / .docx) archive.",
      "IMPORT_ARCHIVE_CORRUPT",
      400,
      undefined,
      { action: "Re-save the file from Excel or Word and upload again." },
    );
  }

  const totalEntries = buffer.readUInt16LE(eocdOffset + 10);
  if (totalEntries > 250) {
    throw new ImportValidationError("Archive contains too many internal entries.", "IMPORT_ARCHIVE_UNSAFE", 400);
  }
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  if (cdOffset + cdSize > buffer.length) {
    throw new ImportValidationError("Archive directory header is truncated.", "IMPORT_ARCHIVE_CORRUPT", 400);
  }

  const entries = new Map<string, Buffer>();
  let pos = cdOffset;
  let totalUncompressed = 0;

  for (let i = 0; i < totalEntries && pos + 46 <= buffer.length; i++) {
    if (buffer.readUInt32LE(pos) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(pos + 10);
    const compSize = buffer.readUInt32LE(pos + 20);
    const uncompSize = buffer.readUInt32LE(pos + 24);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const localHeaderOffset = buffer.readUInt32LE(pos + 42);
    const name = buffer.subarray(pos + 46, pos + 46 + nameLen).toString("utf8");
    pos += 46 + nameLen + extraLen + commentLen;

    if (name.includes("..") || name.startsWith("/")) {
      throw new ImportValidationError("Archive contains unsafe entry paths.", "IMPORT_ARCHIVE_UNSAFE", 400);
    }
    totalUncompressed += uncompSize;
    if (totalUncompressed > MAX_UNCOMPRESSED_BYTES) {
      throw new ImportValidationError("Uncompressed spreadsheet size exceeds safety limit (25 MB).", "IMPORT_ARCHIVE_UNSAFE", 413);
    }
    if (name.endsWith("/")) continue;

    if (localHeaderOffset + 30 > buffer.length || buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50) {
      continue;
    }
    const localNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const rawSlice = buffer.subarray(dataStart, dataStart + compSize);

    let out: Buffer;
    if (method === 0) {
      out = rawSlice;
    } else if (method === 8) {
      out = inflateRawSync(rawSlice, { maxOutputLength: MAX_UNCOMPRESSED_BYTES });
    } else {
      throw new ImportValidationError(`Unsupported ZIP compression method (${method}).`, "IMPORT_ARCHIVE_UNSUPPORTED", 400);
    }
    entries.set(name, out);
  }
  return entries;
}

function assertSafeXml(xml: string): void {
  if (/<!ENTITY/i.test(xml)) {
    throw new ImportValidationError("XML entity declarations are disallowed for security.", "IMPORT_XML_UNSAFE", 400);
  }
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function colLettersToIndex(letters: string): number {
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return idx - 1;
}

function parseXlsxBuffer(buffer: Buffer): ParsedImportSheet {
  const entries = readZipEntries(buffer);

  // Shared strings table
  const sharedStrings: string[] = [];
  const sstBuf = entries.get("xl/sharedStrings.xml");
  if (sstBuf) {
    const sstXml = sstBuf.toString("utf8");
    assertSafeXml(sstXml);
    const siMatches = sstXml.match(/<si[\s>][\s\S]*?<\/si>/g) ?? [];
    for (const si of siMatches) {
      const texts = [...si.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => decodeXmlEntities(m[1]!));
      sharedStrings.push(texts.join(""));
    }
  }

  // Find first worksheet
  const sheetName =
    [...entries.keys()].filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(k)).sort()[0] ??
    [...entries.keys()].find((k) => k.startsWith("xl/worksheets/") && k.endsWith(".xml"));
  if (!sheetName) {
    throw new ImportValidationError("No worksheet found inside .xlsx workbook.", "IMPORT_XLSX_NO_SHEET", 400);
  }

  const sheetXml = entries.get(sheetName)!.toString("utf8");
  assertSafeXml(sheetXml);

  const matrix: string[][] = [];
  const rowMatches = sheetXml.match(/<row[\s>][\s\S]*?<\/row>/g) ?? [];
  for (const rowXml of rowMatches) {
    const rowArr: string[] = [];
    const cellRegex = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let m: RegExpExecArray | null;
    let nextCol = 0;
    while ((m = cellRegex.exec(rowXml)) !== null) {
      const attrs = m[1] ?? "";
      const inner = m[2] ?? "";
      const refMatch = attrs.match(/\br="([A-Z]+)\d+"/);
      const colIdx = refMatch ? colLettersToIndex(refMatch[1]!) : nextCol;
      nextCol = colIdx + 1;
      const typeMatch = attrs.match(/\bt="([^"]+)"/);
      const cellType = typeMatch?.[1] ?? "";

      let val = "";
      if (cellType === "inlineStr") {
        val = [...inner.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((t) => decodeXmlEntities(t[1]!)).join("");
      } else {
        const vMatch = inner.match(/<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/);
        const rawV = vMatch ? decodeXmlEntities(vMatch[1]!) : "";
        if (cellType === "s") {
          val = sharedStrings[Number(rawV)] ?? "";
        } else if (cellType === "b") {
          val = rawV === "1" ? "true" : "false";
        } else {
          val = rawV;
        }
      }
      while (rowArr.length <= colIdx) rowArr.push("");
      rowArr[colIdx] = sanitizeCellText(val);
    }
    if (rowArr.some((c) => c !== "")) matrix.push(rowArr);
  }

  return matrixToSheet(matrix, "xlsx");
}

/* ─────────────────────────── Legacy Excel (.xls) ─────────────────────────── */

function parseXlsBuffer(buffer: Buffer): ParsedImportSheet {
  // 1. Check if .xls is actually an .xlsx ZIP
  if (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b) {
    return { ...parseXlsxBuffer(buffer), format: "xls" };
  }

  // 2. Check if SpreadsheetML XML or HTML table or TSV saved with .xls extension
  if (!(buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0)) {
    const text = buffer.toString("utf8");
    assertSafeXml(text);
    if (/<Row[\s>]/i.test(text) && /<Cell[\s>]/i.test(text)) {
      const matrix: string[][] = [];
      for (const rMatch of text.matchAll(/<Row[\s>]([\s\S]*?)<\/Row>/gi)) {
        const row: string[] = [];
        for (const cMatch of rMatch[1]!.matchAll(/<Data[^>]*>([\s\S]*?)<\/Data>/gi)) {
          row.push(sanitizeCellText(decodeXmlEntities(cMatch[1]!.replace(/<[^>]+>/g, ""))));
        }
        if (row.some(Boolean)) matrix.push(row);
      }
      return matrixToSheet(matrix, "xls");
    }
    if (/<tr[\s>]/i.test(text) && /<t[dh][\s>]/i.test(text)) {
      const matrix: string[][] = [];
      for (const rMatch of text.matchAll(/<tr[^>]*>([\s\S]*?)<\/tr>/gi)) {
        const row: string[] = [];
        for (const cMatch of rMatch[1]!.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)) {
          row.push(sanitizeCellText(decodeXmlEntities(cMatch[1]!.replace(/<[^>]+>/g, ""))));
        }
        if (row.some(Boolean)) matrix.push(row);
      }
      return matrixToSheet(matrix, "xls");
    }
    return { ...parseDelimitedSheet(text, "xls"), format: "xls" };
  }

  // 3. OLE2 Compound File BIFF8 stream extraction
  const workbookStream = extractOle2Stream(buffer, "workbook") ?? extractOle2Stream(buffer, "book");
  if (!workbookStream) {
    throw new ImportValidationError(
      "Could not locate a BIFF8 Workbook stream inside the .xls file.",
      "IMPORT_XLS_UNSUPPORTED",
      400,
      undefined,
      { action: "Open the file in Excel and re-save as .xlsx or .csv." },
    );
  }
  const matrix = parseBiff8Sheet(workbookStream);
  if (!matrix.length) {
    throw new ImportValidationError(
      "This binary .xls file uses an encrypted or legacy BIFF layout that could not be extracted cleanly.",
      "IMPORT_XLS_UNSUPPORTED",
      400,
      undefined,
      { action: "Re-save the spreadsheet as .xlsx or .csv and upload again." },
    );
  }
  return matrixToSheet(matrix, "xls");
}

function extractOle2Stream(buf: Buffer, targetNameLower: string): Buffer | null {
  if (buf.length < 512) return null;
  const sectorShift = buf.readUInt16LE(30);
  const sectorSize = 1 << sectorShift;
  const firstDirSector = buf.readInt32LE(48);
  const miniStreamCutoff = buf.readUInt32LE(56);
  const firstMiniFatSector = buf.readInt32LE(60);

  const difat: number[] = [];
  for (let i = 0; i < 109; i++) {
    const sec = buf.readInt32LE(76 + i * 4);
    if (sec >= 0) difat.push(sec);
  }

  const fat: number[] = [];
  for (const fatSec of difat) {
    const start = 512 + fatSec * sectorSize;
    if (start + sectorSize > buf.length) break;
    for (let o = 0; o < sectorSize; o += 4) fat.push(buf.readInt32LE(start + o));
  }

  const readChain = (startSector: number, maxBytes = MAX_UNCOMPRESSED_BYTES): Buffer => {
    const chunks: Buffer[] = [];
    let sec = startSector;
    let seen = 0;
    let bytes = 0;
    while (sec >= 0 && seen < 100_000) {
      const pos = 512 + sec * sectorSize;
      if (pos < 0 || pos + sectorSize > buf.length) break;
      chunks.push(buf.subarray(pos, pos + sectorSize));
      bytes += sectorSize;
      if (bytes > maxBytes) break;
      sec = fat[sec] ?? -2;
      seen++;
    }
    return Buffer.concat(chunks);
  };

  const dirData = readChain(firstDirSector);
  let rootStart = -2;
  let rootSize = 0;
  let matchStart = -2;
  let matchSize = 0;

  for (let pos = 0; pos + 128 <= dirData.length; pos += 128) {
    const nameBytes = dirData.readUInt16LE(pos + 64);
    if (nameBytes < 2 || nameBytes > 64) continue;
    const entryName = dirData.subarray(pos, pos + nameBytes - 2).toString("utf16le").toLowerCase();
    const objType = dirData[pos + 66];
    const startSec = dirData.readInt32LE(pos + 116);
    const streamSize = dirData.readUInt32LE(pos + 120);
    if (objType === 5) {
      rootStart = startSec;
      rootSize = streamSize;
    } else if (objType === 2 && entryName === targetNameLower) {
      matchStart = startSec;
      matchSize = streamSize;
    }
  }

  if (matchStart < 0 || matchSize === 0) return null;
  if (matchSize >= miniStreamCutoff || firstMiniFatSector < 0 || rootStart < 0) {
    return readChain(matchStart).subarray(0, matchSize);
  }

  // Mini-stream reader for small BIFF8 workbooks (< 4096 bytes)
  const miniFatBuf = readChain(firstMiniFatSector);
  const miniFat: number[] = [];
  for (let o = 0; o + 4 <= miniFatBuf.length; o += 4) miniFat.push(miniFatBuf.readInt32LE(o));
  const miniContainer = readChain(rootStart).subarray(0, rootSize);
  const miniChunks: Buffer[] = [];
  let mSec = matchStart;
  let guard = 0;
  while (mSec >= 0 && guard < 65_536) {
    const mPos = mSec * 64;
    if (mPos + 64 > miniContainer.length) break;
    miniChunks.push(miniContainer.subarray(mPos, mPos + 64));
    mSec = miniFat[mSec] ?? -2;
    guard++;
  }
  return Buffer.concat(miniChunks).subarray(0, matchSize);
}

function decodeRkNumber(rk: number): number {
  const isMul100 = (rk & 0x01) !== 0;
  const isInt = (rk & 0x02) !== 0;
  let val: number;
  if (isInt) {
    val = rk >> 2;
  } else {
    const tmp = Buffer.alloc(8);
    tmp.writeInt32LE(0, 0);
    tmp.writeInt32LE(rk & 0xfffffffc, 4);
    val = tmp.readDoubleLE(0);
  }
  return isMul100 ? val / 100 : val;
}

function parseBiff8Sheet(stream: Buffer): string[][] {
  const sst: string[] = [];
  const grid = new Map<number, Map<number, string>>();
  let inFirstSheet = false;
  let sheetFinished = false;
  let pos = 0;

  const setCell = (r: number, c: number, val: string) => {
    if (!inFirstSheet || sheetFinished || r > MAX_IMPORT_ROWS + 5 || c > 200) return;
    let row = grid.get(r);
    if (!row) {
      row = new Map();
      grid.set(r, row);
    }
    row.set(c, sanitizeCellText(val));
  };

  while (pos + 4 <= stream.length) {
    const recId = stream.readUInt16LE(pos);
    const recLen = stream.readUInt16LE(pos + 2);
    const data = stream.subarray(pos + 4, pos + 4 + recLen);
    pos += 4 + recLen;

    if (recId === 0x0809 && data.length >= 4) {
      // BOF record: substream type 0x0010 = Worksheet
      const substreamType = data.readUInt16LE(2);
      if (substreamType === 0x0010 && !inFirstSheet && !sheetFinished) {
        inFirstSheet = true;
      }
    } else if (recId === 0x000a && inFirstSheet) {
      // EOF of first worksheet
      sheetFinished = true;
    } else if (recId === 0x00fc && data.length >= 8) {
      // SST (Shared String Table)
      const uniqueCount = data.readUInt32LE(4);
      let sPos = 8;
      for (let i = 0; i < uniqueCount && sPos + 3 <= data.length; i++) {
        const charCount = data.readUInt16LE(sPos);
        const flags = data[sPos + 2]!;
        sPos += 3;
        const is16Bit = (flags & 0x01) !== 0;
        const hasExtended = (flags & 0x04) !== 0;
        const hasRichText = (flags & 0x08) !== 0;
        const rtRuns = hasRichText && sPos + 2 <= data.length ? data.readUInt16LE(sPos) : 0;
        if (hasRichText) sPos += 2;
        const extSize = hasExtended && sPos + 4 <= data.length ? data.readUInt32LE(sPos) : 0;
        if (hasExtended) sPos += 4;
        const byteLen = charCount * (is16Bit ? 2 : 1);
        const strSlice = data.subarray(sPos, sPos + byteLen);
        sst.push(is16Bit ? strSlice.toString("utf16le") : strSlice.toString("latin1"));
        sPos += byteLen + rtRuns * 4 + extSize;
      }
    } else if (recId === 0x00fd && data.length >= 10) {
      // LABELSST
      const r = data.readUInt16LE(0);
      const c = data.readUInt16LE(2);
      const idx = data.readUInt32LE(6);
      setCell(r, c, sst[idx] ?? "");
    } else if (recId === 0x0204 && data.length >= 8) {
      // LABEL
      const r = data.readUInt16LE(0);
      const c = data.readUInt16LE(2);
      const len = data.readUInt16LE(6);
      const flags = data[8] ?? 0;
      const is16 = (flags & 0x01) !== 0;
      const start = data.length >= 9 + len * (is16 ? 2 : 1) ? 9 : 8;
      const slice = data.subarray(start, start + len * (is16 ? 2 : 1));
      setCell(r, c, is16 ? slice.toString("utf16le") : slice.toString("latin1"));
    } else if (recId === 0x0203 && data.length >= 14) {
      // NUMBER
      const r = data.readUInt16LE(0);
      const c = data.readUInt16LE(2);
      setCell(r, c, String(data.readDoubleLE(6)));
    } else if (recId === 0x027e && data.length >= 10) {
      // RK
      const r = data.readUInt16LE(0);
      const c = data.readUInt16LE(2);
      setCell(r, c, String(decodeRkNumber(data.readInt32LE(6))));
    } else if (recId === 0x00bd && data.length >= 10) {
      // MULRK
      const r = data.readUInt16LE(0);
      const firstCol = data.readUInt16LE(2);
      const lastCol = data.readUInt16LE(data.length - 2);
      let mPos = 4;
      for (let c = firstCol; c <= lastCol && mPos + 6 <= data.length - 2; c++) {
        setCell(r, c, String(decodeRkNumber(data.readInt32LE(mPos + 2))));
        mPos += 6;
      }
    }
  }

  const sortedRows = [...grid.keys()].sort((a, b) => a - b);
  const matrix: string[][] = [];
  for (const r of sortedRows) {
    const rowMap = grid.get(r)!;
    const maxCol = Math.max(...rowMap.keys(), -1);
    if (maxCol < 0) continue;
    const arr: string[] = [];
    for (let c = 0; c <= maxCol; c++) arr.push(rowMap.get(c) ?? "");
    if (arr.some((v) => v !== "")) matrix.push(arr);
  }
  return matrix;
}

/* ─────────────────────────── Word (.docx / .doc) ─────────────────────────── */

function parseDocxBuffer(buffer: Buffer): ParsedImportSheet {
  const entries = readZipEntries(buffer);
  const docBuf = entries.get("word/document.xml");
  if (!docBuf) {
    throw new ImportValidationError("Invalid .docx file: word/document.xml was not found.", "IMPORT_DOCX_INVALID", 400);
  }
  const xml = docBuf.toString("utf8");
  assertSafeXml(xml);

  // Prefer structured Word table (<w:tbl>) if present
  const firstTable = xml.match(/<w:tbl[\s>][\s\S]*?<\/w:tbl>/);
  if (firstTable) {
    const matrix: string[][] = [];
    for (const tr of firstTable[0].matchAll(/<w:tr[\s>]([\s\S]*?)<\/w:tr>/g)) {
      const row: string[] = [];
      for (const tc of tr[1]!.matchAll(/<w:tc[\s>]([\s\S]*?)<\/w:tc>/g)) {
        const text = [...tc[1]!.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)]
          .map((t) => decodeXmlEntities(t[1]!))
          .join(" ");
        row.push(sanitizeCellText(text));
      }
      if (row.some(Boolean)) matrix.push(row);
    }
    if (matrix.length >= 2) {
      return matrixToSheet(matrix, "docx");
    }
  }

  // Fallback: extract paragraphs (<w:p>) as structured text / key-value blocks
  const paragraphs = [...xml.matchAll(/<w:p[\s>]([\s\S]*?)<\/w:p>/g)]
    .map((p) => [...p[1]!.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g)].map((t) => decodeXmlEntities(t[1]!)).join(""))
    .join("\n");

  return parseStructuredTextSheet(paragraphs, "docx", [
    "Parsed paragraph text from Word document; for multi-column sheets, Word tables or .xlsx files are recommended.",
  ]);
}

function parseDocBuffer(buffer: Buffer): ParsedImportSheet {
  if (buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b) {
    return { ...parseDocxBuffer(buffer), format: "doc" };
  }
  let text = "";
  if (buffer.length >= 8 && buffer[0] === 0xd0 && buffer[1] === 0xcf && buffer[2] === 0x11 && buffer[3] === 0xe0) {
    const wordDoc = extractOle2Stream(buffer, "worddocument") ?? buffer;
    // Extract clean printable ASCII/UTF-8 runs
    const runs = wordDoc.toString("latin1").match(/[\x20-\x7E\r\n\t]{6,}/g) ?? [];
    text = runs
      .filter((r) => !/^(Microsoft|Word\.Document|Normal\.dot|MSWordDoc|bjbj)/i.test(r.trim()))
      .join("\n");
  } else {
    text = buffer.toString("utf8");
  }

  const sheet = parseStructuredTextSheet(text, "doc", [
    "Legacy .doc text extraction used; save as .docx, .xlsx, or .csv for full table fidelity.",
  ]);
  if (sheet.rows.length === 0) {
    throw new ImportValidationError(
      "Could not extract structured product rows from legacy binary .doc file.",
      "IMPORT_DOC_UNSTRUCTURED",
      400,
      undefined,
      { action: "Save the document as .docx, .xlsx, or .csv and upload again." },
    );
  }
  return sheet;
}

/* ─────────────────────────── PDF Text Extraction ─────────────────────────── */

function decodePdfLiteral(s: string): string {
  return s
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r")
    .replace(/\\t/g, "\t")
    .replace(/\\\(/g, "(")
    .replace(/\\\)/g, ")")
    .replace(/\\\\/g, "\\");
}

function parsePdfBuffer(buffer: Buffer): ParsedImportSheet {
  if (buffer.subarray(0, 5).toString("ascii") !== "%PDF-") {
    throw new ImportValidationError("Uploaded .pdf file does not have a valid PDF header.", "IMPORT_PDF_INVALID", 400);
  }

  const rawLatin = buffer.toString("latin1");
  const lines: string[] = [];

  const streamRegex = /<<([\s\S]*?)>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;
  while ((match = streamRegex.exec(rawLatin)) !== null) {
    const dict = match[1]!;
    const bodyLatin = match[2]!;
    let content = "";
    if (/\/FlateDecode\b/.test(dict)) {
      try {
        content = inflateSync(Buffer.from(bodyLatin, "latin1"), { maxOutputLength: MAX_UNCOMPRESSED_BYTES }).toString("latin1");
      } catch {
        continue;
      }
    } else if (!/\/Filter\b/.test(dict)) {
      content = bodyLatin;
    } else {
      continue;
    }

    for (const bt of content.matchAll(/\bBT\b([\s\S]*?)\bET\b/g)) {
      const block = bt[1]!;
      let currentLine = "";
      for (const op of block.matchAll(/(?:\((?:\\.|[^\\)])*\)\s*Tj|\[(?:[\s\S]*?)\]\s*TJ|T\*|Td|TD|Tm)/g)) {
        const token = op[0]!;
        if (token === "T*" || token === "Td" || token === "TD" || token === "Tm") {
          if (currentLine.trim()) {
            lines.push(currentLine.trim());
            currentLine = "";
          }
        } else if (token.endsWith("Tj")) {
          const lit = token.match(/^\(([\s\S]*)\)\s*Tj$/);
          if (lit) currentLine += decodePdfLiteral(lit[1]!);
        } else if (token.endsWith("TJ")) {
          const parts = [...token.matchAll(/\((?:\\.|[^\\)])*\)|-?\d+(?:\.\d+)?/g)];
          for (const p of parts) {
            const v = p[0]!;
            if (v.startsWith("(")) currentLine += decodePdfLiteral(v.slice(1, -1));
            else if (Number(v) < -180) currentLine += "\t";
          }
        }
      }
      if (currentLine.trim()) lines.push(currentLine.trim());
    }
  }

  if (!lines.length) {
    throw new ImportValidationError(
      "No machine-readable product table or text could be extracted from this PDF.",
      "IMPORT_PDF_UNSTRUCTURED",
      400,
      undefined,
      {
        description: "Scanned/image-only PDFs or custom-glyph PDFs do not contain structured product text.",
        action: "Export your product catalog as .csv, .xlsx, or .json for 100% accurate bulk import.",
      },
    );
  }

  const sheet = parseStructuredTextSheet(lines.join("\n"), "pdf", [
    "Extracted text from PDF; please review the dry-run preview carefully before confirming import.",
  ]);
  if (!sheet.rows.length) {
    throw new ImportValidationError(
      "PDF text was extracted, but no structured product rows or columns were detected.",
      "IMPORT_PDF_UNSTRUCTURED",
      400,
      undefined,
      { action: "Use a CSV, Excel (.xlsx), or JSON file for structured product imports." },
    );
  }
  return sheet;
}
