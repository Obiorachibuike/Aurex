import { describe, expect, it } from "vitest";
import {
  cartTotals,
  changeDue,
  classifySyncFailure,
  describeDelay,
  findByBarcode,
  isConfirmed,
  localReceiptReference,
  makeDeviceKey,
  nextBackoffMs,
  searchCatalog,
  toSyncBatch,
  unpostedCash,
  validateLineForOfflineSale,
  type OfflineCatalogItem,
  type QueuedSale,
} from "@/lib/pos/offline-queue";

/** A minimal cached-catalogue row; only the fields the queue logic reads are meaningful. */
function item(overrides: Partial<OfflineCatalogItem> = {}): OfflineCatalogItem {
  return {
    variantId: "11111111-1111-4111-8111-111111111111",
    productId: "22222222-2222-4222-8222-222222222222",
    name: "Samsung Charger",
    variantName: "25W",
    sku: "SMS-CHG-25W",
    barcode: "6191234567890",
    price: 4_500,
    available: 12,
    imageUrl: null,
    brand: "Samsung",
    category: "Chargers",
    wholesalePrice: 3_800,
    minWholesaleQty: 5,
    ...overrides,
  };
}

function sale(overrides: Partial<QueuedSale> = {}): QueuedSale {
  return {
    idempotencyKey: "33333333-3333-4333-8333-333333333333",
    deviceKey: "pos-abc123",
    clientCreatedAt: "2026-01-05T09:15:00.000Z",
    customerName: "Walk-in customer",
    note: "",
    lines: [{ variantId: item().variantId, sku: "SMS-CHG-25W", name: "Samsung Charger 25W", quantity: 2, unitPrice: 4_500 }],
    subtotal: 9_000,
    discount: 0,
    total: 9_000,
    status: "PENDING",
    attempts: 0,
    lastError: null,
    orderNumber: null,
    warnings: [],
    ...overrides,
  };
}

describe("offline POS money maths", () => {
  it("keeps every figure in integer minor units", () => {
    const totals = cartTotals([
      { variantId: "a", sku: "A", name: "A", quantity: 3, unitPrice: 1_999 },
      { variantId: "b", sku: "B", name: "B", quantity: 1, unitPrice: 250 },
    ]);
    expect(totals).toEqual({ subtotal: 6_247, discount: 0, total: 6_247 });
    expect(Number.isInteger(totals.total)).toBe(true);
  });

  it("never lets a discount exceed the subtotal", () => {
    const line = { variantId: "a", sku: "A", name: "A", quantity: 1, unitPrice: 1_000 };
    expect(cartTotals([line], 5_000)).toEqual({ subtotal: 1_000, discount: 1_000, total: 0 });
    expect(cartTotals([line], -500)).toEqual({ subtotal: 1_000, discount: 0, total: 1_000 });
  });

  it("computes change without going negative", () => {
    expect(changeDue(9_000, 10_000)).toBe(1_000);
    expect(changeDue(9_000, 9_000)).toBe(0);
    expect(changeDue(9_000, 5_000)).toBe(0);
  });

  it("sums only cash that has not been posted", () => {
    const queue = [sale({ total: 9_000 }), sale({ idempotencyKey: "b", total: 2_500, status: "SYNCED", orderNumber: "AUR-1" }), sale({ idempotencyKey: "c", total: 700, status: "FAILED" })];
    // 9,000 pending + 700 rejected. The rejected sale still counts: the drawer holds that cash and
    // the goods may already have left the counter. Only the confirmed 2,500 leaves the total.
    expect(unpostedCash(queue)).toBe(9_700);
    expect(unpostedCash([sale({ total: 500, status: "FAILED" })])).toBe(500);
  });
});

describe("offline identifiers and receipts", () => {
  it("labels a local receipt as offline, never as an AVALON order number", () => {
    const ref = localReceiptReference(7, new Date("2026-03-04T10:00:00Z"));
    expect(ref).toBe("OFF-260304-0007");
    expect(ref).not.toMatch(/^AUR-/);
  });

  it("builds a stable, prefixed device key", () => {
    expect(makeDeviceKey("pos", () => "abcdef12-3456-7890-abcd-ef1234567890")).toBe("pos-abcdef1234567890");
  });

  it("treats a sale as confirmed only once the server returned an order number", () => {
    expect(isConfirmed(sale())).toBe(false);
    expect(isConfirmed(sale({ status: "SYNCED" }))).toBe(false);
    expect(isConfirmed(sale({ status: "SYNCED", orderNumber: "AUR-260105-ABC123" }))).toBe(true);
    expect(isConfirmed(sale({ status: "FAILED", orderNumber: "AUR-260105-ABC123" }))).toBe(false);
  });
});

