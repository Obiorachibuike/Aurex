"use client";

import {
  Banknote,
  Camera,
  CreditCard,
  FileUp,
  Landmark,
  ClipboardPaste,
  Minus,
  Plus,
  Printer,
  ScanBarcode,
  Search,
  ShoppingBag,
  Split,
  Trash2,
  UserCheck,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { checkoutPosAction, lookupPosOrderListAction, searchPosCustomersAction, searchPosProductsAction } from "@/actions/pos";
import { parsePosOrderList } from "@/lib/pos-order-list";
import { ProductImage } from "@/components/ui/bits";
import { ErrorAlert, type StructuredUiError } from "@/components/ui/error-alert";
import { cn, formatDate, formatMoney, parseMoney } from "@/lib/utils";
import type { PosCustomerSummary, PosSaleReceipt, PosTenderMethod } from "@/services/pos";

type Product = {
  variantId: string;
  productId: string;
  name: string;
  slug: string;
  variantName: string;
  sku: string;
  barcode: string | null;
  price: number;
  wholesalePrice: number | null;
  minWholesaleQty: number;
  available: number;
  imageUrl: string | null;
  brand: string | null;
  category: string;
  warrantyMonths: number;
};

type CartLine = Product & { quantity: number };
type PosListMatch = { rowNumber: number; productKey: string; quantity: number; candidates: Product[]; exact: boolean; selectedVariantId: string };


type DailySummary = {
  salesCount: number;
  revenue: number;
  wholesaleCount: number;
  byTender: Record<string, number>;
  recent: {
    id: string;
    number: string;
    customerName: string;
    pricingTier: string;
    total: number;
    status: string;
    createdAt: string | Date;
    cashierName: string | null;
  }[];
};

type BarcodeDetectorLike = {
  detect(source: HTMLVideoElement): Promise<{ rawValue?: string }[]>;
};

const TENDER_LABELS: Record<string, string> = {
  CASH: "Cash",
  CARD_TERMINAL: "POS Card Terminal",
  BANK_TRANSFER: "Bank Transfer",
  SPLIT: "Split Tender",
  CREDIT: "Pay on Account",
};

export function PosWorkspace({
  initialProducts,
  dailySummary,
  canViewOrders,
  canDiscount,
}: {
  initialProducts: Product[];
  dailySummary: DailySummary;
  canViewOrders: boolean;
  canDiscount: boolean;
}) {
  const [products, setProducts] = useState(initialProducts);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [query, setQuery] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [orderListText, setOrderListText] = useState("");
  const [orderListPreview, setOrderListPreview] = useState<PosListMatch[]>([]);
  const [orderListBusy, setOrderListBusy] = useState(false);
  const [orderListIssues, setOrderListIssues] = useState<string[]>([]);

  // Customer attachment & wholesale pricing
  const [customerQuery, setCustomerQuery] = useState("");
  const [customerResults, setCustomerResults] = useState<PosCustomerSummary[]>([]);
  const [attachedCustomer, setAttachedCustomer] = useState<PosCustomerSummary | null>(null);
  const [customerName, setCustomerName] = useState("Walk-in customer");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");

  // Payment tender & discount
  const [paymentMethod, setPaymentMethod] = useState<"CASH" | "CARD_TERMINAL" | "BANK_TRANSFER" | "SPLIT" | "CREDIT">("CASH");
  const [splitMethodA, setSplitMethodA] = useState<PosTenderMethod>("CASH");
  const [splitAmountANaira, setSplitAmountANaira] = useState("");
  const [splitMethodB, setSplitMethodB] = useState<PosTenderMethod>("CARD_TERMINAL");
  const [cashTenderedNaira, setCashTenderedNaira] = useState("");
  const [discountNaira, setDiscountNaira] = useState("");
  const [note, setNote] = useState("");

  // Camera barcode scanner state
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraSupported, setCameraSupported] = useState(true);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const [message, setMessage] = useState("");
  const [error, setError] = useState<StructuredUiError | null>(null);
  const [receipt, setReceipt] = useState<PosSaleReceipt | null>(null);
  const [lastChangeDue, setLastChangeDue] = useState(0);
  const [busy, startTransition] = useTransition();
  const scanRef = useRef<HTMLInputElement>(null);
  const idempotencyKey = useRef(crypto.randomUUID());

  const categories = useMemo(
    () => [...new Set(products.map((p) => p.category))].sort(),
    [products],
  );

  const visibleProducts = useMemo(
    () => (categoryFilter ? products.filter((p) => p.category === categoryFilter) : products),
    [products, categoryFilter],
  );

  const wholesaleActive = Boolean(attachedCustomer?.wholesaleApproved);

  const unitPriceFor = (line: CartLine) => {
    if (wholesaleActive && line.wholesalePrice && line.wholesalePrice > 0 && line.quantity >= line.minWholesaleQty) {
      return line.wholesalePrice;
    }
    return line.price;
  };

  const subtotal = useMemo(
    () => cart.reduce((sum, line) => sum + unitPriceFor(line) * line.quantity, 0),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cart, wholesaleActive],
  );

  const discountKobo = useMemo(() => {
    if (!canDiscount || !discountNaira.trim()) return 0;
    const parsed = parseMoney(discountNaira);
    if (!parsed || parsed < 0) return 0;
    return Math.min(parsed, subtotal);
  }, [canDiscount, discountNaira, subtotal]);

  const netBeforeTax = Math.max(0, subtotal - discountKobo);
  const cashTenderedKobo = parseMoney(cashTenderedNaira) ?? 0;
  const changePreview = paymentMethod === "CASH" && cashTenderedKobo > netBeforeTax ? cashTenderedKobo - netBeforeTax : 0;
  const splitLegAKobo = parseMoney(splitAmountANaira) ?? 0;
  const splitLegBKobo = Math.max(0, netBeforeTax - splitLegAKobo);

  useEffect(() => {
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  async function toggleCameraScanner() {
    if (cameraOpen) {
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      setCameraOpen(false);
      return;
    }
    const DetectorCtor = (window as unknown as { BarcodeDetector?: new (opts?: { formats?: string[] }) => BarcodeDetectorLike }).BarcodeDetector;
    if (!DetectorCtor || !navigator.mediaDevices?.getUserMedia) {
      setCameraSupported(false);
      setError({
        message: "Live camera barcode detection is not supported in this browser.",
        description: "Use a USB/Bluetooth barcode scanner in the Barcode Scanner field, or type the barcode/SKU manually.",
        code: "POS_CAMERA_UNSUPPORTED",
      });
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      streamRef.current = stream;
      setCameraOpen(true);
      requestAnimationFrame(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play();
        }
      });
      const detector = new DetectorCtor({ formats: ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "qr_code"] });
      const scanLoop = async () => {
        if (!streamRef.current) return;
        if (videoRef.current && videoRef.current.readyState >= 2) {
          try {
            const codes = await detector.detect(videoRef.current);
            const raw = codes[0]?.rawValue?.trim();
            if (raw) {
              streamRef.current.getTracks().forEach((t) => t.stop());
              streamRef.current = null;
              setCameraOpen(false);
              search(raw, true);
              return;
            }
          } catch {
            // ignore frame decode error
          }
        }
        if (streamRef.current) setTimeout(scanLoop, 250);
      };
      setTimeout(scanLoop, 400);
    } catch {
      setError({
        message: "Camera permission was denied or no camera was found.",
        action: "Allow camera access in your browser settings or use the keyboard/USB barcode scanner field.",
        code: "POS_CAMERA_DENIED",
      });
    }
  }

  async function previewOrderList() {
    setError(null); setMessage(""); setOrderListPreview([]); setOrderListIssues([]);
    const parsed = parsePosOrderList(orderListText);
    if (!parsed.rows.length) { setError({ message: "Paste or upload a product list first.", code: "POS_LIST_EMPTY" }); return; }
    if (parsed.rows.length > 100) { setError({ message: "A POS sale list can contain up to 100 rows. Split larger lists into separate sales.", code: "POS_LIST_TOO_LARGE" }); return; }
    const invalid = parsed.rows.filter((row) => row.issue);
    setOrderListIssues(invalid.map((row) => `Row ${row.rowNumber}: ${row.issue}`));
    const valid = parsed.rows.filter((row) => !row.issue);
    if (!valid.length) return;
    setOrderListBusy(true);
    const result = await lookupPosOrderListAction(JSON.stringify(valid.map(({ rowNumber, productKey, quantity }) => ({ rowNumber, productKey, quantity }))));
    setOrderListBusy(false);
    if (!result.ok || !result.data) { setError({ message: result.error ?? "Could not match this list against the POS catalogue.", code: result.code, description: result.description, action: result.action, referenceId: result.referenceId }); return; }
    setOrderListPreview(result.data.map((row) => ({ ...row, selectedVariantId: row.candidates.length === 1 ? row.candidates[0]!.variantId : "" })));
  }

  function updateListRow(rowNumber: number, update: Partial<PosListMatch>) {
    setOrderListPreview((rows) => rows.map((row) => row.rowNumber === rowNumber ? { ...row, ...update } : row));
  }

  function addOrderListToCart() {
    const unresolved = orderListPreview.filter((row) => !row.selectedVariantId);
    if (unresolved.length) { setError({ message: `Choose an exact product match for ${unresolved.length} row(s) before adding this list.`, code: "POS_LIST_UNRESOLVED" }); return; }
    const additions = new Map<string, { product: Product; quantity: number }>();
    for (const row of orderListPreview) {
      const product = row.candidates.find((candidate) => candidate.variantId === row.selectedVariantId);
      if (!product) continue;
      const existing = additions.get(product.variantId);
      additions.set(product.variantId, { product, quantity: (existing?.quantity ?? 0) + row.quantity });
    }
    const stockErrors: string[] = [];
    for (const { product, quantity } of additions.values()) {
      const already = cart.find((line) => line.variantId === product.variantId)?.quantity ?? 0;
      if (product.available < already + quantity) stockErrors.push(`${product.name}: requested ${already + quantity}, available ${product.available}`);
    }
    if (stockErrors.length) { setError({ message: "The list exceeds current available stock; the cart was not changed.", code: "POS_LIST_STOCK_LIMIT", description: stockErrors.join("\\n") }); return; }
    setCart((current) => {
      const merged = new Map(current.map((line) => [line.variantId, line]));
      for (const { product, quantity } of additions.values()) {
        const existing = merged.get(product.variantId);
        merged.set(product.variantId, existing ? { ...existing, quantity: existing.quantity + quantity } : { ...product, quantity });
      }
      return [...merged.values()];
    });
    setOrderListPreview([]); setOrderListText(""); setMessage("Customer list added to the current sale. Review quantities and totals before checkout."); setError(null);
  }

  function add(product: Product) {
    if (product.available < 1) {
      setError({ message: `${product.name} is out of stock.`, code: "OUT_OF_STOCK" });
      return;
    }
    setError(null);
    setMessage("");
    setCart((current) => {
      const found = current.find((line) => line.variantId === product.variantId);
      if (found) {
        if (found.quantity >= product.available) {
          setError({ message: `Only ${product.available} unit(s) of ${product.name} are currently available.`, code: "OUT_OF_STOCK" });
          return current;
        }
        return current.map((line) => (line.variantId === product.variantId ? { ...line, quantity: line.quantity + 1 } : line));
      }
      return [...current, { ...product, quantity: 1 }];
    });
  }

  function search(value: string, scanner = false) {
    const q = value.trim();
    if (scanner) setQuery("");
    setError(null);
    startTransition(async () => {
      const result = await searchPosProductsAction(q);
      if (!result.ok) {
        setError({
          message: result.error ?? "Product search failed.",
          code: result.code,
          description: result.description,
          action: result.action,
          referenceId: result.referenceId,
        });
        return;
      }
      const rows = result.data ?? [];
      setProducts(rows);
      if (scanner && q) {
        const exact = rows.find((p) => p.barcode?.toLowerCase() === q.toLowerCase() || p.sku.toLowerCase() === q.toLowerCase());
        if (!exact) {
          setError({
            message: rows.length
              ? `No exact barcode or SKU match for “${q}”. Choose a product below or check the code.`
              : `No product found for barcode “${q}”.`,
            code: "POS_SCAN_MISS",
          });
        } else {
          add(exact);
        }
        setQuery("");
        requestAnimationFrame(() => scanRef.current?.focus());
      }
    });
  }

  function lookupCustomer(q: string) {
    setCustomerQuery(q);
    if (q.trim().length < 2) {
      setCustomerResults([]);
      return;
    }
    startTransition(async () => {
      const res = await searchPosCustomersAction(q);
      if (res.ok && res.data) {
        setCustomerResults(res.data);
      }
    });
  }

  function attachCustomer(c: PosCustomerSummary) {
    setAttachedCustomer(c);
    setCustomerName(c.businessName ? `${c.name} (${c.businessName})` : c.name);
    setPhone(c.phone ?? "");
    setEmail(c.email);
    setCustomerQuery("");
    setCustomerResults([]);
  }

  function detachCustomer() {
    setAttachedCustomer(null);
    setCustomerName("Walk-in customer");
    setPhone("");
    setEmail("");
    setPaymentMethod((current) => current === "CREDIT" ? "CASH" : current);
  }

  function changeQuantity(variantId: string, step: number) {
    setCart((current) =>
      current.flatMap((line) => {
        if (line.variantId !== variantId) return [line];
        const quantity = line.quantity + step;
        if (quantity <= 0) return [];
        if (quantity > line.available) {
          setError({ message: `Only ${line.available} unit(s) are available for ${line.name}.`, code: "OUT_OF_STOCK" });
          return [line];
        }
        setError(null);
        return [{ ...line, quantity }];
      }),
    );
  }

  function checkout() {
    setError(null);
    setMessage("");

    if (paymentMethod === "SPLIT") {
      if (splitLegAKobo <= 0 || splitLegBKobo <= 0) {
        setError({
          message: "Enter a valid first tender amount so both split payment legs are greater than ₦0.",
          code: "POS_SPLIT_INVALID",
        });
        return;
      }
    }

    const payload = JSON.stringify({
      idempotencyKey: idempotencyKey.current,
      customerId: attachedCustomer?.id ?? null,
      customerName: customerName.trim() || "Walk-in customer",
      phone: phone.trim(),
      email: email.trim(),
      paymentMethod,
      splitPayments:
        paymentMethod === "SPLIT"
          ? [
              { method: splitMethodA, amount: splitLegAKobo },
              { method: splitMethodB, amount: splitLegBKobo },
            ]
          : undefined,
      discountAmount: discountKobo,
      note: note.trim() || undefined,
      lines: cart.map(({ variantId, quantity }) => ({ variantId, quantity })),
    });

    const changeAtSale = changePreview;

    startTransition(async () => {
      const result = await checkoutPosAction(payload);
      if (!result.ok || !result.data) {
        setError({
          message: result.error ?? "Sale could not be completed.",
          code: result.code,
          description: result.description,
          action: result.action,
          referenceId: result.referenceId,
        });
        return;
      }
      setReceipt(result.data);
      setLastChangeDue(changeAtSale);
      setMessage(result.data.replayed ? "This checkout was already recorded. Showing the original receipt." : "Sale completed, payment recorded, and inventory updated.");
      setCart([]);
      detachCustomer();
      setDiscountNaira("");
      setCashTenderedNaira("");
      setSplitAmountANaira("");
      setNote("");
      idempotencyKey.current = crypto.randomUUID();
      // Refresh product stock counts silently
      const refreshed = await searchPosProductsAction("");
      if (refreshed.ok && refreshed.data) setProducts(refreshed.data);
    });
  }

  return (
    <div className="space-y-5">
      {/* Daily Shift & Tender Summary */}
      <section className="grid grid-cols-2 gap-3 sm:grid-cols-5" aria-label="Today's POS summary">
        <div className="panel p-3.5">
          <p className="text-xs text-faint">Today&apos;s POS sales</p>
          <p className="mt-1 text-lg font-semibold tabular-nums">{dailySummary.salesCount}</p>
        </div>
        <div className="panel p-3.5">
          <p className="text-xs text-faint">Today&apos;s POS revenue</p>
          <p className="mt-1 text-lg font-semibold text-gold-bright tabular-nums">{formatMoney(dailySummary.revenue)}</p>
        </div>
        <div className="panel p-3.5">
          <p className="text-xs text-faint">Cash drawer</p>
          <p className="mt-1 text-sm font-semibold tabular-nums">{formatMoney(dailySummary.byTender.CASH ?? 0)}</p>
        </div>
        <div className="panel p-3.5">
          <p className="text-xs text-faint">POS terminal</p>
          <p className="mt-1 text-sm font-semibold tabular-nums">{formatMoney(dailySummary.byTender.CARD_TERMINAL ?? 0)}</p>
        </div>
        <div className="panel p-3.5 col-span-2 sm:col-span-1">
          <p className="text-xs text-faint">Bank transfer</p>
          <p className="mt-1 text-sm font-semibold tabular-nums">{formatMoney(dailySummary.byTender.BANK_TRANSFER ?? 0)}</p>
        </div>
      </section>

      {cart.length > 0 ? (
        <a href="#pos-current-sale" className="btn btn-gold fixed right-4 bottom-4 z-40 shadow-2xl xl:hidden" aria-label={`Review cart, ${cart.reduce((n, line) => n + line.quantity, 0)} items, ${formatMoney(netBeforeTax)}`}>
          <ShoppingBag className="size-4" aria-hidden /> Cart · {cart.reduce((n, line) => n + line.quantity, 0)} · {formatMoney(netBeforeTax)}
        </a>
      ) : null}

      <section className="panel p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold">Find products</h2>
            <p className="mt-1 text-sm text-muted">
              Scan with USB/Bluetooth or camera scanner, or search by product name, SKU, barcode, brand, or phone model.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {cameraSupported ? (
              <button type="button" onClick={toggleCameraScanner} className="btn btn-outline btn-sm">
                <Camera className="size-4" aria-hidden /> {cameraOpen ? "Stop camera" : "Camera scan"}
              </button>
            ) : null}
            <span className="badge badge-gold">{TENDER_LABELS[paymentMethod]} · NGN</span>
          </div>
        </div>

        {cameraOpen ? (
          <div className="mt-4 overflow-hidden rounded-xl border border-gold/40 bg-black p-2">
            <video ref={videoRef} muted playsInline className="mx-auto max-h-56 rounded-lg object-cover" />
            <p className="mt-1.5 text-center text-xs text-muted">Point camera at product EAN/UPC/Code128 barcode…</p>
          </div>
        ) : null}

        <div className="mt-4 grid gap-3 md:grid-cols-2">
          <div>
            <label htmlFor="pos-scan" className="label flex items-center gap-2">
              <ScanBarcode className="size-4 text-gold-bright" aria-hidden /> Barcode scanner
            </label>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                search(query, true);
              }}
            >
              <input
                ref={scanRef}
                id="pos-scan"
                autoFocus
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    search(query, true);
                  }
                }}
                className="input font-mono"
                placeholder="Focus here, scan barcode, then press Enter"
                autoComplete="off"
                aria-describedby="scan-help"
              />
            </form>
            <p id="scan-help" className="hint">
              Keyboard-emulating USB and Bluetooth scanners add exact matches directly to the cart.
            </p>
          </div>
          <div>
            <label htmlFor="pos-search" className="label flex items-center gap-2">
              <Search className="size-4 text-gold-bright" aria-hidden /> Manual product search
            </label>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                search(query);
              }}
              className="flex gap-2"
            >
              <input
                id="pos-search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                className="input"
                placeholder="Product name, SKU, phone model (e.g. A15), brand or barcode"
              />
              <button className="btn btn-outline" type="submit" disabled={busy}>
                Search
              </button>
            </form>
            <p className="hint">Select Add on any result to combine with scanned items in the current sale.</p>
          </div>
        </div>

        {categories.length > 1 ? (
          <div className="mt-3 flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => setCategoryFilter("")}
              className={cn("btn btn-sm", !categoryFilter ? "btn-gold" : "btn-outline")}
            >
              All ({products.length})
            </button>
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCategoryFilter(cat)}
                className={cn("btn btn-sm", categoryFilter === cat ? "btn-gold" : "btn-outline")}
              >
                {cat}
              </button>
            ))}
          </div>
        ) : null}

        {error ? <ErrorAlert error={error} className="mt-3" /> : null}
      </section>

      <section className="panel p-4 sm:p-5" aria-labelledby="pos-list-title">
        <div className="flex items-start gap-3">
          <ClipboardPaste className="mt-1 size-5 text-gold-bright" aria-hidden />
          <div><h2 id="pos-list-title" className="font-semibold">Add a customer list</h2><p className="mt-1 text-sm text-muted">Upload the customer&apos;s CSV or paste rows copied from a spreadsheet. Match by SKU, barcode, or product name, review quantities, then add the list to this sale.</p></div>
        </div>
        <div className="mt-4 grid gap-3 md:grid-cols-[1fr_auto]">
          <textarea value={orderListText} onChange={(event) => { setOrderListText(event.target.value); setOrderListPreview([]); setOrderListIssues([]); }} rows={5} className="input font-mono text-xs" aria-label="Paste customer product list" placeholder={'Product Name,SKU,Quantity\\nSamsung A15 Screen,AUR-SCR-0001,2\\nTecno Spark Screen,,1'} />
          <div className="flex flex-col items-stretch gap-2 md:min-w-48">
            <label className="btn btn-outline cursor-pointer"><FileUp className="size-4" aria-hidden />Upload CSV<input type="file" accept=".csv,text/csv,.tsv,text/tab-separated-values" className="sr-only" onChange={async (event) => { const file = event.currentTarget.files?.[0]; if (file) setOrderListText(await file.text()); event.currentTarget.value = ""; }} /></label>
            <button type="button" className="btn btn-gold" onClick={() => void previewOrderList()} disabled={orderListBusy || busy || !orderListText.trim()}>{orderListBusy ? "Matching products…" : "Preview list"}</button>
          </div>
        </div>
        {orderListIssues.length ? <div className="mt-3 rounded-lg border border-danger/30 bg-danger/5 p-3 text-sm text-danger-ink" role="alert"><strong>Rows to correct:</strong><ul className="mt-1 list-disc pl-5">{orderListIssues.map((issue) => <li key={issue}>{issue}</li>)}</ul></div> : null}
        {orderListPreview.length ? <div className="mt-4 overflow-x-auto rounded-lg border border-line">
          <table className="table"><thead><tr><th>Row / lookup</th><th>Matched POS item</th><th>Qty</th><th>Stock</th><th><span className="sr-only">Remove</span></th></tr></thead><tbody>
            {orderListPreview.map((row) => {
              const selected = row.candidates.find((candidate) => candidate.variantId === row.selectedVariantId);
              const duplicates = selected ? orderListPreview.filter((other) => other.selectedVariantId === selected.variantId).length : 0;
              return <tr key={row.rowNumber}>
                <td className="text-xs">#{row.rowNumber}<div className="max-w-48 truncate font-mono text-faint">{row.productKey}</div>{!row.exact ? <span className="badge badge-amber">Review match</span> : null}</td>
                <td>{row.candidates.length ? <select className="input min-w-56 text-xs" aria-label={`Match for row ${row.rowNumber}`} value={row.selectedVariantId} onChange={(event) => updateListRow(row.rowNumber, { selectedVariantId: event.target.value })}><option value="">Choose exact product…</option>{row.candidates.map((candidate) => <option key={candidate.variantId} value={candidate.variantId}>{candidate.name} · {candidate.variantName} · {candidate.sku}</option>)}</select> : <span className="text-xs text-danger">No catalogue match</span>}</td>
                <td><input type="number" min={1} max={10000} className="input w-24" aria-label={`Quantity for row ${row.rowNumber}`} value={row.quantity} onChange={(event) => updateListRow(row.rowNumber, { quantity: Math.max(1, Number(event.target.value) || 1) })} /></td>
                <td className="text-xs">{selected ? `${selected.available} available${duplicates > 1 ? ` · ${duplicates} matching rows consolidate on add` : ""}` : "—"}</td>
                <td><button type="button" className="btn btn-ghost btn-sm text-danger" aria-label={`Remove row ${row.rowNumber}`} onClick={() => setOrderListPreview((rows) => rows.filter((item) => item.rowNumber !== row.rowNumber))}><X className="size-4" /></button></td>
              </tr>;
            })}
          </tbody></table>
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line p-3"><p className="text-xs text-muted">{orderListPreview.length} reviewed row(s). Duplicate selections and items already in the cart are consolidated only when you confirm.</p><button type="button" className="btn btn-gold btn-sm" onClick={addOrderListToCart} disabled={busy}>Add reviewed list to sale</button></div>
        </div> : null}
      </section>

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.3fr)_minmax(23rem,0.95fr)]">
        <section className="panel p-4 sm:p-5" aria-label="Product search results">
          <div className="mb-4 flex items-center justify-between gap-3">
            <h2 className="font-semibold">Catalogue</h2>
            <span className="text-xs text-muted">{visibleProducts.length} result(s)</span>
          </div>
          {visibleProducts.length ? (
            <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
              {visibleProducts.map((product) => (
                <article key={product.variantId} className="flex min-w-0 gap-3 rounded-xl border border-line bg-card/50 p-3">
                  <div className="relative size-16 shrink-0 overflow-hidden rounded-lg bg-card">
                    {product.imageUrl ? (
                      <ProductImage src={product.imageUrl} alt="" sizes="64px" />
                    ) : (
                      <div className="grid size-full place-items-center text-faint">
                        <ShoppingBag className="size-6" aria-hidden />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="line-clamp-2 text-sm font-medium">{product.name}</p>
                    <p className="mt-0.5 truncate font-mono text-[11px] text-faint">
                      {product.sku}
                      {product.barcode ? ` · ${product.barcode}` : ""}
                    </p>
                    <p className="mt-1 text-sm font-semibold text-gold-bright">
                      {formatMoney(product.price)}
                      {wholesaleActive && product.wholesalePrice ? (
                        <span className="ml-1.5 text-xs font-normal text-success">
                          ({formatMoney(product.wholesalePrice)} ≥{product.minWholesaleQty})
                        </span>
                      ) : null}
                    </p>
                    <div className="mt-2 flex items-center justify-between gap-2">
                      <span className={`text-xs ${product.available > 0 ? "text-muted" : "text-danger"}`}>
                        {product.available} available
                      </span>
                      <button
                        type="button"
                        onClick={() => add(product)}
                        disabled={product.available < 1}
                        className="btn btn-outline btn-sm"
                      >
                        Add
                      </button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <p className="rounded-lg bg-card p-6 text-center text-sm text-muted">
              No matching products. Search by a different name, SKU, model, or scan code.
            </p>
          )}
        </section>

        <aside id="pos-current-sale" tabIndex={-1} className="panel scroll-mt-24 p-4 sm:p-5" aria-label="Current sale cart">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="font-semibold">Current sale</h2>
              <p className="text-xs text-muted">
                {cart.reduce((n, line) => n + line.quantity, 0)} item(s)
                {wholesaleActive ? <span className="ml-1.5 badge badge-green">Wholesale tier</span> : null}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setCart([]);
                setError(null);
              }}
              disabled={!cart.length || busy}
              className="btn btn-ghost btn-sm text-danger"
            >
              <Trash2 className="size-3.5" aria-hidden /> Clear
            </button>
          </div>

          {cart.length ? (
            <ul className="mt-4 divide-y divide-line border-y border-line">
              {cart.map((line) => {
                const unit = unitPriceFor(line);
                const isWholesaleLine = unit !== line.price;
                return (
                  <li key={line.variantId} className="py-3">
                    <div className="flex justify-between gap-3">
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{line.name}</p>
                        <p className="text-xs text-faint">
                          {line.sku} · {formatMoney(unit)} each
                          {isWholesaleLine ? <span className="ml-1 text-success">(Wholesale)</span> : null}
                        </p>
                      </div>
                      <p className="whitespace-nowrap text-sm tabular-nums">{formatMoney(unit * line.quantity)}</p>
                    </div>
                    <div className="mt-2 flex items-center justify-between">
                      <span className="text-xs text-muted">Stock: {line.available}</span>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => changeQuantity(line.variantId, -1)}
                          className="btn btn-outline btn-icon size-11"
                          aria-label={`Decrease ${line.name}`}
                        >
                          <Minus className="size-3.5" aria-hidden />
                        </button>
                        <span className="w-7 text-center text-sm tabular-nums">{line.quantity}</span>
                        <button
                          type="button"
                          onClick={() => changeQuantity(line.variantId, 1)}
                          className="btn btn-outline btn-icon size-11"
                          aria-label={`Increase ${line.name}`}
                        >
                          <Plus className="size-3.5" aria-hidden />
                        </button>
                        <button
                          type="button"
                          onClick={() => setCart((rows) => rows.filter((row) => row.variantId !== line.variantId))}
                          className="btn btn-ghost btn-icon size-11 text-danger"
                          aria-label={`Remove ${line.name}`}
                        >
                          <Trash2 className="size-3.5" aria-hidden />
                        </button>
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          ) : (
            <p className="mt-4 rounded-lg bg-card px-4 py-8 text-center text-sm text-muted">
              Scan a barcode or add products manually to start a sale.
            </p>
          )}

          {/* Customer Lookup / Walk-In */}
          <div className="mt-4 space-y-3">
            {attachedCustomer ? (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-gold/40 bg-gold/10 px-3 py-2 text-xs">
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 font-medium text-ink">
                    <UserCheck className="size-3.5 text-gold-bright" aria-hidden />
                    <span className="truncate">{attachedCustomer.name}</span>
                    {attachedCustomer.wholesaleApproved ? <span className="badge badge-green">Wholesale</span> : null}
                  </p>
                  <p className="truncate text-muted">{attachedCustomer.email}</p>
                </div>
                <button type="button" onClick={detachCustomer} className="btn btn-ghost btn-icon size-11" aria-label="Detach customer">
                  <X className="size-3.5" />
                </button>
              </div>
            ) : (
              <div className="relative">
                <label htmlFor="pos-cust-lookup" className="label">
                  Find registered / wholesale customer (optional)
                </label>
                <input
                  id="pos-cust-lookup"
                  value={customerQuery}
                  onChange={(e) => lookupCustomer(e.target.value)}
                  placeholder="Search name, phone, email, or business…"
                  className="input text-xs"
                />
                {customerResults.length > 0 ? (
                  <ul className="mt-1 max-h-40 divide-y divide-line overflow-auto rounded-lg border border-line bg-surface text-xs shadow-lg">
                    {customerResults.map((c) => (
                      <li key={c.id}>
                        <button
                          type="button"
                          onClick={() => attachCustomer(c)}
                          className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-card"
                        >
                          <span className="truncate">
                            <strong className="text-ink">{c.name}</strong>
                            {c.businessName ? ` · ${c.businessName}` : ""} ({c.email})
                          </span>
                          {c.wholesaleApproved ? <span className="badge badge-green shrink-0">Wholesale</span> : null}
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            )}

            <div>
              <label htmlFor="pos-name" className="label">
                Customer name
              </label>
              <input
                id="pos-name"
                value={customerName}
                onChange={(event) => setCustomerName(event.target.value)}
                maxLength={120}
                className="input"
              />
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="pos-phone" className="label">
                  Phone (optional)
                </label>
                <input
                  id="pos-phone"
                  type="tel"
                  value={phone}
                  onChange={(event) => setPhone(event.target.value)}
                  maxLength={40}
                  className="input"
                />
              </div>
              <div>
                <label htmlFor="pos-email" className="label">
                  Email (optional)
                </label>
                <input
                  id="pos-email"
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  maxLength={254}
                  className="input"
                />
              </div>
            </div>
          </div>

          {/* Payment Method & Discount */}
          <div className="mt-4 space-y-3 border-t border-line pt-4">
            <fieldset>
              <legend className="label">Payment tender</legend>
              <div className="grid grid-cols-2 gap-2">
                {(
                  [
                    ["CASH", "Cash", Banknote],
                    ["CARD_TERMINAL", "POS Terminal", CreditCard],
                    ["BANK_TRANSFER", "Transfer", Landmark],
                    ["SPLIT", "Split Tender", Split],
                  ] as const
                ).map(([key, label, Icon]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setPaymentMethod(key)}
                    className={cn(
                      "flex min-h-11 items-center gap-2 rounded-lg border px-3 py-2 text-xs font-medium transition-colors",
                      paymentMethod === key ? "border-gold bg-gold/10 text-gold-bright" : "border-line text-muted hover:border-faint",
                    )}
                  >
                    <Icon className="size-3.5 shrink-0" aria-hidden />
                    {label}
                  </button>
                ))}
              </div>
            </fieldset>

            {attachedCustomer?.creditStatus === "APPROVED" ? (
              <button
                type="button"
                onClick={() => setPaymentMethod("CREDIT")}
                className={cn(
                  "flex min-h-11 w-full items-center gap-2 rounded-lg border px-3 py-2 text-left text-xs font-medium transition-colors",
                  paymentMethod === "CREDIT" ? "border-gold bg-gold/10 text-gold-bright" : "border-line text-muted hover:border-faint",
                )}
              >
                <UserCheck className="size-3.5 shrink-0" aria-hidden />
                <span>Pay on account · available {formatMoney(attachedCustomer.creditAvailable)} · {attachedCustomer.creditTermsDays} day terms</span>
              </button>
            ) : null}

            {paymentMethod === "CREDIT" && attachedCustomer ? (
              <p className="rounded-lg border border-line bg-card/40 p-3 text-xs text-muted">
                This creates a credit invoice for <strong className="text-ink">{attachedCustomer.name}</strong>. No cash is collected now.
                Outstanding {formatMoney(attachedCustomer.creditOutstanding)} of {formatMoney(attachedCustomer.creditLimit)}; the sale is rejected if it exceeds the approved limit.
              </p>
            ) : null}

            {paymentMethod === "CASH" && cart.length > 0 ? (
              <div>
                <label htmlFor="pos-cash-tendered" className="label">
                  Cash tendered by customer (₦, optional — calculates change)
                </label>
                <input
                  id="pos-cash-tendered"
                  inputMode="decimal"
                  value={cashTenderedNaira}
                  onChange={(e) => setCashTenderedNaira(e.target.value)}
                  placeholder="e.g. 50000"
                  className="input"
                />
                {changePreview > 0 ? (
                  <p className="mt-1 text-xs font-medium text-success">Change due: {formatMoney(changePreview)}</p>
                ) : null}
              </div>
            ) : null}

            {paymentMethod === "SPLIT" && cart.length > 0 ? (
              <div className="space-y-2 rounded-xl border border-line bg-card/40 p-3 text-xs">
                <p className="font-medium text-ink">Split payment breakdown</p>
                <div className="grid grid-cols-2 gap-2">
                  <select
                    aria-label="First tender method"
                    value={splitMethodA}
                    onChange={(e) => setSplitMethodA(e.target.value as PosTenderMethod)}
                    className="input text-xs"
                  >
                    <option value="CASH">Cash</option>
                    <option value="CARD_TERMINAL">POS Terminal</option>
                    <option value="BANK_TRANSFER">Bank Transfer</option>
                  </select>
                  <input
                    aria-label="First tender amount in Naira"
                    inputMode="decimal"
                    value={splitAmountANaira}
                    onChange={(e) => setSplitAmountANaira(e.target.value)}
                    placeholder="Amount (₦)"
                    className="input text-xs"
                  />
                </div>
                <div className="grid grid-cols-2 items-center gap-2">
                  <select
                    aria-label="Second tender method"
                    value={splitMethodB}
                    onChange={(e) => setSplitMethodB(e.target.value as PosTenderMethod)}
                    className="input text-xs"
                  >
                    <option value="CARD_TERMINAL">POS Terminal</option>
                    <option value="BANK_TRANSFER">Bank Transfer</option>
                    <option value="CASH">Cash</option>
                  </select>
                  <span className="px-2 font-semibold text-gold-bright tabular-nums">
                    Remainder: {formatMoney(splitLegBKobo)}
                  </span>
                </div>
              </div>
            ) : null}

            {canDiscount ? (
              <div>
                <label htmlFor="pos-discount" className="label">
                  Manager discount (₦, optional)
                </label>
                <input
                  id="pos-discount"
                  inputMode="decimal"
                  value={discountNaira}
                  onChange={(e) => setDiscountNaira(e.target.value)}
                  placeholder="0"
                  className="input"
                />
              </div>
            ) : null}

            <div>
              <label htmlFor="pos-note" className="label">
                Sale / terminal reference note (optional)
              </label>
              <input
                id="pos-note"
                value={note}
                onChange={(e) => setNote(e.target.value)}
                maxLength={300}
                placeholder="e.g. Moniepoint RRN / transfer narration"
                className="input text-xs"
              />
            </div>
          </div>

          <dl className="mt-4 border-t border-line pt-3 space-y-1.5 text-sm">
            <div className="flex justify-between text-muted">
              <dt>Items subtotal</dt>
              <dd className="tabular-nums">{formatMoney(subtotal)}</dd>
            </div>
            {discountKobo > 0 ? (
              <div className="flex justify-between text-success">
                <dt>Discount</dt>
                <dd className="tabular-nums">− {formatMoney(discountKobo)}</dd>
              </div>
            ) : null}
            <div className="flex justify-between text-muted">
              <dt>Tax (configured rate, if any)</dt>
              <dd>Calculated at checkout</dd>
            </div>
            <div className="flex justify-between pt-1.5 text-lg font-semibold">
              <dt>Total due</dt>
              <dd className="text-gold-bright tabular-nums">{formatMoney(netBeforeTax)}</dd>
            </div>
          </dl>

          <button
            type="button"
            onClick={checkout}
            disabled={!cart.length || busy}
            className="btn btn-gold mt-4 w-full"
            data-testid="pos-complete-sale"
          >
            {busy ? "Processing…" : `Complete ${(TENDER_LABELS[paymentMethod] ?? "sale").toLowerCase()} sale`}
          </button>
        </aside>
      </div>

      {receipt ? (
        <section id="pos-receipt" className="panel p-5 print:border-0 print:p-0" aria-live="polite">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className={`badge ${receipt.paymentMethod === "CREDIT" ? "badge-gold" : "badge-green"}`}>
                {receipt.paymentMethod === "CREDIT" ? "On account" : "Paid"} · {TENDER_LABELS[receipt.paymentMethod] ?? receipt.paymentMethod}
                {receipt.pricingTier === "WHOLESALE" ? " · Wholesale" : ""}
              </p>
              <h2 className="mt-2 text-lg font-semibold">AVALON · Receipt {receipt.number}</h2>
              <p className="text-sm text-muted">{message}</p>
            </div>
            <div className="flex gap-2 print:hidden">
              <button
                type="button"
                onClick={() => {
                  document.body.classList.add("pos-printing");
                  window.addEventListener("afterprint", () => document.body.classList.remove("pos-printing"), { once: true });
                  window.print();
                }}
                className="btn btn-outline"
              >
                <Printer className="size-4" aria-hidden /> Print receipt
              </button>
              {canViewOrders ? (
                <a href={`/admin/orders/${receipt.id}`} className="btn btn-gold">
                  Open order
                </a>
              ) : null}
            </div>
          </div>
          <div className="mt-3 grid gap-1 text-xs text-muted sm:grid-cols-3">
            <p>Customer: {receipt.customerName}</p>
            <p>Cashier: {receipt.cashierName}</p>
            <p>Time: {new Date(receipt.createdAt).toLocaleString("en-NG", { timeZone: "Africa/Lagos" })}</p>
          </div>
          <div className="mt-4 overflow-x-auto border-y border-line table-scroll" tabIndex={0}>
            <table className="table">
              <thead>
                <tr>
                  <th>Item</th>
                  <th className="text-right">Qty</th>
                  <th className="text-right">Unit</th>
                  <th className="text-right">Line total</th>
                </tr>
              </thead>
              <tbody>
                {receipt.items.map((item, i) => (
                  <tr key={`${item.sku}-${i}`}>
                    <td>
                      {item.productName}
                      <div className="font-mono text-xs text-faint">{item.sku}</div>
                    </td>
                    <td className="text-right tabular-nums">{item.quantity}</td>
                    <td className="text-right tabular-nums">{formatMoney(item.unitPrice)}</td>
                    <td className="text-right tabular-nums">{formatMoney(item.lineTotal)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-4 space-y-1.5 text-sm">
            {receipt.discountTotal > 0 ? (
              <div className="flex justify-between text-success">
                <span>Discount</span>
                <span className="tabular-nums">− {formatMoney(receipt.discountTotal)}</span>
              </div>
            ) : null}
            {receipt.taxTotal > 0 ? (
              <div className="flex justify-between text-muted">
                <span>Tax</span>
                <span className="tabular-nums">{formatMoney(receipt.taxTotal)}</span>
              </div>
            ) : null}
            {receipt.payments?.map((p) => (
              <div key={p.reference} className="flex justify-between text-xs text-muted">
                <span>
                  {TENDER_LABELS[p.method] ?? p.method} ({p.reference})
                </span>
                <span className="tabular-nums">{formatMoney(p.amount)}</span>
              </div>
            ))}
            <div className="flex justify-between border-t border-line pt-2 font-semibold">
              <span>Total paid · NGN</span>
              <span className="text-gold-bright tabular-nums">{formatMoney(receipt.total)}</span>
            </div>
            {lastChangeDue > 0 ? (
              <div className="flex justify-between text-xs font-medium text-success">
                <span>Cash change returned</span>
                <span className="tabular-nums">{formatMoney(lastChangeDue)}</span>
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      {(dailySummary.recent?.length ?? 0) > 0 ? (
        <details className="panel p-4 sm:p-5">
          <summary className="cursor-pointer text-sm font-semibold">
            Recent POS transactions ({dailySummary.recent.length})
          </summary>
          <div className="mt-3 overflow-x-auto table-scroll" tabIndex={0}>
            <table className="table">
              <thead>
                <tr>
                  <th>Receipt</th>
                  <th>Customer</th>
                  <th>Tier</th>
                  <th>Cashier</th>
                  <th>When</th>
                  <th className="text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {dailySummary.recent.map((r) => (
                  <tr key={r.id}>
                    <td className="font-mono text-xs">
                      {canViewOrders ? (
                        <a href={`/admin/orders/${r.id}`} className="link">
                          {r.number}
                        </a>
                      ) : (
                        r.number
                      )}
                    </td>
                    <td>{r.customerName}</td>
                    <td>
                      <span className="badge">{r.pricingTier}</span>
                    </td>
                    <td className="text-xs text-muted">{r.cashierName ?? "Staff"}</td>
                    <td className="text-xs text-muted">{formatDate(new Date(r.createdAt), true)}</td>
                    <td className="text-right font-medium tabular-nums">{formatMoney(r.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      ) : null}
    </div>
  );
}
