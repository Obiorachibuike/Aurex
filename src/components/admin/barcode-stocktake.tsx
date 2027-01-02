"use client";

import { Camera, CameraOff, ScanBarcode, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { useActionState } from "react";
import { applyStocktakeAction, lookupVariantByCodeAction } from "@/actions/stocktake";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";

type FoundVariant = { variantId: string; sku: string; productName: string; variantName: string; onHand: number; reserved: number };
type QueueEntry = { variantId: string; sku: string; productName: string; counted: number };

const STORAGE_KEY = "aurex-stocktake-queue";

/**
 * Shelf-side counting: scan a barcode/SKU with the phone camera (or
 * type it), enter the counted quantity, and queue it locally — the
 * queue survives a reload and is submitted through the same
 * preview-apply stocktake path as the spreadsheet upload.
 */
export function BarcodeStocktake() {
  const router = useRouter();
  const [lookupState, lookupAction] = useActionState(lookupVariantByCodeAction, null);
  const foundRaw: FoundVariant | null = lookupState?.ok && lookupState.data ? (lookupState.data as FoundVariant) : null;
  const [dismissedSku, setDismissedSku] = useState<string | null>(null);
  const found = foundRaw && foundRaw.sku !== dismissedSku ? foundRaw : null;
  const [qty, setQty] = useState("");
  const [queue, setQueue] = useState<QueueEntry[]>([]);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState("");
  const codeRef = useRef<HTMLInputElement>(null);
  const lookupFormRef = useRef<HTMLFormElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);

  // Restore any queued counts from an interrupted session.
  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as QueueEntry[];
        if (Array.isArray(parsed)) {
          // eslint-disable-next-line react-hooks/set-state-in-effect -- intentional localStorage hydration after mount
          setQueue(parsed.filter((e) => e && typeof e.variantId === "string" && typeof e.counted === "number"));
        }
      }
    } catch {
      // Corrupt storage just means starting fresh.
    }
  }, []);

  const persist = useCallback((next: QueueEntry[]) => {
    setQueue(next);
    try {
      if (next.length) localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
      else localStorage.removeItem(STORAGE_KEY);
    } catch {
      // Storage unavailable — the queue still works for this visit.
    }
  }, []);

  const stopScan = useCallback(() => {
    if (timerRef.current) window.clearInterval(timerRef.current);
    timerRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setScanning(false);
  }, []);

  useEffect(() => stopScan, [stopScan]);

  const startScan = async () => {
    setScanError("");
    const w = window as unknown as { BarcodeDetector?: new (opts?: { formats: string[] }) => { detect: (source: HTMLVideoElement) => Promise<{ rawValue: string }[]> } };
    if (!navigator.mediaDevices?.getUserMedia || !w.BarcodeDetector) {
      setScanError("Live camera scanning needs a browser with barcode detection (Chrome on Android works best). Type the SKU or barcode instead — everything else is the same.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => undefined);
      }
      const detector = new w.BarcodeDetector({ formats: ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "qr_code"] });
      setScanning(true);
      timerRef.current = window.setInterval(async () => {
        if (!videoRef.current || videoRef.current.readyState < 2) return;
        try {
          const codes = await detector.detect(videoRef.current);
          const value = codes[0]?.rawValue;
          if (value) {
            stopScan();
            if (codeRef.current) codeRef.current.value = value;
            lookupFormRef.current?.requestSubmit();
          }
        } catch {
          // Single-frame detection failures are normal while aiming.
        }
      }, 350);
    } catch {
      setScanError("Camera access was denied or unavailable. Type the SKU or barcode instead.");
      setScanning(false);
    }
  };

  const addToQueue = () => {
    if (!found) return;
    const counted = Number(qty);
    if (!Number.isInteger(counted) || counted < 0) return;
    persist([...queue.filter((q) => q.variantId !== found.variantId), { variantId: found.variantId, sku: found.sku, productName: found.productName, counted }]);
    setDismissedSku(found.sku);
    setQty("");
    if (codeRef.current) codeRef.current.value = "";
  };

  const clearAfterApply = () => {
    persist([]);
    router.refresh();
  };

  return (
    <div data-testid="barcode-stocktake">
      <form ref={lookupFormRef} action={lookupAction} onSubmit={() => { setDismissedSku(null); setQty(""); }} className="flex flex-wrap items-end gap-2">
        <div className="min-w-56 flex-1">
          <label className="label" htmlFor="barcode-code">SKU or barcode</label>
          <input id="barcode-code" ref={codeRef} name="code" className="input font-mono" placeholder="Scan or type, e.g. AUR-BAT-000123" autoComplete="off" data-testid="barcode-code" />
        </div>
        <button type="submit" className="btn btn-outline">Look up</button>
        {scanning ? (
          <button type="button" className="btn btn-outline" onClick={stopScan}><CameraOff className="size-4" aria-hidden /> Stop camera</button>
        ) : (
          <button type="button" className="btn btn-outline" onClick={startScan} data-testid="barcode-scan-btn"><Camera className="size-4" aria-hidden /> Scan</button>
        )}
      </form>
      {scanning ? (
        <div className="mt-3 overflow-hidden rounded-lg border border-line">
          <video ref={videoRef} className="max-h-64 w-full object-cover" playsInline muted />
        </div>
      ) : null}
      {scanError ? <p role="alert" className="mt-3 text-sm text-red-600">{scanError}</p> : null}
      {lookupState && !lookupState.ok && lookupState.error ? (
        <p role="alert" className="mt-3 rounded-lg border border-error/40 bg-error/10 px-3.5 py-2.5 text-sm text-error-ink">{lookupState.error}</p>
      ) : null}

      {found ? (
        <div className="mt-4 rounded-lg border border-gold/40 bg-gold/5 p-3" data-testid="barcode-found">
          <p className="text-sm">
            <span className="font-medium">{found.productName}</span> · <span className="font-mono text-xs">{found.sku}</span> · {found.variantName}
            <span className="block text-muted">System shows {found.onHand} on hand ({found.reserved} reserved).</span>
          </p>
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <div>
              <label className="label" htmlFor="barcode-qty">Counted quantity</label>
              <input id="barcode-qty" type="number" min="0" step="1" value={qty} onChange={(e) => setQty(e.target.value)} className="input w-32" placeholder="e.g. 14" data-testid="barcode-qty" />
            </div>
            <button type="button" className="btn btn-gold btn-sm" onClick={addToQueue} disabled={qty === "" || Number(qty) < 0}>
              <ScanBarcode className="size-4" aria-hidden /> Queue count
            </button>
          </div>
        </div>
      ) : lookupState?.ok && !lookupState.data ? (
        <p className="mt-3 text-sm text-red-600" data-testid="barcode-not-found">{lookupState.message}</p>
      ) : null}

      {queue.length ? (
        <div className="mt-4" data-testid="barcode-queue">
          <p className="mb-2 text-sm font-medium">Queued counts ({queue.length}) — saved on this device until applied</p>
          <ul className="grid gap-1.5">
            {queue.map((q) => (
              <li key={q.variantId} className="flex items-center justify-between gap-2 rounded-md border border-line px-3 py-2 text-sm">
                <span className="min-w-0"><span className="font-mono text-xs">{q.sku}</span> · {q.productName}</span>
                <span className="flex items-center gap-2">
                  <span className="font-medium tabular-nums">counted {q.counted}</span>
                  <button type="button" onClick={() => persist(queue.filter((x) => x.variantId !== q.variantId))} aria-label={`Remove ${q.sku} from queue`} className="text-faint hover:text-red-600">
                    <Trash2 className="size-4" aria-hidden />
                  </button>
                </span>
              </li>
            ))}
          </ul>
          <ActionForm action={applyStocktakeAction} onSuccess={clearAfterApply} inlineSuccess className="mt-3">
            <input type="hidden" name="payload" value={JSON.stringify(queue.map((q) => ({ variantId: q.variantId, sku: q.sku, counted: q.counted })))} />
            <SubmitButton confirm="Apply these queued counts to stock now?" pendingLabel="Applying…">Apply queued counts</SubmitButton>
          </ActionForm>
        </div>
      ) : null}
    </div>
  );
}
