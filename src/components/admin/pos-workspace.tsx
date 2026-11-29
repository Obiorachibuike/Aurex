"use client";

import { Minus, Plus, Printer, Search, ScanBarcode, ShoppingBag, Trash2 } from "lucide-react";
import { useMemo, useRef, useState, useTransition } from "react";
import { checkoutPosAction, searchPosProductsAction } from "@/actions/pos";
import { formatMoney } from "@/lib/utils";
import { ProductImage } from "@/components/ui/bits";

type Product = {
  variantId: string;
  productId: string;
  name: string;
  slug: string;
  variantName: string;
  sku: string;
  barcode: string | null;
  price: number;
  available: number;
  imageUrl: string | null;
  brand: string | null;
};
type CartLine = Product & { quantity: number };
type Receipt = { id: string; number: string; total: number; status: string; replayed: boolean; cashierName: string; customerName: string; createdAt: string | Date; items: { productName: string; sku: string; quantity: number; unitPrice: number; lineTotal: number }[] };

export function PosWorkspace({ initialProducts, canViewOrders }: { initialProducts: Product[]; canViewOrders: boolean }) {
  const [products, setProducts] = useState(initialProducts);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [query, setQuery] = useState("");
  const [customerName, setCustomerName] = useState("Walk-in customer");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [busy, startTransition] = useTransition();
  const scanRef = useRef<HTMLInputElement>(null);
  const idempotencyKey = useRef(crypto.randomUUID());
  const subtotal = useMemo(() => cart.reduce((sum, line) => sum + line.price * line.quantity, 0), [cart]);

  function add(product: Product) {
    if (product.available < 1) {
      setError(`${product.name} is out of stock.`);
      return;
    }
    setError("");
    setMessage("");
    setCart((current) => {
      const found = current.find((line) => line.variantId === product.variantId);
      if (found) {
        if (found.quantity >= product.available) {
          setError(`Only ${product.available} unit(s) of ${product.name} are currently available.`);
          return current;
        }
        return current.map((line) => line.variantId === product.variantId ? { ...line, quantity: line.quantity + 1 } : line);
      }
      return [...current, { ...product, quantity: 1 }];
    });
  }

  function search(value: string, scanner = false) {
    const q = value.trim();
    setQuery("");
    setError("");
    startTransition(async () => {
      const result = await searchPosProductsAction(q);
      if (!result.ok) {
        setError(result.error ?? "Product search failed.");
        return;
      }
      const rows = result.data ?? [];
      setProducts(rows);
      if (scanner) {
        const exact = rows.find((p) => p.barcode?.toLowerCase() === q.toLowerCase() || p.sku.toLowerCase() === q.toLowerCase());
        if (!exact) setError(rows.length ? `No exact barcode or SKU match for “${q}”. Choose a product below or check the code.` : `No product found for barcode “${q}”.`);
        else add(exact);
        setQuery("");
        requestAnimationFrame(() => scanRef.current?.focus());
      }
    });
  }

  function changeQuantity(variantId: string, step: number) {
    setCart((current) => current.flatMap((line) => {
      if (line.variantId !== variantId) return [line];
      const quantity = line.quantity + step;
      if (quantity <= 0) return [];
      if (quantity > line.available) {
        setError(`Only ${line.available} unit(s) are available for ${line.name}.`);
        return [line];
      }
      setError("");
      return [{ ...line, quantity }];
    }));
  }

  function checkout() {
    setError("");
    setMessage("");
    const payload = JSON.stringify({
      idempotencyKey: idempotencyKey.current,
      customerName: customerName.trim() || "Walk-in customer",
      phone: phone.trim(),
      email: email.trim(),
      lines: cart.map(({ variantId, quantity }) => ({ variantId, quantity })),
    });
    startTransition(async () => {
      const result = await checkoutPosAction(payload);
      if (!result.ok || !result.data) {
        setError(result.error ?? "Sale could not be completed.");
        return;
      }
      setReceipt(result.data);
      setMessage(result.data.replayed ? "This checkout was already recorded. Showing the original receipt." : "Sale completed and stock updated.");
      setCart([]);
      setCustomerName("Walk-in customer");
      setPhone("");
      setEmail("");
      idempotencyKey.current = crypto.randomUUID();
    });
  }

  return (
    <div className="space-y-5">
      <section className="panel p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div><h2 className="text-lg font-semibold">Find products</h2><p className="mt-1 text-sm text-muted">Scan a barcode or search by product, SKU or barcode. Both methods feed the same cart.</p></div>
          <span className="badge badge-gold">Cash tender · NGN</span>
        </div>
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          <div>
            <label htmlFor="pos-scan" className="label flex items-center gap-2"><ScanBarcode className="size-4 text-gold-bright" aria-hidden /> Barcode scanner</label>
            <form onSubmit={(event) => { event.preventDefault(); search(query, true); }}>
              <input ref={scanRef} id="pos-scan" autoFocus value={query} onChange={(event) => setQuery(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); search(query, true); } }} className="input font-mono" placeholder="Focus here, scan, then press Enter" autoComplete="off" aria-describedby="scan-help" />
            </form>
            <p id="scan-help" className="hint">Keyboard-emulating USB and Bluetooth scanners work. Scanner input is isolated to this field.</p>
          </div>
          <div>
            <label htmlFor="pos-search" className="label flex items-center gap-2"><Search className="size-4 text-gold-bright" aria-hidden /> Manual product search</label>
            <form onSubmit={(event) => { event.preventDefault(); search(query); }} className="flex gap-2">
              <input id="pos-search" value={query} onChange={(event) => setQuery(event.target.value)} className="input" placeholder="Product name, SKU, brand or barcode" />
              <button className="btn btn-outline" type="submit" disabled={busy}>Search</button>
            </form>
            <p className="hint">Select Add on any result to combine it with scanned products in the current sale.</p>
          </div>
        </div>
        {error ? <p role="alert" className="mt-3 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-sm text-danger">{error}</p> : null}
      </section>

      <div className="grid items-start gap-5 xl:grid-cols-[minmax(0,1.3fr)_minmax(22rem,0.9fr)]">
        <section className="panel p-4 sm:p-5" aria-label="Product search results">
          <div className="mb-4 flex items-center justify-between gap-3"><h2 className="font-semibold">Catalogue</h2><span className="text-xs text-muted">{products.length} result(s)</span></div>
          {products.length ? <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
            {products.map((product) => <article key={product.variantId} className="flex min-w-0 gap-3 rounded-xl border border-line bg-card/50 p-3">
              <div className="relative size-16 shrink-0 overflow-hidden rounded-lg bg-card">
                {product.imageUrl ? <ProductImage src={product.imageUrl} alt="" sizes="64px" /> : <div className="grid size-full place-items-center text-faint"><ShoppingBag className="size-6" aria-hidden /></div>}
              </div>
              <div className="min-w-0 flex-1">
                <p className="line-clamp-2 text-sm font-medium">{product.name}</p>
                <p className="mt-0.5 truncate font-mono text-[11px] text-faint">{product.sku}{product.barcode ? ` · ${product.barcode}` : ""}</p>
                <p className="mt-1 text-sm font-semibold text-gold-bright">{formatMoney(product.price)}</p>
                <div className="mt-2 flex items-center justify-between gap-2">
                  <span className={`text-xs ${product.available > 0 ? "text-muted" : "text-danger"}`}>{product.available} available</span>
                  <button type="button" onClick={() => add(product)} disabled={product.available < 1} className="btn btn-outline btn-sm">Add</button>
                </div>
              </div>
            </article>)}
          </div> : <p className="rounded-lg bg-card p-6 text-center text-sm text-muted">No matching products. Search by a different name, SKU, or scan code.</p>}
        </section>

        <aside className="panel p-4 sm:p-5" aria-label="Current sale cart">
          <div className="flex items-center justify-between gap-3"><div><h2 className="font-semibold">Current sale</h2><p className="text-xs text-muted">{cart.reduce((n, line) => n + line.quantity, 0)} item(s)</p></div><button type="button" onClick={() => { setCart([]); setError(""); }} disabled={!cart.length || busy} className="btn btn-ghost btn-sm text-danger"><Trash2 className="size-3.5" aria-hidden /> Clear</button></div>
          {cart.length ? <ul className="mt-4 divide-y divide-line border-y border-line">
            {cart.map((line) => <li key={line.variantId} className="py-3">
              <div className="flex justify-between gap-3"><div className="min-w-0"><p className="truncate text-sm font-medium">{line.name}</p><p className="text-xs text-faint">{line.sku} · {formatMoney(line.price)} each</p></div><p className="whitespace-nowrap text-sm tabular-nums">{formatMoney(line.price * line.quantity)}</p></div>
              <div className="mt-2 flex items-center justify-between"><span className="text-xs text-muted">Stock: {line.available}</span><div className="flex items-center gap-2"><button type="button" onClick={() => changeQuantity(line.variantId, -1)} className="btn btn-outline btn-icon size-8" aria-label={`Decrease ${line.name}`}><Minus className="size-3.5" aria-hidden /></button><span className="w-7 text-center text-sm tabular-nums">{line.quantity}</span><button type="button" onClick={() => changeQuantity(line.variantId, 1)} className="btn btn-outline btn-icon size-8" aria-label={`Increase ${line.name}`}><Plus className="size-3.5" aria-hidden /></button><button type="button" onClick={() => setCart((rows) => rows.filter((row) => row.variantId !== line.variantId))} className="btn btn-ghost btn-icon size-8 text-danger" aria-label={`Remove ${line.name}`}><Trash2 className="size-3.5" aria-hidden /></button></div></div>
            </li>)}
          </ul> : <p className="mt-4 rounded-lg bg-card px-4 py-8 text-center text-sm text-muted">Scan a barcode or add products manually to start a sale.</p>}

          <div className="mt-4 space-y-3">
            <div><label htmlFor="pos-name" className="label">Customer name</label><input id="pos-name" value={customerName} onChange={(event) => setCustomerName(event.target.value)} maxLength={120} className="input" /></div>
            <div className="grid gap-3 sm:grid-cols-2"><div><label htmlFor="pos-phone" className="label">Phone (optional)</label><input id="pos-phone" type="tel" value={phone} onChange={(event) => setPhone(event.target.value)} maxLength={40} className="input" /></div><div><label htmlFor="pos-email" className="label">Email (optional)</label><input id="pos-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} maxLength={254} className="input" /></div></div>
          </div>

          <dl className="mt-4 border-t border-line pt-3"><div className="flex justify-between text-sm text-muted"><dt>Items subtotal</dt><dd>{formatMoney(subtotal)}</dd></div><div className="mt-2 flex justify-between text-sm text-muted"><dt>Tax (configured rate, if any)</dt><dd>Calculated at checkout</dd></div><div className="mt-3 flex justify-between text-lg font-semibold"><dt>Total before server tax</dt><dd className="text-gold-bright">{formatMoney(subtotal)}</dd></div></dl>
          <p className="mt-2 text-xs text-faint">Server-side checkout recalculates current prices, configured tax, and available stock. Cash is recorded as received; no transfer or terminal is marked verified here.</p>
          <button type="button" onClick={checkout} disabled={!cart.length || busy} className="btn btn-gold mt-4 w-full">{busy ? "Processing…" : "Complete cash sale"}</button>
        </aside>
      </div>

      {receipt ? <section id="pos-receipt" className="panel p-5 print:border-0 print:p-0" aria-live="polite">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><p className="badge badge-green">Paid · Cash</p><h2 className="mt-2 text-lg font-semibold">AUREX · Receipt {receipt.number}</h2><p className="text-sm text-muted">{message}</p></div>
          <div className="flex gap-2 print:hidden"><button type="button" onClick={() => { document.body.classList.add("pos-printing"); window.addEventListener("afterprint", () => document.body.classList.remove("pos-printing"), { once: true }); window.print(); }} className="btn btn-outline"><Printer className="size-4" aria-hidden /> Print receipt</button>{canViewOrders ? <a href={`/admin/orders/${receipt.id}`} className="btn btn-gold">Open order</a> : null}</div>
        </div>
        <div className="mt-3 grid gap-1 text-xs text-muted sm:grid-cols-3"><p>Customer: {receipt.customerName}</p><p>Cashier: {receipt.cashierName}</p><p>Time: {new Date(receipt.createdAt).toLocaleString("en-NG", { timeZone: "Africa/Lagos" })}</p></div>
        <div className="mt-4 overflow-x-auto border-y border-line"><table className="table"><thead><tr><th>Item</th><th className="text-right">Qty</th><th className="text-right">Unit</th><th className="text-right">Line total</th></tr></thead><tbody>{receipt.items.map((item, i) => <tr key={`${item.sku}-${i}`}><td>{item.productName}<div className="font-mono text-xs text-faint">{item.sku}</div></td><td className="text-right">{item.quantity}</td><td className="text-right">{formatMoney(item.unitPrice)}</td><td className="text-right">{formatMoney(item.lineTotal)}</td></tr>)}</tbody></table></div>
        <div className="mt-4 flex justify-between border-t border-line pt-3 font-semibold"><span>Cash received · NGN</span><span>{formatMoney(receipt.total)}</span></div>
      </section> : null}
    </div>
  );
}
