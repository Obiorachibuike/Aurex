"use client";

import { useActionState, useState } from "react";
import { submitProductRequestAction, updateCartRequestAction } from "@/actions/product-requests";
import { ErrorAlert } from "@/components/ui/error-alert";
import type { ActionState } from "@/lib/action";

type Taxonomy = {
  categories: { id: string; name: string; brandIds: string[] }[];
  brands: { id: string; name: string }[];
  subBrands: { id: string; brandId: string; name: string }[];
};

export type RequestFormInitial = {
  id: string;
  productName: string;
  description: string | null;
  categoryId: string | null;
  brandId: string | null;
  subBrandId: string | null;
  modelNumber: string | null;
  compatibility: string | null;
  specifications: string | null;
  referenceImageUrl: string | null;
  productLink: string | null;
  instructions: string | null;
  quantity: number;
};

/**
 * Category → Brand → Sub-brand dependent request form used on the cart and
 * (with attachToCart) during checkout. Editing an existing cart request keeps
 * it attached to the same cart until the order is submitted.
 */
export function RequestForm({
  taxonomy,
  attachToCart = false,
  initial,
  submitLabel,
}: {
  taxonomy: Taxonomy;
  attachToCart?: boolean;
  initial?: RequestFormInitial;
  submitLabel?: string;
}) {
  const action = initial ? updateCartRequestAction : submitProductRequestAction;
  const [state, formAction, pending] = useActionState<ActionState, FormData>(action, null);
  const [categoryId, setCategoryId] = useState(initial?.categoryId ?? "");
  const [brandId, setBrandId] = useState(initial?.brandId ?? "");
  const [subBrandId, setSubBrandId] = useState(initial?.subBrandId ?? "");

  // Dependent options: a category with assignments narrows brands; a brand narrows sub-brands.
  const category = taxonomy.categories.find((c) => c.id === categoryId);
  const shownBrands = category && category.brandIds.length
    ? taxonomy.brands.filter((b) => category.brandIds.includes(b.id))
    : taxonomy.brands;
  const brandHidden = brandId && !shownBrands.some((b) => b.id === brandId);
  const shownSubBrands = brandId ? taxonomy.subBrands.filter((sb) => sb.brandId === brandId) : [];
  const subHidden = subBrandId && !shownSubBrands.some((sb) => sb.id === subBrandId);

  return (
    <form action={formAction} className="grid gap-3 sm:grid-cols-2">
      {state && !state.ok && state.error ? (
        <div className="sm:col-span-2">
          <ErrorAlert error={{ message: state.error, code: state.code, description: state.description, action: state.action, referenceId: state.referenceId, fieldErrors: state.fieldErrors }} />
        </div>
      ) : null}
      {initial ? <input type="hidden" name="id" value={initial.id} /> : null}
      {attachToCart ? <input type="hidden" name="attachToCart" value="true" /> : null}
      <input type="hidden" name="currency" value="NGN" />

      <div className="sm:col-span-2">
        <label className="label" htmlFor="rf-name">Product name *</label>
        <input id="rf-name" name="productName" required minLength={2} maxLength={240} defaultValue={initial?.productName ?? ""} className="input" placeholder="e.g. Samsung A15 OLED screen assembly" />
      </div>
      <div>
        <label className="label" htmlFor="rf-category">Category</label>
        <select id="rf-category" name="categoryId" value={categoryId} onChange={(e) => { setCategoryId(e.target.value); setBrandId(""); setSubBrandId(""); }} className="input">
          <option value="">Not sure</option>
          {taxonomy.categories.map((c) => (<option key={c.id} value={c.id}>{c.name}</option>))}
        </select>
      </div>
      <div>
        <label className="label" htmlFor="rf-brand">Main brand</label>
        <select id="rf-brand" name="brandId" value={brandId} onChange={(e) => { setBrandId(e.target.value); setSubBrandId(""); }} className="input">
          <option value="">Brand unknown</option>
          {brandHidden ? <option value={brandId}>Current brand</option> : null}
          {shownBrands.map((b) => (<option key={b.id} value={b.id}>{b.name}</option>))}
        </select>
      </div>
      <div>
        <label className="label" htmlFor="rf-subbrand">Sub-brand</label>
        <select id="rf-subbrand" name="subBrandId" value={subBrandId} disabled={!brandId} onChange={(e) => setSubBrandId(e.target.value)} className="input">
          <option value="">{brandId ? "None" : "Choose a brand first"}</option>
          {subHidden ? <option value={subBrandId}>Current sub-brand</option> : null}
          {shownSubBrands.map((sb) => (<option key={sb.id} value={sb.id}>{sb.name}</option>))}
        </select>
      </div>
      <div>
        <label className="label" htmlFor="rf-model">Model number</label>
        <input id="rf-model" name="modelNumber" maxLength={120} defaultValue={initial?.modelNumber ?? ""} className="input" placeholder="e.g. SM-A155F" />
      </div>
      <div>
        <label className="label" htmlFor="rf-compat">Fits / compatibility</label>
        <input id="rf-compat" name="compatibility" maxLength={300} defaultValue={initial?.compatibility ?? ""} className="input" placeholder="e.g. iPhone 11 / 11 Pro" />
      </div>
      <div>
        <label className="label" htmlFor="rf-qty">Quantity *</label>
        <input id="rf-qty" name="quantity" type="number" min={1} max={10000} defaultValue={initial?.quantity ?? 1} required className="input" />
      </div>
      <div>
        <label className="label" htmlFor="rf-link">Reference link (optional)</label>
        <input id="rf-link" name="productLink" type="url" maxLength={600} defaultValue={initial?.productLink ?? ""} className="input" placeholder="https://…" />
      </div>
      <div className="sm:col-span-2">
        <label className="label" htmlFor="rf-image">Reference image URL (optional)</label>
        <input id="rf-image" name="referenceImageUrl" type="url" maxLength={600} defaultValue={initial?.referenceImageUrl ?? ""} className="input" placeholder="https://… (image URL)" />
      </div>
      <div className="sm:col-span-2">
        <label className="label" htmlFor="rf-specs">Specifications</label>
        <textarea id="rf-specs" name="specifications" rows={2} maxLength={4000} defaultValue={initial?.specifications ?? ""} className="input" placeholder="Quality grade, colour, capacity…" />
      </div>
      <div className="sm:col-span-2">
        <label className="label" htmlFor="rf-instructions">Additional instructions</label>
        <textarea id="rf-instructions" name="instructions" rows={2} maxLength={2000} defaultValue={initial?.instructions ?? ""} className="input" placeholder="Packaging, delivery timing, warranty…" />
      </div>
      <div className="sm:col-span-2 flex items-center gap-3">
        <button type="submit" className="btn btn-gold" disabled={pending} data-testid="request-submit">
          {pending ? "Saving…" : submitLabel ?? (initial ? "Save request" : attachToCart ? "Add to this order" : "Submit request")}
        </button>
        <p className="text-xs text-faint">No price is charged for requested products — we quote after sourcing.</p>
      </div>
      {state?.ok && state.message ? <p role="status" className="sm:col-span-2 text-sm text-success">{state.message}</p> : null}
    </form>
  );
}
