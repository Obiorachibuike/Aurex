import { sql } from "drizzle-orm";
import { getTableConfig } from "drizzle-orm/pg-core";
import { db } from "@/db";
import * as schema from "@/db/schema";
import { ROLE_KEYS } from "@/lib/auth/permissions";
import { cloudinaryConfigured } from "@/lib/cloudinary";
import { env, inspectEnvironment, type EnvInspectionReport } from "@/lib/env";
import { classifyError, newReferenceId } from "@/lib/errors";

export type HealthStatus = "healthy" | "degraded" | "unhealthy";

export type SubsystemCheck = {
  status: HealthStatus;
  code: string;
  message: string;
  latencyMs?: number;
  action?: string;
  details?: Record<string, unknown>;
};

export type SystemHealthReport = {
  status: HealthStatus;
  mode: "live" | "ready";
  timestamp: string;
  referenceId: string;
  checks: {
    process: SubsystemCheck;
    database?: SubsystemCheck;
    schema?: SubsystemCheck;
    migrations?: SubsystemCheck;
    auth?: SubsystemCheck;
    payments?: SubsystemCheck;
    email?: SubsystemCheck;
    storage?: SubsystemCheck;
    ai?: SubsystemCheck;
    cron?: SubsystemCheck;
  };
  environment?: EnvInspectionReport;
};

/** Expected number of Drizzle migrations in `drizzle/meta/_journal.json`. Keep in lock-step with the journal. */
export const EXPECTED_MIGRATION_COUNT = 18;

function getExpectedTableNames(): string[] {
  const names = new Set<string>();
  for (const val of Object.values(schema)) {
    if (!val || typeof val !== "object") continue;
    try {
      const cfg = getTableConfig(val as Parameters<typeof getTableConfig>[0]);
      if (cfg?.name) names.add(cfg.name);
    } catch {
      /* enums and relations are skipped */
    }
  }
  return [...names].sort();
}

