/**
 * Offline POS queue logic — pure functions, no DOM, no network.
 *
 * Everything here is deliberately free of `window`, `indexedDB` and `fetch` so the money maths,
 * retry schedule and conflict classification can be unit-tested in Node. The browser-only pieces
 * (IndexedDB storage and the register UI) live in `offline-db.ts` and `pos-offline-register.tsx`.
 *
 * Two rules drive the design:
 *  - An offline sale is a **cash** sale. Anything that needs a gateway must be verified online, so
 *    the queue never claims a card or transfer payment succeeded.
 *  - Nothing is dropped. A transaction that cannot be synchronized stays in the queue with its
 *    original `idempotencyKey`, so a later retry can never create a second order.
 */

/** Shape returned by `GET /api/pos/catalog` — what the device caches for offline selling. */
export type OfflineCatalogItem = {
  variantId: string;
  productId: string;
  name: string;
  variantName: string;
  sku: string;
  barcode: string | null;
  price: number;
  available: number;
  imageUrl: string | null;
  brand: string | null;
  category: string | null;
  wholesalePrice: number | null;
  minWholesaleQty: number;
};

export type OfflineCartLine = {
  variantId: string;
  sku: string;
  name: string;
  quantity: number;
  /** Price the cashier charged, in minor units. Kept so drift can be detected at sync time. */
  unitPrice: number;
};

export type OfflineSaleStatus = "PENDING" | "SYNCING" | "SYNCED" | "FAILED";

/** A sale captured on the device. `idempotencyKey` is generated once and never changes. */
export type QueuedSale = {
  idempotencyKey: string;
  deviceKey: string;
  clientCreatedAt: string;
  customerName: string;
  note: string;
  lines: OfflineCartLine[];
  subtotal: number;
  discount: number;
  total: number;
  status: OfflineSaleStatus;
  attempts: number;
  lastError: string | null;
  /** Server order number, set only once the backend confirms the sale. */
  orderNumber: string | null;
  /** Server-side warnings (price drift, partial stock) surfaced verbatim to the cashier. */
  warnings: string[];
};

export const MAX_OFFLINE_LINES = 100;
export const MAX_OFFLINE_QUANTITY = 10_000;

/* ───────────────────────────── Money maths ───────────────────────────── */

/**
 * Cart totals in integer minor units. Integer arithmetic only — a float rounding error on a till
 * is a cash discrepancy at the end of the shift.
 */
export function cartTotals(lines: OfflineCartLine[], discount = 0) {
  const subtotal = lines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0);
  const clampedDiscount = Math.max(0, Math.min(Math.round(discount), subtotal));
  return { subtotal, discount: clampedDiscount, total: subtotal - clampedDiscount };
}

/** Change due on a cash tender, never negative. */
export function changeDue(total: number, tendered: number) {
  return Math.max(0, Math.round(tendered) - Math.round(total));
}

/* ───────────────────────────── Identifiers ───────────────────────────── */

/** A new idempotency key. Generated once per sale and reused on every retry. */
export function newIdempotencyKey(random: () => string = () => crypto.randomUUID()): string {
  return random();
}

/**
 * Builds a stable per-device key. Persisted by the caller so the same till keeps one identity,
 * which is what lets the server recognise a duplicate batch after a dropped connection.
 */
export function makeDeviceKey(prefix = "pos", random: () => string = () => crypto.randomUUID()): string {
  return `${prefix}-${random().replace(/-/g, "").slice(0, 16)}`;
}

/**
 * Local receipt reference for the printed slip. It is intentionally **not** an AVALON order number:
 * the real number only exists once the server accepts the sale.
 */
export function localReceiptReference(sequence: number, at: Date = new Date()): string {
  const ymd = `${String(at.getUTCFullYear()).slice(2)}${String(at.getUTCMonth() + 1).padStart(2, "0")}${String(at.getUTCDate()).padStart(2, "0")}`;
  return `OFF-${ymd}-${String(Math.max(1, Math.floor(sequence))).padStart(4, "0")}`;
}

