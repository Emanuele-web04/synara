import "server-only";

/**
 * Cloudflare's rate-limit binding holds across Workers isolates but its period is only 10 or 60 s, so it caps per-minute bursts;
 * the in-process window keeps the hourly budget.
 */
export const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1_000;
export const RATE_LIMIT_MAX_REQUESTS = 5;

/** Matches `simple.period` in wrangler.jsonc; used only for Retry-After. */
const BINDING_PERIOD_SECONDS = 60;

interface RateLimitRecord {
  count: number;
  resetAt: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  retryAfter: number;
}

const rateLimits = new Map<string, RateLimitRecord>();

interface RateLimiterBinding {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

/**
 * The binding is absent outside Workers, so this resolves null and callers use the in-process window;
 * imported lazily because @opennextjs/cloudflare cannot load in plain Node.
 */
async function getBinding(): Promise<RateLimiterBinding | null> {
  try {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    const env = getCloudflareContext().env as Record<string, unknown>;
    const binding = env.FEEDBACK_RATE_LIMITER;
    if (binding && typeof (binding as RateLimiterBinding).limit === "function") {
      return binding as RateLimiterBinding;
    }
    return null;
  } catch {
    return null;
  }
}

function consumeInProcess(key: string, now: number): RateLimitDecision {
  if (rateLimits.size > 2_000) {
    for (const [candidate, record] of rateLimits) {
      if (record.resetAt <= now) rateLimits.delete(candidate);
    }
  }

  const current = rateLimits.get(key);
  if (!current || current.resetAt <= now) {
    rateLimits.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    return { allowed: true, retryAfter: 0 };
  }
  if (current.count >= RATE_LIMIT_MAX_REQUESTS) {
    return { allowed: false, retryAfter: Math.max(1, Math.ceil((current.resetAt - now) / 1_000)) };
  }
  current.count += 1;
  return { allowed: true, retryAfter: 0 };
}

export async function consumeFeedbackRateLimit(
  key: string,
  now = Date.now(),
): Promise<RateLimitDecision> {
  const binding = await getBinding();
  if (binding) {
    try {
      const { success } = await binding.limit({ key });
      if (!success) return { allowed: false, retryAfter: BINDING_PERIOD_SECONDS };
    } catch {}
  }

  return consumeInProcess(key, now);
}
