import type { ProviderKind, ServerProviderUsageSnapshot } from "@synara/contracts";

import { errorSnapshot } from "./parse";

export const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 5 * 60 * 1000;
/** Upper bound on a cooldown so a huge/hostile Retry-After can't freeze usage on stale data for hours. */
export const MAX_RATE_LIMIT_COOLDOWN_MS = 15 * 60 * 1000;
/**
 * Cap on tracked credential fingerprints per resilience instance. Keys are derived from on-disk
 * credentials, so churn (re-logins rotating tokens) would otherwise grow the map without bound
 * over a long-lived server process. Writes re-insert their entry so Map iteration order is
 * least-recently-written first, making oldest-key eviction safe.
 */
const MAX_TRACKED_KEYS = 32;

interface ResilienceEntry {
  lastGoodSnapshot: ServerProviderUsageSnapshot | null;
  cooldownUntilMs: number;
  detailOverride: ((retryMins: number) => string) | null;
}

export interface RateLimitResilience {
  serveDuringCooldown(key: string, nowMs: number): ServerProviderUsageSnapshot | null;
  rememberLastGood(key: string, snapshot: ServerProviderUsageSnapshot, nowMs: number): void;
  enterCooldown(
    key: string,
    nowMs: number,
    retryAfterMs: number | undefined,
    detail?: (retryMins: number) => string,
  ): ServerProviderUsageSnapshot;
  reset(): void;
}

export function createRateLimitResilience(options: {
  provider: ProviderKind;
  source: string;
  detail: (retryMins: number) => string;
  defaultCooldownMs?: number;
  maxCooldownMs?: number;
}): RateLimitResilience {
  const defaultCooldownMs = options.defaultCooldownMs ?? DEFAULT_RATE_LIMIT_COOLDOWN_MS;
  const maxCooldownMs = options.maxCooldownMs ?? MAX_RATE_LIMIT_COOLDOWN_MS;
  const store = new Map<string, ResilienceEntry>();

  const entryFor = (key: string, nowMs: number): ResilienceEntry => {
    const existing = store.get(key);
    if (existing) {
      store.delete(key);
      store.set(key, existing);
      return existing;
    }
    // Never discard an account while its cooldown is active (requests would resume against a throttling endpoint); the soft cap may be exceeded.
    if (store.size >= MAX_TRACKED_KEYS) {
      for (const [candidateKey, candidate] of store) {
        if (candidate.cooldownUntilMs <= nowMs) {
          store.delete(candidateKey);
          break;
        }
      }
    }
    const entry: ResilienceEntry = {
      lastGoodSnapshot: null,
      cooldownUntilMs: 0,
      detailOverride: null,
    };
    store.set(key, entry);
    return entry;
  };

  const detailFor = (entry: ResilienceEntry, nowMs: number): string =>
    (entry.detailOverride ?? options.detail)(
      Math.max(1, Math.ceil((entry.cooldownUntilMs - nowMs) / 60_000)),
    );

  // Last-good rides status "ok" so the UI keeps rendering limits; stale:true with the original updatedAt marks a re-served snapshot.
  const snapshotForCooldown = (
    entry: ResilienceEntry,
    nowMs: number,
  ): ServerProviderUsageSnapshot => {
    const lastGood = entry.lastGoodSnapshot;
    return lastGood
      ? { ...lastGood, status: "ok", detail: detailFor(entry, nowMs), stale: true }
      : errorSnapshot(options.provider, nowMs, options.source, detailFor(entry, nowMs));
  };

  return {
    serveDuringCooldown(key, nowMs) {
      const entry = store.get(key);
      if (!entry || nowMs >= entry.cooldownUntilMs) {
        return null;
      }
      return snapshotForCooldown(entry, nowMs);
    },
    rememberLastGood(key, snapshot, nowMs) {
      const entry = entryFor(key, nowMs);
      entry.lastGoodSnapshot = snapshot;
      entry.cooldownUntilMs = 0;
      entry.detailOverride = null;
    },
    enterCooldown(key, nowMs, retryAfterMs, detail) {
      const entry = entryFor(key, nowMs);
      const backoffMs = Math.min(
        Math.max(retryAfterMs ?? defaultCooldownMs, 0) || defaultCooldownMs,
        maxCooldownMs,
      );
      entry.cooldownUntilMs = nowMs + backoffMs;
      entry.detailOverride = detail ?? null;
      return snapshotForCooldown(entry, nowMs);
    },
    reset() {
      store.clear();
    },
  };
}
