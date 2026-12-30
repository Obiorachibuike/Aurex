import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolConfig } from "pg";
import { validateDatabaseUrl } from "../lib/env";
import { EnvConfigurationError } from "../lib/errors";
import * as schema from "./schema";

export type Db = NodePgDatabase<typeof schema>;
/** A database handle or an open transaction — services accept either. */
export type DbOrTx = Db | Parameters<Parameters<Db["transaction"]>[0]>[0];

const globalForDb = globalThis as unknown as { __aurexPool?: Pool; __aurexDb?: Db };

const CLOUD_PG_HOST_RE = /\b(neon\.tech|supabase\.co|supabase\.com|render\.com|amazonaws\.com|vercel-storage\.com|railway\.app|cockroachlabs\.cloud)\b/i;

/**
 * Builds a `pg.PoolConfig` from `DATABASE_URL` with explicit SSL semantics so `pg-connection-string`
 * neither emits deprecation warnings nor silently clobbers `ssl.rejectUnauthorized`.
 */
export function buildPoolConfig(rawUrl: string | undefined = process.env.DATABASE_URL): PoolConfig {
  const parsed = validateDatabaseUrl(rawUrl);
  const sslMode = parsed.searchParams.get("sslmode")?.toLowerCase() ?? null;
  const isCloudHost = CLOUD_PG_HOST_RE.test(parsed.hostname);
  const noVerifyEnv = process.env.DATABASE_SSL_NO_VERIFY === "true";

  let ssl: PoolConfig["ssl"] = undefined;
  if (sslMode === "disable") {
    ssl = undefined;
  } else if (sslMode === "no-verify") {
    ssl = { rejectUnauthorized: false };
  } else if (sslMode === "verify-full" || sslMode === "verify-ca") {
    ssl = { rejectUnauthorized: true };
  } else if (sslMode === "require" || sslMode === "prefer" || isCloudHost) {
    ssl = { rejectUnauthorized: !noVerifyEnv };
  }

  // Strip sslmode/uselibpqcompat from the URL passed to pg so our explicit `ssl` object is authoritative.
  const normalizedUrl = new URL(parsed.toString());
  if (ssl !== undefined || sslMode === "disable") {
    normalizedUrl.searchParams.delete("sslmode");
    normalizedUrl.searchParams.delete("uselibpqcompat");
  }

  const rawMax = process.env.DATABASE_POOL_MAX?.trim();
  let max = 5;
  if (rawMax) {
    const num = Number(rawMax);
    if (!Number.isInteger(num) || num < 1 || num > 100) {
      throw new EnvConfigurationError(
        "Database pool size configuration is invalid.",
        "ENV_DATABASE_POOL_MAX_INVALID",
        503,
        {
          description: "DATABASE_POOL_MAX must be an integer between 1 and 100.",
          action: "Update DATABASE_POOL_MAX to a small positive integer (e.g. 5 on Vercel serverless).",
        },
      );
    }
    max = num;
  }

  return {
    connectionString: normalizedUrl.toString(),
    max,
    idleTimeoutMillis: 20_000,
    connectionTimeoutMillis: 10_000,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    ssl,
  };
}

function createPool(): Pool {
  const pool = new Pool(buildPoolConfig());
  // An idle pooled client can be reset by the database/pooler while a
  // serverless instance is warm but inactive. `pg` emits those failures as
  // pool "error" events; without a listener they can crash the invocation
  // instead of simply discarding the dead client and opening a fresh one.
  pool.on("error", () => undefined);
  return pool;
}

export function getPool(): Pool {
  return (globalForDb.__aurexPool ??= createPool());
}

/** Lazily initialised so importing this module never requires a database (e.g. during build). */
export const db: Db = new Proxy({} as Db, {
  get(_target, prop) {
    const real = (globalForDb.__aurexDb ??= drizzle(getPool(), { schema }));
    const value = Reflect.get(real as object, prop);
    return typeof value === "function" ? value.bind(real) : value;
  },
});

export async function closeDb(): Promise<void> {
  await globalForDb.__aurexPool?.end();
  globalForDb.__aurexPool = undefined;
  globalForDb.__aurexDb = undefined;
}

export { schema };
