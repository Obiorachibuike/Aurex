import { ZodError } from "zod";

export type ErrorCategory =
  | "VALIDATION"
  | "AUTH"
  | "PERMISSION"
  | "DATABASE"
  | "ENVIRONMENT"
  | "PAYMENT"
  | "INVENTORY"
  | "IMPORT"
  | "STORAGE"
  | "RATE_LIMIT"
  | "NOT_FOUND"
  | "CONFLICT"
  | "EXTERNAL_SERVICE"
  | "INTERNAL";

export type ErrorMetadata = {
  description?: string;
  action?: string;
  retryable?: boolean;
  category?: ErrorCategory;
  fieldErrors?: Record<string, string>;
  referenceId?: string;
  cause?: unknown;
  adminHint?: string;
};

/**
 * Standard Error Payload returned by all API routes, webhooks, auth handlers, and server actions.
 * Never includes raw SQL, stack traces, secrets, environment variable values, or credentials.
 */
export type StandardErrorPayload = {
  code: string;
  message: string;
  description: string;
  referenceId: string;
  retryable: boolean;
  timestamp: string;
  action?: string;
  fieldErrors?: Record<string, string>;
};

export type StandardErrorResponse = {
  success: false;
  error: StandardErrorPayload;
};

const SENSITIVE_URL_RE = /\bpostgres(?:ql)?:\/\/[^\s"'`]+/gi;
const BEARER_RE = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const SECRET_KEY_RE = /\b(?:sk_live|sk_test|pk_live|pk_test|FLWSECK(?:_TEST)?|FLWPUBK(?:_TEST)?|re_|whsec_)[A-Za-z0-9_-]+/g;
const ENV_ASSIGN_RE = /\b(DATABASE_URL|AUTH_SECRET|CRON_SECRET|PAYSTACK_SECRET_KEY|FLUTTERWAVE_SECRET_KEY|FLUTTERWAVE_WEBHOOK_HASH|RESEND_API_KEY|CLOUDINARY_API_SECRET|AGNES_API_KEY|OPENAI_API_KEY|AI_CUSTOM_API_KEY|UPSTASH_REDIS_REST_TOKEN|WHATSAPP_ACCESS_TOKEN|WHATSAPP_APP_SECRET)=([^\s&"']+)/gi;

/** Strips connection strings, bearer tokens, API keys, and secret assignments from any text. */
export function redactSensitiveText(input: string | undefined | null): string {
  if (!input) return "";
  return String(input)
    .replace(SENSITIVE_URL_RE, "postgresql://[REDACTED]")
    .replace(BEARER_RE, "Bearer [REDACTED]")
    .replace(SECRET_KEY_RE, "[REDACTED_KEY]")
    .replace(ENV_ASSIGN_RE, "$1=[REDACTED]");
}

/** Generates or normalizes a correlation/reference ID (preserves valid incoming request IDs). */
export function newReferenceId(incoming?: string | null): string {
  const candidate = incoming?.trim();
  if (candidate && /^[A-Za-z0-9._:-]{8,128}$/.test(candidate)) {
    return candidate;
  }
  return crypto.randomUUID();
}

/** Base application error whose message, description, and action are safe to surface. */
export class AppError extends Error {
  public description: string;
  public action?: string;
  public retryable: boolean;
  public category: ErrorCategory;
  public fieldErrors?: Record<string, string>;
  public referenceId?: string;
  public adminHint?: string;

  constructor(
    message: string,
    public code: string = "BAD_REQUEST",
    public status: number = 400,
    public details?: unknown,
    meta: ErrorMetadata = {},
  ) {
    super(message, meta.cause !== undefined ? { cause: meta.cause } : undefined);
    this.name = "AppError";
    const defaults = defaultMetaForCode(code, status);
    this.description = meta.description ?? defaults.description ?? message;
    this.action = meta.action ?? defaults.action;
    this.retryable = meta.retryable ?? defaults.retryable;
    this.category = meta.category ?? defaults.category;
    this.fieldErrors = meta.fieldErrors;
    this.referenceId = meta.referenceId;
    this.adminHint = meta.adminHint;
  }
}

export class NotFoundError extends AppError {
  constructor(message = "The requested item could not be found.", code = "NOT_FOUND", meta?: ErrorMetadata) {
    super(message, code, 404, undefined, {
      category: "NOT_FOUND",
      retryable: false,
      description: meta?.description ?? "The record does not exist, was removed, or is not accessible with your current account.",
      action: meta?.action ?? "Check the link or refresh the page and try again.",
      ...meta,
    });
    this.name = "NotFoundError";
  }
}

export class ForbiddenError extends AppError {
  constructor(message = "You do not have permission to perform this action.", code = "FORBIDDEN", meta?: ErrorMetadata) {
    super(message, code, 403, undefined, {
      category: "PERMISSION",
      retryable: false,
      description: meta?.description ?? "Your signed-in account does not hold the role or permission required for this operation.",
      action: meta?.action ?? "Sign in with an authorized account or ask a super administrator to grant access.",
      ...meta,
    });
    this.name = "ForbiddenError";
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = "Please sign in to continue.", code = "UNAUTHORIZED", meta?: ErrorMetadata) {
    super(message, code, 401, undefined, {
      category: "AUTH",
      retryable: false,
      description: meta?.description ?? "This action requires an active authenticated session.",
      action: meta?.action ?? "Sign in to your account and try again.",
      ...meta,
    });
    this.name = "UnauthorizedError";
  }
}

export class InsufficientStockError extends AppError {
  constructor(public productName: string, public available: number) {
    super(
      available > 0 ? `Only ${available} unit(s) of ${productName} are available.` : `${productName} is out of stock.`,
      "INSUFFICIENT_STOCK",
      409,
      { available, productName },
      {
        category: "INVENTORY",
        retryable: false,
        description: available > 0
          ? `Requested quantity exceeds the ${available} unreserved unit(s) currently available in inventory.`
          : `All units of ${productName} are currently sold or reserved by pending orders.`,
        action: available > 0 ? `Reduce the quantity to ${available} or fewer and try again.` : "Remove the item or choose an in-stock alternative.",
      },
    );
    this.name = "InsufficientStockError";
  }
}

export class RateLimitError extends AppError {
  constructor(message = "Too many attempts. Please wait a moment and try again.", retryAfterSeconds?: number) {
    super(message, "RATE_LIMITED", 429, retryAfterSeconds ? { retryAfterSeconds } : undefined, {
      category: "RATE_LIMIT",
      retryable: true,
      description: "Request rate exceeded the security limit for your network or account.",
      action: retryAfterSeconds ? `Wait ${retryAfterSeconds} seconds before retrying.` : "Wait a moment and try again.",
    });
    this.name = "RateLimitError";
  }
}

export class DatabaseOperationError extends AppError {
  constructor(message: string, code: string, status = 503, meta: ErrorMetadata = {}) {
    super(message, code, status, undefined, { category: "DATABASE", ...meta });
    this.name = "DatabaseOperationError";
  }
}

export class AuthOperationError extends AppError {
  constructor(message: string, code: string, status = 401, meta: ErrorMetadata = {}) {
    super(message, code, status, undefined, { category: "AUTH", ...meta });
    this.name = "AuthOperationError";
  }
}

export class EnvConfigurationError extends AppError {
  constructor(message: string, code: string, status = 503, meta: ErrorMetadata = {}) {
    super(message, code, status, undefined, { category: "ENVIRONMENT", retryable: false, ...meta });
    this.name = "EnvConfigurationError";
  }
}

export class GatewayOperationError extends AppError {
  constructor(message: string, code = "PAYMENT_GATEWAY_ERROR", status = 502, meta: ErrorMetadata = {}) {
    super(message, code, status, undefined, { category: "PAYMENT", retryable: true, ...meta });
    this.name = "GatewayOperationError";
  }
}

export class ImportValidationError extends AppError {
  constructor(message: string, code = "IMPORT_VALIDATION_FAILED", status = 400, details?: unknown, meta: ErrorMetadata = {}) {
    super(message, code, status, details, { category: "IMPORT", retryable: false, ...meta });
    this.name = "ImportValidationError";
  }
}

function defaultMetaForCode(code: string, status: number): { description?: string; action?: string; retryable: boolean; category: ErrorCategory } {
  if (code === "EMAIL_TAKEN") {
    return {
      category: "AUTH",
      retryable: false,
      description: "An account with this email address already exists.",
      action: "Sign in with your existing password or use 'Forgot password' to reset it.",
    };
  }
  if (code === "INVALID_CREDENTIALS") {
    return {
      category: "AUTH",
      retryable: false,
      description: "No active account matched the email address and password provided.",
      action: "Double-check your email and password, or reset your password if you forgot it.",
    };
  }
  if (code === "SUSPENDED") {
    return {
      category: "AUTH",
      retryable: false,
      description: "This account has been suspended by an administrator and cannot start new sessions.",
      action: "Contact AVALON support for assistance with your account.",
    };
  }
  if (code.startsWith("ENV_")) {
    return {
      category: "ENVIRONMENT",
      retryable: false,
      description: "A required server environment variable is missing or invalid.",
      action: "Configure the required environment variable in your deployment settings and redeploy.",
    };
  }
  if (code.startsWith("DB_")) {
    return {
      category: "DATABASE",
      retryable: status === 503 || status === 504,
      description: "The database operation could not be completed.",
      action: status === 503 || status === 504 ? "Wait a moment and retry. If the problem persists, check database connectivity and migrations." : "Review the submitted data and try again.",
    };
  }
  if (code.startsWith("AUTH_")) {
    return {
      category: "AUTH",
      retryable: status >= 500,
      description: "Authentication or session processing could not be completed.",
      action: "Try signing in again or clear your browser cookies if the issue persists.",
    };
  }
  if (code.startsWith("PAYMENT_") || code.startsWith("WEBHOOK_") || code === "NO_GATEWAY" || code === "REFUND_FAILED") {
    return {
      category: "PAYMENT",
      retryable: status >= 500,
      description: "The payment operation could not be completed with the payment provider.",
      action: "Check your payment status on the order page before retrying so you are not charged twice.",
    };
  }
  if (status === 401) return { category: "AUTH", retryable: false, action: "Sign in to continue." };
  if (status === 403) return { category: "PERMISSION", retryable: false, action: "Contact an administrator if you require access." };
  if (status === 404) return { category: "NOT_FOUND", retryable: false, action: "Verify the item exists and try again." };
  if (status === 409) return { category: "CONFLICT", retryable: false, action: "Refresh the page to load the latest state and try again." };
  if (status === 429) return { category: "RATE_LIMIT", retryable: true, action: "Wait a moment before trying again." };
  if (status >= 500) return { category: "INTERNAL", retryable: true, action: "Please try again shortly or share the reference ID with support." };
  return { category: "VALIDATION", retryable: false, action: "Check the highlighted fields and try again." };
}

type ErrorChainItem = {
  name: string;
  message: string;
  code?: string;
  constraint?: string;
  table?: string;
  column?: string;
  detail?: string;
  routine?: string;
  severity?: string;
};

/**
 * True for transient PostgreSQL connection failures that are safe to retry
 * (connection reset/refused/timeout, pool exhaustion, server restart) as
 * opposed to deterministic constraint/schema/validation errors.
 */
export function isRetryableDatabaseConnectionError(err: unknown): boolean {
  const classified = classifyDatabaseError(err);
  if (
    classified?.retryable &&
    ["DB_CONNECTION_FAILED", "DB_CONNECTION_TIMEOUT", "DB_POOL_EXHAUSTED", "DB_UNAVAILABLE"].includes(classified.code)
  ) {
    return true;
  }
  return inspectErrorChain(err).some(
    (x) =>
      !!x.code &&
      ([
        "ECONNRESET",
        "ECONNREFUSED",
        "ECONNABORTED",
        "ETIMEDOUT",
        "ESOCKETTIMEDOUT",
        "EPIPE",
        "EAI_AGAIN",
        "ENOTFOUND",
        "EHOSTUNREACH",
        "ENETUNREACH",
        "53300",
        "57P01",
        "57P02",
        "57P03",
      ].includes(x.code) ||
        /^08/.test(x.code)),
  );
}

/** Unwraps `.cause` chains (including Drizzle's `DrizzleQueryError.cause` -> `pg.DatabaseError`). */
export function inspectErrorChain(err: unknown): ErrorChainItem[] {
  const chain: ErrorChainItem[] = [];
  const seen = new Set<unknown>();
  let cur: unknown = err;
  while (cur && typeof cur === "object" && !seen.has(cur) && chain.length < 8) {
    seen.add(cur);
    const obj = cur as Record<string, unknown>;
    chain.push({
      name: typeof obj.name === "string" ? obj.name : "Error",
      message: typeof obj.message === "string" ? obj.message : String(cur),
      code: typeof obj.code === "string" ? obj.code : undefined,
      constraint: typeof obj.constraint === "string" ? obj.constraint : undefined,
      table: typeof obj.table === "string" ? obj.table : undefined,
      column: typeof obj.column === "string" ? obj.column : undefined,
      detail: typeof obj.detail === "string" ? obj.detail : undefined,
      routine: typeof obj.routine === "string" ? obj.routine : undefined,
      severity: typeof obj.severity === "string" ? obj.severity : undefined,
    });
    cur = obj.cause;
  }
  return chain;
}

function humanizeUniqueConstraint(constraint?: string, detail?: string): { message: string; description: string; action: string } {
  const c = (constraint ?? "").toLowerCase();
  const d = (detail ?? "").toLowerCase();
  if (c.includes("users_email") || d.includes("(email)") || d.includes("lower(email)")) {
    return {
      message: "An account with that email address already exists.",
      description: "Email addresses must be unique across customer and staff accounts.",
      action: "Sign in with that email address, reset the password, or use a different email.",
    };
  }
  if (c.includes("variants_sku") || d.includes("(sku)")) {
    return {
      message: "That SKU is already assigned to another product variant.",
      description: "Every product variant requires a unique SKU across the catalog.",
      action: "Enter a distinct SKU or update the existing variant with that SKU.",
    };
  }
  if (c.includes("variants_barcode") || d.includes("barcode")) {
    return {
      message: "That barcode is already assigned to another active product variant.",
      description: "Active variants cannot share the same barcode because POS barcode scanning requires a 1-to-1 match.",
      action: "Verify the barcode on the item or update the existing product that uses this barcode.",
    };
  }
  if (c.includes("products_slug") || d.includes("(slug)")) {
    return {
      message: "A record with the same URL slug or name already exists.",
      description: "A duplicate slug conflicted with an existing catalog entry.",
      action: "Choose a distinct name or edit the existing item instead.",
    };
  }
  if (c.includes("coupons_code") || d.includes("(code)")) {
    return {
      message: "That code is already in use.",
      description: "A record with the same unique code already exists.",
      action: "Choose a different unique code or update the existing record.",
    };
  }
  if (c.includes("orders_pos_idempotency")) {
    return {
      message: "This POS sale has already been recorded.",
      description: "A sale with the same idempotency key already completed.",
      action: "Check the POS receipt or Orders list before starting a new sale.",
    };
  }
  return {
    message: "A record with those unique details already exists.",
    description: "The database rejected a duplicate value on a unique field.",
    action: "Check for an existing record with the same code, SKU, barcode, or email.",
  };
}

/**
 * Classifies PostgreSQL, `pg` Pool/Client, and Drizzle ORM errors based on actual SQLSTATE codes,
 * system network/TLS error codes, and Drizzle wrapper evidence — never by guessing on HTTP 500.
 */
export function classifyDatabaseError(err: unknown, options: { audience?: "customer" | "admin" } = {}): DatabaseOperationError | null {
  if (err instanceof DatabaseOperationError) return err;

  const chain = inspectErrorChain(err);
  if (!chain.length) return null;

  const isAdmin = options.audience === "admin";
  const isDrizzle = chain.some(
    (x) => x.name === "DrizzleQueryError" || x.name === "DrizzleError" || x.message.startsWith("Failed query:"),
  );
  const pgItem = chain.find(
    (x) =>
      x.code &&
      /^[0-9A-Z]{5}$/.test(x.code) &&
      (x.severity !== undefined ||
        x.routine !== undefined ||
        x.constraint !== undefined ||
        x.column !== undefined ||
        x.table !== undefined ||
        x.name === "DatabaseError" ||
        x.name === "error" ||
        isDrizzle),
  );
  const sysItem = chain.find((x) =>
    x.code &&
    [
      "ECONNREFUSED",
      "ETIMEDOUT",
      "ESOCKETTIMEDOUT",
      "ENOTFOUND",
      "EAI_AGAIN",
      "ECONNRESET",
      "EHOSTUNREACH",
      "ENETUNREACH",
      "EPIPE",
      "ERR_INVALID_URL",
      "SELF_SIGNED_CERT_IN_CHAIN",
      "DEPTH_ZERO_SELF_SIGNED_CERT",
      "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
      "CERT_HAS_EXPIRED",
    ].includes(x.code),
  );
  const combinedMsg = chain.map((x) => x.message).join(" | ");

  // 1. Invalid / missing DATABASE_URL connection string
  if (
    (sysItem?.code === "ERR_INVALID_URL" && /postgres|database/i.test(combinedMsg)) ||
    /DATABASE_URL is not set|Invalid DATABASE_URL|invalid connection option|Connection string is invalid/i.test(combinedMsg)
  ) {
    return new DatabaseOperationError(
      "Database connection configuration is invalid.",
      "DB_CONNECTION_STRING_INVALID",
      503,
      {
        retryable: false,
        description: "The server's DATABASE_URL environment variable is missing or malformed.",
        action: "Verify DATABASE_URL is a valid postgresql:// connection string in your deployment settings.",
        cause: err,
      },
    );
  }

  // 2. Connection / acquisition timeout
  if (
    sysItem?.code === "ETIMEDOUT" ||
    sysItem?.code === "ESOCKETTIMEDOUT" ||
    /timeout expired when trying to connect|Connection terminated due to connection timeout|connect ETIMEDOUT/i.test(combinedMsg)
  ) {
    return new DatabaseOperationError(
      "Database connection timed out.",
      "DB_CONNECTION_TIMEOUT",
      503,
      {
        retryable: true,
        description: "The application could not establish a connection to PostgreSQL within the configured timeout window.",
        action: "Retry in a few seconds. If this persists, check database availability, region latency, and firewall/pooler settings.",
        cause: err,
      },
    );
  }

  // 3. Pool exhausted / too many connections
  if (
    pgItem?.code === "53300" ||
    /too many clients already|remaining connection slots are reserved|MaxClientsInSessionMode|timeout exceeded when trying to connect|Cannot use a pool after calling end/i.test(combinedMsg)
  ) {
    return new DatabaseOperationError(
      "Database connection pool is temporarily saturated.",
      "DB_POOL_EXHAUSTED",
      503,
      {
        retryable: true,
        description: "All available PostgreSQL connections in the pool or server are currently in use.",
        action: "Wait a few seconds and try again. For serverless deployments, use a pooled DATABASE_URL and keep DATABASE_POOL_MAX low (e.g. 5).",
        cause: err,
      },
    );
  }

  // 4. Database authentication failure (SQLSTATE 28P01 / 28000)
  if (
    pgItem?.code === "28P01" ||
    pgItem?.code === "28000" ||
    /password authentication failed for user|SASL authentication failed|no pg_hba\.conf entry/i.test(combinedMsg)
  ) {
    return new DatabaseOperationError(
      "Database authentication failed.",
      "DB_AUTHENTICATION_FAILED",
      503,
      {
        retryable: false,
        description: "PostgreSQL rejected the database username, password, or host rule in DATABASE_URL.",
        action: "Update DATABASE_URL with valid database credentials and redeploy.",
        cause: err,
      },
    );
  }

  // 5. Network / TLS connection failure
  if (
    sysItem &&
    [
      "ECONNREFUSED",
      "ENOTFOUND",
      "EAI_AGAIN",
      "ECONNRESET",
      "EHOSTUNREACH",
      "ENETUNREACH",
      "EPIPE",
      "SELF_SIGNED_CERT_IN_CHAIN",
      "DEPTH_ZERO_SELF_SIGNED_CERT",
      "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
      "CERT_HAS_EXPIRED",
    ].includes(sysItem.code!) &&
    (isDrizzle || /postgres|5432|pg|pool|ssl|certificate|connect/i.test(combinedMsg))
  ) {
    const isTls = sysItem.code!.includes("CERT") || sysItem.code!.includes("SIGNATURE");
    return new DatabaseOperationError(
      isTls ? "Secure TLS handshake with the database failed." : "Could not connect to the database server.",
      "DB_CONNECTION_FAILED",
      503,
      {
        retryable: !isTls,
        description: isTls
          ? "PostgreSQL TLS certificate verification failed during connection setup."
          : "A network error prevented the server from reaching PostgreSQL.",
        action: isTls
          ? "Configure a valid CA/sslmode in DATABASE_URL (or DATABASE_SSL_NO_VERIFY=true only if your managed pooler uses a private CA)."
          : "Verify the database host is reachable and retry shortly.",
        cause: err,
      },
    );
  }

  // 5b. Explicit PostgreSQL SSL handshake rejection messages without a Node TLS code
  if (/server does not support SSL connections|SSL connection is required|SSL SYSCALL error|self-signed certificate/i.test(combinedMsg)) {
    return new DatabaseOperationError(
      "Secure TLS handshake with the database failed.",
      "DB_SSL_ERROR",
      503,
      {
        retryable: false,
        description: "PostgreSQL rejected the SSL/TLS negotiation parameters.",
        action: "Verify sslmode in DATABASE_URL matches your PostgreSQL provider's TLS configuration.",
        cause: err,
      },
    );
  }

  if (pgItem?.code && /^08/.test(pgItem.code)) {
    return new DatabaseOperationError(
      "Database connection was interrupted.",
      "DB_CONNECTION_FAILED",
      503,
      {
        retryable: true,
        description: "The connection to PostgreSQL failed or was reset while processing the request.",
        action: "Please retry the action in a moment.",
        cause: err,
      },
    );
  }

  // 6. Database unavailable / shutting down / missing catalog
  if (pgItem?.code && ["57P01", "57P02", "57P03", "53100", "53200", "3D000"].includes(pgItem.code)) {
    const missingDb = pgItem.code === "3D000";
    return new DatabaseOperationError(
      missingDb ? "Configured database does not exist." : "Database service is temporarily unavailable.",
      "DB_UNAVAILABLE",
      503,
      {
        retryable: !missingDb,
        description: missingDb
          ? "The database name specified in DATABASE_URL does not exist on the PostgreSQL server."
          : "PostgreSQL is restarting, under maintenance, or temporarily out of resources.",
        action: missingDb ? "Check the database name in DATABASE_URL." : "Wait a moment and retry.",
        cause: err,
      },
    );
  }

  // 7. Missing schema tables (SQLSTATE 42P01)
  if (pgItem?.code === "42P01") {
    const relMatch = combinedMsg.match(/relation "([^"]+)" does not exist/i);
    const tableName = relMatch?.[1];
    const isMigrationsTable = tableName?.includes("drizzle_migrations");
    return new DatabaseOperationError(
      isMigrationsTable ? "Database migrations have not been initialized." : "A required database table is missing.",
      isMigrationsTable ? "DB_PENDING_MIGRATION" : "DB_MISSING_TABLE",
      503,
      {
        retryable: false,
        description: isAdmin && tableName
          ? `Required PostgreSQL table "${tableName}" does not exist in the active schema.`
          : "The database schema is incomplete because required migrations have not been applied.",
        action: "Run 'npm run db:migrate' against the database and redeploy.",
        cause: err,
      },
    );
  }

  // 8. Missing columns (SQLSTATE 42703)
  if (pgItem?.code === "42703") {
    const colMatch = combinedMsg.match(/column (?:"([^"]+)"|([a-zA-Z0-9_.]+)) does not exist/i);
    const colName = colMatch?.[1] ?? colMatch?.[2];
    return new DatabaseOperationError(
      "Database schema is out of date (missing column).",
      "DB_MISSING_COLUMN",
      503,
      {
        retryable: false,
        description: isAdmin && colName
          ? `Column "${colName}" expected by the application does not exist in PostgreSQL.`
          : "A column expected by the current version of the application is missing in the database.",
        action: "Apply pending Drizzle migrations ('npm run db:migrate') to bring the database schema up to date.",
        cause: err,
      },
    );
  }

  // 9. Pending migrations / unseeded system role indicator
  if (/Role "[a-z_]+" is missing|pending migration|migrations have not been applied/i.test(combinedMsg)) {
    return new DatabaseOperationError(
      "Database initialization is incomplete.",
      "DB_PENDING_MIGRATION",
      503,
      {
        retryable: false,
        description: "Essential database migrations or base system roles have not been applied yet.",
        action: "Run 'npm run db:migrate' and 'npm run db:seed' on the target database.",
        cause: err,
      },
    );
  }

  // 10. Schema mismatch / type drift (SQLSTATE 42804, 42883, 42704, 42P07)
  if (pgItem?.code && ["42804", "42883", "42704", "42P07"].includes(pgItem.code)) {
    return new DatabaseOperationError(
      "Database schema type mismatch detected.",
      "DB_SCHEMA_MISMATCH",
      500,
      {
        retryable: false,
        description: "A database column type, enum, or operator in PostgreSQL does not match the application schema.",
        action: "Verify all Drizzle migrations are applied in order and inspect schema drift via /api/health.",
        cause: err,
      },
    );
  }

  // 11. Unique constraint violation (SQLSTATE 23505)
  if (pgItem?.code === "23505") {
    const info = humanizeUniqueConstraint(pgItem.constraint, pgItem.detail);
    return new DatabaseOperationError(info.message, "DB_UNIQUE_VIOLATION", 409, {
      retryable: false,
      description: info.description,
      action: info.action,
      cause: err,
    });
  }

  // 12. Foreign key violation (SQLSTATE 23503)
  if (pgItem?.code === "23503") {
    const stillReferenced = /still referenced from table|update or delete on table/i.test(`${pgItem.detail ?? ""} ${combinedMsg}`);
    return new DatabaseOperationError(
      stillReferenced
        ? "This record cannot be removed because other records still depend on it."
        : "A referenced record (such as category, brand, user, or product variant) no longer exists.",
      "DB_FOREIGN_KEY_VIOLATION",
      409,
      {
        retryable: false,
        description: stillReferenced
          ? "Existing orders, items, or linked records reference this item."
          : "One of the linked IDs submitted in the request does not match an existing database record.",
        action: stillReferenced
          ? "Archive or deactivate the item instead of deleting it."
          : "Refresh the page to reload current categories, brands, and products, then try again.",
        cause: err,
      },
    );
  }

  // 13. Check / Not-null / Value-range constraint violation (23502, 23514, 23000, 23001, 22001, 22003, 22P02)
  if (pgItem?.code && ["23502", "23514", "23000", "23001", "22001", "22003", "22P02"].includes(pgItem.code)) {
    const isUuidSyntax = pgItem.code === "22P02" && /uuid/i.test(combinedMsg);
    return new DatabaseOperationError(
      isUuidSyntax ? "An invalid identifier format was provided." : "Submitted data violated a database validation constraint.",
      "DB_CONSTRAINT_VIOLATION",
      400,
      {
        retryable: false,
        description: isAdmin && pgItem.constraint
          ? `Constraint "${pgItem.constraint}" rejected the write operation.`
          : "A required value was missing, out of allowed bounds, or formatted invalidly.",
        action: "Check quantities, prices, and required fields, then try again.",
        cause: err,
      },
    );
  }

  // 14. Transaction / statement / lock timeout (57014, 55P03, 25P03)
  if (pgItem?.code && ["57014", "55P03", "25P03"].includes(pgItem.code)) {
    return new DatabaseOperationError(
      "The database operation timed out waiting for a lock or long query.",
      "DB_TRANSACTION_TIMEOUT",
      504,
      {
        retryable: true,
        description: "PostgreSQL cancelled the statement or transaction because a lock or timeout threshold was exceeded.",
        action: "Retry the action in a moment.",
        cause: err,
      },
    );
  }

  // 15. Transaction serialization / deadlock / aborted state (40001, 40P01, 25P02, 40000)
  if (pgItem?.code && ["40001", "40P01", "25P02", "40000"].includes(pgItem.code)) {
    return new DatabaseOperationError(
      "A concurrent update conflicted with this transaction.",
      "DB_TRANSACTION_FAILED",
      503,
      {
        retryable: true,
        description: "PostgreSQL rolled back the transaction due to concurrent contention or an aborted transaction state.",
        action: "Please retry — no partial changes were saved.",
        cause: err,
      },
    );
  }

  // 16. Permission / read-only error (42501, 25006)
  if (pgItem?.code && ["42501", "25006"].includes(pgItem.code)) {
    return new DatabaseOperationError(
      "Database role lacks permission for this operation.",
      "DB_PERMISSION_DENIED",
      503,
      {
        retryable: false,
        description: pgItem.code === "25006"
          ? "The database connection is in read-only mode and cannot save changes."
          : "The PostgreSQL user in DATABASE_URL does not have privileges required for this table or schema.",
        action: "Grant read/write privileges on the public schema to the configured database user.",
        cause: err,
      },
    );
  }

  // 17. Drizzle query execution failure / other confirmed PostgreSQL SQLSTATE
  if (isDrizzle || pgItem) {
    return new DatabaseOperationError(
      "A database query failed while processing your request.",
      "DB_QUERY_FAILED",
      500,
      {
        retryable: false,
        description: isAdmin && pgItem?.code
          ? `PostgreSQL query failed with SQLSTATE ${pgItem.code}.`
          : "The database could not execute the requested query.",
        action: "Try again or share the reference ID with an administrator.",
        cause: err,
      },
    );
  }

  return null;
}

/** Classifies environment/configuration errors thrown when secrets or URLs are missing/invalid. */
export function classifyEnvError(err: unknown): EnvConfigurationError | null {
  if (err instanceof EnvConfigurationError) return err;
  const msg = err instanceof Error ? err.message : String(err);

  if (/AUTH_SECRET must be set|AUTH_SECRET is missing/i.test(msg)) {
    return new EnvConfigurationError(
      "Server authentication secret is not configured.",
      "ENV_AUTH_SECRET_MISSING",
      503,
      {
        description: "AUTH_SECRET is missing in the server environment, preventing cryptographic token signing.",
        action: "Set AUTH_SECRET (minimum 32 random characters) in your deployment environment variables and redeploy.",
        cause: err,
      },
    );
  }
  if (/AUTH_SECRET.*at least 32|AUTH_SECRET is invalid|AUTH_SECRET.*too short/i.test(msg)) {
    return new EnvConfigurationError(
      "Server authentication secret is too short.",
      "ENV_AUTH_SECRET_INVALID",
      503,
      {
        description: "AUTH_SECRET must be at least 32 characters long in production.",
        action: "Generate a strong 32+ character AUTH_SECRET (e.g. openssl rand -base64 36) and redeploy.",
        cause: err,
      },
    );
  }
  if (/CRON_SECRET.*missing|CRON_SECRET is not configured/i.test(msg)) {
    return new EnvConfigurationError(
      "Scheduled job secret is not configured.",
      "ENV_CRON_SECRET_MISSING",
      503,
      {
        description: "CRON_SECRET is not set on the server, so scheduled maintenance requests cannot be authenticated.",
        action: "Set CRON_SECRET in your deployment environment variables.",
        cause: err,
      },
    );
  }
  return null;
}

function zodFieldErrors(err: ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of err.issues) {
    const key = issue.path.join(".") || "form";
    if (!out[key]) out[key] = issue.message;
  }
  return out;
}

/**
 * Central evidence-based classifier for every API route, server action, webhook, and auth handler.
 * Never assumes every 500 is a DB error; classifies strictly from error instance/SQLSTATE/system codes.
 */
export function classifyError(
  err: unknown,
  options: { scope?: string; audience?: "customer" | "admin"; referenceId?: string | null } = {},
): AppError {
  const referenceId = newReferenceId(options.referenceId);

  if (err instanceof ZodError) {
    const fields = zodFieldErrors(err);
    const first = err.issues[0];
    const fieldLabel = first?.path?.length ? `${first.path.join(".")}: ` : "";
    const isAuthReg = options.scope?.includes("register");
    return new AppError(
      first ? `${fieldLabel}${first.message}` : "Please check the highlighted fields and try again.",
      isAuthReg ? "AUTH_REGISTRATION_VALIDATION_FAILED" : "VALIDATION_ERROR",
      400,
      { issues: err.issues.length },
      {
        category: isAuthReg ? "AUTH" : "VALIDATION",
        retryable: false,
        description: "One or more fields did not pass validation.",
        action: "Review the highlighted fields, correct any invalid entries, and submit again.",
        fieldErrors: fields,
        referenceId,
        cause: err,
      },
    );
  }

  if (err instanceof AppError) {
    if (!err.referenceId) err.referenceId = referenceId;
    return err;
  }

  // Check payment gateway errors (`GatewayError` from src/services/payments/types.ts)
  if (err instanceof Error && err.name === "GatewayError") {
    const provider = (err as Error & { provider?: string }).provider;
    const isTimeout = /timeout|aborted|ETIMEDOUT/i.test(err.message);
    return new GatewayOperationError(
      isTimeout
        ? `Connection to ${provider ?? "the payment provider"} timed out.`
        : `${provider ?? "Payment provider"} could not process the request right now.`,
      isTimeout ? "PAYMENT_GATEWAY_TIMEOUT" : "PAYMENT_GATEWAY_UNAVAILABLE",
      502,
      {
        retryable: true,
        description: redactSensitiveText(err.message).slice(0, 240),
        action: "Your order is safe — check your order status page before retrying payment.",
        referenceId,
        cause: err,
      },
    );
  }

  const envErr = classifyEnvError(err);
  if (envErr) {
    envErr.referenceId = referenceId;
    return envErr;
  }

  const dbErr = classifyDatabaseError(err, { audience: options.audience });
  if (dbErr) {
    dbErr.referenceId = referenceId;
    return dbErr;
  }

  // Unexpected runtime exception -> explicit INTERNAL_ERROR with correlation referenceId
  return new AppError(
    "An unexpected server error prevented this request from completing.",
    "INTERNAL_ERROR",
    500,
    undefined,
    {
      category: "INTERNAL",
      retryable: true,
      description: options.audience === "admin" && err instanceof Error
        ? `Unhandled ${err.name}: ${redactSensitiveText(err.message).slice(0, 200)}`
        : "An internal runtime error occurred and has been logged with a diagnostic reference ID.",
      action: "Please retry in a moment or share the reference ID with support.",
      referenceId,
      cause: err,
    },
  );
}

/** Builds the canonical Standard Error Response Contract object. */
export function toStandardErrorResponse(
  err: AppError,
  options: { referenceId?: string | null; timestamp?: string } = {},
): StandardErrorResponse {
  const referenceId = err.referenceId ?? newReferenceId(options.referenceId);
  err.referenceId = referenceId;
  const payload: StandardErrorPayload = {
    code: err.code,
    message: redactSensitiveText(err.message),
    description: redactSensitiveText(err.description || err.message),
    referenceId,
    retryable: err.retryable,
    timestamp: options.timestamp ?? new Date().toISOString(),
    ...(err.action ? { action: redactSensitiveText(err.action) } : {}),
    ...(err.fieldErrors && Object.keys(err.fieldErrors).length ? { fieldErrors: err.fieldErrors } : {}),
  };
  return {
    success: false,
    error: payload,
  };
}
