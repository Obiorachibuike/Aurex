import { NextResponse } from "next/server";
import { classifyError, newReferenceId, toStandardErrorResponse } from "./errors";
import { reportError } from "./monitoring";

export function getRequestReferenceId(req?: Request | null): string {
  if (!req) return newReferenceId();
  const incoming =
    req.headers.get("x-request-id") ??
    req.headers.get("x-correlation-id") ??
    req.headers.get("x-vercel-id");
  return newReferenceId(incoming);
}

/**
 * Returns the Standard Error Response Contract with accurate HTTP status, referenceId,
 * retryability, and redacted server-side telemetry.
 */
export function jsonError(
  e: unknown,
  where: string,
  options: { req?: Request | null; audience?: "customer" | "admin" } = {},
): NextResponse {
  const referenceId = getRequestReferenceId(options.req);
  const classified = classifyError(e, { scope: where, audience: options.audience, referenceId });
  const contract = toStandardErrorResponse(classified, { referenceId });

  if (classified.status >= 500 || classified.category === "DATABASE" || classified.category === "ENVIRONMENT") {
    reportError(e, {
      where,
      code: contract.error.code,
      referenceId: contract.error.referenceId,
      status: classified.status,
      retryable: contract.error.retryable,
    });
  }

  return NextResponse.json(contract, {
    status: classified.status,
    headers: {
      "X-Reference-Id": contract.error.referenceId,
      "Cache-Control": "no-store",
    },
  });
}

/**
 * CSRF defence for cookie-authenticated JSON endpoints: a browser always sends Origin on
 * cross-site POSTs, so a mismatch with the Host is rejected. (Server Actions get the same
 * check from Next.js itself; session cookies are also SameSite=Lax.)
 */
export function isSameOrigin(req: Request): boolean {
  const origin = req.headers.get("origin");
  if (!origin) return req.headers.get("sec-fetch-site") !== "cross-site";
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}
