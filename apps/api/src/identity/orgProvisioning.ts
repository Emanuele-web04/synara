import { IdentityProviderError, type OrganizationRef } from "./interfaces";

const CACHE_TTL_MS = 60_000;

/**
 * The provider surface this module needs, as functions rather than the whole
 * client: it makes the three calls it depends on obvious, and lets tests stage
 * a race without standing up HTTP.
 */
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

/**
 * Provisioning runs in flight per user, so concurrent org-less requests from
 * one user share a single attempt rather than each creating an organization.
 * The provider only refuses a duplicate *membership*, never a duplicate
 * organization, so without this the loser of the race leaves a stray empty
 * workspace behind and the user sees two.
 *
 * Known accepted limitation, alongside the cache being per process: this
 * closes the window within one instance only. Two instances can still both
 * create, and the conflict recovery below is what keeps that merely untidy
 * rather than broken. V1 runs single-instance; a durable claim (a unique row
 * keyed by user id) is what a multi-instance deployment would need.
 */
type ProvisioningFlight = { promise: Promise<OrganizationRef[]>; fresh: boolean };
const provisioningInFlight = new Map<string, ProvisioningFlight>();

export function clearOrgCache(): void {
  cache.clear();
  provisioningInFlight.clear();
}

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
  return error instanceof IdentityProviderError && (error.status === 409 || error.status === 422);
}

async function readMemberships(
  deps: OrgProvisioningDeps,
  userId: string,
  clock: () => number,
): Promise<OrganizationRef[]> {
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

  // Re-read rather than returning the organization just created: the provider is the
  // authority on membership, and a create that somehow did not take must not
  // be reported as one that did.
  return readMemberships(deps, userId, clock);
}

/**
 * The organizations `userId` belongs to, creating a personal one if they
 * belong to none. Every user therefore has a workspace from their first
 * sign-in, and a team later is the same organization with more members — no
 * migration, and no separate "personal account" concept to unpick.
 *
 * Concurrent org-less requests from one user share a single provisioning
 * attempt, so they cannot each create an organization. Across instances the
 * race is still possible; the provider refuses the loser's membership with a
 * conflict, which is treated as success-by-someone-else — the list is re-read
 * and whatever is actually there is returned. The cost of that race is a stray
 * empty organization, not a failed request.
 */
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
    await inFlight.promise.catch(() => undefined);
  }

  const pending = provisionPersonalOrg(deps, userId, email, clock);
  provisioningInFlight.set(userId, { promise: pending, fresh: options?.fresh === true });
  try {
    return await pending;
  } catch (error) {
    cache.delete(userId);
    throw error;
  } finally {
    // Evicted on failure as well as success: a single failed attempt must not
    // become the permanent answer for this user.
    if (provisioningInFlight.get(userId)?.promise === pending) {
      provisioningInFlight.delete(userId);
    }
  }
}
