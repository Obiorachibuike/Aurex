import type { Metadata } from "next";
import Link from "next/link";
import { submitProductRequestAction } from "@/actions/product-requests";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { ProductRequestTracker } from "@/components/store/product-request-tracker";
import { getViewer } from "@/lib/viewer";
import { getBranchOptions } from "@/services/locations";

export const metadata: Metadata = {
  title: "Request a product",
  description: "Ask AVALON to source a phone part or accessory we do not currently stock.",
  alternates: { canonical: "/request-product" },
};

export default async function RequestProductPage() {
  const [{ user }, branches] = await Promise.all([getViewer(), getBranchOptions()]);
  return (
    <div className="container-x max-w-5xl py-10 sm:py-14">
      <p className="eyebrow">Product sourcing</p>
      <h1 className="mt-2 text-3xl font-semibold">Request a product</h1>
      <p className="mt-2 max-w-2xl text-muted">Tell us what you need. We will source it, update you when it is listed, and link the eventual order to this request. No payment is taken on this page.</p>
      <div className="mt-8 grid gap-8 lg:grid-cols-[1.2fr_1fr]">
        <section className="panel p-5" aria-labelledby="request-form-h">
          <h2 id="request-form-h" className="text-lg font-semibold">What are you looking for?</h2>
          <JsonForm action={submitProductRequestAction} className="mt-4 grid gap-3 sm:grid-cols-2" resetOnSuccess>
            {!user ? <div><label className="label" htmlFor="pr-name">Your name *</label><input id="pr-name" name="customerName" required minLength={2} className="input" /></div> : null}
            <div><label className="label" htmlFor="pr-email">Email {user ? "" : "*"}</label><input id="pr-email" name="email" type="email" defaultValue={user?.email ?? ""} readOnly={Boolean(user)} className="input" /></div>
            <div><label className="label" htmlFor="pr-phone">Phone / WhatsApp</label><input id="pr-phone" name="phone" className="input" placeholder="0803 123 4567" /></div>
            <div><label className="label" htmlFor="pr-branch">Preferred branch</label><select id="pr-branch" name="branchId" className="input"><option value="">Any AVALON branch</option>{branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}</select></div>
            <div className="sm:col-span-2"><label className="label" htmlFor="pr-product">Product name *</label><input id="pr-product" name="productName" required minLength={2} maxLength={240} className="input" placeholder="e.g. Samsung A15 OLED screen assembly" /></div>
            <div className="sm:col-span-2"><label className="label" htmlFor="pr-description">Details</label><textarea id="pr-description" name="description" rows={4} maxLength={2000} className="input" placeholder="Model, colour, quality, storage size and any compatibility details" /></div>
            <div><label className="label" htmlFor="pr-qty">Quantity</label><input id="pr-qty" name="quantity" type="number" min={1} max={10000} defaultValue={1} className="input" /></div>
            <div><label className="label" htmlFor="pr-budget">Budget (₦, optional)</label><input id="pr-budget" name="budget" type="number" min={0} step="0.01" className="input" /></div>
            <input type="hidden" name="currency" value="NGN" />
            <div className="sm:col-span-2"><Submit>Submit request</Submit></div>
          </JsonForm>
          <p className="mt-3 text-xs text-faint">Guest requests require an email or phone number. Notifications are transactional updates about this request.</p>
        </section>
        <section className="panel h-fit p-5" aria-labelledby="track-request-h">
          <h2 id="track-request-h" className="text-lg font-semibold">Track a request</h2>
          <p className="mt-1 text-sm text-muted">Use your request number and email. Staff notes stay private.</p>
          <div className="mt-4"><ProductRequestTracker /></div>
          {user ? <p className="mt-4 text-sm text-muted">Signed in? All your requests are in <Link href="/account/requests" className="link">your account</Link>.</p> : null}
        </section>
      </div>
    </div>
  );
}
