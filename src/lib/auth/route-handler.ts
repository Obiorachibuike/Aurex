import { NextResponse } from "next/server";
import { ForbiddenError } from "@/lib/errors";
import { getRequestReferenceId, isSameOrigin, jsonError } from "@/lib/http";

export type AuthRouteContext = {
  req: Request;
  referenceId: string;
  ip: string;
};

/**
 * Evidence-based authentication route wrapper (`handleAuthRoute`).
 * - Enforces same-origin CSRF checks on state-mutating HTTP methods.
 * - Never assumes an HTTP 500 is a database error; delegates to `jsonError` -> `classifyError`
 *   which inspects actual error instances, SQLSTATEs, system network codes, and env readiness.
 * - Always returns the Standard Error Response Contract with `X-Reference-Id`.
 */
export async function handleAuthRoute<T extends Record<string, unknown>>(
  req: Request,
  scope: string,
  handler: (ctx: AuthRouteContext) => Promise<{ status?: number; data: T }>,
): Promise<NextResponse> {
  const referenceId = getRequestReferenceId(req);
  try {
    if (req.method !== "GET" && req.method !== "HEAD" && !isSameOrigin(req)) {
      throw new ForbiddenError("Cross-site authentication request rejected.", "AUTH_CSRF_REJECTED", {
        description: "The request Origin header did not match the application Host.",
        action: "Submit the form directly from the AVALON site and ensure browser privacy extensions are not stripping Origin.",
        referenceId,
      });
    }
    const ip =
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
      req.headers.get("x-real-ip") ||
      "unknown";
    const result = await handler({ req, referenceId, ip });
    return NextResponse.json(
      { success: true, referenceId, ...result.data },
      {
        status: result.status ?? 200,
        headers: {
          "X-Reference-Id": referenceId,
          "Cache-Control": "no-store",
        },
      },
    );
  } catch (e) {
    return jsonError(e, scope, { req });
  }
}

export async function parseJsonBody(req: Request): Promise<Record<string, unknown>> {
  let parsed: unknown;
  try {
    parsed = await req.json();
  } catch {
    const { AppError } = await import("@/lib/errors");
    throw new AppError("Request body must be valid JSON.", "INVALID_JSON", 400, undefined, {
      retryable: false,
      description: "The JSON payload could not be parsed.",
      action: "Send a valid application/json request body.",
    });
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    const { AppError } = await import("@/lib/errors");
    throw new AppError("Request body must be a JSON object.", "INVALID_JSON", 400, undefined, {
      retryable: false,
      description: "Expected a JSON object containing request fields.",
      action: "Provide a JSON object payload.",
    });
  }
  return parsed as Record<string, unknown>;
}
