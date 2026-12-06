"use client";

import { Check, Copy, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useEffect, useState } from "react";

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    console.error("[AVALON UI Error Boundary]", error.digest ?? "no-digest");
  }, [error]);

  const refId = error.digest || undefined;

  const copyDigest = async () => {
    if (!refId) return;
    try {
      await navigator.clipboard.writeText(refId);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // ignore
    }
  };

  return (
    <main className="flex min-h-[70dvh] flex-col items-center justify-center px-6 text-center">
      <p className="eyebrow">System Notice</p>
      <h1 className="mt-2 text-3xl font-semibold">We hit a temporary problem loading this page</h1>
      <p className="mt-2 max-w-md text-sm text-muted">
        Your cart and account data are safe. Try reloading this view, or contact our support team if the issue continues.
      </p>
      {refId ? (
        <button
          type="button"
          onClick={copyDigest}
          className="mt-4 inline-flex items-center gap-1.5 rounded-lg border border-line bg-card px-3 py-1.5 font-mono text-xs text-muted hover:border-gold hover:text-ink"
        >
          <span>Reference ID: {refId}</span>
          {copied ? <Check className="size-3.5 text-success" aria-hidden /> : <Copy className="size-3.5" aria-hidden />}
        </button>
      ) : null}
      <div className="mt-7 flex flex-wrap justify-center gap-3">
        <button type="button" onClick={reset} className="btn btn-gold">
          <RefreshCw className="size-4" aria-hidden /> Try again
        </button>
        <Link href="/" className="btn btn-outline">
          Back to home
        </Link>
        <Link href="/contact" className="btn btn-ghost">
          Contact support
        </Link>
      </div>
    </main>
  );
}
