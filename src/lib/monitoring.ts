import { env } from "./env";
import { redactSensitiveText } from "./errors";

type Context = Record<string, unknown>;

const SENSITIVE_KEY_RE = /^(password|newPassword|currentPassword|confirm|secret|authSecret|cronSecret|token|accessToken|refreshToken|sessionToken|cookie|cookies|authorization|apiKey|apiSecret|secretKey|webhookHash|cardNumber|cvv|pin|databaseUrl)$/i;

export function sanitizeContext(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[TRUNCATED]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return redactSensitiveText(value).slice(0, 2000);
  if (typeof value === "number" || typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.slice(0, 25).map((v) => sanitizeContext(v, depth + 1));
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactSensitiveText(value.message),
    };
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_RE.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = sanitizeContext(v, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

/**
 * Structured, secret-redacted server error monitoring: logs JSON with referenceId + code always,
 * plus forwards to Sentry (envelope API) when SENTRY_DSN is set and valid.
 */
export function reportError(error: unknown, context: Context = {}): void {
  const err = error instanceof Error ? error : new Error(String(error));
  const safeMessage = redactSensitiveText(err.message);
  const safeStack = err.stack ? redactSensitiveText(err.stack) : undefined;
  const safeContext = sanitizeContext(context) as Record<string, unknown>;

  console.error(
    JSON.stringify({
      level: "error",
      message: safeMessage,
      name: err.name,
      stack: safeStack,
      ...safeContext,
      at: new Date().toISOString(),
    }),
  );

  const dsn = env.sentryDsn;
  if (!dsn) return;
  try {
    const u = new URL(dsn);
    const projectId = u.pathname.replace(/^\//, "");
    const eventId = crypto.randomUUID().replace(/-/g, "");
    const header = { event_id: eventId, sent_at: new Date().toISOString(), dsn };
    const event = {
      event_id: eventId,
      timestamp: Date.now() / 1000,
      platform: "node",
      level: "error",
      environment: process.env.VERCEL_ENV ?? process.env.NODE_ENV,
      exception: { values: [{ type: err.name, value: safeMessage, stacktrace: { frames: [] } }] },
      extra: { ...safeContext, stack: safeStack },
    };
    const body = `${JSON.stringify(header)}\n${JSON.stringify({ type: "event" })}\n${JSON.stringify(event)}`;
    void fetch(`${u.protocol}//${u.host}/api/${projectId}/envelope/`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-sentry-envelope",
        "X-Sentry-Auth": `Sentry sentry_version=7, sentry_key=${u.username}, sentry_client=avalon/1.0`,
      },
      body,
    }).catch(() => {});
  } catch {
    /* never let monitoring break a request */
  }
}

export function logInfo(message: string, context: Context = {}): void {
  if (process.env.NODE_ENV === "test") return;
  const safeContext = sanitizeContext(context) as Record<string, unknown>;
  console.log(JSON.stringify({ level: "info", message: redactSensitiveText(message), ...safeContext, at: new Date().toISOString() }));
}
