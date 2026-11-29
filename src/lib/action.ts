import { unstable_rethrow } from "next/navigation";
import { classifyError, toStandardErrorResponse, type StandardErrorPayload } from "./errors";
import { reportError } from "./monitoring";
import { parseMoney } from "./utils";

export type ActionState<T = unknown> = {
  ok: boolean;
  success?: boolean;
  message?: string;
  error?: string;
  description?: string;
  action?: string;
  errorDetail?: StandardErrorPayload;
  code?: string;
  referenceId?: string;
  retryable?: boolean;
  fieldErrors?: Record<string, string>;
  data?: T;
} | null;

/**
 * Wraps a server action body with centralized evidence-based error classification.
 * Preserves Next.js redirect()/notFound() signals and returns structured, specific diagnostics
 * with a referenceId — never masking identifiable causes behind generic messages.
 */
export async function runAction<T = unknown>(
  fn: () => Promise<{ message?: string; data?: T } | void>,
  options: { scope?: string; audience?: "customer" | "admin" } = {},
): Promise<NonNullable<ActionState<T>>> {
  try {
    const res = await fn();
    return { ok: true, success: true, message: res?.message, data: res?.data };
  } catch (e) {
    unstable_rethrow(e); // redirect() / notFound() must propagate
    const scope = options.scope ?? "server-action";
    const classified = classifyError(e, { scope, audience: options.audience });
    const contract = toStandardErrorResponse(classified);
    const errPayload = contract.error;

    if (classified.status >= 500 || classified.category === "DATABASE" || classified.category === "ENVIRONMENT") {
      reportError(e, {
        where: scope,
        code: errPayload.code,
        referenceId: errPayload.referenceId,
        status: classified.status,
        retryable: errPayload.retryable,
      });
    }

    return {
      ok: false,
      success: false,
      error: errPayload.message,
      description: errPayload.description,
      action: errPayload.action,
      errorDetail: errPayload,
      code: errPayload.code,
      referenceId: errPayload.referenceId,
      retryable: errPayload.retryable,
      ...(errPayload.fieldErrors ? { fieldErrors: errPayload.fieldErrors } : {}),
    };
  }
}

/* FormData readers */
export const str = (fd: FormData, key: string): string => {
  const v = fd.get(key);
  return typeof v === "string" ? v.trim() : "";
};
export const optStr = (fd: FormData, key: string): string | undefined => str(fd, key) || undefined;
export const bool = (fd: FormData, key: string): boolean => ["on", "true", "1", "yes"].includes(str(fd, key));
export const int = (fd: FormData, key: string, fallback = NaN): number => {
  const s = str(fd, key);
  return /^-?\d+$/.test(s) ? Number(s) : fallback;
};
export const optInt = (fd: FormData, key: string): number | null => {
  const s = str(fd, key);
  return /^-?\d+$/.test(s) ? Number(s) : null;
};
/** Naira typed by a human → kobo. Empty → null. Invalid → NaN so validation rejects it. */
export const kobo = (fd: FormData, key: string): number | null => {
  const s = str(fd, key);
  if (!s) return null;
  return parseMoney(s) ?? NaN;
};
export const optDate = (fd: FormData, key: string): Date | null => {
  const s = str(fd, key);
  if (!s) return null;
  const d = new Date(s.length === 10 ? `${s}T00:00:00+01:00` : s);
  return Number.isNaN(d.getTime()) ? null : d;
};
export const uuidOrNull = (fd: FormData, key: string): string | null => {
  const s = str(fd, key);
  return /^[0-9a-f-]{36}$/i.test(s) ? s : null;
};
