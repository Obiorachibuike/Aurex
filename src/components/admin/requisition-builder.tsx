"use client";

import { useState } from "react";
import { Trash2, Plus } from "lucide-react";

export type VariantOption = { id: string; sku: string; productName: string; name: string; costPrice: number | null };
type Line = { variantId: string; description: string; quantity: number; estimatedUnitCost: number };

export function RequisitionLines({ variants, initial = [] }: { variants: VariantOption[]; initial?: Line[] }) {
  const [lines, setLines] = useState<Line[]>(initial);
  const [pasted, setPasted] = useState("");
  const [importMessage, setImportMessage] = useState("");
  const importRows = () => {
    const rows = pasted.trim().split(/\\r?\\n/).map((row) => row.split(/\\t|,/).map((cell) => cell.trim().replace(/^\\\"|\\\"$/g, ""))).filter((row) => row.some(Boolean));
    if (!rows.length) { setImportMessage("Paste rows with item name or SKU and quantity."); return; }
    const first = rows[0]!.map((cell) => cell.toLowerCase());
    const hasHeader = first.some((cell) => /item|product|description|sku|qty|quantity/.test(cell));
    const header = hasHeader ? first : [];
    const nameIndex = header.length ? Math.max(0, header.findIndex((cell) => /item|product|description|sku/.test(cell))) : 0;
    const qtyIndex = header.length ? header.findIndex((cell) => /qty|quantity|count/.test(cell)) : 1;
    const data = rows.slice(hasHeader ? 1 : 0);
    const imported: Line[] = [];
    let invalid = 0;
    for (const row of data) {
      const label = row[nameIndex]?.trim();
      const qty = Number(row[qtyIndex] || 1);
      if (!label || !Number.isInteger(qty) || qty < 1 || qty > 1_000_000) { invalid++; continue; }
      const match = variants.find((variant) => variant.sku.toLowerCase() === label.toLowerCase()) ?? variants.find((variant) => variant.productName.toLowerCase() === label.toLowerCase());
      const desc = match ? `${match.productName}${match.name && match.name !== "Default" ? ` — ${match.name}` : ""}` : label;
      const key = (match?.id || desc).toLocaleLowerCase();
      const duplicate = imported.find((line) => (line.variantId || line.description).toLocaleLowerCase() === key);
      if (duplicate) duplicate.quantity += qty;
      else imported.push({ variantId: match?.id ?? "", description: desc, quantity: qty, estimatedUnitCost: match?.costPrice ? match.costPrice / 100 : 0 });
    }
    if (imported.length) setLines((current) => {
      const merged = [...current];
      for (const line of imported) {
        const existing = merged.find((item) => (item.variantId || item.description).toLowerCase() === (line.variantId || line.description).toLowerCase());
        if (existing) existing.quantity += line.quantity; else merged.push(line);
      }
      return merged;
    });
    setImportMessage(`Imported ${imported.length} item row(s); consolidated duplicates.${invalid ? ` Skipped ${invalid} invalid row(s).` : ""}`);
  };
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
      <details className="rounded-lg border border-line p-3">
        <summary className="cursor-pointer text-sm font-medium">Import a purchase list (CSV or pasted spreadsheet)</summary>
        <div className="mt-3 space-y-2">
          <p className="text-xs text-muted">Paste rows as Item, Quantity or SKU, Quantity. A header row is optional. Matching SKUs/products are linked; duplicate items are consolidated. Review every imported line before creating the draft — nothing is saved until you submit.{" "}
            <a href={`data:text/csv;charset=utf-8,${encodeURIComponent("item,quantity\nEXAMPLE-SKU-001,2\n")}`} download="requisition-template.csv" className="link">Download template</a>
          </p>
          <textarea className="input min-h-24" value={pasted} onChange={(event) => setPasted(event.target.value)} placeholder={'Item,Quantity\\nSKU-123,4'} aria-label="Paste purchase list" />
          <button type="button" className="btn btn-sm btn-outline" onClick={importRows}>Import rows</button>
          {importMessage ? <p role="status" className="text-xs text-muted">{importMessage}</p> : null}
        </div>
      </details>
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
