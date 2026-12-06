"use client";

/**
 * Browser persistence for the offline POS register.
 *
 * IndexedDB, not localStorage: a busy till accumulates a catalogue of a few thousand products plus
 * a sale queue, and both must survive the tab being closed, the browser being restarted and the
 * device losing power mid-shift. Nothing here talks to the network.
 *
 * Every failure is surfaced as a typed `OfflineStorageError` with a message a cashier can act on —
 * a silent fallback to memory would lose queued sales, which is the one thing this layer must not
 * do.
 */

import type { OfflineCatalogItem, QueuedSale } from "./offline-queue";

const DB_NAME = "aurex-pos";
const DB_VERSION = 1;
const STORE_QUEUE = "queue";
const STORE_META = "meta";
const STORE_CATALOG = "catalog";

export class OfflineStorageError extends Error {
  constructor(message: string, readonly code: "UNAVAILABLE" | "QUOTA" | "READ" | "WRITE") {
    super(message);
    this.name = "OfflineStorageError";
  }
}

export type OfflineMeta = {
  deviceKey: string;
  deviceName: string;
  branchId: string | null;
  catalogRevision: string | null;
  catalogCachedAt: string | null;
  lastSyncAt: string | null;
  receiptSequence: number;
};

export const DEFAULT_META: OfflineMeta = {
  deviceKey: "",
  deviceName: "",
  branchId: null,
  catalogRevision: null,
  catalogCachedAt: null,
  lastSyncAt: null,
  receiptSequence: 0,
};

export function isOfflineStorageAvailable(): boolean {
  return typeof indexedDB !== "undefined";
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!isOfflineStorageAvailable()) {
      reject(new OfflineStorageError("This browser has no local storage, so offline sales cannot be kept.", "UNAVAILABLE"));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_QUEUE)) database.createObjectStore(STORE_QUEUE, { keyPath: "idempotencyKey" });
      if (!database.objectStoreNames.contains(STORE_META)) database.createObjectStore(STORE_META);
      if (!database.objectStoreNames.contains(STORE_CATALOG)) database.createObjectStore(STORE_CATALOG);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new OfflineStorageError("Could not open the offline POS database.", "READ"));
    request.onblocked = () => reject(new OfflineStorageError("Another AVALON POS tab is holding the offline database. Close it and reload.", "READ"));
  });
}

function tx<T>(store: string, mode: IDBTransactionMode, run: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  return openDb().then(
    (database) =>
      new Promise<T>((resolve, reject) => {
        const transaction = database.transaction(store, mode);
        const request = run(transaction.objectStore(store));
        transaction.oncomplete = () => {
          database.close();
          resolve((request as IDBRequest<T> | undefined)?.result as T);
        };
        transaction.onerror = () => {
          const domError = transaction.error;
          database.close();
          reject(
            domError?.name === "QuotaExceededError"
              ? new OfflineStorageError("This device is out of storage space. Sync the queue, then clear old receipts.", "QUOTA")
              : new OfflineStorageError(domError?.message || "Local POS storage failed.", "WRITE"),
          );
        };
        transaction.onabort = () => {
          database.close();
          reject(new OfflineStorageError("The offline POS storage operation was cancelled.", "WRITE"));
        };
      }),
  );
}

/* ───────────────────────────── Meta ───────────────────────────── */

export async function readMeta(): Promise<OfflineMeta> {
  try {
    const stored = await tx<OfflineMeta | undefined>(STORE_META, "readonly", (s) => s.get("meta"));
    return { ...DEFAULT_META, ...(stored ?? {}) };
  } catch (e) {
    if (e instanceof OfflineStorageError && e.code === "READ") return { ...DEFAULT_META };
    throw e;
  }
}

export async function writeMeta(meta: OfflineMeta): Promise<void> {
  await tx(STORE_META, "readwrite", (s) => s.put(meta, "meta"));
}

/* ───────────────────────────── Queue ───────────────────────────── */

export async function readQueue(): Promise<QueuedSale[]> {
  const rows = await tx<QueuedSale[]>(STORE_QUEUE, "readonly", (s) => s.getAll());
  return (rows ?? []).sort((a, b) => a.clientCreatedAt.localeCompare(b.clientCreatedAt));
}

export async function putSale(sale: QueuedSale): Promise<void> {
  await tx(STORE_QUEUE, "readwrite", (s) => s.put(sale));
}

export async function putSales(sales: QueuedSale[]): Promise<void> {
  await tx(STORE_QUEUE, "readwrite", (s) => {
    for (const sale of sales) s.put(sale);
  });
}

export async function removeSale(idempotencyKey: string): Promise<void> {
  await tx(STORE_QUEUE, "readwrite", (s) => s.delete(idempotencyKey));
}

/* ───────────────────────────── Catalogue ───────────────────────────── */

export async function readCatalog(): Promise<OfflineCatalogItem[]> {
  const rows = await tx<OfflineCatalogItem[]>(STORE_CATALOG, "readonly", (s) => s.getAll());
  return rows ?? [];
}

/** Replaces the cached catalogue in one transaction so a partial download never leaves a half catalogue. */
export async function writeCatalog(items: OfflineCatalogItem[]): Promise<void> {
  await tx(STORE_CATALOG, "readwrite", (s) => {
    s.clear();
    for (const item of items) s.put(item);
  });
}
