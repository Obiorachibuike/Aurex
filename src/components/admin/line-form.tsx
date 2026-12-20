"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { ErrorAlert } from "@/components/ui/error-alert";
import type { ActionState } from "@/lib/action";

type ServerAction = (prev: ActionState, fd: FormData) => Promise<ActionState>;

export type LineOption = { id: string; productId?: string; label: string; sub?: string; cost?: number; available?: number };

/**
 * Multi-line document form (purchase orders, goods receipts, stock transfers).
 *
 * Line rows live in component state and are serialised to a single JSON `lines` field, which the
 * server action validates with zod. Totals are previewed from the same arithmetic the server uses
 * so what you see is what gets stored — the server still recomputes and is the source of truth.
 */
export function LineForm({
  action,
  title,
  options,
  submitLabel,
  quantityLabel = "Quantity",
  unitLabel = "Unit cost (₦)",
  extraQuantity,
  extraQuantityLabel,
  secondExtra,
  secondExtraLabel,
  /** Captures batch/lot, serial or IMEI values and expiry per received line. */
  traceability,
  /** JSON key for the selected line identifier. Goods receipts use purchaseOrderItemId. */
  lineIdKey = "variantId",
  children,
  onDone,
}: {
  action: ServerAction;
  title: string;
  options: LineOption[];
  submitLabel: string;
  quantityLabel?: string;
  unitLabel?: string;
  /** Renders a second numeric column per line (e.g. damaged units on a goods receipt). */
  extraQuantity?: { key: string };
  extraQuantityLabel?: string;
  secondExtra?: { key: string };
  secondExtraLabel?: string;
  traceability?: boolean;
  lineIdKey?: string;
  children?: React.ReactNode;
  onDone?: (state: NonNullable<ActionState>) => void;
}) {
  const router = useRouter();
  const [lines, setLines] = useState<{ variantId: string; productId?: string; quantity: number; unitCost: number; extra: number; second: number; batchNumber: string; serialNumbers: string; expiresAt: string }[]>([]);
  const [state, setState] = useState<ActionState>(null);
  const [duplicateVariantId, setDuplicateVariantId] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const [pasted, setPasted] = useState("");
  const [importMessage, setImportMessage] = useState("");

  /**
   * CSV / paste import: detects a header row, maps columns (SKU or item, quantity,
   * unit cost), matches lines against the loaded options by SKU then name, and
   * consolidates duplicates. Rows only enter the editable preview below — nothing
   * touches the database until the form is submitted.
   */
  const importPasted = () => {
    const rows = pasted
      .trim()
      .split(/\r?\n/)
      .map((row) => row.split(/\t|,/).map((cell) => cell.trim().replace(/^"|"$/g, "")))
      .filter((row) => row.some(Boolean));
    if (!rows.length) {
      setImportMessage("Paste rows with SKU or item name and quantity first.");
      return;
    }
    const first = (rows[0] ?? []).map((c) => c.toLowerCase());
    const hasHeader = first.some((c) => /sku|item|product|description|qty|quantity|cost|price/.test(c));
    const header = hasHeader ? first : [];
    const findCol = (re: RegExp) => (header.length ? header.findIndex((c) => re.test(c)) : -1);
    const skuIndex = hasHeader ? findCol(/sku|item|product|description/) : 0;
    const qtyIndex = hasHeader ? findCol(/qty|quantity|count/) : 1;
    const costIndex = hasHeader ? findCol(/cost|price/) : 2;
    const data = rows.slice(hasHeader ? 1 : 0);
    let imported = 0;
    let invalid = 0;
    let unmatched = 0;
    setLines((current) => {
      const next = [...current];
      for (const row of data) {
        const label = (skuIndex >= 0 ? row[skuIndex] : "")?.trim();
        const qty = Number(qtyIndex >= 0 ? row[qtyIndex] || 1 : 1);
        const costRaw = costIndex >= 0 ? row[costIndex] : "";
        if (!label || !Number.isInteger(qty) || qty < 1 || qty > 1_000_000) {
          invalid++;
          continue;
        }
        const opt =
          options.find((o) => o.sub?.toLowerCase().split(" · ")[0] === label.toLowerCase()) ??
          options.find((o) => o.label.toLowerCase() === label.toLowerCase()) ??
          options.find((o) => (o.sub ?? "").toLowerCase().includes(label.toLowerCase()));
        if (!opt) {
          unmatched++;
          continue;
        }
        const unitCost = costRaw && Number.isFinite(Number(costRaw)) && Number(costRaw) >= 0 ? Math.round(Number(costRaw) * 100) : (opt.cost ?? 0);
        const existing = next.find((l) => l.variantId === opt.id || (!!opt.productId && l.productId === opt.productId));
        if (existing) {
          existing.quantity += qty;
          if (costRaw) existing.unitCost = unitCost;
        } else {
          next.push({ variantId: opt.id, productId: opt.productId, quantity: qty, unitCost, extra: 0, second: 0, batchNumber: "", serialNumbers: "", expiresAt: "" });
        }
        imported++;
      }
      return next;
    });
    setImportMessage(
      `Parsed ${imported} matched row(s); duplicates consolidated.${invalid ? ` Skipped ${invalid} invalid row(s).` : ""}${unmatched ? ` ${unmatched} row(s) had no catalogue SKU match — add those from the selector above.` : ""} Review the preview below before submitting.`,
    );
    setPasted("");
  };

  const templateHref = `data:text/csv;charset=utf-8,${encodeURIComponent("sku,quantity,unit_cost\nEXAMPLE-SKU-001,2,45000\n")}`;

  const update = (i: number, patch: Partial<(typeof lines)[number]>) => setLines((prev) => prev.map((l, idx) => (idx === i ? { ...l, ...patch } : l)));
  const add = (id: string) => {
    if (!id) return;
    const opt = options.find((o) => o.id === id);
    const existing = lines.find((line) => line.variantId === id || (!!opt?.productId && line.productId === opt.productId));
    if (existing) { setDuplicateVariantId(existing.variantId); return; }
    setDuplicateVariantId(null);
    setLines((prev) => [...prev, { variantId: id, productId: opt?.productId, quantity: 1, unitCost: opt?.cost ? opt.cost / 100 : 0, extra: 0, second: 0, batchNumber: "", serialNumbers: "", expiresAt: "" }]);
  };

  const subtotal = lines.reduce((s, l) => s + Math.round(l.quantity * l.unitCost * 100), 0);

  const submit = (fd: FormData, extra: Record<string, unknown> = {}) => {
    const next = new FormData();
    for (const [k, v] of fd.entries()) next.append(k, v as string);
    next.set(
      "payload",
      JSON.stringify({
        ...Object.fromEntries([...fd.entries()].map(([k, v]) => [k, parseScalar(v)])),
        ...extra,
        lines: lines.map((l) => ({
          [lineIdKey]: l.variantId,
          quantity: l.quantity,
          ...(extraQuantity ? { received: l.quantity } : {}),
          unitCost: l.unitCost,
          ...(extraQuantity ? { [extraQuantity.key]: l.extra } : {}),
          ...(secondExtra ? { [secondExtra.key]: l.second } : {}),
          ...(traceability
            ? {
                batchNumber: l.batchNumber.trim() || undefined,
                serialNumbers: l.serialNumbers.split(/[\n,]+/).map((value) => value.trim()).filter(Boolean),
                expiresAt: l.expiresAt ? new Date(`${l.expiresAt}T00:00:00Z`).toISOString() : undefined,
              }
            : {}),
        })),
      }),
    );
    start(async () => {
      const result = await action(null, next);
      setState(result);
      if (result?.ok) {
        toast.success(result.message ?? "Saved.");
        setLines([]);
        onDone?.(result);
        router.refresh();
      }
    });
  };

  const hasExtra = Boolean(extraQuantity);

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit(new FormData(e.currentTarget));
      }}
    >
      {state && !state.ok && state.error ? (
        <ErrorAlert error={{ message: state.error, code: state.code, description: state.description, action: state.action, referenceId: state.referenceId }} />
      ) : null}

      <div>
        <label className="label" htmlFor={`${title}-line`}>Add a line</label>
        <select
          id={`${title}-line`}
          className="input"
          value=""
          onChange={(e) => {
            add(e.target.value);
            e.target.value = "";
          }}
        >
          <option value="">Select an item…</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
              {o.sub ? ` — ${o.sub}` : ""}
              {o.cost ? ` — ₦${(o.cost / 100).toLocaleString("en-NG")}` : ""}
              {o.available != null ? ` — ${o.available} available` : ""}
            </option>
          ))}
        </select>

      <details className="rounded-xl border border-line bg-card/40 p-3" data-testid="csv-import">
        <summary className="cursor-pointer text-sm font-medium">Paste CSV / spreadsheet rows (SKU, quantity, unit cost)</summary>
        <p className="mt-2 text-xs text-faint">
          Optional columns are auto-mapped from the header row; rows are matched by SKU then item name and duplicate rows are consolidated.
          Nothing is saved until you submit — edit the preview below first.
          <a href={templateHref} download="lines-template.csv" className="link ml-1">Download template</a>
        </p>
        <textarea
          aria-label="Paste CSV rows"
          value={pasted}
          onChange={(e) => setPasted(e.target.value)}
          rows={3}
          className="input mt-2 font-mono text-xs"
          placeholder={'sku,quantity,unit_cost\nABC-123,2,45000'}
        />
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button type="button" className="btn btn-outline btn-sm" onClick={importPasted} disabled={!pasted.trim()}>Add rows to preview</button>
          {importMessage ? <p role="status" className="text-xs text-muted">{importMessage}</p> : null}
        </div>
      </details>
      </div>
      {duplicateVariantId ? <div role="status" className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
        <p className="font-medium">This product is already in the order list.</p>
        <p className="mt-1 text-muted">Keep one line per product. Increase the existing quantity, or edit its quantity and unit cost below.</p>
        <button type="button" className="btn btn-outline btn-sm mt-2" onClick={() => { setLines((prev) => prev.map((line) => line.variantId === duplicateVariantId ? { ...line, quantity: line.quantity + 1 } : line)); setDuplicateVariantId(null); }}>Increase existing quantity by 1</button>
        <button type="button" className="ml-2 link text-sm" onClick={() => setDuplicateVariantId(null)}>Dismiss</button>
      </div> : null}

      {lines.length ? (
        <div className="overflow-x-auto rounded-lg border border-line table-scroll" tabIndex={0}>
          <table className="table">
            <thead>
              <tr>
                <th>Item</th>
                <th>{quantityLabel}</th>
                {!hasExtra ? <th>{unitLabel}</th> : null}
                {extraQuantity ? <th>{extraQuantityLabel ?? "Extra"}</th> : null}
                {secondExtra ? <th>{secondExtraLabel ?? "Extra 2"}</th> : null}
                {traceability ? <th>Batch / serial / expiry</th> : null}
                {!hasExtra ? <th>Line total</th> : null}
                <th aria-label="Remove" />
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => {
                const opt = options.find((o) => o.id === l.variantId);
                return (
                  <tr key={`${l.variantId}-${i}`} className={duplicateVariantId === l.variantId ? "bg-amber-500/10 ring-1 ring-inset ring-amber-500/50" : undefined}>
                    <td>
                      <div className="font-medium">{opt?.label ?? "Item"}</div>
                      {opt?.sub ? <div className="text-xs text-faint">{opt.sub}</div> : null}
                    </td>
                    <td><input type="number" min={0} value={l.quantity} onChange={(e) => update(i, { quantity: Number(e.target.value) })} className="input w-24" aria-label={`${quantityLabel} for line ${i + 1}`} /></td>
                    {!hasExtra ? (
                      <td><input type="number" min={0} step="0.01" value={l.unitCost} onChange={(e) => update(i, { unitCost: Number(e.target.value) })} className="input w-28" aria-label={`${unitLabel} for line ${i + 1}`} /></td>
                    ) : null}
                    {extraQuantity ? (
                      <td><input type="number" min={0} value={l.extra} onChange={(e) => update(i, { extra: Number(e.target.value) })} className="input w-24" aria-label={`${extraQuantityLabel ?? "extra"} for line ${i + 1}`} /></td>
                    ) : null}
                    {secondExtra ? (
                      <td><input type="number" min={0} value={l.second} onChange={(e) => update(i, { second: Number(e.target.value) })} className="input w-24" aria-label={`${secondExtraLabel ?? "extra"} for line ${i + 1}`} /></td>
                    ) : null}
                    {traceability ? (
                      <td className="min-w-64">
                        <div className="grid gap-1.5">
                          <input value={l.batchNumber} onChange={(e) => update(i, { batchNumber: e.target.value })} className="input" placeholder="Batch / lot" aria-label={`Batch or lot for line ${i + 1}`} maxLength={60} />
                          <input value={l.serialNumbers} onChange={(e) => update(i, { serialNumbers: e.target.value })} className="input" placeholder="Serial / IMEI, comma separated" aria-label={`Serial numbers or IMEIs for line ${i + 1}`} />
                          <input type="date" value={l.expiresAt} onChange={(e) => update(i, { expiresAt: e.target.value })} className="input" aria-label={`Expiry date for line ${i + 1}`} />
                        </div>
                      </td>
                    ) : null}
                    {!hasExtra ? <td className="whitespace-nowrap">₦{((l.quantity * l.unitCost * 100) / 100).toLocaleString("en-NG")}</td> : null}
                    <td><button type="button" className="link text-xs" onClick={() => setLines((prev) => prev.filter((_, idx) => idx !== i))}>Remove</button></td>
                  </tr>
                );
              })}
            </tbody>
            {!hasExtra ? (
              <tfoot>
                <tr>
                  <td colSpan={3} className="text-right font-medium">Subtotal</td>
                  <td className="font-semibold whitespace-nowrap">₦{(subtotal / 100).toLocaleString("en-NG")}</td>
                  <td />
                </tr>
              </tfoot>
            ) : null}
          </table>
        </div>
      ) : (
        <p className="text-sm text-muted">No lines yet — add at least one item above.</p>
      )}

      {children}

      <div className="flex flex-wrap gap-2">
        <button type="submit" className="btn btn-gold" disabled={pending || !lines.length} aria-busy={pending}>
          {pending ? "Saving…" : submitLabel}
        </button>
      </div>
      <p className="text-xs text-faint">
        {hasExtra
          ? "Quantities received are added to stock immediately. Damaged units are held aside and never become sellable."
          : "The server recomputes tax and totals from the stored unit costs. This preview uses the same arithmetic."}
      </p>
    </form>
  );
}

