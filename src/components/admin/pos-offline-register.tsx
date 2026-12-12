"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { CloudOff, RefreshCw, Trash2, TriangleAlert, Wifi } from "lucide-react";
import { ErrorAlert, extractApiError, type StructuredUiError } from "@/components/ui/error-alert";
import { cn, formatMoney } from "@/lib/utils";
import {
  DEFAULT_META,
  OfflineStorageError,
  isOfflineStorageAvailable,
  putSale,
  putSales,
  readCatalog,
  readMeta,
  readQueue,
  removeSale,
  writeCatalog,
  writeMeta,
  type OfflineMeta,
} from "@/lib/pos/offline-db";
import {
  cartTotals,
  changeDue,
  classifySyncFailure,
  describeDelay,
  findByBarcode,
  localReceiptReference,
  makeDeviceKey,
  newIdempotencyKey,
  nextBackoffMs,
  searchCatalog,
  toSyncBatch,
  unpostedCash,
  validateLineForOfflineSale,
  type OfflineCartLine,
  type OfflineCatalogItem,
  type QueuedSale,
} from "@/lib/pos/offline-queue";

type SyncOutcomeSummary = { accepted: number; duplicates: number; failed: number; conflicts: number; at: string };

const BATCH_SIZE = 25;

/**
 * Offline-first POS register.
 *
 * The till keeps working with no connection: the catalogue, the basket and every completed sale
 * live in IndexedDB on the device. When a connection returns the queue is posted to
 * `POST /api/pos/sync`, which re-prices, re-checks stock and creates the real order.
 *
 * Two invariants the UI is built around:
 *  - A sale captured here is **not** a confirmed payment. Until the server returns an order number
 *    it is shown as "awaiting sync", and the printed slip says so.
 *  - Nothing leaves the queue silently. Failures keep their `idempotencyKey`, so a retry can never
 *    create a second order or a second stock deduction.
 */
