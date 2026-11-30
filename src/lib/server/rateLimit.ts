// Per-IP rate limits for public server functions, counted in Supabase
// (see supabase/migrations/20261129130000_rate_limits.sql).
import type { SupabaseClient } from "@supabase/supabase-js";
import { getRequestHeader } from "@tanstack/react-start/server";

export class RateLimitError extends Error {
  constructor(message = "Too many tries. Please wait a few minutes and try again.") {
    super(message);
    this.name = "RateLimitError";
  }
}

/** Caller's IP. Vercel sets these headers itself, so clients can't fake them. */
export function clientIp(): string {
  try {
    const forwarded =
      getRequestHeader("x-vercel-forwarded-for") ||
      getRequestHeader("x-real-ip") ||
      getRequestHeader("x-forwarded-for");
    return forwarded?.split(",")[0]?.trim() || "unknown";
  } catch {
    return "unknown";
  }
}

export interface RateLimitRule {
  /** Short name of what is limited, e.g. "order". */
  bucket: string;
  /** Hits allowed per window. */
  max: number;
  windowSeconds: number;
}

/**
 * Count one hit and throw RateLimitError when the caller is over the limit.
 * If the counter can't be reached (e.g. migration not run), the request is
 * allowed: a broken limiter must never stop the shop from taking orders.
 */
export async function enforceRateLimit(
  supabase: SupabaseClient,
  rule: RateLimitRule,
  subject: string = clientIp(),
  message?: string,
): Promise<void> {
  const { data, error } = await supabase.rpc("rate_limit_hit", {
    p_key: `${rule.bucket}:${subject}`,
    p_window_seconds: rule.windowSeconds,
    p_max: rule.max,
  });
  if (error) {
    console.error(`[rateLimit] ${rule.bucket} check failed, allowing:`, error.message);
    return;
  }
  if (data === false) throw new RateLimitError(message);
}

/** Limits used by the public server functions. */
export const RATE_LIMITS = {
  /** Placing orders: 10 per 10 minutes per IP. */
  order: { bucket: "order", max: 10, windowSeconds: 600 },
  /** Order tracking lookups: 10 per 10 minutes per IP (reference guessing). */
  track: { bucket: "track", max: 10, windowSeconds: 600 },
  /** Promo code checks at checkout: 20 per 10 minutes per IP (code guessing). */
  promo: { bucket: "promo", max: 20, windowSeconds: 600 },
} satisfies Record<string, RateLimitRule>;