export async function getSystemHealth(
  options: { mode?: "live" | "ready"; includeAdminDetails?: boolean; referenceId?: string | null } = {},
): Promise<SystemHealthReport> {
  const mode = options.mode ?? "ready";
  const includeAdmin = options.includeAdminDetails === true;
  const referenceId = newReferenceId(options.referenceId);
  const timestamp = new Date().toISOString();

  if (mode === "live") {
    return {
      status: "healthy",
      mode: "live",
      timestamp,
      referenceId,
      checks: {
        process: { status: "healthy", code: "PROCESS_UP", message: "Application runtime is responsive." },
      },
    };
  }

  const envReport = inspectEnvironment();
  const checks: SystemHealthReport["checks"] = {
    process: { status: "healthy", code: "PROCESS_UP", message: "Application runtime is responsive." },
  };

  // 1. Database connectivity & query execution
  const dbStart = Date.now();
  let dbReachable = false;
  try {
    await db.execute(sql`select 1 as ok`);
    dbReachable = true;
    checks.database = {
      status: "healthy",
      code: "DB_OK",
      message: "PostgreSQL connection and query execution succeeded.",
      latencyMs: Date.now() - dbStart,
    };
  } catch (e) {
    const classified = classifyError(e, { scope: "health.database", audience: includeAdmin ? "admin" : "customer", referenceId });
    checks.database = {
      status: "unhealthy",
      code: classified.code,
      message: classified.message,
      latencyMs: Date.now() - dbStart,
      ...(includeAdmin && classified.action ? { action: classified.action } : {}),
    };
  }

  // 2. Schema tables, migrations, & core system roles (only if DB is reachable)
  if (dbReachable) {
    try {
      const expectedTables = getExpectedTableNames();
      const [tablesRes, rolesRes, migTableRes] = await Promise.all([
        db.execute<{ table_name: string }>(sql`
          select table_name
          from information_schema.tables
          where table_schema = 'public' and table_type = 'BASE TABLE'
        `),
        db.execute<{ key: string }>(sql`select key from roles`).catch(() => ({ rows: [] as { key: string }[] })),
        db.execute<{ count: number }>(sql`
          select count(*)::int as count from drizzle.__drizzle_migrations
        `).catch(() => null),
      ]);

      const existingSet = new Set(tablesRes.rows.map((r) => r.table_name));
      const missingTables = expectedTables.filter((t) => !existingSet.has(t));
      const existingRoles = new Set(rolesRes.rows.map((r) => r.key));
      const missingRoles = ROLE_KEYS.filter((k) => !existingRoles.has(k));

      if (missingTables.length > 0) {
        checks.schema = {
          status: "unhealthy",
          code: "DB_MISSING_TABLE",
          message: `${missingTables.length} required database table(s) are missing.`,
          ...(includeAdmin
            ? {
                action: "Run 'npm run db:migrate' to create all required schema tables.",
                details: { expectedCount: expectedTables.length, presentCount: existingSet.size, missingTables },
              }
            : {}),
        };
      } else if (missingRoles.length > 0) {
        checks.schema = {
          status: "unhealthy",
          code: "DB_PENDING_MIGRATION",
          message: `System role initialization is incomplete (${missingRoles.length} missing role(s)).`,
          ...(includeAdmin
            ? {
                action: "Run 'npm run db:migrate' or 'npm run db:seed' to initialize system RBAC roles.",
                details: { missingRoles },
              }
            : {}),
        };
      } else {
        checks.schema = {
          status: "healthy",
          code: "SCHEMA_OK",
          message: "All required schema tables and system RBAC roles are present.",
          ...(includeAdmin ? { details: { tables: expectedTables.length, roles: existingRoles.size } } : {}),
        };
      }

      if (migTableRes === null) {
        // Note: if all tables exist (e.g. restored snapshot) without drizzle.__drizzle_migrations, report degraded rather than unhealthy.
        checks.migrations = missingTables.length > 0
          ? {
              status: "unhealthy",
              code: "DB_PENDING_MIGRATION",
              message: "Drizzle migrations journal table was not found and schema tables are missing.",
              ...(includeAdmin ? { action: "Run 'npm run db:migrate'." } : {}),
            }
          : {
              status: "degraded",
              code: "DB_MIGRATION_JOURNAL_UNAVAILABLE",
              message: "Schema tables exist, but drizzle.__drizzle_migrations could not be read.",
            };
      } else {
        const applied = Number(migTableRes.rows[0]?.count ?? 0);
        if (applied < EXPECTED_MIGRATION_COUNT && missingTables.length > 0) {
          checks.migrations = {
            status: "unhealthy",
            code: "DB_PENDING_MIGRATION",
            message: `${EXPECTED_MIGRATION_COUNT - applied} database migration(s) are pending.`,
            ...(includeAdmin
              ? {
                  action: "Run 'npm run db:migrate' to apply pending migrations.",
                  details: { applied, expected: EXPECTED_MIGRATION_COUNT },
                }
              : {}),
          };
        } else if (applied < EXPECTED_MIGRATION_COUNT) {
          checks.migrations = {
            status: "degraded",
            code: "DB_MIGRATION_COUNT_MISMATCH",
            message: `Migration journal records ${applied}/${EXPECTED_MIGRATION_COUNT} migrations.`,
            ...(includeAdmin ? { details: { applied, expected: EXPECTED_MIGRATION_COUNT } } : {}),
          };
        } else {
          checks.migrations = {
            status: "healthy",
            code: "MIGRATIONS_OK",
            message: "All expected database migrations are applied.",
            ...(includeAdmin ? { details: { applied, expected: EXPECTED_MIGRATION_COUNT } } : {}),
          };
        }
      }
    } catch (e) {
      const classified = classifyError(e, { scope: "health.schema", audience: includeAdmin ? "admin" : "customer", referenceId });
      checks.schema = {
        status: "unhealthy",
        code: classified.code,
        message: classified.message,
      };
    }
  }

  // 3. Auth configuration readiness
  const authDiag = envReport.items.find((i) => i.variable === "AUTH_SECRET")!;
  checks.auth = {
    status: authDiag.severity === "error" ? "unhealthy" : authDiag.severity === "warning" ? "degraded" : "healthy",
    code: authDiag.code === "ENV_OK" ? "AUTH_CONFIG_OK" : authDiag.code,
    message: authDiag.message,
    ...(includeAdmin && authDiag.action ? { action: authDiag.action } : {}),
  };

  // 4. Payment gateways readiness
  const hasPaystack = !!env.paystack.secretKey;
  const hasFlutterwave = !!env.flutterwave.secretKey && !!env.flutterwave.webhookHash;
  if (hasPaystack || hasFlutterwave) {
    checks.payments = {
      status: env.paymentSimulatorEnabled ? "degraded" : "healthy",
      code: env.paymentSimulatorEnabled ? "PAYMENT_SIMULATOR_ACTIVE" : "PAYMENTS_OK",
      message: env.paymentSimulatorEnabled
        ? "Development payment simulator is active (non-production mode)."
        : "At least one payment gateway is configured.",
      ...(includeAdmin
        ? {
            details: {
              paystackConfigured: hasPaystack,
              flutterwaveConfigured: hasFlutterwave,
              simulatorEnabled: env.paymentSimulatorEnabled,
            },
          }
        : {}),
    };
  } else {
    checks.payments = {
      status: "degraded",
      code: "ENV_PAYMENT_GATEWAY_UNCONFIGURED",
      message: "No online payment gateway is configured (POS sales remain operational).",
      ...(includeAdmin ? { action: "Configure PAYSTACK_SECRET_KEY or FLUTTERWAVE_SECRET_KEY + FLUTTERWAVE_WEBHOOK_HASH." } : {}),
    };
  }

  // 5. Email readiness
  checks.email = env.resend.apiKey
    ? { status: "healthy", code: "EMAIL_OK", message: "Transactional email provider is configured." }
    : {
        status: "degraded",
        code: "ENV_RESEND_API_KEY_MISSING",
        message: "External email provider is not configured (notifications queued in database outbox).",
        ...(includeAdmin ? { action: "Set RESEND_API_KEY and EMAIL_FROM." } : {}),
      };

  // 6. Storage readiness
  const storageDiag = envReport.items.find((i) => i.group === "storage")!;
  checks.storage = cloudinaryConfigured()
    ? { status: "healthy", code: "STORAGE_OK", message: "Product image upload storage is configured." }
    : {
        status: storageDiag.severity === "error" ? "degraded" : "degraded",
        code: storageDiag.code,
        message: storageDiag.message,
        ...(includeAdmin && storageDiag.action ? { action: storageDiag.action } : {}),
      };

  // 7. AI readiness
  const hasExternalAi = !!(env.ai.agnesKey || env.ai.openaiKey || env.ai.customKey);
  checks.ai = {
    status: "healthy",
    code: hasExternalAi ? "AI_PROVIDER_OK" : "AI_BUILTIN_OK",
    message: hasExternalAi
      ? "External LLM provider credentials are configured."
      : "Deterministic built-in AVALON assistant engine is active.",
  };

  // 8. Cron readiness
  checks.cron = env.cronSecret && env.cronSecret.length >= 16
    ? { status: "healthy", code: "CRON_OK", message: "Scheduled maintenance authentication is configured." }
    : {
        status: "degraded",
        code: env.cronSecret ? "ENV_CRON_SECRET_INVALID" : "ENV_CRON_SECRET_MISSING",
        message: "Scheduled maintenance secret is not configured or shorter than 16 characters.",
        ...(includeAdmin ? { action: "Set CRON_SECRET (16+ random characters)." } : {}),
      };

  const allChecks = Object.values(checks).filter((c): c is SubsystemCheck => Boolean(c));
  const coreUnhealthy =
    checks.database?.status === "unhealthy" ||
    checks.schema?.status === "unhealthy" ||
    checks.migrations?.status === "unhealthy" ||
    checks.auth?.status === "unhealthy";

  const anyDegraded = allChecks.some((c) => c.status === "degraded" || c.status === "unhealthy");
  const status: HealthStatus = coreUnhealthy ? "unhealthy" : anyDegraded ? "degraded" : "healthy";

  return {
    status,
    mode: "ready",
    timestamp,
    referenceId,
    checks,
    ...(includeAdmin ? { environment: envReport } : {}),
  };
}
