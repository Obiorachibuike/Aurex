"use client";

import { AlertCircle, Check, Copy, RefreshCw } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/utils";

export type StructuredUiError = {
  message: string;
  code?: string;
  description?: string;
  action?: string;
  referenceId?: string;
  fieldErrors?: Record<string, string>;
};

export function extractApiError(payload: unknown, fallback = "Something went wrong. Please try again."): StructuredUiError {
  if (!payload || typeof payload !== "object") {
    return { message: fallback };
  }
  const obj = payload as Record<string, unknown>;
  if (typeof obj.error === "string") {
    return {
      message: obj.error,
      code: typeof obj.code === "string" ? obj.code : undefined,
      description: typeof obj.description === "string" ? obj.description : undefined,
      action: typeof obj.action === "string" ? obj.action : undefined,
      referenceId: typeof obj.referenceId === "string" ? obj.referenceId : undefined,
    };
  }
  if (obj.error && typeof obj.error === "object") {
    const err = obj.error as Record<string, unknown>;
    return {
      message: typeof err.message === "string" ? err.message : fallback,
      code: typeof err.code === "string" ? err.code : undefined,
      description: typeof err.description === "string" ? err.description : undefined,
      action: typeof err.action === "string" ? err.action : undefined,
      referenceId: typeof err.referenceId === "string" ? err.referenceId : undefined,
      fieldErrors:
        err.details && typeof err.details === "object" && "fields" in (err.details as Record<string, unknown>)
          ? ((err.details as { fields?: Record<string, string> }).fields ?? undefined)
          : undefined,
    };
  }
  return { message: fallback };
}

export function ErrorAlert({
  error,
  onRetry,
  className,
  "data-testid": testId,
}: {
  error: StructuredUiError | string | null | undefined;
  onRetry?: () => void;
  className?: string;
  "data-testid"?: string;
}) {
  const [copied, setCopied] = useState(false);
  if (!error) return null;
  const normalized: StructuredUiError = typeof error === "string" ? { message: error } : error;
  if (!normalized.message) return null;

  const showDescription = normalized.description && normalized.description !== normalized.message;

  const copyRef = async () => {
    if (!normalized.referenceId) return;
    try {
      await navigator.clipboard.writeText(normalized.referenceId);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard API unavailable in non-secure context; ignore
    }
  };

  return (
    <div
      role="alert"
      data-testid={testId}
      className={cn(
        "rounded-xl border border-danger/40 bg-danger/10 px-4 py-3 text-sm text-danger-ink",
        className,
      )}
    >
      <div className="flex items-start gap-2.5">
        <AlertCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-medium leading-snug">{normalized.message}</p>
          {showDescription ? <p className="text-xs text-danger-ink/80">{normalized.description}</p> : null}
          {normalized.action ? <p className="text-xs text-muted">Next step: {normalized.action}</p> : null}
          {normalized.fieldErrors && Object.keys(normalized.fieldErrors).length > 0 ? (
            <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-xs">
              {Object.entries(normalized.fieldErrors).map(([k, v]) => (
                <li key={k}>{v}</li>
              ))}
            </ul>
          ) : null}
          {normalized.referenceId || normalized.code || onRetry ? (
            <div className="mt-2 flex flex-wrap items-center gap-2 pt-0.5 text-[11px] text-faint">
              {normalized.code ? <span className="rounded border border-line bg-bg/60 px-1.5 py-0.5 font-mono">{normalized.code}</span> : null}
              {normalized.referenceId ? (
                <button
                  type="button"
                  onClick={copyRef}
                  className="inline-flex items-center gap-1 rounded border border-line bg-bg/60 px-1.5 py-0.5 font-mono hover:border-gold hover:text-ink"
                  title="Copy support reference ID"
                >
                  <span>Ref: {normalized.referenceId}</span>
                  {copied ? <Check className="size-3 text-success" aria-hidden /> : <Copy className="size-3" aria-hidden />}
                </button>
              ) : null}
              {onRetry ? (
                <button type="button" onClick={onRetry} className="inline-flex items-center gap-1 text-gold-bright hover:underline">
                  <RefreshCw className="size-3" aria-hidden /> Retry
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
