"use client";

import { useActionState, useMemo, useState } from "react";
import { reviseQuotationAction, saveQuotationAction } from "@/actions/quotations";
import { ErrorAlert } from "@/components/ui/error-alert";
import type { ActionState } from "@/lib/action";

type VariantOpt = { id: string; productName: string; sku: string };

type Line = {
  productName: string;
  description: string;
  modelNumber: string;
  compatibility: string;
  requestedQty: number;
  quotedQty: number;
  unitPriceMinor: number;
  currency: string;
  internalCostMinor: number | "";
  supplierSku: string;
  variantId: string;
  brandId: string;
  subBrandId: string;
  warrantyMonths: number | "";
  qualityGrade: string;
};

const blankLine = (): Line => ({
  productName: "",
  description: "",
  modelNumber: "",
  compatibility: "",
  requestedQty: 1,
  quotedQty: 1,
  unitPriceMinor: 0,
  currency: "NGN",
  internalCostMinor: "",
  supplierSku: "",
  variantId: "",
  brandId: "",
  subBrandId: "",
  warrantyMonths: "",
  qualityGrade: "",
});

function toLine(raw: Partial<Line>): Line {
  return { ...blankLine(), ...raw };
}

function money(minor: number) {
  return (minor / 100).toLocaleString("en-NG", { style: "currency", currency: "NGN" });
}

/**
 * Line editor for a quotation draft. Internal costs and supplier details are
 * marked staff-only in the UI and never leave the server for customer payloads.
 */
