import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { cookieOptions } from "@/lib/cookies";
import { AppError, AuthOperationError, ForbiddenError, UnauthorizedError } from "@/lib/errors";
import {
  createSession,
  destroySession,
  hasPermission,
  inspectSessionToken,
  SESSION_TTL_DAYS,
  type SessionInspection,
  type SessionUser,
} from "@/services/auth";
import type { PermissionKey } from "./permissions";

export const SESSION_COOKIE = "aurex_session";

async function readSessionCookie(): Promise<string | undefined> {
  try {
    return (await cookies()).get(SESSION_COOKIE)?.value;
  } catch (e) {
    throw new AuthOperationError("Could not read your session cookie.", "AUTH_COOKIE_READ_FAILED", 500, {
      retryable: false,
      description: "The server could not read request cookies for session authentication.",
      action: "Ensure cookies are enabled in your browser and refresh the page.",
      cause: e,
    });
  }
}

export const getCurrentSession = cache(async (): Promise<SessionInspection> => {
  const token = await readSessionCookie();
  return inspectSessionToken(token);
});

export const getCurrentUser = cache(async (): Promise<SessionUser | null> => {
  const state = await getCurrentSession();
  return state.status === "active" ? state.user : null;
});

export async function getClientIp(): Promise<string> {
  const h = await headers();
  return h.get("x-forwarded-for")?.split(",")[0]?.trim() || h.get("x-real-ip") || "unknown";
}

export async function startSession(userId: string): Promise<{ token: string; expiresAt: Date }> {
  const h = await headers();
  const created = await createSession(userId, { ip: await getClientIp(), userAgent: h.get("user-agent") });
  try {
    (await cookies()).set(SESSION_COOKIE, created.token, cookieOptions(SESSION_TTL_DAYS));
  } catch (e) {
    throw new AuthOperationError("Could not set your session cookie.", "AUTH_COOKIE_WRITE_FAILED", 500, {
      retryable: false,
      description: "The session was created, but the HTTP session cookie could not be written to the response.",
      action: "Ensure cookies are allowed in your browser and try signing in again.",
      cause: e,
    });
  }
  return created;
}

export async function endSession(): Promise<void> {
  let jar;
  try {
    jar = await cookies();
  } catch (e) {
    throw new AuthOperationError("Could not read cookies while signing out.", "AUTH_COOKIE_READ_FAILED", 500, {
      retryable: false,
      cause: e,
    });
  }
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await destroySession(token);
  try {
    jar.delete(SESSION_COOKIE);
  } catch (e) {
    throw new AuthOperationError("Could not clear your session cookie.", "AUTH_COOKIE_WRITE_FAILED", 500, {
      retryable: false,
      cause: e,
    });
  }
}

/** For pages: redirects guests to the login page. */
export async function requireUser(returnTo?: string): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) redirect(`/login${returnTo ? `?next=${encodeURIComponent(returnTo)}` : ""}`);
  return user;
}

/** For admin pages: non-staff get a 404 so the admin area is not discoverable. */
export async function requireStaffPage(permission: PermissionKey = "admin.access"): Promise<SessionUser> {
  const user = await getCurrentUser();
  if (!user) redirect("/login?next=/admin");
  if (!hasPermission(user, "admin.access") || !hasPermission(user, permission)) notFound();
  return user;
}

function throwForInactiveSession(state: Exclude<SessionInspection, { status: "active" }>): never {
  if (state.status === "expired") {
    throw new AuthOperationError("Your session has expired. Please sign in again.", "AUTH_SESSION_EXPIRED", 401, {
      retryable: false,
      description: "Your sign-in session reached its expiration time and is no longer valid.",
      action: "Sign in again to continue.",
    });
  }
  if (state.status === "suspended") {
    throw new AppError("This account has been suspended. Please contact support.", "SUSPENDED", 403, undefined, {
      category: "AUTH",
      retryable: false,
      description: "Your account is currently suspended.",
      action: "Contact AVALON support for assistance.",
    });
  }
  throw new UnauthorizedError();
}

/** For server actions and route handlers: throws typed auth/permission errors instead of redirecting. */
export async function requirePermission(permission: PermissionKey): Promise<SessionUser> {
  const state = await getCurrentSession();
  if (state.status !== "active") throwForInactiveSession(state);
  if (!hasPermission(state.user, permission)) {
    throw new ForbiddenError(`Missing required permission (${permission}).`, "FORBIDDEN", {
      description: `Your role (${state.user.roleName}) does not include the "${permission}" permission.`,
      action: "Sign in with an authorized staff role or ask a super administrator to update your permissions.",
    });
  }
  return state.user;
}

export async function requireUserAction(): Promise<SessionUser> {
  const state = await getCurrentSession();
  if (state.status !== "active") throwForInactiveSession(state);
  return state.user;
}

/**
 * Server-action guard for operations shared by more than one permission family.
 * `manage` implies the granular actions through `hasPermission`, exactly like pages and navigation.
 */
export async function requireAnyPermission(...permissions: PermissionKey[]): Promise<SessionUser> {
  const user = await requireUserAction();
  if (!permissions.some((permission) => hasPermission(user, permission))) {
    throw new ForbiddenError(`Missing required permission (${permissions.join(" or ")}).`, "FORBIDDEN", {
      description: `Your role (${user.roleName}) does not include any of: ${permissions.join(", ")}.`,
      action: "Sign in with an authorized staff role or ask a super administrator to update your permissions.",
    });
  }
  return user;
}

/** Only allows same-site relative redirect targets. */
export function safeNext(next: string | null | undefined, fallback = "/account"): string {
  if (!next || !next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return fallback;
  return next;
}