/* ───────────────────────────── Catalogue search ───────────────────────────── */

/** Offline product search: matches name, variant, SKU and barcode, best matches first. */
export function searchCatalog(items: OfflineCatalogItem[], query: string, limit = 40): OfflineCatalogItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return items.slice(0, limit);
  const scored: { item: OfflineCatalogItem; score: number }[] = [];
  for (const item of items) {
    const name = `${item.name} ${item.variantName}`.toLowerCase();
    const sku = item.sku.toLowerCase();
    const barcode = (item.barcode ?? "").toLowerCase();
    let score = -1;
    if (barcode && barcode === q) score = 0;
    else if (sku === q) score = 1;
    else if (name.startsWith(q)) score = 2;
    else if (sku.startsWith(q)) score = 3;
    else if (name.includes(q)) score = 4;
    else if (sku.includes(q) || barcode.includes(q)) score = 5;
    if (score >= 0) scored.push({ item, score });
  }
  return scored
    .sort((a, b) => a.score - b.score || a.item.name.localeCompare(b.item.name))
    .slice(0, limit)
    .map((s) => s.item);
}

/** Exact barcode lookup — the path a hardware scanner takes. */
export function findByBarcode(items: OfflineCatalogItem[], barcode: string): OfflineCatalogItem | null {
  const code = barcode.trim();
  if (!code) return null;
  return items.find((i) => i.barcode === code) ?? items.find((i) => i.sku.toLowerCase() === code.toLowerCase()) ?? null;
}

/**
 * Blocks a line the cached catalogue says cannot be sold: unknown product, inactive, or more units
 * than the device last saw available. The server re-validates at sync time — this only stops the
 * cashier building a basket that is guaranteed to be rejected.
 */
export function validateLineForOfflineSale(item: OfflineCatalogItem | null, quantity: number): { ok: true } | { ok: false; reason: string } {
  if (!item) return { ok: false, reason: "That product is not in the cached catalogue. Re-sync the catalogue when you are back online." };
  if (quantity < 1) return { ok: false, reason: "Quantity must be at least 1." };
  if (quantity > MAX_OFFLINE_QUANTITY) return { ok: false, reason: `A single line cannot exceed ${MAX_OFFLINE_QUANTITY} units.` };
  if (item.available < 1) return { ok: false, reason: `${item.name} has no sellable stock recorded on this device.` };
  if (quantity > item.available) return { ok: false, reason: `Only ${item.available} × ${item.name} recorded as available on this device.` };
  return { ok: true };
}

/* ───────────────────────────── Sync payload ───────────────────────────── */

/** Maps a queued sale onto the body `POST /api/pos/sync` expects (`offlineTransactionSchema`). */
export function toSyncTransaction(sale: QueuedSale) {
  return {
    idempotencyKey: sale.idempotencyKey,
    deviceKey: sale.deviceKey,
    capturedOffline: true,
    clientCreatedAt: sale.clientCreatedAt,
    customerName: sale.customerName || "Walk-in customer",
    // Offline sales are cash. A card or transfer captured offline would be an unverified payment.
    paymentMethod: "CASH" as const,
    discountAmount: sale.discount,
    capturedSubtotal: sale.subtotal,
    capturedTotal: sale.total,
    ...(sale.note ? { note: sale.note } : {}),
    lines: sale.lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity, capturedUnitPrice: l.unitPrice })),
  };
}

export function toSyncBatch(sales: QueuedSale[], opts: { deviceKey: string; deviceName?: string; branchId?: string | null }) {
  return {
    deviceKey: opts.deviceKey,
    ...(opts.deviceName ? { deviceName: opts.deviceName } : {}),
    ...(opts.branchId ? { branchId: opts.branchId } : {}),
    transactions: sales.map(toSyncTransaction),
  };
}