export function QuotationBuilder({
  requestId,
  variants,
  taxonomy,
  existing,
}: {
  requestId: string;
  variants: VariantOpt[];
  taxonomy: { brands: { id: string; name: string }[]; subBrands: { id: string; brandId: string; name: string }[] };
  existing: null | {
    id: string;
    status: string;
    customerNote: string;
    internalNote: string;
    supplierName: string;
    supplierContact: string;
    estimatedAvailability: string;
    sourcingTimeframe: string;
    chargesMinor: number;
    lines: Line[];
  };
}) {
  // A decided quotation is never overwritten — saving creates a new draft version.
  const asNewVersion = existing !== null && existing.status !== "DRAFT";
  const action = asNewVersion ? reviseQuotationAction : saveQuotationAction;
  const [state, formAction, pending] = useActionState<ActionState, FormData>(action, null);
  const [lines, setLines] = useState<Line[]>(() => (existing?.lines.length ? existing.lines.map(toLine) : [blankLine()]));

  const totals = useMemo(
    () =>
      lines.reduce(
        (acc, l) => {
          const qty = Number(l.quotedQty) || 0;
          const unit = Number(l.unitPriceMinor) || 0;
          const cost = l.internalCostMinor === "" ? 0 : Number(l.internalCostMinor) || 0;
          acc.sell += qty * unit;
          acc.cost += qty * cost;
          return acc;
        },
        { sell: 0, cost: 0 },
      ),
    [lines],
  );

  const setLine = (i: number, patch: Partial<Line>) =>
    setLines((prev) => prev.map((row, idx) => (idx === i ? { ...row, ...patch } : row)));

  return (
    <form action={formAction} className="border-t border-line p-5">
      <input type="hidden" name="requestId" value={requestId} />
      {asNewVersion && existing ? <input type="hidden" name="quotationId" value={existing.id} /> : null}
      {state && !state.ok && state.error ? (
        <ErrorAlert className="mb-4" error={{ message: state.error, code: state.code, description: state.description, action: state.action, referenceId: state.referenceId, fieldErrors: state.fieldErrors }} />
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <div><label className="label">Supplier</label><input name="supplierName" defaultValue={existing?.supplierName ?? ""} className="input" maxLength={200} /></div>
        <div><label className="label">Supplier contact</label><input name="supplierContact" defaultValue={existing?.supplierContact ?? ""} className="input" maxLength={300} /></div>
        <div><label className="label">Availability</label><input name="estimatedAvailability" defaultValue={existing?.estimatedAvailability ?? ""} className="input" placeholder="e.g. 3–5 days" maxLength={120} /></div>
        <div><label className="label">Sourcing timeframe</label><input name="sourcingTimeframe" defaultValue={existing?.sourcingTimeframe ?? ""} className="input" placeholder="e.g. same week" maxLength={120} /></div>
        <div><label className="label">Extra charges (minor units)</label><input name="chargesMinor" type="number" min={0} step={1} defaultValue={existing?.chargesMinor ?? 0} className="input" /></div>
      </div>

      <div className="mt-4 space-y-4">
        {lines.map((line, i) => {
          const qty = Number(line.quotedQty) || 0;
          const unit = Number(line.unitPriceMinor) || 0;
          return (
            <fieldset key={i} className="rounded-xl border border-line p-4" data-testid="quotation-line">
              <div className="flex items-center justify-between gap-2">
                <legend className="text-sm font-semibold">Item {i + 1}</legend>
                <button type="button" className="btn btn-ghost btn-sm text-danger" onClick={() => setLines((prev) => (prev.length > 1 ? prev.filter((_, idx) => idx !== i) : prev))} disabled={lines.length === 1}>
                  Remove
                </button>
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                <div className="sm:col-span-2 lg:col-span-3">
                  <label className="label">Product name *</label>
                  <input required minLength={2} maxLength={240} value={line.productName} onChange={(e) => setLine(i, { productName: e.target.value })} className="input" placeholder="e.g. Samsung A15 OLED screen assembly" />
                </div>
                <div>
                  <label className="label">Link catalogue variant (optional)</label>
                  <select
                    value={line.variantId}
                    onChange={(e) => {
                      const v = variants.find((opt) => opt.id === e.target.value);
                      setLine(i, { variantId: e.target.value, ...(v ? { productName: v.productName, supplierSku: v.sku } : {}) });
                    }}
                    className="input"
                  >
                    <option value="">Standalone quote item</option>
                    {variants.map((v) => (<option key={v.id} value={v.id}>{v.productName} · {v.sku}</option>))}
                  </select>
                </div>
                <div><label className="label">Model number</label><input value={line.modelNumber} maxLength={120} onChange={(e) => setLine(i, { modelNumber: e.target.value })} className="input" /></div>
                <div><label className="label">Compatibility</label><input value={line.compatibility} maxLength={300} onChange={(e) => setLine(i, { compatibility: e.target.value })} className="input" /></div>
                <div><label className="label">Quoted qty *</label><input type="number" min={1} max={10000} value={line.quotedQty} onChange={(e) => setLine(i, { quotedQty: Number(e.target.value) || 1 })} className="input" /></div>
                <div><label className="label">Unit price (kobo) *</label><input type="number" min={0} step={1} value={line.unitPriceMinor} onChange={(e) => setLine(i, { unitPriceMinor: Number(e.target.value) || 0 })} className="input" /></div>
                <div><label className="label">Currency</label>
                  <select value={line.currency} onChange={(e) => setLine(i, { currency: e.target.value })} className="input">
                    {["NGN", "USD", "GBP", "EUR"].map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                </div>
                <div><label className="label">Supplier SKU</label><input value={line.supplierSku} maxLength={120} onChange={(e) => setLine(i, { supplierSku: e.target.value })} className="input" /></div>
                <div><label className="label">Warranty (months)</label><input type="number" min={0} max={120} value={line.warrantyMonths} onChange={(e) => setLine(i, { warrantyMonths: e.target.value === "" ? "" : Number(e.target.value) })} className="input" /></div>
                <div><label className="label">Quality grade</label><input value={line.qualityGrade} maxLength={20} onChange={(e) => setLine(i, { qualityGrade: e.target.value })} className="input" placeholder="OEM / Grade A…" /></div>
                <div>
                  <label className="label">Brand</label>
                  <select value={line.brandId} onChange={(e) => setLine(i, { brandId: e.target.value, subBrandId: "" })} className="input">
                    <option value="">Brand unknown</option>
                    {taxonomy.brands.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="label">Sub-brand</label>
                  <select value={line.subBrandId} disabled={!line.brandId} onChange={(e) => setLine(i, { subBrandId: e.target.value })} className="input">
                    <option value="">{line.brandId ? "None" : "Choose a brand first"}</option>
                    {taxonomy.subBrands.filter((sb) => sb.brandId === line.brandId).map((sb) => <option key={sb.id} value={sb.id}>{sb.name}</option>)}
                  </select>
                </div>
                <div className="lg:col-span-2"><label className="label">Line description</label><input value={line.description} maxLength={1000} onChange={(e) => setLine(i, { description: e.target.value })} className="input" /></div>
                <div>
                  <label className="label text-warning-ink">Internal cost (kobo · staff only)</label>
                  <input type="number" min={0} step={1} value={line.internalCostMinor} onChange={(e) => setLine(i, { internalCostMinor: e.target.value === "" ? "" : Number(e.target.value) })} className="input" placeholder="Never shown to customers" data-testid="internal-cost" />
                </div>
              </div>
              <p className="mt-2 text-xs text-faint">Line total: <strong className="tabular-nums text-ink">{money(qty * unit)}</strong>{line.internalCostMinor !== "" ? <> · internal margin: <strong className="tabular-nums text-warning-ink">{money(qty * unit - (Number(line.internalCostMinor) || 0))}</strong></> : null}</p>
            </fieldset>
          );
        })}
      </div>

      <button type="button" className="btn btn-outline btn-sm mt-3" onClick={() => setLines((prev) => [...prev, blankLine()])}>+ Add item</button>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div><label className="label">Note to customer</label><textarea name="customerNote" rows={2} maxLength={2000} defaultValue={existing?.customerNote ?? ""} className="input" placeholder="Lead time, warranty, what is included…" /></div>
        <div><label className="label">Internal note (staff only)</label><textarea name="internalNote" rows={2} maxLength={2000} defaultValue={existing?.internalNote ?? ""} className="input" placeholder="Margins, sourcing risks…" /></div>
      </div>

      <input type="hidden" name="lines" value={JSON.stringify(lines.map((l) => ({
        productName: l.productName.trim(),
        description: l.description.trim(),
        modelNumber: l.modelNumber.trim(),
        compatibility: l.compatibility.trim(),
        requestedQty: Number(l.requestedQty) || Number(l.quotedQty) || 1,
        quotedQty: Number(l.quotedQty) || 1,
        unitPriceMinor: Number(l.unitPriceMinor) || 0,
        currency: l.currency,
        internalCostMinor: l.internalCostMinor === "" ? undefined : Number(l.internalCostMinor) || 0,
        supplierSku: l.supplierSku.trim(),
        variantId: l.variantId,
        brandId: l.brandId,
        subBrandId: l.subBrandId,
        warrantyMonths: l.warrantyMonths === "" ? undefined : Number(l.warrantyMonths),
        qualityGrade: l.qualityGrade.trim(),
      })))} />

      <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-line pt-4">
        <button type="submit" className="btn btn-gold" disabled={pending} data-testid="save-quotation">
          {pending ? "Saving…" : asNewVersion ? "Save as new version" : "Save draft"}
        </button>
        <p className="text-sm text-muted">
          Customer-facing total: <strong className="tabular-nums text-gold-bright">{money(totals.sell)}</strong>
          {totals.cost > 0 ? <> · internal cost <strong className="tabular-nums text-warning-ink">{money(totals.cost)}</strong> (staff only)</> : null}
        </p>
      </div>
      {state?.ok && state.message ? <p role="status" className="mt-2 text-sm text-success">{state.message}</p> : null}
    </form>
  );
}
