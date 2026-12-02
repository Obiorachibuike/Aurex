import { eq, sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const cookieJar = new Map<string, string>();
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "x-forwarded-for": "127.0.0.1", "user-agent": "vitest-agent" }),
  cookies: async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name)! } : undefined),
    set: (name: string, value: string, opts?: { maxAge?: number }) => {
      if (opts?.maxAge === 0 || value === "") cookieJar.delete(name);
      else cookieJar.set(name, value);
    },
    delete: (name: string) => {
      cookieJar.delete(name);
    },
  }),
}));

import { GET as healthGet } from "@/app/api/health/route";
import { POST as loginPost } from "@/app/api/auth/login/route";
import { POST as logoutPost } from "@/app/api/auth/logout/route";
import { POST as registerPost } from "@/app/api/auth/register/route";
import { POST as resetPost } from "@/app/api/auth/reset-password/route";
import { GET as sessionGet } from "@/app/api/auth/session/route";
import { closeDb, db } from "@/db";
import { authTokens, userSessions, users } from "@/db/schema";
import { MAIN_ADMIN_EMAIL } from "@/lib/auth/permissions";
import { inspectSessionToken, issueToken, verifyEmailDetailed } from "@/services/auth";
import { EXPECTED_MIGRATION_COUNT, getSystemHealth } from "@/services/health";
import { SYSTEM_ROLES } from "@/lib/auth/permissions";
import { getTableConfig } from "drizzle-orm/pg-core";
import * as schema from "@/db/schema";

const EXPECTED_SCHEMA_TABLES = new Set(
  Object.values(schema)
    .map((v) => {
      try {
        return getTableConfig(v as Parameters<typeof getTableConfig>[0]).name;
      } catch {
        return null;
      }
    })
    .filter((n): n is string => !!n),
).size;
const EXPECTED_ROLE_COUNT = Object.keys(SYSTEM_ROLES).length;
import { uniq } from "../helpers/fixtures";

afterAll(async () => closeDb());
beforeEach(() => cookieJar.clear());

