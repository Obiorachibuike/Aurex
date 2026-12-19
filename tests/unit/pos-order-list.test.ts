import { describe, expect, it } from "vitest";
import { parsePosOrderList } from "@/lib/pos-order-list";

describe("POS customer list parser", () => {
  it("parses quoted CSV, maps common headers, and preserves quantities", () => {
    const result = parsePosOrderList('Product Name,SKU,Quantity\r\n"Samsung A15, Blue",,2\r\nScreen,AUR-123,4');
    expect(result.hasHeader).toBe(true);
    expect(result.rows).toEqual([
      { rowNumber: 2, productKey: "Samsung A15, Blue", quantity: 2, issue: undefined },
      { rowNumber: 3, productKey: "AUR-123", quantity: 4, issue: undefined },
    ]);
  });

  it("parses pasted spreadsheet TSV and defaults omitted quantity to one", () => {
    const result = parsePosOrderList("Product\tQty\nBattery\t3\nCable");
    expect(result.rows.map(({ productKey, quantity }) => [productKey, quantity])).toEqual([["Battery", 3], ["Cable", 1]]);
  });

  it("keeps invalid rows visible for correction instead of dropping them", () => {
    const result = parsePosOrderList("Product,Quantity\n,2\nScreen,1.5");
    expect(result.rows).toHaveLength(2);
    expect(result.rows.map((row) => row.issue)).toEqual([
      "Missing product name, SKU, or barcode.",
      "Quantity must be a whole number from 1 to 10,000.",
    ]);
  });

  it("supports a simple one-item-per-line customer list", () => {
    const result = parsePosOrderList("A15 screen\nUSB-C cable");
    expect(result.rows.map((row) => [row.productKey, row.quantity])).toEqual([["A15 screen", 1], ["USB-C cable", 1]]);
  });
});
