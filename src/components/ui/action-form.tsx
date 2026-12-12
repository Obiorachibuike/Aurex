"use client";

import { Loader2 } from "lucide-react";
import { useActionState, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { useFormStatus } from "react-dom";
import { toast } from "sonner";
import type { ActionState } from "@/lib/action";
import { cn } from "@/lib/utils";
import { ConfirmDialog } from "./confirm-dialog";
import { ErrorAlert } from "./error-alert";

type FormAction = (prev: ActionState, fd: FormData) => Promise<ActionState>;

/**
 * Progressive-enhancement form bound to a server action. Shows a toast on success, a structured
 * alert with reference ID and actionable guidance on failure, and marks invalid fields for assistive technology.
 */
export function ActionForm({
  action,
  children,
  className,
  resetOnSuccess,
  onSuccess,
  inlineSuccess,
  ...rest
}: {
  action: FormAction;
  children: ReactNode;
  resetOnSuccess?: boolean;
  onSuccess?: (state: NonNullable<ActionState>) => void;
  inlineSuccess?: boolean;
} & Omit<ComponentProps<"form">, "action" | "children">) {
  const [state, formAction] = useActionState(action, null);
  const ref = useRef<HTMLFormElement>(null);
  const handled = useRef<ActionState>(null);
  const onSuccessRef = useRef(onSuccess);
  useEffect(() => {
    onSuccessRef.current = onSuccess;
  });

  useEffect(() => {
    if (!state || handled.current === state) return;
    handled.current = state;
    const form = ref.current;
    form?.querySelectorAll("[aria-invalid]").forEach((el) => el.removeAttribute("aria-invalid"));
    if (state.ok) {
      if (state.message && !inlineSuccess) toast.success(state.message);
      if (resetOnSuccess) form?.reset();
      onSuccessRef.current?.(state);
    } else if (state.fieldErrors && form) {
      let first: HTMLElement | null = null;
      for (const name of Object.keys(state.fieldErrors)) {
        const el = form.querySelector<HTMLElement>(`[name="${CSS.escape(name)}"]`);
        if (el) {
          el.setAttribute("aria-invalid", "true");
          first ??= el;
        }
      }
      first?.focus();
    }
  }, [state, resetOnSuccess, inlineSuccess]);

  return (
    <form ref={ref} action={formAction} className={className} noValidate={false} {...rest}>
      {state && !state.ok && state.error ? (
        <ErrorAlert
          className="mb-4"
          error={{
            message: state.error,
            code: state.code,
            description: state.description,
            action: state.action,
            referenceId: state.referenceId,
            fieldErrors: state.fieldErrors,
          }}
        />
      ) : null}
      {state?.ok && state.message && inlineSuccess ? (
        <p role="status" className="mb-4 rounded-lg border border-success/40 bg-success/10 px-3.5 py-2.5 text-sm text-success-ink">
          {state.message}
        </p>
      ) : null}
      {children}
    </form>
  );
}

export function SubmitButton({
  children,
  className,
  confirm,
  pendingLabel,
  ...rest
}: { confirm?: string; pendingLabel?: string } & ComponentProps<"button">) {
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
        {pending ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
        {pending && pendingLabel ? pendingLabel : children}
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