/**
 * Variant of `LineForm` that submits two decisions for the same document (approve / reject).
 * Used for purchase orders and stock transfers, which both need a separate decision permission.
 */
export function DecisionButtons({
  onDecide,
  approveLabel = "Approve",
  rejectLabel = "Reject",
  reasonPlaceholder = "Reason (optional for approval, required for rejection)",
}: {
  onDecide: (decision: "approve" | "reject", reason: string) => void;
  approveLabel?: string;
  rejectLabel?: string;
  reasonPlaceholder?: string;
}) {
  const [reason, setReason] = useState("");
  return (
    <div className="flex flex-wrap items-center gap-2">
      <input className="input flex-1 min-w-48" value={reason} onChange={(e) => setReason(e.target.value)} placeholder={reasonPlaceholder} aria-label="Decision reason" />
      <button type="button" className="btn btn-gold btn-sm" onClick={() => onDecide("approve", reason)}>{approveLabel}</button>
      <button
        type="button"
        className="btn btn-outline btn-sm"
        onClick={() => {
          if (!reason.trim()) {
            toast.error("Give a reason before rejecting.");
            return;
          }
          onDecide("reject", reason);
        }}
      >
        {rejectLabel}
      </button>
    </div>
  );
}

function parseScalar(value: FormDataEntryValue): unknown {
  if (typeof value !== "string") return value;
  const t = value.trim();
  if (t === "") return undefined;
  if (t === "true") return true;
  if (t === "false") return false;
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  return t;
}
