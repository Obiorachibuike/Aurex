"use client";

import { useActionState, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { toast } from "sonner";
import { ErrorAlert } from "@/components/ui/error-alert";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import type { ActionState } from "@/lib/action";
import { cn } from "@/lib/utils";

type ServerAction = (prev: ActionState, fd: FormData) => Promise<ActionState>;

/**
 * Form that serialises its named fields into a single JSON `payload` field for the server action.
 * Number inputs become numbers, checkboxes become booleans, blank values become undefined, and any
 * field named `lines` is parsed as JSON so multi-row entries (purchase orders, transfers, receipts)
 * can be submitted from one form.
 */
export function JsonForm({
  action,
  children,
  className,
  resetOnSuccess,
  onSuccess,
  ...rest
}: { action: ServerAction; children: ReactNode; resetOnSuccess?: boolean; onSuccess?: (s: NonNullable<ActionState>) => void } & Omit<ComponentProps<"form">, "action" | "children">) {
  const [state, formAction] = useActionState<ActionState, FormData>(async (_prev, fd) => {
    const payload: Record<string, unknown> = {};
    for (const [key, value] of fd.entries()) {
      if (key === "payload") continue;
      const el = fd.getAll(key);
      const raw = el.length > 1 ? el : value;
      if (Array.isArray(raw)) {
        payload[key] = raw.map(parseValue).filter((v) => v !== undefined);
      } else {
        const parsed = parseValue(raw);
        if (parsed !== undefined) payload[key] = parsed;
      }
    }
    const extra = fd.get("payload");
    if (typeof extra === "string" && extra) {
      try {
        Object.assign(payload, JSON.parse(extra));
      } catch {
        /* ignore a malformed pre-set payload */
      }
    }
    const next = new FormData();
    next.set("payload", JSON.stringify(payload));
    for (const [key, value] of fd.entries()) if (key !== "payload") next.append(key, value);
    return action(_prev, next);
  }, null);

  const ref = useRef<HTMLFormElement>(null);
  const handled = useRef<ActionState>(null);
  const onSuccessRef = useRef(onSuccess);
  useEffect(() => {
    onSuccessRef.current = onSuccess;
  });

  useEffect(() => {
    if (!state || handled.current === state) return;
    handled.current = state;
    if (state.ok) {
      if (state.message) toast.success(state.message);
      if (resetOnSuccess) ref.current?.reset();
      onSuccessRef.current?.(state);
    } else if (state.fieldErrors && ref.current) {
      for (const name of Object.keys(state.fieldErrors)) {
        ref.current.querySelector<HTMLElement>(`[name="${CSS.escape(name)}"]`)?.setAttribute("aria-invalid", "true");
      }
    }
  }, [state, resetOnSuccess]);

  return (
    <form ref={ref} action={formAction} className={className} {...rest}>
      {state && !state.ok && state.error ? (
        <ErrorAlert className="mb-4" error={{ message: state.error, code: state.code, description: state.description, action: state.action, referenceId: state.referenceId, fieldErrors: state.fieldErrors }} />
      ) : null}
      {state?.ok && state.message ? (
        <p role="status" className="mb-4 rounded-lg border border-success/40 bg-success/10 px-3.5 py-2.5 text-sm text-success-ink">
          {state.message}
        </p>
      ) : null}
      {children}
    </form>
  );
}

function parseValue(value: FormDataEntryValue): unknown {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed === "") return undefined;
    if (trimmed === "true") return true;
    if (trimmed === "false") return false;
    if (/^-?\d+(\.\d+)?$/.test(trimmed)) return Number(trimmed);
    // `lines` and similar structured fields arrive as JSON text.
    if ((trimmed.startsWith("[") && trimmed.endsWith("]")) || (trimmed.startsWith("{") && trimmed.endsWith("}"))) {
      try {
        return JSON.parse(trimmed);
      } catch {
        return trimmed;
      }
    }
    return trimmed;
  }
  return value;
}

export function Submit({ children, className, confirm, ...rest }: { confirm?: string } & ComponentProps<"button">) {
  const { pending } = useFormStatus();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        ref={buttonRef}
        type="submit"
        {...rest}
        className={cn("btn btn-gold", className)}
        disabled={pending || rest.disabled}
        aria-busy={pending}
        onClick={(e) => {
          if (confirm && !e.defaultPrevented) {
            e.preventDefault();
            setConfirmOpen(true);
            return;
          }
          rest.onClick?.(e);
        }}
      >
        {pending ? "Working…" : children}
      </button>
      {confirm ? (
        <ConfirmDialog
          open={confirmOpen}
          onOpenChange={setConfirmOpen}
          title="Please confirm this action"
          description={confirm}
          confirmLabel="Yes, continue"
          onConfirm={() => {
            setConfirmOpen(false);
            buttonRef.current?.form?.requestSubmit();
          }}
        />
      ) : null}
    </>
  );
}

/** Small helper for building the `lines` JSON string from repeated row inputs. */
export function useLineEditor(initial: { variantId: string; quantity: number; unitCost?: number }[] = []) {
  const [lines, setLines] = useState(initial);
  return { lines, setLines, json: JSON.stringify(lines) };
}
