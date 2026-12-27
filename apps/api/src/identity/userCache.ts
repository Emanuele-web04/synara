import { createIncrementalPruner } from "./incrementalPruner";
import { IdentityProviderError, type IdentityUser } from "./interfaces";

const CACHE_TTL_MS = 60_000;

/** Ten minutes covers a provider incident of a few minutes plus two rounds of the 5-minute idle poll; fresh callers are never served from here. */
const STALE_IF_ERROR_MS = 10 * 60_000;

export type UserCacheDeps = {
  getUser(userId: string): Promise<IdentityUser>;
  now?: () => number;
};

type CacheEntry = {
  user: IdentityUser;
  fetchedAt: number;
};

const cache = new Map<string, CacheEntry>();

type UserLookups = {
  started: number;
  applied: number;
  active: number;
  latest: Promise<IdentityUser> | undefined;
};

const inFlight = new Map<string, UserLookups>();

function isWithin(entry: CacheEntry, now: number, maxAgeMs: number): boolean {
  const age = now - entry.fetchedAt;
  return age >= 0 && age < maxAgeMs;
}

const pruner = createIncrementalPruner(
  cache,
  (entry, now) => !isWithin(entry, now, STALE_IF_ERROR_MS),
);

export function clearUserCache(): void {
  cache.clear();
  inFlight.clear();
  pruner.reset();
}

export function invalidateUserCache(userId: string): void {
  cache.delete(userId);
  inFlight.delete(userId);
}

export function userCacheSize(): number {
  return cache.size;
}

async function startLookup(
  deps: UserCacheDeps,
  userId: string,
  clock: () => number,
): Promise<IdentityUser> {
  const lookups = inFlight.get(userId) ?? { started: 0, applied: 0, active: 0, latest: undefined };
  inFlight.set(userId, lookups);
  const order = ++lookups.started;
  lookups.active += 1;
  // A transient failure leaves older successes eligible, but a newer profile or 404 supersedes them.
  const canApply = () => inFlight.get(userId) === lookups && order > lookups.applied;
  try {
    lookups.latest = deps.getUser(userId);
    const user = await lookups.latest;
    if (canApply()) {
      lookups.applied = order;
      cache.set(userId, { user, fetchedAt: clock() });
    }
    return user;
  } catch (error) {
    if (error instanceof IdentityProviderError && error.status === 404 && canApply()) {
      lookups.applied = order;
      cache.delete(userId);
    }
    throw error;
  } finally {
    if (lookups.started === order) lookups.latest = undefined;
    lookups.active -= 1;
    if (lookups.active === 0 && inFlight.get(userId) === lookups) inFlight.delete(userId);
  }
}

export async function getCachedUser(
  deps: UserCacheDeps,
  userId: string,
  options?: { fresh?: boolean },
): Promise<IdentityUser> {
  const clock = deps.now ?? Date.now;
  pruner.prune(clock());

  if (options?.fresh) return startLookup(deps, userId, clock);

  const cached = cache.get(userId);
  if (cached && isWithin(cached, clock(), CACHE_TTL_MS)) return cached.user;

  try {
    return await (inFlight.get(userId)?.latest ?? startLookup(deps, userId, clock));
  } catch (error) {
    if (error instanceof IdentityProviderError && error.status === 404) throw error;
    // Read again: the 404 of a concurrent lookup, or an invalidation, may have
    // dropped the entry while this one was in flight.
    const stale = cache.get(userId);
    if (stale && isWithin(stale, clock(), STALE_IF_ERROR_MS)) return stale.user;
    throw error;
  }
}
