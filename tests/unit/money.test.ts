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

import { foreignCurrencyLabel, parseMinorMoney, parseNairaMoney } from "@/lib/utils";

describe("naira-only price parsing (CSV imports)", () => {
  it("accepts plain, ₦-marked and NGN-marked naira amounts", () => {
    expect(parseNairaMoney("18500")).toBe(1_850_000);
    expect(parseNairaMoney("₦18,500")).toBe(1_850_000);
    expect(parseNairaMoney("NGN 12,000.50")).toBe(1_200_050);
    expect(parseNairaMoney("9000 naira")).toBe(900_000);
    expect(parseNairaMoney(" 42,500 ")).toBe(4_250_000);
  });

  it("rejects foreign-currency amounts whatever the notation", () => {
    expect(parseNairaMoney("$120")).toBeNull();
    expect(parseNairaMoney("USD 5000")).toBeNull();
    expect(parseNairaMoney("£45")).toBeNull();
    expect(parseNairaMoney("EUR 100")).toBeNull();
    expect(parseNairaMoney("GH₵300")).toBeNull();
    expect(foreignCurrencyLabel("$120")).toBe("USD ($)");
    expect(foreignCurrencyLabel("USD 5000")).toBe("USD ($)");
    expect(foreignCurrencyLabel("£45")).toContain("GBP");
    expect(foreignCurrencyLabel("NGN 5000")).toBeNull();
    expect(foreignCurrencyLabel("₦5,000")).toBeNull();
  });

  it("rejects malformed amounts instead of guessing", () => {
    expect(parseNairaMoney("")).toBeNull();
    expect(parseNairaMoney("abc")).toBeNull();
    expect(parseNairaMoney("-500")).toBeNull();
    expect(parseNairaMoney("12.345")).toBeNull();
    expect(parseNairaMoney(null)).toBeNull();
  });

  it("reads *_minor columns as kobo, still naira-only", () => {
    expect(parseMinorMoney("50000")).toBe(50_000);
    expect(parseMinorMoney("NGN 50000")).toBe(50_000);
    expect(parseMinorMoney("$500")).toBeNull();
    expect(parseMinorMoney("500.5")).toBeNull();
  });
});
