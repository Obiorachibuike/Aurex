import { AlertTriangle, Lock, ShoppingBag } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { CartLineControls, CouponBox } from "@/components/store/cart-buttons";
import { EmptyState, ProductImage } from "@/components/ui/bits";
import { getCurrentCart, getViewer } from "@/lib/viewer";
import { saveGuestCartRecoveryAction } from "@/actions/cart";
import { removeCartRequestAction } from "@/actions/product-requests";
import { listCartProductRequests, listRequestTaxonomy } from "@/services/product-requests";
import { RequestForm, type RequestFormInitial } from "@/components/store/request-form";
import { ActionForm, SubmitButton } from "@/components/ui/action-form";
import { getStorefrontMoney } from "@/services/display-money";
import { displayRateNote, formatDisplayMoney } from "@/lib/money";

export const metadata: Metadata = { title: "Your cart", robots: { index: false } };

function requestInitial(r: Awaited<ReturnType<typeof listCartProductRequests>>[number]): RequestFormInitial {
  return {
    id: r.id,
    productName: r.productName,
    description: r.description,
    categoryId: r.categoryId,
    brandId: r.brandId,
    subBrandId: r.subBrandId,
    modelNumber: r.modelNumber,
    compatibility: r.compatibility,
    specifications: r.specifications,
    referenceImageUrl: r.referenceImageUrl,
    productLink: r.productLink,
    instructions: r.instructions,
    quantity: r.quantity,
  };
}

