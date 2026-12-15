"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Link2, Loader2, PackagePlus, Search, Trash2, UserCheck } from "lucide-react";
import { toast } from "sonner";
import {
  createWhatsAppOrderAction,
  linkWhatsAppCustomerAction,
  searchWhatsAppCustomersAction,
  searchWhatsAppProductsAction,
} from "@/actions/whatsapp-admin";
import { ErrorAlert } from "@/components/ui/error-alert";
import type { ActionState } from "@/lib/action";
import { formatMoney } from "@/lib/utils";

type Customer = { id: string; name: string; email: string; phone: string | null };
type ShippingMethod = { id: string; name: string; zone: string; fulfilmentType: string };
type ProductResult = Awaited<ReturnType<typeof searchWhatsAppProductsAction>> extends ActionState<{ products: infer P }> ? P extends (infer T)[] ? T : never : never;
type OrderLine = { variantId: string; name: string; variantName: string; sku: string; price: number; available: number; quantity: number };

export function WhatsAppCustomerLink({
  conversationId,
  customer,
  canLink,
}: {
  conversationId: string;
  customer: Customer | null;
  canLink: boolean;
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Customer[]>([]);
  const [state, setState] = useState<ActionState>(null);
  const [pending, start] = useTransition();

  function search(event: React.FormEvent) {
    event.preventDefault();
    start(async () => {
      const res = await searchWhatsAppCustomersAction(query);
      if (!res) return;
      setState(res);
      setResults(res.ok ? res.data?.customers ?? [] : []);
    });
  }

  function link(customerId: string | null) {
    const fd = new FormData();
    fd.set("conversationId", conversationId);
    fd.set("customerId", customerId ?? "");
    start(async () => {
      const res = await linkWhatsAppCustomerAction(null, fd);
      if (!res) return;
      setState(res);
      if (res.ok) {
        setResults([]);
        setQuery("");
        toast.success(res.message);
        router.refresh();
      }
    });
  }

  return (
    <div className="space-y-3">
      {customer ? (
        <div className="rounded-lg border border-line p-3">
          <p className="flex items-center gap-2 font-medium"><UserCheck className="size-4 text-gold-bright" aria-hidden />{customer.name}</p>
          <p className="mt-1 text-xs text-muted">{customer.email}{customer.phone ? ` · ${customer.phone}` : ""}</p>
          {canLink ? <button type="button" className="link mt-2 text-xs" onClick={() => link(null)} disabled={pending}>Unlink account</button> : null}
        </div>
      ) : (
        <p className="text-sm text-muted">No customer account linked. Orders can still be created as a guest using the conversation phone and email.</p>
      )}
      {canLink && !customer ? (
        <form onSubmit={search} className="flex gap-2">
          <label className="sr-only" htmlFor="wa-customer-search">Find customer account</label>
          <input
            id="wa-customer-search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            className="input min-w-0 flex-1"
            placeholder="Name, email or phone"
            minLength={2}
            required
          />
          <button className="btn btn-sm btn-outline" disabled={pending || query.trim().length < 2}>
            {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Search className="size-4" aria-hidden />}
            <span className="sr-only">Search customers</span>
          </button>
        </form>
      ) : null}
      {state && !state.ok && state.error ? <ErrorAlert error={{ message: state.error, code: state.code, description: state.description, action: state.action, referenceId: state.referenceId }} /> : null}
      {results.length ? (
        <ul className="divide-y divide-line rounded-lg border border-line">
          {results.map((result) => (
            <li key={result.id} className="flex items-center justify-between gap-3 p-3 text-sm">
              <span className="min-w-0">
                <span className="block truncate font-medium">{result.name}</span>
                <span className="block truncate text-xs text-muted">{result.email}{result.phone ? ` · ${result.phone}` : ""}</span>
              </span>
              <button type="button" className="btn btn-sm shrink-0" onClick={() => link(result.id)} disabled={pending}>
                <Link2 className="size-3.5" aria-hidden /> Link
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {canLink && !customer && query && !results.length && !pending ? <p className="text-xs text-faint">Search for an existing account. The order can still be created as a guest below.</p> : null}
    </div>
  );
}

export function WhatsAppOrderBuilder({
  conversationId,
  contactName,
  phone,
  customer,
  shippingMethods,
}: {
  conversationId: string;
  contactName: string;
  phone: string;
  customer: Customer | null;
  shippingMethods: ShippingMethod[];
}) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ProductResult[]>([]);
  const [lines, setLines] = useState<OrderLine[]>([]);
  const [state, setState] = useState<ActionState<{ orderNumber: string; trackingUrl: string; paymentUrl: string | null; messageSent: boolean }>>(null);
  const [searchState, setSearchState] = useState<ActionState>(null);
  const [pending, start] = useTransition();
  const [fullName, setFullName] = useState(customer?.name ?? contactName);
  const [email, setEmail] = useState(customer?.email ?? "");
  const [contactPhone, setContactPhone] = useState(customer?.phone ?? phone);
  const [country, setCountry] = useState("NG");
  const [shippingMethodId, setShippingMethodId] = useState(shippingMethods[0]?.id ?? "");

  const subtotal = lines.reduce((sum, line) => sum + line.price * line.quantity, 0);

  function search(event: React.FormEvent) {
    event.preventDefault();
    start(async () => {
      const res = await searchWhatsAppProductsAction(query);
      if (!res) return;
      if (res.ok) {
        setSearchState(null);
        setResults(res.data?.products ?? []);
      } else {
        setSearchState(res);
      }
    });
  }

  function add(product: ProductResult) {
    if (product.available < 1) {
      toast.error(`${product.name} is out of stock.`);
      return;
    }
    setLines((current) => {
      const existing = current.find((line) => line.variantId === product.variantId);
      if (existing) {
        return current.map((line) => line.variantId === product.variantId ? { ...line, quantity: Math.min(line.available, line.quantity + 1) } : line);
      }
      return [...current, {
        variantId: product.variantId,
        name: product.name,
        variantName: product.variantName,
        sku: product.sku,
        price: product.price,
        available: Number(product.available),
        quantity: 1,
      }];
    });
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!lines.length) {
      toast.error("Add at least one product before creating the order.");
      return;
    }
    const form = new FormData(event.currentTarget);
    const payload = {
      conversationId,
      customerId: customer?.id ?? null,
      contactName: fullName,
      email,
      phone: contactPhone,
      address: {
        fullName: String(form.get("fullName") ?? ""),
        line1: String(form.get("line1") ?? ""),
        line2: String(form.get("line2") ?? ""),
        city: String(form.get("city") ?? ""),
        state: String(form.get("state") ?? ""),
        country: country.toUpperCase(),
        postalCode: String(form.get("postalCode") ?? ""),
      },
      shippingMethodId,
      notes: String(form.get("notes") ?? ""),
      lines: lines.map((line) => ({ variantId: line.variantId, quantity: line.quantity })),
    };
    const fd = new FormData();
    fd.set("payload", JSON.stringify(payload));
    start(async () => {
      const res = await createWhatsAppOrderAction(null, fd);
      if (!res) return;
      setState(res);
      if (res.ok) {
        setLines([]);
        setResults([]);
        toast.success(res.message);
        router.refresh();
      }
    });
  }

  return (
    <div className="grid gap-5 p-5 xl:grid-cols-[1fr_1.2fr]">
      <div>
        <h3 className="font-semibold">1. Add products</h3>
        <form onSubmit={search} className="mt-3 flex gap-2">
          <label className="sr-only" htmlFor="wa-product-search">Search products</label>
          <input id="wa-product-search" value={query} onChange={(event) => setQuery(event.target.value)} className="input min-w-0 flex-1" placeholder="Product, SKU, barcode or device" />
          <button className="btn btn-sm btn-outline" disabled={pending}><Search className="size-4" aria-hidden /> Search</button>
        </form>
        {searchState && !searchState.ok && searchState.error ? <ErrorAlert className="mt-3" error={{ message: searchState.error, code: searchState.code, description: searchState.description, action: searchState.action, referenceId: searchState.referenceId }} /> : null}
        {results.length ? (
          <ul className="mt-3 max-h-80 divide-y divide-line overflow-y-auto rounded-lg border border-line">
            {results.map((product) => (
              <li key={product.variantId} className="flex items-center justify-between gap-3 p-3 text-sm">
                <span className="min-w-0">
                  <span className="block font-medium">{product.name}</span>
                  <span className="block text-xs text-muted">{product.variantName} · {product.sku} · {product.available > 0 ? `${product.available} available` : "out of stock"}</span>
                </span>
                <span className="flex shrink-0 items-center gap-2">
                  <span className="text-xs tabular-nums">{formatMoney(product.price)}</span>
                  <button type="button" className="btn btn-sm" onClick={() => add(product)} disabled={product.available < 1}><PackagePlus className="size-3.5" aria-hidden /> Add</button>
                </span>
              </li>
            ))}
          </ul>
        ) : <p className="mt-3 text-sm text-faint">Search the live catalogue. The server checks current availability and price before creating the order.</p>}

        {lines.length ? (
          <ul className="mt-4 divide-y divide-line rounded-lg border border-line">
            {lines.map((line, index) => (
              <li key={line.variantId} className="grid grid-cols-[1fr_5rem_auto] items-center gap-2 p-3 text-sm">
                <span className="min-w-0"><span className="block truncate font-medium">{line.name}</span><span className="block truncate text-xs text-muted">{line.variantName} · {line.sku}</span></span>
                <input
                  type="number"
                  min={1}
                  max={line.available}
                  value={line.quantity}
                  onChange={(event) => setLines((current) => current.map((row, i) => i === index ? { ...row, quantity: Math.max(1, Math.min(line.available, Number(event.target.value) || 1)) } : row))}
                  className="input"
                  aria-label={`Quantity for ${line.name}`}
                />
                <button type="button" className="link text-danger" onClick={() => setLines((current) => current.filter((_, i) => i !== index))} aria-label={`Remove ${line.name}`}><Trash2 className="size-4" /></button>
              </li>
            ))}
          </ul>
        ) : null}
        {lines.length ? <p className="mt-3 text-sm text-muted">Estimated products subtotal: <strong className="text-ink">{formatMoney(subtotal)}</strong>. Delivery and tax are confirmed by the server.</p> : null}
      </div>

      <form onSubmit={submit} className="space-y-4">
        <h3 className="font-semibold">2. Customer, delivery and payment link</h3>
        {state && !state.ok && state.error ? <ErrorAlert error={{ message: state.error, code: state.code, description: state.description, action: state.action, referenceId: state.referenceId }} /> : null}
        {state?.ok && state.data ? (
          <div className="rounded-lg border border-success/40 bg-success/10 p-3 text-sm">
            <p className="font-medium text-success-ink">Order {state.data.orderNumber} created.</p>
            <p className="mt-1 text-muted">{state.message}</p>
            <div className="mt-2 flex flex-wrap gap-3">
              <a className="link" href={state.data.trackingUrl} target="_blank" rel="noopener noreferrer">Open secure order</a>
              {state.data.paymentUrl ? <a className="link" href={state.data.paymentUrl} target="_blank" rel="noopener noreferrer">Open payment page</a> : null}
            </div>
          </div>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <div><label className="label" htmlFor="wa-order-name">Customer name *</label><input id="wa-order-name" value={fullName} onChange={(event) => setFullName(event.target.value)} className="input" required minLength={2} /></div>
          <div><label className="label" htmlFor="wa-order-email">Email *</label><input id="wa-order-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} className="input" required /></div>
          <div><label className="label" htmlFor="wa-order-phone">Phone *</label><input id="wa-order-phone" value={contactPhone} onChange={(event) => setContactPhone(event.target.value)} className="input" required minLength={7} /></div>
          <div><label className="label" htmlFor="wa-order-fullname">Recipient name *</label><input id="wa-order-fullname" name="fullName" defaultValue={customer?.name ?? contactName} className="input" required minLength={2} /></div>
          <div className="sm:col-span-2"><label className="label" htmlFor="wa-order-line1">Delivery address *</label><input id="wa-order-line1" name="line1" className="input" required minLength={3} placeholder="Street and number" /></div>
          <div><label className="label" htmlFor="wa-order-line2">Address line 2</label><input id="wa-order-line2" name="line2" className="input" /></div>
          <div><label className="label" htmlFor="wa-order-city">City *</label><input id="wa-order-city" name="city" className="input" required minLength={2} /></div>
          <div><label className="label" htmlFor="wa-order-state">State / region *</label><input id="wa-order-state" name="state" className="input" required minLength={2} /></div>
          <div><label className="label" htmlFor="wa-order-country">Country code *</label><input id="wa-order-country" value={country} onChange={(event) => setCountry(event.target.value.toUpperCase())} className="input uppercase" required minLength={2} maxLength={2} /></div>
          <div><label className="label" htmlFor="wa-order-postal">Postal code</label><input id="wa-order-postal" name="postalCode" className="input" /></div>
          <div className="sm:col-span-2">
            <label className="label" htmlFor="wa-order-shipping">Delivery method *</label>
            <select id="wa-order-shipping" className="input" value={shippingMethodId} onChange={(event) => setShippingMethodId(event.target.value)} required>
              <option value="">Select a delivery method</option>
              {shippingMethods.map((method) => <option key={method.id} value={method.id}>{method.name} · {method.zone}{method.fulfilmentType !== "HOME_DELIVERY" ? ` · ${method.fulfilmentType === "PICKUP" ? "Pickup" : "Branch dispatch"}` : ""}</option>)}
            </select>
            <p className="mt-1 text-xs text-faint">The server verifies that the selected method serves this destination and computes the final fee.</p>
          </div>
          <div className="sm:col-span-2"><label className="label" htmlFor="wa-order-notes">Order note</label><textarea id="wa-order-notes" name="notes" rows={2} className="input" maxLength={500} placeholder="Optional delivery or fitting note" /></div>
        </div>
        <button className="btn btn-gold" disabled={pending || !lines.length || !shippingMethodId}>
          {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
          {pending ? "Creating secure order…" : "Create order and send payment link"}
        </button>
        {!shippingMethods.length ? <p className="text-sm text-warning">No active delivery methods are configured. Add one in Delivery settings before creating an order.</p> : null}
      </form>
    </div>
  );
}
