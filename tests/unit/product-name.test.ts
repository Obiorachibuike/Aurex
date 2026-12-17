import { describe, expect, it } from "vitest";
import { normalizeProductName } from "@/services/product-name";

describe("normalized category-scoped product name keys", () => {
  it("ignores casing, surrounding and accidental whitespace", () => {
    expect(normalizeProductName("  Samsung   Galaxy S24  ")).toBe(normalizeProductName("samsung galaxy s24"));
  });
  it("canonicalizes equivalent Unicode sequences", () => {
    expect(normalizeProductName("Cafe\u0301 Phone")).toBe(normalizeProductName("Café Phone"));
  });
  it("does not transform distinct internal words into the same key", () => {
    expect(normalizeProductName("AB C")).not.toBe(normalizeProductName("A BC"));
  });
});