export function PosOfflineRegister({ canDiscount, defaultDeviceName }: { canDiscount: boolean; defaultDeviceName: string }) {
  const [ready, setReady] = useState(false);
  const [storageError, setStorageError] = useState<StructuredUiError | null>(null);
  const [error, setError] = useState<StructuredUiError | null>(null);
  const [meta, setMeta] = useState<OfflineMeta>(DEFAULT_META);
  const [catalog, setCatalog] = useState<OfflineCatalogItem[]>([]);
  const [queue, setQueue] = useState<QueuedSale[]>([]);
  const [online, setOnline] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [refreshingCatalog, setRefreshingCatalog] = useState(false);
  const [pauseAutoSync, setPauseAutoSync] = useState(false);
  const [lastSync, setLastSync] = useState<SyncOutcomeSummary | null>(null);

  const [search, setSearch] = useState("");
  const [cart, setCart] = useState<OfflineCartLine[]>([]);
  const [discount, setDiscount] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [tendered, setTendered] = useState("");
  const [note, setNote] = useState("");
  const [lastSale, setLastSale] = useState<{ sale: QueuedSale; reference: string } | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState<string | null>(null);

  /** Whether this browser can keep sales at all — resolved once, before the first effect runs. */
  const storageAvailable = useMemo(() => isOfflineStorageAvailable(), []);

  /* ───────────────────── Boot: restore device state ───────────────────── */

  useEffect(() => {
    if (!storageAvailable) {
      const unavailable = {
        message: "Offline selling is unavailable",
        description: "This browser blocks local storage, so sales cannot be kept on the device. Use the online register above, or a supported browser.",
      };
      const timer = setTimeout(() => {
        setStorageError(unavailable);
        setReady(true);
      }, 0);
      return () => clearTimeout(timer);
    }
    let cancelled = false;
    void (async () => {
      const [storedMeta, storedCatalog, storedQueue] = await Promise.all([readMeta(), readCatalog(), readQueue()]);
      // A sale left mid-sync when the tab died is still unsynchronized — put it back to PENDING.
      const repaired = storedQueue.map((s) => (s.status === "SYNCING" ? { ...s, status: "PENDING" as const } : s));
      return { storedMeta, storedCatalog, storedQueue, repaired };
    })().then(async (state) => {
      if (cancelled) return;
      let nextMeta = state.storedMeta;
      if (!nextMeta.deviceKey) {
        nextMeta = { ...nextMeta, deviceKey: makeDeviceKey(), deviceName: nextMeta.deviceName || defaultDeviceName };
        await writeMeta(nextMeta).catch(() => undefined);
      }
      if (state.repaired.some((s, i) => s !== state.storedQueue[i])) await putSales(state.repaired).catch(() => undefined);
      setMeta(nextMeta);
      setCatalog(state.storedCatalog);
      setQueue(state.repaired);
      setOnline(typeof navigator === "undefined" ? true : navigator.onLine);
      setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [defaultDeviceName, storageAvailable]);

  /* ───────────────────── Connectivity ───────────────────── */

  useEffect(() => {
    const goOnline = () => setOnline(true);
    const goOffline = () => setOnline(false);
    window.addEventListener("online", goOnline);
    window.addEventListener("offline", goOffline);
    return () => {
      window.removeEventListener("online", goOnline);
      window.removeEventListener("offline", goOffline);
    };
  }, []);

  /* ───────────────────── Catalogue cache ───────────────────── */

  const refreshCatalog = useCallback(async () => {
    if (refreshingCatalog) return;
    setRefreshingCatalog(true);
    setError(null);
    try {
      const res = await fetch(`/api/pos/catalog?limit=2000`, { cache: "no-store" });
      const body = (await res.json().catch(() => ({}))) as { revision?: string; items?: OfflineCatalogItem[] };
      if (!res.ok) {
        setError(extractApiError(body, "The catalogue could not be refreshed. The cached copy is still usable."));
        return;
      }
      const items = Array.isArray(body.items) ? body.items : [];
      await writeCatalog(items);
      const next = { ...meta, catalogRevision: body.revision ?? null, catalogCachedAt: new Date().toISOString() };
      await writeMeta(next);
      setMeta(next);
      setCatalog(items);
    } catch {
      setError({ message: "Catalogue refresh failed", description: "No connection to AVALON. Selling offline from the cached catalogue." });
    } finally {
      setRefreshingCatalog(false);
    }
  }, [meta, refreshingCatalog]);

  // Refresh once on boot when a connection is available; the cached copy is used meanwhile.
  useEffect(() => {
    if (!ready) return;
    if (typeof navigator !== "undefined" && !navigator.onLine) return;
    const timer = setTimeout(() => void refreshCatalog(), 0);
    return () => clearTimeout(timer);
  }, [ready, refreshCatalog]);

  /* ───────────────────── Synchronisation ───────────────────── */

  const syncNow = useCallback(async () => {
      const deviceKey = meta.deviceKey;
      if (!deviceKey || syncing) return;
      const pending = queue.filter((s) => s.status === "PENDING" || s.status === "FAILED");
      if (!pending.length) return;
      if (typeof navigator !== "undefined" && !navigator.onLine) return;

      setSyncing(true);
      setError(null);
      const batch = pending.slice(0, BATCH_SIZE);
      const keys = new Set(batch.map((s) => s.idempotencyKey));
      const marked = queue.map((s) => (keys.has(s.idempotencyKey) ? { ...s, status: "SYNCING" as const } : s));
      setQueue(marked);
      await putSales(marked.filter((s) => keys.has(s.idempotencyKey))).catch(() => undefined);

      try {
        const res = await fetch("/api/pos/sync", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(toSyncBatch(batch, { deviceKey, deviceName: meta.deviceName || undefined, branchId: meta.branchId })),
        });
        const body = (await res.json().catch(() => ({}))) as {
          accepted?: number;
          duplicates?: number;
          failed?: number;
          conflicts?: number;
          results?: { idempotencyKey: string; status: string; orderNumber: string | null; errorMessage: string | null; errorCode: string | null; warnings: string[] }[];
        };

        if (!res.ok) {
          const decision = classifySyncFailure({ status: res.status, code: body.results?.[0]?.errorCode ?? null, message: null });
          const rolledBack = queue.map((s) =>
            keys.has(s.idempotencyKey)
              ? { ...s, status: (decision.retry ? "PENDING" : "FAILED") as QueuedSale["status"], attempts: s.attempts + 1, lastError: decision.reason }
              : s,
          );
          setQueue(rolledBack);
          await putSales(rolledBack.filter((s) => keys.has(s.idempotencyKey))).catch(() => undefined);
          setPauseAutoSync(decision.pauseAutoSync);
          setError({ message: "Sync did not complete", description: decision.reason  });
          return;
        }

        const byKey = new Map((body.results ?? []).map((r) => [r.idempotencyKey, r]));
        const updated = queue.map((s) => {
          if (!keys.has(s.idempotencyKey)) return s;
          const result = byKey.get(s.idempotencyKey);
          if (!result) return { ...s, status: "PENDING" as const, lastError: "No result returned for this sale; it will be retried." };
          if (result.status === "SYNCED" || result.status === "DUPLICATE" || result.status === "CONFLICT") {
            return {
              ...s,
              status: "SYNCED" as const,
              orderNumber: result.orderNumber ?? s.orderNumber,
              warnings: result.warnings ?? [],
              lastError: result.status === "CONFLICT" ? "Recorded, but flagged for review." : null,
            };
          }
          const decision = classifySyncFailure({ status: 400, code: result.errorCode, message: result.errorMessage });
          return {
            ...s,
            status: (decision.retry ? "PENDING" : "FAILED") as QueuedSale["status"],
            attempts: s.attempts + 1,
            lastError: result.errorMessage ?? decision.reason,
            warnings: result.warnings ?? [],
          };
        });

        setQueue(updated);
        await putSales(updated.filter((s) => keys.has(s.idempotencyKey))).catch(() => undefined);
        const summary = {
          accepted: body.accepted ?? 0,
          duplicates: body.duplicates ?? 0,
          failed: body.failed ?? 0,
          conflicts: body.conflicts ?? 0,
          at: new Date().toISOString(),
        };
        setLastSync(summary);
        setPauseAutoSync(false);
        const nextMeta = { ...meta, lastSyncAt: summary.at };
        setMeta(nextMeta);
        await writeMeta(nextMeta).catch(() => undefined);
      } catch {
        const rolledBack = queue.map((s) => (keys.has(s.idempotencyKey) ? { ...s, status: "PENDING" as const, attempts: s.attempts + 1, lastError: "No connection to AVALON." } : s));
        setQueue(rolledBack);
        await putSales(rolledBack.filter((s) => keys.has(s.idempotencyKey))).catch(() => undefined);
      } finally {
        setSyncing(false);
      }
  }, [meta, queue, syncing]);

  /**
   * Delay before the next automatic attempt, derived from how many times the queue has already
   * failed. Derived rather than stored, so the schedule is always consistent with the queue and
   * nothing has to be written to state from an effect.
   */
  const nextAttemptIn = useMemo(() => {
    if (!ready || pauseAutoSync || syncing) return 0;
    const waiting = queue.filter((s) => s.status === "PENDING" || s.status === "FAILED");
    if (!waiting.length) return 0;
    return nextBackoffMs(Math.max(...waiting.map((s) => s.attempts)));
  }, [pauseAutoSync, queue, ready, syncing]);

  // Automatic retry with exponential backoff. Pauses when the cashier must act (expired session).
  useEffect(() => {
    if (!ready || !online || pauseAutoSync || syncing || !nextAttemptIn) return;
    const timer = setTimeout(() => void syncNow(), nextAttemptIn);
    return () => clearTimeout(timer);
  }, [nextAttemptIn, online, pauseAutoSync, ready, syncing, syncNow]);

  /* ───────────────────── Selling ───────────────────── */

  const results = useMemo(() => searchCatalog(catalog, search, 24), [catalog, search]);
  const discountMinor = Math.round((Number(discount) || 0) * 100);
  const totals = useMemo(() => cartTotals(cart, discountMinor), [cart, discountMinor]);
  const tenderedMinor = Math.round((Number(tendered) || 0) * 100);
  const change = changeDue(totals.total, tenderedMinor);
  const unsyncedCount = queue.filter((s) => s.status !== "SYNCED").length;
  const failedCount = queue.filter((s) => s.status === "FAILED").length;

  const addToCart = useCallback(
    async (item: OfflineCatalogItem, quantity = 1) => {
      setError(null);
      const existing = cart.find((l) => l.variantId === item.variantId);
      const nextQuantity = (existing?.quantity ?? 0) + quantity;
      const check = validateLineForOfflineSale(item, nextQuantity);
      if (!check.ok) {
        setError({ message: "Cannot add that", description: check.reason  });
        return;
      }
      const line: OfflineCartLine = { variantId: item.variantId, sku: item.sku, name: `${item.name} ${item.variantName}`.trim(), quantity: nextQuantity, unitPrice: item.price };
      setCart((prev) => (existing ? prev.map((l) => (l.variantId === item.variantId ? line : l)) : [...prev, line]));
      // The cached availability drops immediately so the till cannot oversell what it knows about.
      setCatalog((prev) => prev.map((c) => (c.variantId === item.variantId ? { ...c, available: Math.max(0, c.available - quantity) } : c)));
    },
    [cart],
  );

  const scanBarcode = useCallback(
    (code: string) => {
      const trimmed = code.trim();
      if (!trimmed) return;
      const item = findByBarcode(catalog, trimmed);
      if (!item) {
        setError({ message: "Unknown barcode", description: `${trimmed} is not in the cached catalogue. Try a search, or refresh the catalogue when online.` });
        return;
      }
      setSearch(trimmed);
      void addToCart(item);
    },
    [addToCart, catalog],
  );

  const completeSale = useCallback(async () => {
    setError(null);
    if (!cart.length) {
      setError({ message: "Empty basket", description: "Add at least one product before completing a sale." });
      return;
    }
    if (!meta.deviceKey) {
      setError({ message: "Device not ready", description: "This till has no device identity yet. Reload the page." });
      return;
    }
    const sale: QueuedSale = {
      idempotencyKey: newIdempotencyKey(),
      deviceKey: meta.deviceKey,
      clientCreatedAt: new Date().toISOString(),
      customerName: customerName.trim() || "Walk-in customer",
      note: note.trim(),
      lines: cart,
      subtotal: totals.subtotal,
      discount: totals.discount,
      total: totals.total,
      status: "PENDING",
      attempts: 0,
      lastError: null,
      orderNumber: null,
      warnings: [],
    };
    try {
      const nextMeta = { ...meta, receiptSequence: meta.receiptSequence + 1 };
      await putSale(sale);
      await writeMeta(nextMeta);
      setMeta(nextMeta);
      setQueue((prev) => [...prev, sale]);
      setLastSale({ sale, reference: localReceiptReference(nextMeta.receiptSequence) });
      setCart([]);
      setDiscount("");
      setCustomerName("");
      setTendered("");
      setNote("");
      setPauseAutoSync(false);
    } catch (e) {
      setStorageError(
        e instanceof OfflineStorageError
          ? { message: "Sale not saved", description: e.message  }
          : { message: "Sale not saved", description: "The device could not store this sale. Do not hand over goods until it is recorded." },
      );
    }
  }, [cart, customerName, meta, note, totals.discount, totals.subtotal, totals.total]);

  const discard = useCallback(async (idempotencyKey: string) => {
    await removeSale(idempotencyKey).catch(() => undefined);
    setQueue((prev) => prev.filter((s) => s.idempotencyKey !== idempotencyKey));
    setLastSale((prev) => (prev?.sale.idempotencyKey === idempotencyKey ? null : prev));
    setConfirmDiscard(null);
  }, []);

  const statusBadge = (sale: QueuedSale) => {
    if (sale.status === "SYNCED" && sale.orderNumber) return <span className="badge badge-green">Posted · {sale.orderNumber}</span>;
    if (sale.status === "SYNCED") return <span className="badge badge-green">Posted</span>;
    if (sale.status === "SYNCING") return <span className="badge badge-gold">Syncing</span>;
    if (sale.status === "FAILED") return <span className="badge">Needs review</span>;
    return <span className="badge badge-gold">Awaiting sync</span>;
  };

  return (
    <section className="rounded-xl border border-line bg-card">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
        <div>
          <h2 className="text-sm font-semibold">Offline register</h2>
          <p className="text-xs text-muted">
            Cash sales captured on this device. They are posted to AVALON — with real stock checks and the real order number — when a connection returns.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className={cn("badge", online ? "badge-green" : "badge-gold")}>
            {online ? <Wifi className="mr-1 inline h-3 w-3" /> : <CloudOff className="mr-1 inline h-3 w-3" />}
            {online ? "Online" : "Offline"}
          </span>
          <span className="badge">
            {catalog.length.toLocaleString()} products cached
            {meta.catalogCachedAt ? ` · ${new Date(meta.catalogCachedAt).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" })}` : ""}
          </span>
          <button type="button" className="btn btn-sm btn-outline" onClick={() => void refreshCatalog()} disabled={refreshingCatalog || !online}>
            <RefreshCw className={cn("mr-1 h-3 w-3", refreshingCatalog && "animate-spin")} />
            {refreshingCatalog ? "Updating" : "Update catalogue"}
          </button>
          <button type="button" className="btn btn-sm btn-gold" onClick={() => void syncNow()} disabled={syncing || !online || !unsyncedCount}>
            {syncing ? "Syncing…" : `Sync now${unsyncedCount ? ` (${unsyncedCount})` : ""}`}
          </button>
          <Link className="btn btn-sm btn-ghost" href="/admin/shifts">
            Cash drawer
          </Link>
        </div>
      </header>

      {storageError ? (
        <div className="px-4 pt-3">
          <ErrorAlert error={storageError} />
        </div>
      ) : null}
      {error ? (
        <div className="px-4 pt-3">
          <ErrorAlert error={error} onRetry={() => setError(null)} />
        </div>
      ) : null}

      {pauseAutoSync ? (
        <p className="mx-4 mt-3 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning-ink">
          Automatic sync is paused — the server needs you to sign in again. The queue is safe; press <strong>Sync now</strong> after signing in.
        </p>
      ) : null}

      <div className="grid gap-4 p-4 lg:grid-cols-[1.15fr_1fr]">
        {/* Products */}
        <div className="space-y-3">
          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="offline-search">
                Search cached products
              </label>
              <input id="offline-search" className="input" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Name, SKU or brand" autoComplete="off" />
            </div>
            <div>
              <label className="label" htmlFor="offline-barcode">
                Barcode
              </label>
              <input
                id="offline-barcode"
                className="input"
                placeholder="Scan or type, then Enter"
                autoComplete="off"
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    scanBarcode((e.target as HTMLInputElement).value);
                    (e.target as HTMLInputElement).value = "";
                  }
                }}
              />
            </div>
          </div>

          {!catalog.length ? (
            <p className="rounded-lg border border-line px-3 py-6 text-center text-sm text-muted">
              No catalogue cached on this device yet. Connect once and press <strong>Update catalogue</strong>; after that the till works offline.
            </p>
          ) : (
            <div className="max-h-80 overflow-y-auto rounded-lg border border-line">
              <table className="table">
                <thead>
                  <tr>
                    <th>Product</th>
                    <th>SKU</th>
                    <th>Price</th>
                    <th>On device</th>
                    <th><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {results.map((item) => (
                    <tr key={item.variantId}>
                      <td>
                        <div className="font-medium">{item.name}</div>
                        <div className="text-xs text-faint">{item.variantName}</div>
                      </td>
                      <td className="font-mono text-xs text-muted">{item.sku}</td>
                      <td className="whitespace-nowrap">{formatMoney(item.price)}</td>
                      <td className="text-muted">{item.available}</td>
                      <td>
                        <button type="button" className="btn btn-sm btn-outline" onClick={() => void addToCart(item)} disabled={item.available < 1}>
                          Add
                        </button>
                      </td>
                    </tr>
                  ))}
                  {!results.length ? (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-muted">
                        Nothing in the cached catalogue matches “{search}”.
                      </td>
                    </tr>
                  ) : null}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Basket */}
        <div className="space-y-3">
          <div className="rounded-lg border border-line">
            <div className="border-b border-line px-3 py-2 text-xs uppercase tracking-wide text-faint">Basket</div>
            {cart.length ? (
              <ul className="divide-y divide-line">
                {cart.map((line) => (
                  <li key={line.variantId} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                    <div className="min-w-0">
                      <div className="truncate">{line.name}</div>
                      <div className="text-xs text-faint">
                        {formatMoney(line.unitPrice)} each · {line.sku}
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      <button type="button" className="btn btn-sm btn-outline" onClick={() => setCart((prev) => prev.map((l) => (l.variantId === line.variantId ? { ...l, quantity: Math.max(1, l.quantity - 1) } : l)))} aria-label={`Reduce ${line.name}`}>
                        −
                      </button>
                      <span className="w-8 text-center tabular-nums">{line.quantity}</span>
                      <button
                        type="button"
                        className="btn btn-sm btn-outline"
                        onClick={() => {
                          const cached = catalog.find((c) => c.variantId === line.variantId);
                          if (!cached) {
                            setError({ message: "Not in the cached catalogue", description: `${line.name} is no longer in this device's catalogue. Remove the line, or refresh the catalogue when online.` });
                            return;
                          }
                          void addToCart(cached);
                        }}
                        aria-label={`Add another ${line.name}`}
                      >
                        +
                      </button>
                      <button type="button" className="btn btn-sm btn-ghost" onClick={() => setCart((prev) => prev.filter((l) => l.variantId !== line.variantId))} aria-label={`Remove ${line.name}`}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="px-3 py-6 text-center text-sm text-muted">Nothing in the basket yet.</p>
            )}
          </div>

          <div className="grid gap-2 sm:grid-cols-2">
            <div>
              <label className="label" htmlFor="offline-customer">
                Customer (optional)
              </label>
              <input id="offline-customer" className="input" value={customerName} onChange={(e) => setCustomerName(e.target.value)} placeholder="Walk-in customer" />
            </div>
            {canDiscount ? (
              <div>
                <label className="label" htmlFor="offline-discount">
                  Discount (₦)
                </label>
                <input id="offline-discount" className="input" type="number" min={0} step="0.01" value={discount} onChange={(e) => setDiscount(e.target.value)} />
              </div>
            ) : null}
            <div>
              <label className="label" htmlFor="offline-tendered">
                Cash tendered (₦)
              </label>
              <input id="offline-tendered" className="input" type="number" min={0} step="0.01" value={tendered} onChange={(e) => setTendered(e.target.value)} />
            </div>
            <div>
              <label className="label" htmlFor="offline-note">
                Note (optional)
              </label>
              <input id="offline-note" className="input" value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. customer collecting balance" />
            </div>
          </div>

          <div className="rounded-lg border border-line p-3 text-sm">
            <div className="flex justify-between text-muted">
              <span>Subtotal</span>
              <span className="tabular-nums">{formatMoney(totals.subtotal)}</span>
            </div>
            {totals.discount > 0 ? (
              <div className="flex justify-between text-muted">
                <span>Discount</span>
                <span className="tabular-nums">−{formatMoney(totals.discount)}</span>
              </div>
            ) : null}
            <div className="mt-1 flex justify-between border-t border-line pt-1 text-base font-semibold">
              <span>Total (cash)</span>
              <span className="tabular-nums">{formatMoney(totals.total)}</span>
            </div>
            {tenderedMinor > 0 ? (
              <div className="mt-1 flex justify-between text-muted">
                <span>Change due</span>
                <span className="tabular-nums">{formatMoney(change)}</span>
              </div>
            ) : null}
            <p className="mt-2 text-xs text-faint">Cash only. Card and transfer payments must be taken on the online register — an offline sale is never shown as a confirmed payment.</p>
          </div>

          <button type="button" className="btn btn-gold w-full" onClick={() => void completeSale()} disabled={!cart.length || !ready}>
            Complete cash sale · {formatMoney(totals.total)}
          </button>

          {lastSale ? (
            <div className="rounded-lg border border-warning/40 bg-warning/5 p-3 text-sm">
              <div className="flex items-center justify-between gap-2">
                <span className="font-medium">Receipt {lastSale.reference}</span>
                <span className="badge badge-gold">Awaiting sync</span>
              </div>
              <p className="mt-1 text-xs text-muted">
                {lastSale.sale.lines.length} line(s) · {formatMoney(lastSale.sale.total)} cash. VAT is calculated by AVALON when this posts. Print this slip and mark it
                <strong> NOT YET POSTED</strong>.
              </p>
            </div>
          ) : null}
        </div>
      </div>

      {/* Queue */}
      <div className="border-t border-line">
        <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
          <div className="text-sm">
            <span className="font-semibold">Device queue</span>
            <span className="ml-2 text-xs text-muted">
              {queue.length} kept on this device · {unsyncedCount} not yet posted · {formatMoney(unpostedCash(queue))} unposted cash
              {failedCount ? ` · ${failedCount} needing review` : ""}
              {!online && unsyncedCount ? ` · next attempt ${describeDelay(nextAttemptIn)}` : ""}
            </span>
          </div>
          {lastSync ? (
            <span className="text-xs text-faint">
              Last sync {new Date(lastSync.at).toLocaleTimeString("en-NG", { hour: "2-digit", minute: "2-digit" })}: {lastSync.accepted} posted
              {lastSync.duplicates ? `, ${lastSync.duplicates} already recorded` : ""}
              {lastSync.conflicts ? `, ${lastSync.conflicts} flagged` : ""}
              {lastSync.failed ? `, ${lastSync.failed} failed` : ""}
            </span>
          ) : null}
        </div>
        <div className="overflow-x-auto table-scroll" tabIndex={0}>
          <table className="table">
            <thead>
              <tr>
                <th>Captured</th>
                <th>Customer</th>
                <th>Lines</th>
                <th>Total</th>
                <th>Status</th>
                <th>Notes from AVALON</th>
                <th><span className="sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {[...queue].reverse().map((sale) => (
                <tr key={sale.idempotencyKey}>
                  <td className="whitespace-nowrap text-muted">
                    {new Date(sale.clientCreatedAt).toLocaleString("en-NG", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
                    <div className="text-xs text-faint">{sale.attempts ? `${sale.attempts} attempt(s)` : "not sent yet"}</div>
                  </td>
                  <td>{sale.customerName}</td>
                  <td className="text-muted">{sale.lines.length}</td>
                  <td className="whitespace-nowrap">{formatMoney(sale.total)}</td>
                  <td>{statusBadge(sale)}</td>
                  <td className="max-w-xs text-xs">
                    {sale.warnings.length ? (
                      <span className="flex items-start gap-1 text-warning">
                        <TriangleAlert className="mt-0.5 h-3 w-3 shrink-0" />
                        <span>{sale.warnings.join(" ")}</span>
                      </span>
                    ) : sale.lastError ? (
                      <span className="text-muted">{sale.lastError}</span>
                    ) : (
                      <span className="text-faint">—</span>
                    )}
                  </td>
                  <td>
                    {sale.status === "SYNCED" ? (
                      confirmDiscard === sale.idempotencyKey ? (
                        <span className="flex gap-1">
                          <button type="button" className="btn btn-sm" onClick={() => void discard(sale.idempotencyKey)}>
                            Clear
                          </button>
                          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setConfirmDiscard(null)}>
                            Keep
                          </button>
                        </span>
                      ) : (
                        <button type="button" className="btn btn-sm btn-ghost" onClick={() => setConfirmDiscard(sale.idempotencyKey)}>
                          Clear
                        </button>
                      )
                    ) : sale.status === "FAILED" ? (
                      <span className="flex gap-1">
                        <button type="button" className="btn btn-sm btn-outline" onClick={() => void syncNow()} disabled={syncing || !online}>
                          Retry
                        </button>
                        {confirmDiscard === sale.idempotencyKey ? (
                          <>
                            <button type="button" className="btn btn-sm" onClick={() => void discard(sale.idempotencyKey)}>
                              Abandon
                            </button>
                            <button type="button" className="btn btn-sm btn-ghost" onClick={() => setConfirmDiscard(null)}>
                              Keep
                            </button>
                          </>
                        ) : (
                          <button type="button" className="btn btn-sm btn-ghost" onClick={() => setConfirmDiscard(sale.idempotencyKey)}>
                            Abandon
                          </button>
                        )}
                      </span>
                    ) : (
                      <span className="text-xs text-faint">queued</span>
                    )}
                  </td>
                </tr>
              ))}
              {!queue.length ? (
                <tr>
                  <td colSpan={7} className="py-8 text-center text-muted">
                    No sales kept on this device. Anything you complete offline appears here until AVALON confirms it.
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
