import { describe, expect, it } from "vitest";
import { buildPoolConfig } from "@/db";
import { getMainAdminEmail, isMainAdminEmail, MAIN_ADMIN_EMAIL } from "@/lib/auth/permissions";
import { inspectEnvironment, validateDatabaseUrl } from "@/lib/env";
import {
  classifyDatabaseError,
  classifyError,
  isRetryableDatabaseConnectionError,
  redactSensitiveText,
  toStandardErrorResponse,
} from "@/lib/errors";

describe("PostgreSQL & Drizzle error classification (17 failure modes)", () => {
  const cases: {
    name: string;
    err: Record<string, unknown>;
    expectedCode: string;
    expectedStatus: number;
    expectedRetryable: boolean;
    expectedMsgContains?: string;
  }[] = [
    {
      name: "missing table (42P01)",
      err: { code: "42P01", message: 'relation "product_import_batches" does not exist' },
      expectedCode: "DB_MISSING_TABLE",
      expectedStatus: 503,
      expectedRetryable: false,
    },
    {
      name: "missing drizzle migrations table (42P01)",
      err: { code: "42P01", message: 'relation "__drizzle_migrations" does not exist' },
      expectedCode: "DB_PENDING_MIGRATION",
      expectedStatus: 503,
      expectedRetryable: false,
    },
    {
      name: "missing column (42703)",
      err: { code: "42703", message: 'column "barcode" does not exist' },
      expectedCode: "DB_MISSING_COLUMN",
      expectedStatus: 503,
      expectedRetryable: false,
    },
    {
      name: "missing enum/type (42704)",
      err: { code: "42704", message: 'type "import_batch_status" does not exist' },
      expectedCode: "DB_SCHEMA_MISMATCH",
      expectedStatus: 500,
      expectedRetryable: false,
    },
    {
      name: "unique constraint on email (23505)",
      err: { code: "23505", constraint: "users_email_lower_idx", message: "duplicate key value violates unique constraint" },
      expectedCode: "DB_UNIQUE_VIOLATION",
      expectedStatus: 409,
      expectedRetryable: false,
      expectedMsgContains: "email",
    },
    {
      name: "unique constraint on SKU (23505)",
      err: { code: "23505", constraint: "product_variants_sku_unique", message: "duplicate key value violates unique constraint" },
      expectedCode: "DB_UNIQUE_VIOLATION",
      expectedStatus: 409,
      expectedRetryable: false,
      expectedMsgContains: "SKU",
    },
    {
      name: "unique constraint on barcode (23505)",
      err: { code: "23505", constraint: "product_variants_barcode_active_idx", message: "duplicate key value violates unique constraint" },
      expectedCode: "DB_UNIQUE_VIOLATION",
      expectedStatus: 409,
      expectedRetryable: false,
      expectedMsgContains: "barcode",
    },
    {
      name: "foreign key violation (23503)",
      err: { code: "23503", constraint: "users_role_id_roles_id_fk", message: "insert or update violates foreign key constraint" },
      expectedCode: "DB_FOREIGN_KEY_VIOLATION",
      expectedStatus: 409,
      expectedRetryable: false,
    },
    {
      name: "not-null violation (23502)",
      err: { code: "23502", column: "role_id", message: 'null value in column "role_id" violates not-null constraint' },
      expectedCode: "DB_CONSTRAINT_VIOLATION",
      expectedStatus: 400,
      expectedRetryable: false,
    },
    {
      name: "check constraint violation (23514)",
      err: { code: "23514", constraint: "payments_provider_method_consistent", message: "new row violates check constraint" },
      expectedCode: "DB_CONSTRAINT_VIOLATION",
      expectedStatus: 400,
      expectedRetryable: false,
    },
    {
      name: "invalid UUID/data format (22P02)",
      err: { code: "22P02", message: 'invalid input syntax for type uuid: "not-a-uuid"' },
      expectedCode: "DB_CONSTRAINT_VIOLATION",
      expectedStatus: 400,
      expectedRetryable: false,
    },
    {
      name: "DB auth failure (28P01)",
      err: { code: "28P01", message: 'password authentication failed for user "neondb_owner"' },
      expectedCode: "DB_AUTHENTICATION_FAILED",
      expectedStatus: 503,
      expectedRetryable: false,
    },
    {
      name: "connection pool exhausted (53300)",
      err: { code: "53300", message: "sorry, too many clients already" },
      expectedCode: "DB_POOL_EXHAUSTED",
      expectedStatus: 503,
      expectedRetryable: true,
    },
    {
      name: "query timeout / cancelled (57014)",
      err: { code: "57014", message: "canceling statement due to statement timeout" },
      expectedCode: "DB_TRANSACTION_TIMEOUT",
      expectedStatus: 504,
      expectedRetryable: true,
    },
    {
      name: "serialization / deadlock conflict (40P01)",
      err: { code: "40P01", message: "deadlock detected" },
      expectedCode: "DB_TRANSACTION_FAILED",
      expectedStatus: 503,
      expectedRetryable: true,
    },
    {
      name: "connection refused (ECONNREFUSED)",
      err: { code: "ECONNREFUSED", message: "connect ECONNREFUSED 127.0.0.1:5432" },
      expectedCode: "DB_CONNECTION_FAILED",
      expectedStatus: 503,
      expectedRetryable: true,
    },
    {
      name: "connection timeout (ETIMEDOUT)",
      err: { code: "ETIMEDOUT", message: "connect ETIMEDOUT" },
      expectedCode: "DB_CONNECTION_TIMEOUT",
      expectedStatus: 503,
      expectedRetryable: true,
    },
    {
      name: "SSL handshake failure",
      err: { message: "The server does not support SSL connections" },
      expectedCode: "DB_SSL_ERROR",
      expectedStatus: 503,
      expectedRetryable: false,
    },
  ];

  for (const c of cases) {
    it(`classifies ${c.name} into ${c.expectedCode} without leaking raw SQL`, () => {
      // Simulate Drizzle wrapping a pg error inside `.cause`
      const wrapped = Object.assign(new Error("Failed query: select * from users where password_hash = $1"), {
        cause: Object.assign(new Error(String(c.err.message)), c.err),
      });
      const classified = classifyDatabaseError(wrapped, { audience: "customer" });
      expect(classified).not.toBeNull();
      expect(classified!.code).toBe(c.expectedCode);
      expect(classified!.status).toBe(c.expectedStatus);
      expect(classified!.retryable).toBe(c.expectedRetryable);
      if (c.expectedMsgContains) {
        expect(classified!.message.toLowerCase()).toContain(c.expectedMsgContains.toLowerCase());
      }

      classified!.referenceId = "ERR-TEST-0001";
      const response = toStandardErrorResponse(classified!);
      expect(response.success).toBe(false);
      expect(response.error.referenceId).toBe("ERR-TEST-0001");
      expect(JSON.stringify(response)).not.toContain("Failed query:");
      expect(JSON.stringify(response)).not.toContain("neondb_owner");
    });
  }
});