function RequestsSection({
  requests,
  taxonomy,
  editingId,
  compact = false,
}: {
  requests: Awaited<ReturnType<typeof listCartProductRequests>>;
  taxonomy: Awaited<ReturnType<typeof listRequestTaxonomy>>;
  editingId: string | null;
  compact?: boolean;
}) {
  const editing = requests.find((r) => r.id === editingId) ?? null;
  return (
    <section className="mt-8" aria-labelledby="cart-requests-h" data-testid="cart-requests">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="cart-requests-h" className="text-lg font-semibold">Requested products ({requests.length})</h2>
        <Link href="/request-product" className="link text-sm">Open the full request form</Link>
      </div>
      <p className="mt-1 text-sm text-muted">
        Requested products are not charged now — after sourcing we send a quotation for your approval, and the items are added to this order.
      </p>
      {requests.length ? (
        <ul className="mt-3 space-y-2">
          {requests.map((r) => (
            <li key={r.id} className="card flex flex-wrap items-center justify-between gap-3 p-3.5" data-testid="cart-request">
              <div className="min-w-0">
                <p className="text-sm font-medium">{r.productName}</p>
                <p className="mt-0.5 text-xs text-faint">
                  Qty {r.quantity}
                  {r.modelNumber ? ` · ${r.modelNumber}` : ""}
                  {r.compatibility ? ` · Fits ${r.compatibility}` : ""}
                  {" · awaiting quotation"}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <Link href={`/cart?editRequest=${r.id}`} className="btn btn-ghost btn-sm">Edit</Link>
                <ActionForm action={removeCartRequestAction} className="flex">
                  <input type="hidden" name="id" value={r.id} />
                  <SubmitButton className="btn-ghost btn-sm text-danger" confirm={`Remove “${r.productName}” from this cart?`}>Remove</SubmitButton>
                </ActionForm>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-sm text-faint">Nothing requested yet.</p>
      )}
      <details className="panel mt-4 p-4" open={requests.length > 0 && compact}>
        <summary className="link cursor-pointer text-sm font-medium">Can&apos;t find what you&apos;re looking for? Request a product</summary>
        <div className="mt-4">
          <RequestForm taxonomy={taxonomy} attachToCart initial={editing ? requestInitial(editing) : undefined} submitLabel={editing ? "Save request" : "Add to this order"} />
        </div>
      </details>
    </section>
  );
}

export default async function CartPage({ searchParams }: { searchParams: Promise<{ editRequest?: string }> }) {
  const [cart, display, { user }, sp] = await Promise.all([getCurrentCart(), getStorefrontMoney(), getViewer(), searchParams]);
  const money = (minor: number) => formatDisplayMoney(minor, display);
  const rateNote = displayRateNote(display);
  const [requests, taxonomy] = await Promise.all([
    cart.id ? listCartProductRequests(cart.id) : Promise.resolve([]),
    listRequestTaxonomy(),
  ]);
  const editingId = typeof sp.editRequest === "string" ? sp.editRequest : null;
  if (!cart.lines.length) {
    return (
      <div className="container-x py-12">
        <h1 className="mb-6 text-3xl font-semibold">Your cart</h1>
        {requests.length || !editingId ? (
          <RequestsSection requests={requests} taxonomy={taxonomy} editingId={editingId} />
        ) : null}
        <div className="mt-8">
          <EmptyState icon={<ShoppingBag className="size-5" />} title="Your cart is empty" action={<Link href="/products" className="btn btn-gold">Shop parts</Link>}>
            Find the right part for your phone by model, or ask the AVALON assistant to help.
          </EmptyState>
        </div>
      </div>
    );
  }
  return (
    <div className="container-x py-8 sm:py-12">
      <h1 className="text-3xl font-semibold">Your cart</h1>
      <p className="mt-1.5 text-sm text-muted">
        {cart.itemCount} item{cart.itemCount === 1 ? "" : "s"}
        {cart.tier === "WHOLESALE" ? <span className="badge badge-gold ml-2">Wholesale pricing active</span> : null}
      </p>
      <div className="mt-7 grid gap-8 lg:grid-cols-[1fr_22rem]">
        <ul className="space-y-3" data-testid="cart-lines">
          {cart.lines.map((l) => (
            <li key={l.variantId} className="card flex gap-4 p-3.5 sm:p-4" data-testid="cart-line">
              <Link href={`/products/${l.slug}`} className="relative size-20 shrink-0 overflow-hidden rounded-lg bg-surface sm:size-24" tabIndex={-1} aria-hidden>
                <ProductImage src={l.imageUrl} alt="" sizes="96px" />
              </Link>
              <div className="flex min-w-0 flex-1 flex-col gap-2">
                <div className="flex justify-between gap-3">
                  <div className="min-w-0">
                    <Link href={`/products/${l.slug}`} className="line-clamp-2 text-sm font-medium hover:text-gold-bright sm:text-base">{l.name}</Link>
                    <p className="mt-0.5 text-xs text-faint">
                      {l.variantName !== "Standard" ? `${l.variantName} · ` : ""}SKU {l.sku}
                      {l.qualityGrade ? ` · ${l.qualityGrade}` : ""}
                    </p>
                  </div>
                  <p className="shrink-0 text-right font-semibold tabular-nums" data-testid="line-total">{money(l.lineTotal)}</p>
                </div>
                <p className="text-xs text-muted">
                  {money(l.unitPrice)} each
                  {l.unitPrice < l.listPrice ? <span className="ml-1.5 text-gold-bright">wholesale · retail {money(l.listPrice)}</span> : null}
                </p>
                {l.issue ? (
                  <p className="flex items-center gap-1.5 text-xs text-danger" role="alert">
                    <AlertTriangle className="size-3.5" aria-hidden /> {l.issue}
                  </p>
                ) : null}
                <div className="mt-auto">
                  <CartLineControls key={`${l.variantId}:${l.quantity}`} variantId={l.variantId} quantity={l.quantity} max={l.available} />
                </div>
              </div>
            </li>
          ))}
        </ul>

        <aside className="panel h-fit p-5 lg:sticky lg:top-36" aria-label="Order summary">
          <h2 className="text-lg font-semibold">Summary</h2>
          {rateNote ? <p className="mt-3 rounded-lg border border-line bg-surface px-3 py-2 text-xs text-muted">{rateNote}</p> : null}
          <dl className="mt-4 space-y-2.5 text-sm">
            <div className="flex justify-between"><dt className="text-muted">Subtotal</dt><dd className="tabular-nums" data-testid="cart-subtotal">{money(cart.totals.subtotal)}</dd></div>
            {cart.totals.discountTotal > 0 ? (
              <div className="flex justify-between text-success"><dt>Discount</dt><dd className="tabular-nums">− {money(cart.totals.discountTotal)}</dd></div>
            ) : null}
            <div className="flex justify-between"><dt className="text-muted">Delivery</dt><dd className="text-muted">{cart.coupon?.valid && cart.coupon.freeShipping ? "Free with coupon" : "Calculated at checkout"}</dd></div>
            <div className="flex justify-between border-t border-line pt-3 text-base font-semibold"><dt>Total</dt><dd className="text-gold-bright tabular-nums">{money(cart.totals.subtotal - cart.totals.discountTotal)}</dd></div>
          </dl>
          <div className="mt-5">
            <CouponBox applied={cart.coupon?.valid ? cart.coupon.code : null} />
            {cart.coupon && !cart.coupon.valid ? <p className="field-error">{cart.coupon.message}</p> : null}
          </div>
          {cart.hasIssues ? (
            <p className="mt-5 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2.5 text-sm text-danger-ink" role="alert">Please fix the highlighted items before checking out.</p>
          ) : (
            <Link href="/checkout" className="btn btn-gold btn-lg mt-5 w-full" data-testid="checkout-link">
              <Lock className="size-4" aria-hidden /> Proceed to checkout
            </Link>
          )}
          {!user ? (
            <details className="mt-4 rounded-xl border border-line bg-card/40 p-4">
              <summary className="cursor-pointer text-sm font-medium">Email me a cart reminder</summary>
              <p className="mt-2 text-xs text-muted">Optional. We only use this contact for the reminder preference you choose, and every marketing message includes an unsubscribe option.</p>
              <ActionForm action={saveGuestCartRecoveryAction} className="mt-3 space-y-3">
                <div><label className="label" htmlFor="cart-recovery-email">Email</label><input id="cart-recovery-email" name="email" type="email" className="input" autoComplete="email" /></div>
                <label className="flex items-center gap-2 text-xs"><input name="emailOptIn" type="checkbox" className="check" /> Email me about this cart</label>
                <div><label className="label" htmlFor="cart-recovery-phone">WhatsApp number</label><input id="cart-recovery-phone" name="phone" type="tel" className="input" autoComplete="tel" placeholder="0803 000 0000" /></div>
                <label className="flex items-center gap-2 text-xs"><input name="whatsappOptIn" type="checkbox" className="check" /> WhatsApp me about this cart (approved template required)</label>
                <SubmitButton className="btn-sm btn-outline">Save reminder preference</SubmitButton>
              </ActionForm>
            </details>
          ) : null}
          <Link href="/products" className="btn btn-ghost mt-2 w-full">Continue shopping</Link>
        </aside>
      </div>
      <RequestsSection requests={requests} taxonomy={taxonomy} editingId={editingId} />
    </div>
  );
}