describe("offline catalogue search", () => {
  const catalogue = [
    item(),
    item({ variantId: "b", name: "Anker Power Bank", variantName: "10000mAh", sku: "ANK-PB-10K", barcode: "6199999999999", brand: "Anker" }),
    item({ variantId: "c", name: "Samsung Charger", variantName: "45W", sku: "SMS-CHG-45W", barcode: null }),
  ];

  it("ranks an exact barcode above a name match", () => {
    const results = searchCatalog(catalogue, "6199999999999");
    expect(results[0]?.sku).toBe("ANK-PB-10K");
  });

  it("finds products by name, SKU and brand", () => {
    expect(searchCatalog(catalogue, "samsung").map((i) => i.sku)).toEqual(["SMS-CHG-25W", "SMS-CHG-45W"]);
    expect(searchCatalog(catalogue, "ank-pb").map((i) => i.sku)).toEqual(["ANK-PB-10K"]);
    expect(searchCatalog(catalogue, "anker").map((i) => i.sku)).toEqual(["ANK-PB-10K"]);
  });

  it("resolves a scanned barcode exactly, falling back to SKU", () => {
    expect(findByBarcode(catalogue, "6191234567890")?.sku).toBe("SMS-CHG-25W");
    expect(findByBarcode(catalogue, "sms-chg-45w")?.sku).toBe("SMS-CHG-45W");
    expect(findByBarcode(catalogue, "0000000000")).toBeNull();
    expect(findByBarcode(catalogue, "   ")).toBeNull();
  });

  it("refuses a line the device knows cannot be sold", () => {
    expect(validateLineForOfflineSale(item(), 3)).toEqual({ ok: true });
    expect(validateLineForOfflineSale(null, 1)).toMatchObject({ ok: false });
    expect(validateLineForOfflineSale(item({ available: 0 }), 1)).toMatchObject({ ok: false });
    expect(validateLineForOfflineSale(item({ available: 2 }), 5)).toMatchObject({ ok: false });
    expect(validateLineForOfflineSale(item(), 0)).toMatchObject({ ok: false });
    expect(validateLineForOfflineSale(item({ available: 20_000 }), 20_000)).toMatchObject({ ok: false });
  });
});

describe("offline sync payload", () => {
  it("sends a cash-only payload carrying the prices the till actually charged", () => {
    const payload = toSyncBatch([sale()], { deviceKey: "pos-abc123", deviceName: "Counter 1" });
    expect(payload.deviceKey).toBe("pos-abc123");
    expect(payload.deviceName).toBe("Counter 1");
    expect(payload.transactions).toHaveLength(1);
    expect(payload.transactions[0]).toMatchObject({
      idempotencyKey: sale().idempotencyKey,
      capturedOffline: true,
      paymentMethod: "CASH",
      capturedSubtotal: 9_000,
      capturedTotal: 9_000,
      lines: [{ variantId: item().variantId, quantity: 2, capturedUnitPrice: 4_500 }],
    });
  });
});

describe("offline retry schedule", () => {
  it("backs off exponentially and stops at the ceiling", () => {
    expect(nextBackoffMs(0)).toBe(2_000);
    expect(nextBackoffMs(1)).toBe(4_000);
    expect(nextBackoffMs(2)).toBe(8_000);
    expect(nextBackoffMs(6)).toBe(120_000);
    expect(nextBackoffMs(50)).toBe(120_000);
    expect(nextBackoffMs(-3)).toBe(2_000);
  });

  it("describes the delay for the cashier", () => {
    expect(describeDelay(0)).toBe("now");
    expect(describeDelay(4_000)).toBe("in 4s");
    expect(describeDelay(120_000)).toBe("in 2 min");
  });
});

describe("offline failure classification", () => {
  it("pauses automatic sync when the session expired but keeps the sale", () => {
    const decision = classifySyncFailure({ status: 401, code: "AUTH_SESSION_EXPIRED" });
    expect(decision).toMatchObject({ retry: true, pauseAutoSync: true });
    expect(decision.reason).toMatch(/sign in again/i);
  });

  it("retries transient failures", () => {
    expect(classifySyncFailure({ status: 429, code: "RATE_LIMITED" })).toMatchObject({ retry: true, pauseAutoSync: false });
    expect(classifySyncFailure({ status: 503 })).toMatchObject({ retry: true, pauseAutoSync: false });
    expect(classifySyncFailure({ status: 409, code: "INSUFFICIENT_STOCK" })).toMatchObject({ retry: true, pauseAutoSync: false });
  });

  it("stops retrying a rejection but never silently discards it", () => {
    expect(classifySyncFailure({ status: 403, code: "POS_FORBIDDEN" })).toMatchObject({ retry: false, pauseAutoSync: true });
    const rejected = classifySyncFailure({ status: 400, code: "OFFLINE_SYNC_PAYLOAD_INVALID", message: "Line 2 is no longer an active product." });
    expect(rejected).toMatchObject({ retry: false, pauseAutoSync: false });
    expect(rejected.reason).toBe("Line 2 is no longer an active product.");
  });

  it("never falls back to a generic message when a specific one exists", () => {
    expect(classifySyncFailure({ status: 400 }).reason).not.toMatch(/something went wrong/i);
    expect(classifySyncFailure({ status: 500 }).reason.length).toBeGreaterThan(10);
  });
});