function jsonReq(path: string, body: unknown, origin = "http://localhost:3000"): Request {
  return new Request(`http://localhost:3000${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      host: "localhost:3000",
      origin,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe("auth API routes, session inspection & token diagnostics", () => {
  it("registers, inspects active session, logs out, and logs back in with standard JSON contracts", async () => {
    const email = `${uniq("auth-api")}@example.com`;
    const regRes = await registerPost(
      jsonReq("/api/auth/register", {
        name: "Chidi Okafor",
        email,
        phone: "08031234567",
        password: "StrongPassword123",
      }),
    );
    expect(regRes.status).toBe(201);
    expect(regRes.headers.get("X-Reference-Id")).toBeTruthy();
    const regBody = await regRes.json();
    expect(regBody).toMatchObject({
      success: true,
      user: { email, roleKey: "customer" },
      redirectTo: "/account?welcome=1",
    });

    // Duplicate registration returns 409 EMAIL_TAKEN with structured error envelope
    const dupRes = await registerPost(
      jsonReq("/api/auth/register", {
        name: "Chidi Okafor",
        email,
        password: "StrongPassword123",
      }),
    );
    expect(dupRes.status).toBe(409);
    const dupBody = await dupRes.json();
    expect(dupBody).toMatchObject({
      success: false,
      error: {
        code: "EMAIL_TAKEN",
        retryable: false,
      },
    });
    expect(dupBody.error.referenceId).toBeTruthy();

    // Session route reports authenticated user
    const sesRes = await sessionGet(new Request("http://localhost:3000/api/auth/session"));
    expect(sesRes.status).toBe(200);
    const sesBody = await sesRes.json();
    expect(sesBody).toMatchObject({
      success: true,
      authenticated: true,
      status: "active",
      user: { email },
    });

    // Logout clears session
    const outRes = await logoutPost(jsonReq("/api/auth/logout", {}));
    expect(outRes.status).toBe(200);
    const afterOut = await sessionGet(new Request("http://localhost:3000/api/auth/session"));
    expect(await afterOut.json()).toMatchObject({ authenticated: false, user: null });

    // Wrong password returns 401 INVALID_CREDENTIALS
    const badLogin = await loginPost(jsonReq("/api/auth/login", { email, password: "WrongPassword999" }));
    expect(badLogin.status).toBe(401);
    expect(await badLogin.json()).toMatchObject({
      success: false,
      error: { code: "INVALID_CREDENTIALS" },
    });

    // Cross-site Origin is rejected with 403 AUTH_CSRF_REJECTED
    const csrfRes = await loginPost(jsonReq("/api/auth/login", { email, password: "StrongPassword123" }, "https://evil.example"));
    expect(csrfRes.status).toBe(403);
    expect(await csrfRes.json()).toMatchObject({
      success: false,
      error: { code: "AUTH_CSRF_REJECTED" },
    });

    // Malformed JSON returns 400 INVALID_JSON
    const malformed = await loginPost(jsonReq("/api/auth/login", "{not-json"));
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({
      success: false,
      error: { code: "INVALID_JSON" },
    });

    // Valid login succeeds and sets session cookie
    const okLogin = await loginPost(jsonReq("/api/auth/login", { email, password: "StrongPassword123" }));
    expect(okLogin.status).toBe(200);
    expect(await okLogin.json()).toMatchObject({
      success: true,
      user: { email },
    });
  });

  it("distinguishes expired, already-used, and invalid verification & reset tokens and expired sessions", async () => {
    const email = `${uniq("tok")}@example.com`;
    const reg = await registerPost(jsonReq("/api/auth/register", { name: "Adaeze", email, password: "StrongPassword123" }));
    const userId = (await reg.json()).user.id as string;

    // Issue verify token, use once -> ok, use second time -> already_used
    const verifyTok = await issueToken(userId, "VERIFY_EMAIL", 30);
    expect(await verifyEmailDetailed(verifyTok)).toEqual({ ok: true });
    expect(await verifyEmailDetailed(verifyTok)).toEqual({
      ok: false,
      code: "AUTH_TOKEN_INVALID",
      reason: "already_used",
    });

    // Issue expired reset token -> AUTH_TOKEN_EXPIRED on /api/auth/reset-password
    const resetTok = await issueToken(userId, "RESET_PASSWORD", 30);
    await db
      .update(authTokens)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(authTokens.userId, userId));

    const expiredReset = await resetPost(
      jsonReq("/api/auth/reset-password", {
        token: resetTok,
        password: "NewPassword1234",
        confirm: "NewPassword1234",
      }),
    );
    expect(expiredReset.status).toBe(410);
    expect(await expiredReset.json()).toMatchObject({
      success: false,
      error: { code: "AUTH_TOKEN_EXPIRED" },
    });

    // Expire active session row in DB -> inspectSessionToken reports status: "expired"
    const rawSessionCookie = cookieJar.get("aurex_session")!;
    await db.update(userSessions).set({ expiresAt: new Date(Date.now() - 5_000) }).where(eq(userSessions.userId, userId));
    const inspected = await inspectSessionToken(rawSessionCookie);
    expect(inspected.status).toBe("expired");
  });

  it("registers the main admin email directly as super_admin and redirects to /admin", async () => {
    await db.delete(users).where(sql`lower(${users.email}) = ${MAIN_ADMIN_EMAIL}`);
    try {
      const regRes = await registerPost(
        jsonReq("/api/auth/register", {
          name: "Chibuike Obiora",
          email: MAIN_ADMIN_EMAIL,
          password: "StrongPassword123",
        }),
      );
      expect(regRes.status).toBe(201);
      const regBody = await regRes.json();
      expect(regBody).toMatchObject({
        success: true,
        user: {
          email: MAIN_ADMIN_EMAIL,
          roleKey: "super_admin",
          isStaff: true,
          isMainAdmin: true,
          emailVerified: true,
        },
        redirectTo: "/admin",
      });
    } finally {
      await db.delete(users).where(sql`lower(${users.email}) = ${MAIN_ADMIN_EMAIL}`);
    }
  });
});

describe("operational health & readiness endpoint (/api/health)", () => {
  it("verifies live mode, full database/schema/migration/RBAC readiness, and public vs admin detail redaction", async () => {
    const liveRes = await healthGet(new Request("http://localhost:3000/api/health?mode=live"));
    expect(liveRes.status).toBe(200);
    const live = await liveRes.json();
    expect(live).toMatchObject({ status: "healthy", mode: "live" });

    // Public readiness check does not leak environment variable names or missing table arrays
    const pubReport = await getSystemHealth({ mode: "ready", includeAdminDetails: false });
    expect(["healthy", "degraded"]).toContain(pubReport.status);
    expect(pubReport.checks.database?.status).toBe("healthy");
    expect(pubReport.checks.schema?.status).toBe("healthy");
    expect(pubReport.checks.migrations?.status).toBe("healthy");
    expect(pubReport.environment).toBeUndefined();

    // Admin readiness check includes table count, migration count and RBAC role count.
    // Counts move whenever the schema or role catalogue changes; EXPECTED_SCHEMA_TABLES /
    // EXPECTED_ROLE_COUNT below are derived from the live schema so they cannot silently drift.
    const adminReport = await getSystemHealth({ mode: "ready", includeAdminDetails: true });
    expect(adminReport.checks.schema?.details).toMatchObject({ tables: EXPECTED_SCHEMA_TABLES, roles: EXPECTED_ROLE_COUNT });
    expect(adminReport.checks.migrations?.details).toMatchObject({
      applied: EXPECTED_MIGRATION_COUNT,
      expected: EXPECTED_MIGRATION_COUNT,
    });
    expect(adminReport.environment).toBeDefined();
  });
});