describe("retryable database connection errors", () => {
  it("recognizes connection resets and SQLSTATE class 08, but not deterministic violations", () => {
    const wrapped = (cause: Record<string, unknown>) =>
      Object.assign(new Error("Failed query: select 1"), {
        cause: Object.assign(new Error(String(cause.message ?? "boom")), cause),
      });

    expect(isRetryableDatabaseConnectionError(wrapped({ code: "ECONNRESET", message: "read ECONNRESET" }))).toBe(true);
    expect(isRetryableDatabaseConnectionError(wrapped({ code: "08006", message: "connection failure" }))).toBe(true);
    expect(isRetryableDatabaseConnectionError(wrapped({ code: "53300", message: "too many clients already" }))).toBe(true);
    expect(isRetryableDatabaseConnectionError(wrapped({ code: "23505", message: "duplicate key value violates unique constraint" }))).toBe(false);
    expect(isRetryableDatabaseConnectionError(new Error("plain failure"))).toBe(false);
  });
});

describe("redaction & standard error response contract", () => {
  it("redacts database credentials, API keys, and bearer tokens from text", () => {
    const fakePgUri = ["postgresql://", "dbuser", ":", "SyntheticExample99", "@ep-cool.neon.tech/avalon"].join("");
    const fakeSecretKey = ["sk", "live", "syntheticRedactionCheck01"].join("_");
    const fakeBearer = ["Bearer ", "eySyntheticHeader", ".payload.sig"].join("");
    const dirty = `Error connecting to ${fakePgUri} with ${fakeSecretKey} and Authorization: ${fakeBearer}`;
    const clean = redactSensitiveText(dirty);
    expect(clean).not.toContain("SyntheticExample99");
    expect(clean).not.toContain(fakeSecretKey);
    expect(clean).not.toContain("eySyntheticHeader");
  });

  it("never exposes unknown Error.message strings to customer responses", () => {
    const raw = new Error("Internal EACCES /var/task/.next/server/chunks/secret.js");
    const classified = classifyError(raw, { audience: "customer", scope: "test" });
    const contract = toStandardErrorResponse(classified);
    expect(contract.error.code).toBe("INTERNAL_ERROR");
    expect(JSON.stringify(contract)).not.toContain("/var/task");
  });
});

