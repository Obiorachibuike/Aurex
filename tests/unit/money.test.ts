import { describe, expect, it } from "vitest";
import { convertDisplayToBaseMinor, displayRateNote, formatDisplayAmount, formatDisplayMoney, type MoneyDisplay } from "@/lib/money";

const ngn: MoneyDisplay = {
  currency: "NGN",
  baseCurrency: "NGN",
  locale: "en-NG",
  ratePpm: 1_000_000,
  minorUnit: 2,
  baseMinorUnit: 2,
  rateAt: null,
  requestedCurrency: "NGN",
  unavailable: false,
  converted: false,
};

const usd: MoneyDisplay = {
  ...ngn,
  currency: "USD",
  locale: "en-US",
  ratePpm: 1_000,
  rateAt: "2026-12-10T00:00:00.000Z",
  requestedCurrency: "USD",
  unavailable: false,
  converted: true,
};

const zar: MoneyDisplay = {
  ...ngn,
  currency: "ZAR",
  locale: "en-ZA",
  ratePpm: 20_000,
  requestedCurrency: "ZAR",
  unavailable: false,
  converted: true,
};

describe("display money", () => {
  it("keeps base-currency formatting unchanged", () => {
    expect(formatDisplayMoney(1_250_000, ngn)).toContain("12,500");
  });

  it("uses integer minor units for converted displays and reports the rate date", () => {
    expect(formatDisplayMoney(1_000_000, usd)).toBe("$10");
    expect(formatDisplayAmount(1_000, usd)).toBe("$10");
    expect(displayRateNote(usd)).toBe("Prices shown in USD using the 10 Dec 2026 exchange rate. You can review the charge currency at checkout.");
    expect(displayRateNote(ngn)).toBeNull();
  });

  it("round-trips display currency price filters to base minor units", () => {
    expect(convertDisplayToBaseMinor(1_000, usd)).toBe(1_000_000);
    expect(convertDisplayToBaseMinor(2_500, zar)).toBe(125_000);
    expect(convertDisplayToBaseMinor(2_500, ngn)).toBe(2_500);
  });
});
