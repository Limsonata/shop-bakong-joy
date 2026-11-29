// Server error reporting to Sentry. Off unless SENTRY_DSN is set, and the SDK
// only loads when the first error is reported, so normal requests pay nothing.
import { getEnv } from "@/lib/server/supabaseAdmin";

type SentryModule = typeof import("@sentry/node");

let sentryPromise: Promise<SentryModule | null> | undefined;

function loadSentry(): Promise<SentryModule | null> {
  const dsn = getEnv("SENTRY_DSN");
  if (!dsn) return Promise.resolve(null);
  sentryPromise ??= import("@sentry/node")
    .then((Sentry) => {
      // No automatic instrumentation: we only want errors we report ourselves.
      Sentry.initWithoutDefaultIntegrations({
        dsn,
        environment: getEnv("VERCEL_ENV") || "development",
        release: getEnv("VERCEL_GIT_COMMIT_SHA") || undefined,
        // Customer data (names, phones, addresses) stays out of Sentry.
        dataCollection: {
          userInfo: false,
          cookies: false,
          httpHeaders: false,
          httpBodies: [],
          urlQueryParams: false,
          databaseQueryData: false,
          stackFrameVariables: false,
        },
      });
      return Sentry;
    })
    .catch((error) => {
      console.error("[monitoring] Sentry failed to load:", error);
      return null;
    });
  return sentryPromise;
}

/**
 * Messages that are a normal answer to the customer or admin (sold out, not
 * signed in, too many tries…), not a bug. These are not reported.
 */
const EXPECTED = [
  /authentication required/i,
  /admin access required/i,
  /sold out/i,
  /^only \d+ left/i,
  /unavailable/i,
  /out of stock/i,
  /please choose/i,
  /please lower the quantity/i,
  /too many/i,
  /not available right now/i,
  /mixed-currency/i,
  /invalid telegram/i,
];

export function isExpectedError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "ZodError" || error.name === "RateLimitError") return true;
  return EXPECTED.some((pattern) => pattern.test(error.message));
}

export interface ErrorContext {
  /** Where it happened, e.g. "serverFn", "payway-callback". */
  area: string;
  /** Extra details that help debugging. Never put secrets or card data here. */
  extra?: Record<string, unknown>;
}

/**
 * Report an unexpected server error. Never throws, and waits (max 2 s) for
 * the report to be sent, because Vercel may freeze the function right after
 * the response.
 */
export async function reportServerError(error: unknown, context: ErrorContext): Promise<void> {
  if (isExpectedError(error)) return;
  try {
    const Sentry = await loadSentry();
    if (!Sentry) return;
    Sentry.withScope((scope) => {
      scope.setTag("area", context.area);
      if (context.extra) scope.setExtras(context.extra);
      Sentry.captureException(error);
    });
    await Sentry.flush(2000);
  } catch (reportError) {
    console.error("[monitoring] could not report error:", reportError);
  }
}
