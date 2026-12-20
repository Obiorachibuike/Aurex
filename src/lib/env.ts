import { getMainAdminEmail } from "./auth/permissions";
import { DatabaseOperationError, EnvConfigurationError } from "./errors";

export type EnvDiagnosticSeverity = "ok" | "warning" | "error";

export type EnvDiagnosticItem = {
  variable: string;
  group: "database" | "auth" | "app" | "payments" | "email" | "whatsapp" | "storage" | "ai" | "redis" | "cron" | "monitoring";
  requirement: "required" | "recommended" | "conditional" | "optional";
  configured: boolean;
  valid: boolean;
  severity: EnvDiagnosticSeverity;
  code: string;
  message: string;
  action?: string;
};

export type EnvInspectionReport = {
  ready: boolean;
  hasWarnings: boolean;
  items: EnvDiagnosticItem[];
  summary: {
    errors: number;
    warnings: number;
    configuredCount: number;
  };
};

export function isProductionEnv(source: NodeJS.ProcessEnv = process.env): boolean {
  return source.VERCEL_ENV ? source.VERCEL_ENV === "production" : source.NODE_ENV === "production";
}

function isValidHttpUrl(value: string, httpsOnly = false): boolean {
  try {
    const parsed = new URL(value);
    if (httpsOnly) return parsed.protocol === "https:";
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/** Validates `DATABASE_URL` without ever including its password or full string in errors. */
export function validateDatabaseUrl(rawUrl: string | undefined = process.env.DATABASE_URL): URL {
  const trimmed = rawUrl?.trim() ?? "";
  if (!trimmed) {
    throw new EnvConfigurationError(
      "Database connection URL is not configured.",
      "ENV_DATABASE_URL_MISSING",
      503,
      {
        description: "DATABASE_URL is not set in the server environment.",
        action: "Set DATABASE_URL to your PostgreSQL connection string in the deployment environment variables.",
      },
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new DatabaseOperationError(
      "Database connection URL is malformed.",
      "DB_CONNECTION_STRING_INVALID",
      503,
      {
        retryable: false,
        description: "DATABASE_URL could not be parsed as a valid postgresql:// URI.",
        action: "Check DATABASE_URL formatting (expected postgresql://user:password@host:port/dbname) and URL-encode any special characters in the password.",
      },
    );
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    throw new DatabaseOperationError(
      "Database connection URL uses an unsupported protocol.",
      "DB_CONNECTION_STRING_INVALID",
      503,
      {
        retryable: false,
        description: "DATABASE_URL must start with postgres:// or postgresql://.",
        action: "Update DATABASE_URL to a valid PostgreSQL connection string.",
      },
    );
  }
  const dbName = parsed.pathname.replace(/^\//, "");
  if (!parsed.hostname || !dbName) {
    throw new DatabaseOperationError(
      "Database connection URL is missing host or database name.",
      "DB_CONNECTION_STRING_INVALID",
      503,
      {
        retryable: false,
        description: "DATABASE_URL must specify both a PostgreSQL hostname and a database name.",
        action: "Verify DATABASE_URL includes the host and /database path.",
      },
    );
  }
  return parsed;
}

/** Validates `AUTH_SECRET` and distinguishes missing vs too-short secrets. */
export function validateAuthSecret(
  rawSecret: string | undefined = process.env.AUTH_SECRET,
  options: { strict?: boolean; source?: NodeJS.ProcessEnv } = {},
): string {
  const source = options.source ?? process.env;
  const strict = options.strict ?? (isProductionEnv(source) && (source.AVALON_ALLOW_WEAK_SECRET !== "true" && source.AUREX_ALLOW_WEAK_SECRET !== "true"));
  const s = rawSecret?.trim() ?? "";
  if (!s) {
    if (strict) {
      throw new EnvConfigurationError(
        "Server authentication secret is not configured.",
        "ENV_AUTH_SECRET_MISSING",
        503,
        {
          description: "AUTH_SECRET is missing in the production environment, so cryptographic tokens cannot be signed safely.",
          action: "Set AUTH_SECRET to a random string of at least 32 characters in your deployment environment variables and redeploy.",
        },
      );
    }
    return "development-only-secret-do-not-use-in-production";
  }
  if (s.length < 32) {
    if (strict) {
      throw new EnvConfigurationError(
        "Server authentication secret is too short.",
        "ENV_AUTH_SECRET_INVALID",
        503,
        {
          description: "AUTH_SECRET must be at least 32 characters long to guarantee cryptographic strength.",
          action: "Replace AUTH_SECRET with a random secret of 32+ characters (e.g. openssl rand -base64 36) and redeploy.",
        },
      );
    }
  }
  return s;
}

export function validateCronSecret(rawSecret: string | undefined = process.env.CRON_SECRET): string {
  const s = rawSecret?.trim() ?? "";
  if (!s) {
    throw new EnvConfigurationError(
      "Scheduled job secret is not configured.",
      "ENV_CRON_SECRET_MISSING",
      503,
      {
        description: "CRON_SECRET is not set on the server, so scheduled maintenance jobs are disabled.",
        action: "Configure CRON_SECRET (at least 16 random characters) in your deployment environment variables.",
      },
    );
  }
  if (s.length < 16) {
    throw new EnvConfigurationError(
      "Scheduled job secret is too weak.",
      "ENV_CRON_SECRET_INVALID",
      503,
      {
        description: "CRON_SECRET must be at least 16 characters long.",
        action: "Update CRON_SECRET to a random value of at least 16 characters.",
      },
    );
  }
  return s;
}

/**
 * Inspects all required, recommended, conditional, and optional environment variables
 * without ever exposing any secret or environment variable value.
 */
export function inspectEnvironment(source: NodeJS.ProcessEnv = process.env): EnvInspectionReport {
  const prod = isProductionEnv(source);
  const items: EnvDiagnosticItem[] = [];

  // 1. DATABASE_URL
  const dbRaw = source.DATABASE_URL?.trim() ?? "";
  if (!dbRaw) {
    items.push({
      variable: "DATABASE_URL",
      group: "database",
      requirement: "required",
      configured: false,
      valid: false,
      severity: "error",
      code: "ENV_DATABASE_URL_MISSING",
      message: "DATABASE_URL is missing.",
      action: "Set DATABASE_URL to your PostgreSQL connection string.",
    });
  } else {
    try {
      validateDatabaseUrl(dbRaw);
      items.push({
        variable: "DATABASE_URL",
        group: "database",
        requirement: "required",
        configured: true,
        valid: true,
        severity: "ok",
        code: "ENV_OK",
        message: "DATABASE_URL is configured and syntactically valid.",
      });
    } catch (e) {
      const err = e as EnvConfigurationError | DatabaseOperationError;
      items.push({
        variable: "DATABASE_URL",
        group: "database",
        requirement: "required",
        configured: true,
        valid: false,
        severity: "error",
        code: "ENV_DATABASE_URL_INVALID",
        message: err.message,
        action: err.action,
      });
    }
  }

  // 2. AUTH_SECRET
  const authRaw = source.AUTH_SECRET?.trim() ?? "";
  if (!authRaw) {
    items.push({
      variable: "AUTH_SECRET",
      group: "auth",
      requirement: "required",
      configured: false,
      valid: !prod,
      severity: prod ? "error" : "warning",
      code: "ENV_AUTH_SECRET_MISSING",
      message: prod ? "AUTH_SECRET is missing in production." : "AUTH_SECRET is not set (using development fallback).",
      action: "Set AUTH_SECRET to at least 32 random characters.",
    });
  } else if (authRaw.length < 32) {
    items.push({
      variable: "AUTH_SECRET",
      group: "auth",
      requirement: "required",
      configured: true,
      valid: false,
      severity: prod ? "error" : "warning",
      code: "ENV_AUTH_SECRET_INVALID",
      message: `AUTH_SECRET is shorter than the required 32-character minimum (${authRaw.length} chars).`,
      action: "Generate a 32+ character random AUTH_SECRET.",
    });
  } else {
    items.push({
      variable: "AUTH_SECRET",
      group: "auth",
      requirement: "required",
      configured: true,
      valid: true,
      severity: "ok",
      code: "ENV_OK",
      message: "AUTH_SECRET is configured and meets length requirements.",
    });
  }

  // 3. APP_URL
  const appUrlRaw = source.APP_URL?.trim() ?? "";
  if (!appUrlRaw) {
    items.push({
      variable: "APP_URL",
      group: "app",
      requirement: "recommended",
      configured: false,
      valid: true,
      severity: prod ? "warning" : "ok",
      code: prod ? "ENV_APP_URL_MISSING" : "ENV_OK",
      message: prod
        ? "APP_URL is not explicitly set (falling back to VERCEL_PROJECT_PRODUCTION_URL / VERCEL_URL)."
        : "APP_URL defaults to http://localhost:3000 in development.",
      action: prod ? "Set APP_URL to your canonical https:// domain so emails and payment callbacks use the primary domain." : undefined,
    });
  } else if (!isValidHttpUrl(appUrlRaw, prod)) {
    items.push({
      variable: "APP_URL",
      group: "app",
      requirement: "recommended",
      configured: true,
      valid: false,
      severity: "error",
      code: "ENV_APP_URL_INVALID",
      message: prod ? "APP_URL must be a valid https:// URL in production." : "APP_URL must be a valid http:// or https:// URL.",
      action: "Update APP_URL to a valid canonical origin (e.g. https://avalon-lake.vercel.app).",
    });
  } else {
    items.push({
      variable: "APP_URL",
      group: "app",
      requirement: "recommended",
      configured: true,
      valid: true,
      severity: "ok",
      code: "ENV_OK",
      message: "APP_URL is configured.",
    });
  }

  // 4. Payment Gateways (Paystack / Flutterwave)
  const psSecret = source.PAYSTACK_SECRET_KEY?.trim() ?? "";
  const flwSecret = source.FLUTTERWAVE_SECRET_KEY?.trim() ?? "";
  const flwHash = source.FLUTTERWAVE_WEBHOOK_HASH?.trim() ?? "";

  if (!psSecret && !flwSecret) {
    items.push({
      variable: "PAYSTACK_SECRET_KEY / FLUTTERWAVE_SECRET_KEY",
      group: "payments",
      requirement: "conditional",
      configured: false,
      valid: true,
      severity: "warning",
      code: "ENV_PAYMENT_GATEWAY_UNCONFIGURED",
      message: "Neither Paystack nor Flutterwave secret keys are configured; online card/transfer payments are unavailable.",
      action: "Set PAYSTACK_SECRET_KEY (or FLUTTERWAVE_SECRET_KEY + FLUTTERWAVE_WEBHOOK_HASH) to accept online payments.",
    });
  } else {
    if (psSecret) {
      const looksValid = /^sk_(test|live)_[A-Za-z0-9]+/.test(psSecret) || !prod;
      items.push({
        variable: "PAYSTACK_SECRET_KEY",
        group: "payments",
        requirement: "conditional",
        configured: true,
        valid: looksValid,
        severity: looksValid ? "ok" : "warning",
        code: looksValid ? "ENV_OK" : "ENV_PAYSTACK_SECRET_KEY_FORMAT_WARNING",
        message: looksValid ? "Paystack secret key is configured." : "PAYSTACK_SECRET_KEY does not match standard sk_live_/sk_test_ prefix.",
        action: looksValid ? undefined : "Verify PAYSTACK_SECRET_KEY in your Paystack dashboard.",
      });
    }
    if (flwSecret) {
      const hasHash = flwHash.length >= 8;
      items.push({
        variable: "FLUTTERWAVE_SECRET_KEY",
        group: "payments",
        requirement: "conditional",
        configured: true,
        valid: hasHash,
        severity: hasHash ? "ok" : "warning",
        code: hasHash ? "ENV_OK" : "ENV_FLUTTERWAVE_WEBHOOK_HASH_MISSING",
        message: hasHash
          ? "Flutterwave secret key and webhook hash are configured."
          : "FLUTTERWAVE_SECRET_KEY is set, but FLUTTERWAVE_WEBHOOK_HASH is missing or too short for webhook verification.",
        action: hasHash ? undefined : "Set FLUTTERWAVE_WEBHOOK_HASH to match your Flutterwave dashboard webhook secret hash.",
      });
    }
  }

  // 4b. Test payment simulator guard in production
  if (prod && source.ALLOW_TEST_PAYMENT_SIMULATOR === "true") {
    items.push({
      variable: "ALLOW_TEST_PAYMENT_SIMULATOR",
      group: "payments",
      requirement: "conditional",
      configured: true,
      valid: false,
      severity: "error",
      code: "ENV_PAYMENT_SIMULATOR_FORBIDDEN",
      message: "ALLOW_TEST_PAYMENT_SIMULATOR=true is set in a production environment (automatically ignored at runtime, but should be removed).",
      action: "Remove ALLOW_TEST_PAYMENT_SIMULATOR from production environment variables.",
    });
  }

  // 5. Email (Resend)
  const resendKey = source.RESEND_API_KEY?.trim() ?? "";
  items.push({
    variable: "RESEND_API_KEY",
    group: "email",
    requirement: "conditional",
    configured: !!resendKey,
    valid: true,
    severity: resendKey ? "ok" : "warning",
    code: resendKey ? "ENV_OK" : "ENV_RESEND_API_KEY_MISSING",
    message: resendKey ? "Transactional email delivery (Resend) is configured." : "RESEND_API_KEY is not set; emails are queued in the database outbox without external delivery.",
    action: resendKey ? undefined : "Set RESEND_API_KEY and EMAIL_FROM to send verification, password reset, and order emails.",
  });

  // 6. Storage (Cloudinary)
  const cName = source.CLOUDINARY_CLOUD_NAME?.trim() ?? "";
  const cKey = source.CLOUDINARY_API_KEY?.trim() ?? "";
  const cSecret = source.CLOUDINARY_API_SECRET?.trim() ?? "";
  const cCount = [cName, cKey, cSecret].filter(Boolean).length;
  items.push({
    variable: "CLOUDINARY_*",
    group: "storage",
    requirement: "conditional",
    configured: cCount === 3,
    valid: cCount === 0 || cCount === 3,
    severity: cCount === 3 ? "ok" : cCount === 0 ? "warning" : "error",
    code: cCount === 3 ? "ENV_OK" : cCount === 0 ? "ENV_CLOUDINARY_UNCONFIGURED" : "ENV_CLOUDINARY_INCOMPLETE",
    message:
      cCount === 3
        ? "Cloudinary image upload credentials are configured."
        : cCount === 0
          ? "Cloudinary is not configured; direct image uploads are disabled (HTTPS image URLs remain supported)."
          : "Cloudinary configuration is incomplete (all three of CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET are required).",
    action: cCount === 3 ? undefined : "Configure CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET.",
  });

  // 7. WhatsApp Cloud API
  const waToken = source.WHATSAPP_ACCESS_TOKEN?.trim() ?? "";
  const waPhone = source.WHATSAPP_PHONE_NUMBER_ID?.trim() ?? "";
  const waCount = [waToken, waPhone].filter(Boolean).length;
  items.push({
    variable: "WHATSAPP_*",
    group: "whatsapp",
    requirement: "optional",
    configured: waCount === 2,
    valid: waCount === 0 || waCount === 2,
    severity: waCount === 1 ? "error" : "ok",
    code: waCount === 1 ? "ENV_WHATSAPP_CONFIG_INCOMPLETE" : "ENV_OK",
    message:
      waCount === 2
        ? "WhatsApp Cloud API is configured."
        : waCount === 0
          ? "WhatsApp Cloud API is not configured (optional)."
          : "WhatsApp configuration is incomplete: both WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID are required.",
    action: waCount === 1 ? "Provide both WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID or clear the partial setting." : undefined,
  });

  // 8. Optional Google OAuth
  const googleId = source.GOOGLE_CLIENT_ID?.trim() ?? "";
  const googleSecret = source.GOOGLE_CLIENT_SECRET?.trim() ?? "";
  const googleCount = [googleId, googleSecret].filter(Boolean).length;
  items.push({
    variable: "GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET",
    group: "auth",
    requirement: "optional",
    configured: googleCount === 2,
    valid: googleCount !== 1,
    severity: googleCount === 1 ? "warning" : "ok",
    code: googleCount === 1 ? "ENV_GOOGLE_OAUTH_INCOMPLETE" : googleCount === 2 ? "ENV_OK" : "ENV_GOOGLE_OAUTH_UNCONFIGURED",
    message: googleCount === 2 ? "Google OAuth is configured." : googleCount === 1 ? "Google OAuth is incomplete; configure both client credentials or clear the partial setting." : "Google OAuth is not configured (optional).",
    action: googleCount === 1 ? "Set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, then add the registered redirect URI." : undefined,
  });

  // 9. AI Providers
  const anyAiKey = !!(source.AGNES_API_KEY?.trim() || source.OPENAI_API_KEY?.trim() || source.AI_CUSTOM_API_KEY?.trim());
  items.push({
    variable: "AGNES_API_KEY / OPENAI_API_KEY",
    group: "ai",
    requirement: "optional",
    configured: anyAiKey,
    valid: true,
    severity: "ok",
    code: anyAiKey ? "ENV_OK" : "ENV_AI_BUILTIN_FALLBACK",
    message: anyAiKey ? "External LLM provider key is configured." : "No external LLM key configured; deterministic built-in AVALON assistant engine is active.",
  });

  // 9. Upstash Redis Rate Limiting
  const rUrl = source.UPSTASH_REDIS_REST_URL?.trim() ?? "";
  const rTok = source.UPSTASH_REDIS_REST_TOKEN?.trim() ?? "";
  const rCount = [rUrl, rTok].filter(Boolean).length;
  const rUrlValid = !rUrl || isValidHttpUrl(rUrl, prod);
  items.push({
    variable: "UPSTASH_REDIS_REST_*",
    group: "redis",
    requirement: "optional",
    configured: rCount === 2 && rUrlValid,
    valid: (rCount === 0 || rCount === 2) && rUrlValid,
    severity: rCount === 1 || !rUrlValid ? "error" : "ok",
    code: !rUrlValid ? "ENV_REDIS_URL_INVALID" : rCount === 1 ? "ENV_REDIS_CONFIG_INCOMPLETE" : "ENV_OK",
    message:
      !rUrlValid
        ? "UPSTASH_REDIS_REST_URL is not a valid URL."
        : rCount === 2
          ? "Distributed Upstash Redis rate limiting is configured."
          : rCount === 0
            ? "Upstash Redis not set; using in-memory rate limiting."
            : "Upstash Redis configuration is incomplete (both URL and token are required).",
    action: rCount === 1 || !rUrlValid ? "Set valid UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN." : undefined,
  });

  // 10. CRON_SECRET
  const cronRaw = source.CRON_SECRET?.trim() ?? "";
  items.push({
    variable: "CRON_SECRET",
    group: "cron",
    requirement: "recommended",
    configured: !!cronRaw,
    valid: !cronRaw || cronRaw.length >= 16,
    severity: !cronRaw ? (prod ? "warning" : "ok") : cronRaw.length < 16 ? "warning" : "ok",
    code: !cronRaw ? "ENV_CRON_SECRET_MISSING" : cronRaw.length < 16 ? "ENV_CRON_SECRET_INVALID" : "ENV_OK",
    message: !cronRaw
      ? "CRON_SECRET is not set; /api/cron scheduled maintenance requests will be rejected until configured."
      : cronRaw.length < 16
        ? "CRON_SECRET should be at least 16 characters long."
        : "CRON_SECRET is configured.",
    action: !cronRaw || cronRaw.length < 16 ? "Set CRON_SECRET to a random string of 16+ characters." : undefined,
  });

  // 11. SENTRY_DSN
  const dsnRaw = source.SENTRY_DSN?.trim() ?? "";
  const dsnValid = !dsnRaw || isValidHttpUrl(dsnRaw);
  items.push({
    variable: "SENTRY_DSN",
    group: "monitoring",
    requirement: "optional",
    configured: !!dsnRaw && dsnValid,
    valid: dsnValid,
    severity: dsnValid ? "ok" : "error",
    code: dsnValid ? "ENV_OK" : "ENV_SENTRY_DSN_INVALID",
    message: !dsnRaw ? "Sentry DSN is not set (structured server logs remain active)." : dsnValid ? "Sentry error reporting is configured." : "SENTRY_DSN is malformed.",
    action: dsnValid ? undefined : "Provide a valid https:// Sentry DSN or remove SENTRY_DSN.",
  });

  const errors = items.filter((i) => i.severity === "error").length;
  const warnings = items.filter((i) => i.severity === "warning").length;
  const configuredCount = items.filter((i) => i.configured).length;

  return {
    ready: errors === 0,
    hasWarnings: warnings > 0,
    items,
    summary: { errors, warnings, configuredCount },
  };
}

/** Server-side environment access. Never import this from client components. */
export const env = {
  get appUrl(): string {
    const prodHost = process.env.VERCEL_PROJECT_PRODUCTION_URL
      ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
      : process.env.VERCEL_URL
        ? `https://${process.env.VERCEL_URL}`
        : "http://localhost:3000";
    const url = process.env.APP_URL?.trim() || prodHost;
    return url.replace(/\/$/, "");
  },
  get authSecret(): string {
    return validateAuthSecret(process.env.AUTH_SECRET);
  },
  get mainAdminEmail(): string {
    return getMainAdminEmail(process.env);
  },
  google: {
    get clientId() { return process.env.GOOGLE_CLIENT_ID?.trim() ?? ""; },
    get clientSecret() { return process.env.GOOGLE_CLIENT_SECRET?.trim() ?? ""; },
    get redirectUri() { return process.env.GOOGLE_REDIRECT_URI?.trim() || `${env.appUrl}/api/auth/google/callback`; },
    get configured() { return Boolean(process.env.GOOGLE_CLIENT_ID?.trim() && process.env.GOOGLE_CLIENT_SECRET?.trim()); },
  },
  get isProduction(): boolean {
    return isProductionEnv(process.env);
  },
  paystack: {
    get secretKey() { return process.env.PAYSTACK_SECRET_KEY?.trim() ?? ""; },
    get publicKey() { return process.env.PAYSTACK_PUBLIC_KEY?.trim() ?? process.env.NEXT_PUBLIC_PAYSTACK_PUBLIC_KEY?.trim() ?? ""; },
    get apiUrl() { return (process.env.PAYSTACK_API_URL ?? "https://api.paystack.co").replace(/\/$/, ""); },
  },
  flutterwave: {
    get secretKey() { return process.env.FLUTTERWAVE_SECRET_KEY?.trim() ?? ""; },
    get publicKey() { return process.env.FLUTTERWAVE_PUBLIC_KEY?.trim() ?? process.env.NEXT_PUBLIC_FLUTTERWAVE_PUBLIC_KEY?.trim() ?? ""; },
    get webhookHash() { return process.env.FLUTTERWAVE_WEBHOOK_HASH?.trim() ?? ""; },
    get apiUrl() { return (process.env.FLUTTERWAVE_API_URL ?? "https://api.flutterwave.com/v3").replace(/\/$/, ""); },
  },
  /**
   * Development-only Paystack simulator (see src/app/api/dev/paystack-sim).
   * Hard-disabled on Vercel production deployments regardless of the flag.
   */
  get paymentSimulatorEnabled(): boolean {
    return process.env.ENABLE_PAYMENT_SIMULATOR === "true" && process.env.VERCEL_ENV !== "production";
  },
  ai: {
    get agnesKey() { return process.env.AGNES_API_KEY?.trim() ?? ""; },
    get agnesUrl() { return (process.env.AGNES_API_URL ?? "https://apihub.agnes-ai.com/v1").replace(/\/$/, ""); },
    get openaiKey() { return process.env.OPENAI_API_KEY?.trim() ?? ""; },
    get openaiUrl() { return (process.env.OPENAI_API_URL ?? "https://api.openai.com/v1").replace(/\/$/, ""); },
    get customKey() { return process.env.AI_CUSTOM_API_KEY?.trim() ?? ""; },
  },
  resend: {
    get apiKey() { return process.env.RESEND_API_KEY?.trim() ?? ""; },
    get from() { return process.env.EMAIL_FROM?.trim() || "AVALON <orders@avalon.ng>"; },
  },
  whatsapp: {
    get accessToken() { return process.env.WHATSAPP_ACCESS_TOKEN?.trim() ?? ""; },
    get phoneNumberId() { return process.env.WHATSAPP_PHONE_NUMBER_ID?.trim() ?? ""; },
    get businessAccountId() { return process.env.WHATSAPP_BUSINESS_ACCOUNT_ID?.trim() ?? ""; },
    get apiVersion() { return process.env.WHATSAPP_API_VERSION?.trim() || "v21.0"; },
    get appSecret() { return process.env.WHATSAPP_APP_SECRET?.trim() ?? ""; },
    get verifyToken() { return process.env.WHATSAPP_VERIFY_TOKEN?.trim() ?? ""; },
  },
  openwa: {
    get baseUrl() { return process.env.OPENWA_BASE_URL?.trim() ?? ""; },
    get apiKey() { return process.env.OPENWA_API_KEY?.trim() ?? ""; },
    get sessionId() { return process.env.OPENWA_SESSION_ID?.trim() ?? ""; },
    get webhookSecret() { return process.env.OPENWA_WEBHOOK_SECRET?.trim() ?? ""; },
  },
  cloudinary: {
    get cloudName() { return process.env.CLOUDINARY_CLOUD_NAME?.trim() ?? ""; },
    get apiKey() { return process.env.CLOUDINARY_API_KEY?.trim() ?? ""; },
    get apiSecret() { return process.env.CLOUDINARY_API_SECRET?.trim() ?? ""; },
  },
  redis: {
    get restUrl() { return process.env.UPSTASH_REDIS_REST_URL?.trim() ?? ""; },
    get restToken() { return process.env.UPSTASH_REDIS_REST_TOKEN?.trim() ?? ""; },
  },
  get cronSecret() { return process.env.CRON_SECRET?.trim() ?? ""; },
  get sentryDsn() { return process.env.SENTRY_DSN?.trim() ?? ""; },
};
