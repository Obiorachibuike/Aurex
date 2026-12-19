export type PosOrderListRow = { rowNumber: number; productKey: string; quantity: number; issue?: string };

/** Parse quoted CSV or spreadsheet TSV while preserving every non-empty source row. */
export function parsePosOrderList(input: string, delimiter?: "," | "\t"): { headers: string[]; rows: PosOrderListRow[]; hasHeader: boolean } {
  const text = input.replace(/^\uFEFF/, "").trim();
  if (!text) return { headers: [], rows: [], hasHeader: false };
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const sep = delimiter ?? (firstLine.includes("\t") ? "\t" : ",");
  const records: string[][] = [];
  let record: string[] = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && !cell) quoted = true;
    else if (ch === sep) { record.push(cell.trim()); cell = ""; }
    else if (ch === "\n") { record.push(cell.trim()); if (record.some(Boolean)) records.push(record); record = []; cell = ""; }
    else if (ch !== "\r") cell += ch;
  }
  record.push(cell.trim()); if (record.some(Boolean)) records.push(record);
  if (!records.length) return { headers: [], rows: [], hasHeader: false };
  const norm = (s: string) => s.toLowerCase().replace(/[\s_\-#]+/g, " ").trim();
  const first = records[0]!.map(norm);
  const productCodeIndex = first.findIndex((v) => ["sku", "barcode", "product code", "code"].includes(v));
  const productNameIndex = first.findIndex((v) => ["product", "product name", "item", "item name", "description", "name"].includes(v));
  const productIndex = productCodeIndex >= 0 ? productCodeIndex : productNameIndex;
  const quantityIndex = first.findIndex((v) => ["qty", "quantity", "units", "count"].includes(v));
  const hasHeader = productIndex >= 0;
  const headers = hasHeader ? records[0]! : records[0]!.map((_, i) => i === 0 ? "Product / SKU" : i === 1 ? "Quantity" : `Column ${i + 1}`);
  const pIndex = hasHeader ? productIndex : 0;
  const qIndex = hasHeader ? quantityIndex : records[0]!.length > 1 ? 1 : -1;
  const data = hasHeader ? records.slice(1) : records;
  const rows = data.map((cells, idx) => {
    const productKey = (cells[pIndex] || (productNameIndex >= 0 ? cells[productNameIndex] : "") || "").trim();
    const quantityRaw = qIndex >= 0 ? (cells[qIndex] ?? "1").trim() : "1";
    const quantity = quantityRaw ? Number(quantityRaw) : 1;
    let issue: string | undefined;
    if (!productKey) issue = "Missing product name, SKU, or barcode.";
    else if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10_000) issue = "Quantity must be a whole number from 1 to 10,000.";
    return { rowNumber: idx + (hasHeader ? 2 : 1), productKey, quantity: Number.isInteger(quantity) ? quantity : 0, issue };
  });
  return { headers, rows, hasHeader };
}