describe("environment & SSL pool configuration validation", () => {
  it("validates DATABASE_URL format and normalizes SSL without pg-connection-string warnings", () => {
    const sampleNeonUrl = ["postgresql://", "app", ":", "placeholder", "@ep-demo.aws.neon.tech:5432/neondb?sslmode=require"].join("");
    expect(() => validateDatabaseUrl("")).toThrowError(/not configured/i);
    expect(() => validateDatabaseUrl("mysql://localhost/db")).toThrowError(/unsupported protocol/i);
    expect(validateDatabaseUrl(sampleNeonUrl).hostname).toBe("ep-demo.aws.neon.tech");

    const cfg = buildPoolConfig(`${sampleNeonUrl}&uselibpqcompat=true`);
    expect(cfg.connectionString).not.toContain("sslmode=");
    expect(cfg.connectionString).not.toContain("uselibpqcompat=");
    expect(cfg.ssl).toEqual({ rejectUnauthorized: true });
    expect(cfg.keepAlive).toBe(true);
    expect(cfg.keepAliveInitialDelayMillis).toBe(10_000);
  });

  it("reports missing or unsafe production environment variables specifically", () => {
    const sampleNeonUrl = ["postgresql://", "app", ":", "placeholder", "@ep-demo.aws.neon.tech:5432/neondb?sslmode=require"].join("");
    const report = inspectEnvironment({
      NODE_ENV: "production",
      DATABASE_URL: sampleNeonUrl,
      ALLOW_TEST_PAYMENT_SIMULATOR: "true",
    });
    expect(report.ready).toBe(false);
    const codes = report.items.filter((i) => i.severity === "error").map((i) => i.code);
    expect(codes).toContain("ENV_AUTH_SECRET_MISSING");
    expect(codes).toContain("ENV_PAYMENT_SIMULATOR_FORBIDDEN");
  });
});

describe("main administrator email configuration", () => {
  it("defaults to obiorachibuike22@gmail.com and matches case-insensitively", () => {
    expect(MAIN_ADMIN_EMAIL).toBe("obiorachibuike22@gmail.com");
    expect(getMainAdminEmail({})).toBe("obiorachibuike22@gmail.com");
    expect(isMainAdminEmail("obiorachibuike22@gmail.com", {})).toBe(true);
    expect(isMainAdminEmail("  OBIORACHIBUIKE22@GMAIL.COM  ", {})).toBe(true);
    expect(isMainAdminEmail("admin@avalon.test", {})).toBe(false);
    expect(isMainAdminEmail("", {})).toBe(false);
    expect(isMainAdminEmail(null, {})).toBe(false);
  });

  it("supports valid MAIN_ADMIN_EMAIL override and ignores invalid values", () => {
    expect(getMainAdminEmail({ MAIN_ADMIN_EMAIL: " Owner@Avalon.ng " })).toBe("owner@avalon.ng");
    expect(isMainAdminEmail("owner@avalon.ng", { MAIN_ADMIN_EMAIL: "Owner@Avalon.ng" })).toBe(true);
    expect(getMainAdminEmail({ MAIN_ADMIN_EMAIL: "not-an-email" })).toBe("obiorachibuike22@gmail.com");
  });
});