/* ───────────────────────────── Retry schedule ───────────────────────────── */

/**
 * Exponential backoff with a hard ceiling: 2s, 4s, 8s … capped at 2 minutes.
 * Deterministic unless `jitter` is supplied, so the schedule can be asserted in tests.
 */
export function nextBackoffMs(attempts: number, opts: { baseMs?: number; maxMs?: number; jitter?: number } = {}): number {
  const base = opts.baseMs ?? 2_000;
  const max = opts.maxMs ?? 120_000;
  const exponential = Math.min(max, base * 2 ** Math.max(0, Math.floor(attempts)));
  const jitter = opts.jitter ?? 0;
  return Math.min(max, Math.round(exponential + (jitter > 0 ? Math.random() * jitter : 0)));
}

/** Human-readable countdown for the "next attempt" hint in the UI. */
export function describeDelay(ms: number): string {
  if (ms <= 0) return "now";
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `in ${seconds}s`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `in ${minutes} min` : `in ${Math.round(minutes / 60)} h`;
}

/* ───────────────────────────── Failure classification ───────────────────────────── */

export type SyncFailureDecision = {
  /** Keep the sale queued and try again later. */
  retry: boolean;
  /** Stop the automatic retry loop until a human acts (for example, sign in again). */
  pauseAutoSync: boolean;
  /** Message shown to the cashier. Specific, never "something went wrong". */
  reason: string;
};

/** Retryable server conditions — mirrored from `syncOfflineTransactions` on the server. */
const RETRYABLE_CODES = new Set(["INSUFFICIENT_STOCK", "DATABASE", "RATE_LIMITED", "SERVICE_UNAVAILABLE"]);

/**
 * Decides what a failed sync attempt means for the queue.
 *
 * Transient failures stay PENDING and are retried. Validation failures (bad payload, unknown
 * product, price the server will not accept) become FAILED and are kept for a human — they are
 * never silently discarded and never silently rewritten.
 */
export function classifySyncFailure(input: { status: number; code?: string | null; message?: string | null }): SyncFailureDecision {
  const { status, code, message } = input;

  if (status === 401) {
    return {
      retry: true,
      pauseAutoSync: true,
      reason: "Your session expired. Sign in again — the queued sales are kept and will synchronize automatically.",
    };
  }
  if (status === 403) {
    return { retry: false, pauseAutoSync: true, reason: message || "This account is not allowed to complete POS sales." };
  }
  if (status === 429) {
    return { retry: true, pauseAutoSync: false, reason: "The server is rate-limiting sync requests. Retrying with a longer delay." };
  }
  if (status >= 500) {
    return { retry: true, pauseAutoSync: false, reason: "The AVALON server did not respond correctly. The sale is kept in the queue." };
  }
  if (code && RETRYABLE_CODES.has(code)) {
    return { retry: true, pauseAutoSync: false, reason: message || `${code.replace(/_/g, " ").toLowerCase()} — will retry.` };
  }
  return {
    retry: false,
    pauseAutoSync: false,
    reason: message || `The server rejected this sale (${code ?? `HTTP ${status}`}). It stays in the queue for review.`,
  };
}

/** A sale is only ever shown as confirmed once the server returned an order number for it. */
export function isConfirmed(sale: QueuedSale): boolean {
  return sale.status === "SYNCED" && Boolean(sale.orderNumber);
}

/**
 * Sums the cash this device has taken that AVALON has not accepted yet.
 *
 * A rejected sale is included on purpose: the drawer is still holding that money and the goods may
 * already have left the counter, so the figure a cashier reconciles against must not quietly drop
 * it. Only sales the server has confirmed (SYNCED) leave the total. `total` is already net of
 * discount, so it is summed as-is.
 */
export function unpostedCash(sales: QueuedSale[]): number {
  return sales.filter((s) => s.status !== "SYNCED").reduce((sum, s) => sum + s.total, 0);
}
