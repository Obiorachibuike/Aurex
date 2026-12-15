"use client";

import { useState } from "react";
import { trackProductRequestAction } from "@/actions/product-requests";
import { JsonForm, Submit } from "@/components/admin/json-form";
import { formatDate } from "@/lib/utils";

type Tracked = {
  requestNumber: string;
  productName: string;
  quantity: number;
  status: string;
  createdAt: string;
  updatedAt: string;
  expectedAt: string | null;
  listedProductName: string | null;
  listedProductSlug: string | null;
  orderNumber: string | null;
  events: { toStatus: string; note: string | null; createdAt: string }[];
};

export function ProductRequestTracker() {
  const [result, setResult] = useState<Tracked | null>(null);
  return (
    <div>
      <JsonForm
        action={trackProductRequestAction}
        className="grid gap-3"
        onSuccess={(state) => {
          const data = state.data as Tracked | null | undefined;
          setResult(data ?? null);
        }}
      >
        <div><label className="label" htmlFor="track-number">Request number</label><input id="track-number" name="requestNumber" required className="input font-mono uppercase" placeholder="PR-000000-XXXXXXXX" /></div>
        <div><label className="label" htmlFor="track-email">Email used on the request</label><input id="track-email" name="email" type="email" required className="input" /></div>
        <Submit className="btn-sm">Track request</Submit>
      </JsonForm>
      {result ? (
        <div className="mt-5 rounded-xl border border-line p-4" role="status">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="font-medium">{result.productName} × {result.quantity}</p>
            <span className="badge badge-gold">{result.status.replace(/_/g, " ")}</span>
          </div>
          <p className="mt-1 text-xs text-faint">Request {result.requestNumber} · updated {formatDate(new Date(result.updatedAt))}</p>
          {result.expectedAt ? <p className="mt-2 text-sm text-muted">Expected: {formatDate(new Date(result.expectedAt))}</p> : null}
          {result.listedProductName && result.listedProductSlug ? <p className="mt-2 text-sm">Listed as <a className="link" href={`/products/${result.listedProductSlug}`}>{result.listedProductName}</a></p> : null}
          {result.orderNumber ? <p className="mt-2 text-sm">Fulfilled by order <span className="font-mono">{result.orderNumber}</span></p> : null}
          <ol className="mt-4 space-y-2 border-l border-line pl-4">
            {result.events.map((event, index) => (
              <li key={`${event.createdAt}-${index}`} className="text-sm">
                <span className="font-medium">{event.toStatus.replace(/_/g, " ")}</span>
                <span className="text-faint"> · {formatDate(new Date(event.createdAt))}</span>
                {event.note ? <p className="text-muted">{event.note}</p> : null}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
    </div>
  );
}
