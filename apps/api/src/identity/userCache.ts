import { IdentityProviderError, type IdentityUser } from "./interfaces";

const CACHE_TTL_MS = 60_000;

/** Ten minutes covers a provider incident of a few minutes plus two rounds of the 5-minute idle poll; fresh callers are never served from here. */
const STALE_IF_ERROR_MS = 10 * 60_000;

/** Each lookup examines at most this many entries for expiry; no timer, so nothing keeps the process alive. */
const PRUNE_BATCH = 8;

export type UserCacheDeps = {
  getUser(userId: string): Promise<IdentityUser>;
  now?: () => number;
};

type CacheEntry = {
  user: IdentityUser;
  fetchedAt: number;
};

const cache = new Map<string, CacheEntry>();

/** A fresh caller makes its own call so it cannot inherit an answer the provider produced before its request arrived. */
const inFlight = new Map<string, Promise<IdentityUser>>();

/** Bumped on deliberate drops so a lookup that began earlier cannot write a deleted user back into the cache. */
let generation = 0;

let pruneCursor: Iterator<[string, CacheEntry]> | undefined;

function isWithin(entry: CacheEntry, now: number, maxAgeMs: number): boolean {
  const age = now - entry.fetchedAt;
  return age >= 0 && age < maxAgeMs;
}

function pruneSome(now: number): void {
  pruneCursor ??= cache.entries();
  for (let step = 0; step < PRUNE_BATCH; step += 1) {
    const next = pruneCursor.next();
    if (next.done) {
      pruneCursor = undefined;
      return;
    }
    const [userId, entry] = next.value;
    if (!isWithin(entry, now, STALE_IF_ERROR_MS)) cache.delete(userId);
  }
}

export function clearUserCache(): void {
  cache.clear();
  inFlight.clear();
  pruneCursor = undefined;
  generation += 1;
}

export function invalidateUserCache(userId: string): void {
  cache.delete(userId);
  inFlight.delete(userId);
  generation += 1;
}

export function userCacheSize(): number {
  return cache.size;
}

async function lookUp(deps: UserCacheDeps, userId: string, clock: () => number) {
  const startedIn = generation;
  let user: IdentityUser;
  try {
    user = await deps.getUser(userId);
  } catch (error) {
    if (error instanceof IdentityProviderError && error.status === 404) invalidateUserCache(userId);
    throw error;
  }
  if (startedIn === generation) cache.set(userId, { user, fetchedAt: clock() });
  return user;
}

function startLookup(
  deps: UserCacheDeps,
  userId: string,
  clock: () => number,
): Promise<IdentityUser> {
  const pending = lookUp(deps, userId, clock);
  if (!inFlight.has(userId)) {
    inFlight.set(userId, pending);
    const release = () => {
      if (inFlight.get(userId) === pending) inFlight.delete(userId);
    };
    pending.then(release, release);
  }
  return pending;
}

export async function getCachedUser(
  deps: UserCacheDeps,
  userId: string,
  options?: { fresh?: boolean },
): Promise<IdentityUser> {
  const clock = deps.now ?? Date.now;
  pruneSome(clock());

  if (options?.fresh) return startLookup(deps, userId, clock);

  const cached = cache.get(userId);
  if (cached && isWithin(cached, clock(), CACHE_TTL_MS)) return cached.user;

  try {
    return await (inFlight.get(userId) ?? startLookup(deps, userId, clock));
  } catch (error) {
    if (error instanceof IdentityProviderError && error.status === 404) throw error;
    // Read again: the 404 of a concurrent lookup, or an invalidation, may have
    // dropped the entry while this one was in flight.
    const stale = cache.get(userId);
    if (stale && isWithin(stale, clock(), STALE_IF_ERROR_MS)) return stale.user;
    throw error;
  }
}
