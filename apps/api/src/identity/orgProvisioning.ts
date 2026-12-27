import { createIncrementalPruner } from "./incrementalPruner";
import { IdentityProviderError, type OrganizationRef } from "./interfaces";

const CACHE_TTL_MS = 60_000;

export type OrgProvisioningDeps = {
  listUserOrganizationMemberships(userId: string): Promise<OrganizationRef[]>;
  createOrganization(name: string): Promise<OrganizationRef>;
  createOrganizationMembership(orgId: string, userId: string): Promise<void>;
  now?: () => number;
};

type CacheEntry = {
  memberships: OrganizationRef[];
  fetchedAt: number;
};

const cache = new Map<string, CacheEntry>();
const pruner = createIncrementalPruner(
  cache,
  (entry, now) => now - entry.fetchedAt >= CACHE_TTL_MS,
);

/** Closes the creation race within one instance only; across instances the conflict recovery keeps it merely untidy. */
type ProvisioningFlight = { promise: Promise<OrganizationRef[]>; fresh: boolean };
const provisioningInFlight = new Map<string, ProvisioningFlight>();

export function clearOrgCache(): void {
  cache.clear();
  pruner.reset();
  provisioningInFlight.clear();
}

/** Memberships carry the org name, so a rename must evict every cached list mentioning orgId or members keep seeing the old name. */
export function invalidateOrgCacheForOrganization(orgId: string): void {
  for (const [userId, entry] of cache) {
    if (entry.memberships.some((membership) => membership.orgId === orgId)) {
      cache.delete(userId);
    }
  }
}

export function personalOrgName(email: string): string {
  return `Personal — ${email}`;
}

function isConflict(error: unknown): boolean {
  // 409 is the documented duplicate; 422 covers the provider answering an
  // already-satisfied membership as unprocessable rather than conflicting.
  return error instanceof IdentityProviderError && (error.status === 409 || error.status === 422);
}

async function readMemberships(
  deps: OrgProvisioningDeps,
  userId: string,
  clock: () => number,
): Promise<OrganizationRef[]> {
  pruner.prune(clock());
  const memberships = await deps.listUserOrganizationMemberships(userId);
  cache.set(userId, { memberships, fetchedAt: clock() });
  return memberships;
}

export async function listUserOrganizations(
  deps: OrgProvisioningDeps,
  userId: string,
  options?: { fresh?: boolean },
): Promise<OrganizationRef[]> {
  const clock = deps.now ?? Date.now;
  const cached = options?.fresh ? undefined : cache.get(userId);
  if (cached && clock() - cached.fetchedAt < CACHE_TTL_MS) return cached.memberships;
  return readMemberships(deps, userId, clock);
}

async function provisionPersonalOrg(
  deps: OrgProvisioningDeps,
  userId: string,
  email: string | (() => Promise<string>),
  clock: () => number,
): Promise<OrganizationRef[]> {
  const existing = await readMemberships(deps, userId, clock);
  if (existing.length > 0) return existing;

  const currentEmail = typeof email === "string" ? email : await email();
  const organization = await deps.createOrganization(personalOrgName(currentEmail));
  try {
    await deps.createOrganizationMembership(organization.orgId, userId);
  } catch (error) {
    if (!isConflict(error)) throw error;
    const afterRace = await readMemberships(deps, userId, clock);
    if (afterRace.length === 0) throw error;
    return afterRace;
  }

  return readMemberships(deps, userId, clock);
}

export async function ensurePersonalOrg(
  deps: OrgProvisioningDeps,
  userId: string,
  email: string | (() => Promise<string>),
  options?: {
    fresh?: boolean;
  },
): Promise<OrganizationRef[]> {
  const clock = deps.now ?? Date.now;

  const cached = options?.fresh ? undefined : cache.get(userId);
  if (cached && clock() - cached.fetchedAt < CACHE_TTL_MS) {
    return cached.memberships;
  }

  while (true) {
    const inFlight = provisioningInFlight.get(userId);
    if (!inFlight) break;
    if (!options?.fresh || inFlight.fresh) return inFlight.promise;
    // A fresh caller must not inherit a snapshot from a plain read begun before revocation;
    // settle that flight, then exactly one fresh waiter claims the next.
    await inFlight.promise.catch(() => undefined);
  }

  const pending = provisionPersonalOrg(deps, userId, email, clock);
  provisioningInFlight.set(userId, { promise: pending, fresh: options?.fresh === true });
  try {
    return await pending;
  } catch (error) {
    // The read before the failure cached "no organizations"; keeping it would suppress the retry that provisions properly.
    cache.delete(userId);
    throw error;
  } finally {
    if (provisioningInFlight.get(userId)?.promise === pending) {
      provisioningInFlight.delete(userId);
    }
  }
}
