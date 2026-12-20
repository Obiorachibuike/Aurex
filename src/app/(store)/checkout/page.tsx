import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { CheckoutForm } from "@/components/store/checkout-form";
import { ProductImage } from "@/components/ui/bits";
import { getCurrentCart, getViewer } from "@/lib/viewer";
import { listCartProductRequests } from "@/services/product-requests";
import { listAddresses } from "@/services/account";
import { getAvailableProviders } from "@/services/payments";
import { getSetting } from "@/services/settings";
import { getRegionalContext, listCountries } from "@/services/regional";
import { convertMoney, listAvailablePaymentCurrencies } from "@/services/currency";
import { getStorefrontMoney } from "@/services/display-money";
import { formatDisplayMoney } from "@/lib/money";

export const metadata: Metadata = { title: "Checkout", robots: { index: false } };

export default async function CheckoutPage() {
  const { user } = await getViewer();
  if (!user) redirect("/login?next=%2Fcheckout&reason=auth-required");
  const cart = await getCurrentCart();
  if (!cart.lines.length || cart.hasIssues) redirect("/cart");
  const requests = cart.id ? await listCartProductRequests(cart.id) : [];
  const [addresses, providers, tax, regional, countries, display] = await Promise.all([user ? listAddresses(user.id) : Promise.resolve([]), getAvailableProviders(), getSetting("tax"), getRegionalContext(), listCountries(true), getStorefrontMoney()]);
  const fx = await convertMoney(100, "NGN", regional.currency);
  const money = (minor: number) => formatDisplayMoney(minor, display);
  const [paystackCurrencies, flutterwaveCurrencies] = await Promise.all([listAvailablePaymentCurrencies("PAYSTACK"), listAvailablePaymentCurrencies("FLUTTERWAVE")]);
  const supportedByGateway: Record<string, string[]> = { PAYSTACK: paystackCurrencies, FLUTTERWAVE: flutterwaveCurrencies };
  const supportedProviders = providers.filter((p) => supportedByGateway[p.provider]?.includes(regional.currency));
  return (
    <div className="container-x py-8 sm:py-12">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-3xl font-semibold">Checkout</h1>
        <p className="text-sm text-muted">Signed in as {user.email}</p>
      </div>
      <details className="panel mt-6 group" open>
        <summary className="flex cursor-pointer list-none items-center justify-between px-5 py-3.5 text-sm font-medium [&::-webkit-details-marker]:hidden">
          <span>Items in this order ({cart.itemCount})</span>
          <span className="text-gold-bright tabular-nums">{money(cart.totals.subtotal)}</span>
        </summary>
        <ul className="divide-y divide-line border-t border-line px-5">
          {cart.lines.map((l) => (
            <li key={l.variantId} className="flex items-center gap-3.5 py-3 text-sm">
              <span className="relative size-12 shrink-0 overflow-hidden rounded-md bg-card"><ProductImage src={l.imageUrl} alt="" sizes="48px" /></span>
              <span className="min-w-0 flex-1">
                <span className="line-clamp-1">{l.name}</span>
                <span className="text-xs text-faint">{l.quantity} × {money(l.unitPrice)}</span>
              </span>
              <span className="tabular-nums">{money(l.lineTotal)}</span>
            </li>
          ))}
        </ul>
      </details>
      {requests.length ? (
        <section className="panel mt-6 p-5" aria-labelledby="checkout-requests-h" data-testid="checkout-requests">
          <h2 id="checkout-requests-h" className="text-base font-semibold">Requested products ({requests.length})</h2>
          <p className="mt-1 text-sm text-muted">
            These items are not part of the amount you pay today. We&apos;ll source them, send a quotation for your approval, then add them to this same order.
          </p>
          <ul className="mt-3 divide-y divide-line">
            {requests.map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-sm">
                <span className="min-w-0">
                  <span className="font-medium">{r.productName}</span>
                  <span className="ml-2 text-xs text-faint">Qty {r.quantity}{r.modelNumber ? ` · ${r.modelNumber}` : ""} · awaiting quotation</span>
                </span>
                <Link href="/cart" className="link text-xs">Edit on cart</Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <div className="mt-6">
        <CheckoutForm
          user={user ? { name: user.name, email: user.email, phone: user.phone } : null}
          addresses={addresses.map((a) => ({ id: a.id, label: a.label, fullName: a.fullName, phone: a.phone, line1: a.line1, line2: a.line2, city: a.city, state: a.state, country: a.country, isDefault: a.isDefault }))}
          providers={supportedProviders}
          summary={{ subtotal: cart.totals.subtotal, discount: cart.totals.discountTotal, itemCount: cart.itemCount, freeShipping: !!cart.coupon?.valid && cart.coupon.freeShipping, taxLabel: tax.label, taxRate: tax.ratePercent, pricesIncludeTax: tax.pricesIncludeTax }}
          countries={countries.map((c) => ({ code: c.code, name: c.name, postalCodeLabel: c.postalCodeLabel, postalCodeRequired: c.postalCodeRequired }))}
          taxByCountry={Object.fromEntries(countries.map((c) => [c.code, { ratePercent: c.taxBps / 100, label: c.taxLabel, pricesIncludeTax: false }]))}
          defaultCountry={regional.country}
          currency={regional.currency}
          locale={regional.locale}
          fxRatePpm={fx.ratePpm}
        />
      </div>
    </div>
  );
}
