"use client";

import { useState } from "react";
import { Trash2, Plus } from "lucide-react";

export type VariantOption = { id: string; sku: string; productName: string; name: string; costPrice: number | null };
type Line = { variantId: string; description: string; quantity: number; estimatedUnitCost: number };

export function RequisitionLines({ variants, initial = [] }: { variants: VariantOption[]; initial?: Line[] }) {
  const [lines, setLines] = useState<Line[]>(initial);
  const update = (index: number, patch: Partial<Line>) => setLines((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  const chooseVariant = (index: number, variantId: string) => {
    const variant = variants.find((item) => item.id === variantId);
    update(index, {
      variantId,
      description: variant ? `${variant.productName}${variant.name && variant.name !== "Default" ? ` — ${variant.name}` : ""}` : "",
      estimatedUnitCost: variant?.costPrice ? variant.costPrice / 100 : 0,
    });
  };
  return (
    <div className="space-y-3">
      {lines.map((line, index) => (
        <div key={index} className="grid gap-2 rounded-lg border border-line p-3 sm:grid-cols-[1.3fr_1.5fr_6rem_8rem_auto]">
          <div>
            <label className="label" htmlFor={`line-variant-${index}`}>Variant</label>
            <select id={`line-variant-${index}`} className="input" value={line.variantId} onChange={(event) => chooseVariant(index, event.target.value)}>
              <option value="">No variant / describe below</option>
              {variants.map((variant) => <option key={variant.id} value={variant.id}>{variant.productName} · {variant.sku}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor={`line-description-${index}`}>Description</label>
            <input id={`line-description-${index}`} className="input" required value={line.description} onChange={(event) => update(index, { description: event.target.value })} />
          </div>
          <div>
            <label className="label" htmlFor={`line-qty-${index}`}>Qty</label>
            <input id={`line-qty-${index}`} className="input" type="number" min={1} required value={line.quantity} onChange={(event) => update(index, { quantity: Number(event.target.value) })} />
          </div>
          <div>
            <label className="label" htmlFor={`line-cost-${index}`}>Est. unit (₦)</label>
            <input id={`line-cost-${index}`} className="input" type="number" min={0} step="0.01" value={line.estimatedUnitCost} onChange={(event) => update(index, { estimatedUnitCost: Number(event.target.value) })} />
          </div>
          <button type="button" className="btn btn-sm btn-outline self-end" onClick={() => setLines((rows) => rows.filter((_, i) => i !== index))} aria-label={`Remove line ${index + 1}`}><Trash2 className="size-4" /></button>
        </div>
      ))}
      <input type="hidden" name="lines" value={JSON.stringify(lines)} />
      <button type="button" className="btn btn-sm btn-outline" onClick={() => setLines((rows) => [...rows, { variantId: "", description: "", quantity: 1, estimatedUnitCost: 0 }])}><Plus className="size-4" /> Add line</button>
      {!lines.length ? <p className="text-sm text-faint">Add at least one item. Link every line to a variant before converting to a purchase order.</p> : null}
    </div>
  );
}
