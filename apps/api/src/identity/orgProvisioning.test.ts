import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearOrgCache,
  ensurePersonalOrg,
  invalidateOrgCacheForOrganization,
  personalOrgName,
  type OrgProvisioningDeps,
} from "./orgProvisioning";
import { IdentityProviderError, type OrganizationRef } from "./interfaces";

function makeDeps(overrides: Partial<OrgProvisioningDeps> = {}): OrgProvisioningDeps & {
  calls: string[];
} {
  const calls: string[] = [];
  const state: OrganizationRef[] = [];

  const defaults: OrgProvisioningDeps = {
    listUserOrganizationMemberships: () => Promise.resolve([...state]),
    createOrganization: (name: string) => {
      const organization = { orgId: `org_${state.length + 1}`, orgName: name };
      state.push(organization);
      return Promise.resolve(organization);
    },
    createOrganizationMembership: () => Promise.resolve(),
  };

  const resolved = { ...defaults, ...overrides };
  return {
    calls,
    ...(overrides.now ? { now: overrides.now } : {}),
    listUserOrganizationMemberships(userId: string) {
      calls.push(`list:${userId}`);
      return resolved.listUserOrganizationMemberships(userId);
    },
    createOrganization(name: string) {
      calls.push(`create:${name}`);
      return resolved.createOrganization(name);
    },
    createOrganizationMembership(orgId: string, userId: string) {
      calls.push(`member:${orgId}:${userId}`);
      return resolved.createOrganizationMembership(orgId, userId);
    },
  };
}

beforeEach(() => {
  clearOrgCache();
});

afterEach(() => {
  clearOrgCache();
});

describe("ensurePersonalOrg", () => {
  it("returns existing memberships without creating anything", async () => {
    const existing: OrganizationRef[] = [{ orgId: "org_a", orgName: "Acme" }];
    const deps = makeDeps({
      listUserOrganizationMemberships: () => Promise.resolve([...existing]),
    });

    await expect(ensurePersonalOrg(deps, "user_1", "ada@example.com")).resolves.toEqual(existing);
    expect(deps.calls.filter((call) => call.startsWith("create:"))).toEqual([]);
  });

  it("does not let a fresh authorization lookup reuse a stale in-flight read", async () => {
    const beforeRemoval: OrganizationRef[] = [{ orgId: "org_a", orgName: "Acme" }];
    let memberships = [...beforeRemoval];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let reads = 0;
    const deps = makeDeps({
      async listUserOrganizationMemberships() {
        reads += 1;
        const snapshot = [...memberships];
        if (reads === 1) await firstGate;
        return snapshot;
      },
      async createOrganization(name) {
        const organization = { orgId: "org_personal", orgName: name };
        memberships.push(organization);
        return organization;
      },
    });
    const ordinary = ensurePersonalOrg(deps, "user_1", "ada@example.com");
    await Promise.resolve();
    memberships = [];
    const firstFresh = ensurePersonalOrg(deps, "user_1", "ada@example.com", { fresh: true });
    const secondFresh = ensurePersonalOrg(deps, "user_1", "ada@example.com", { fresh: true });
    releaseFirst();
    await expect(ordinary).resolves.toEqual(beforeRemoval);
    const [a, b] = await Promise.all([firstFresh, secondFresh]);
    expect(a).toEqual(b);
    expect(deps.calls.filter((call) => call.startsWith("create:"))).toHaveLength(1);
    expect(reads).toBe(3);
  });

  it("provisions a personal organization for a user who has none", async () => {
    const deps = makeDeps();

    const memberships = await ensurePersonalOrg(deps, "user_1", "ada@example.com");

    expect(memberships).toEqual([{ orgId: "org_1", orgName: personalOrgName("ada@example.com") }]);
    expect(deps.calls).toEqual([
      "list:user_1",
      `create:${personalOrgName("ada@example.com")}`,
      "member:org_1:user_1",
      "list:user_1",
    ]);
  });

  it("recovers from a membership conflict by re-reading the list", async () => {
    const created: OrganizationRef[] = [];
    const deps = makeDeps({
      listUserOrganizationMemberships: () => Promise.resolve([...created]),
      createOrganization: (name: string) => Promise.resolve({ orgId: "org_race", orgName: name }),
      createOrganizationMembership: () => {
        created.push({ orgId: "org_winner", orgName: "Winner" });
        return Promise.reject(new IdentityProviderError(409, "Membership already exists"));
      },
    });

    await expect(ensurePersonalOrg(deps, "user_1", "ada@example.com")).resolves.toEqual([
      { orgId: "org_winner", orgName: "Winner" },
    ]);
  });

  it("rethrows a conflict when the re-read still finds no membership", async () => {
    const deps = makeDeps({
      listUserOrganizationMemberships: () => Promise.resolve([]),
      createOrganizationMembership: () =>
        Promise.reject(new IdentityProviderError(409, "Membership already exists")),
    });

    await expect(ensurePersonalOrg(deps, "user_1", "ada@example.com")).rejects.toMatchObject({
      status: 409,
    });
  });

  it("creates one organization when two requests for the same user race", async () => {
    const created: OrganizationRef[] = [];
    let release!: () => void;
    const listGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let listCount = 0;

    const deps = makeDeps({
      listUserOrganizationMemberships: async () => {
        listCount += 1;
        if (listCount === 1) await listGate;
        return [...created];
      },
      createOrganization: (name: string) => {
        const organization = { orgId: `org_${created.length + 1}`, orgName: name };
        created.push(organization);
        return Promise.resolve(organization);
      },
    });

    const first = ensurePersonalOrg(deps, "user_1", "ada@example.com");
    const second = ensurePersonalOrg(deps, "user_1", "ada@example.com");
    release();
    const [a, b] = await Promise.all([first, second]);

    expect(deps.calls.filter((call) => call.startsWith("create:"))).toHaveLength(1);
    expect(a).toEqual(b);
  });

  it("retries provisioning after a failed attempt settles", async () => {
    let attempt = 0;
    const deps = makeDeps({
      listUserOrganizationMemberships: () => Promise.resolve([]),
      createOrganization: (name: string) => {
        attempt += 1;
        if (attempt === 1) return Promise.reject(new IdentityProviderError(500, "WorkOS is down"));
        return Promise.resolve({ orgId: "org_second", orgName: name });
      },
    });

    await expect(ensurePersonalOrg(deps, "user_1", "ada@example.com")).rejects.toMatchObject({
      status: 500,
    });
    await ensurePersonalOrg(deps, "user_1", "ada@example.com");

    expect(attempt).toBe(2);
  });
});

describe("membership cache", () => {
  it("serves a repeat lookup from cache instead of calling WorkOS again", async () => {
    const deps = makeDeps({
      listUserOrganizationMemberships: (userId: string) => {
        return Promise.resolve([{ orgId: "org_a", orgName: `Acme ${userId}` }]);
      },
    });

    await ensurePersonalOrg(deps, "user_1", "ada@example.com");
    const listsAfterFirst = deps.calls.filter((call) => call.startsWith("list:")).length;
    await ensurePersonalOrg(deps, "user_1", "ada@example.com");

    expect(deps.calls.filter((call) => call.startsWith("list:"))).toHaveLength(listsAfterFirst);
  });

  it("caches per user rather than globally", async () => {
    const deps = makeDeps({
      listUserOrganizationMemberships: (userId: string) =>
        Promise.resolve([{ orgId: `org_${userId}`, orgName: userId }]),
    });

    await expect(ensurePersonalOrg(deps, "user_1", "a@example.com")).resolves.toEqual([
      { orgId: "org_user_1", orgName: "user_1" },
    ]);
    await expect(ensurePersonalOrg(deps, "user_2", "b@example.com")).resolves.toEqual([
      { orgId: "org_user_2", orgName: "user_2" },
    ]);
  });

  it("re-reads once the entry has aged past its TTL", async () => {
    let now = 1_000_000;
    const deps = makeDeps({
      listUserOrganizationMemberships: () => Promise.resolve([{ orgId: "org_a", orgName: "Acme" }]),
      now: () => now,
    });

    await ensurePersonalOrg(deps, "user_1", "ada@example.com");
    now += 61_000;
    await ensurePersonalOrg(deps, "user_1", "ada@example.com");

    expect(deps.calls.filter((call) => call.startsWith("list:"))).toHaveLength(2);
  });

  it("does not serve the pre-provision empty list from cache", async () => {
    const created: OrganizationRef[] = [];
    const deps = makeDeps({
      listUserOrganizationMemberships: () => Promise.resolve([...created]),
      createOrganization: (name: string) => {
        created.push({ orgId: "org_new", orgName: name });
        return Promise.resolve({ orgId: "org_new", orgName: name });
      },
    });

    await ensurePersonalOrg(deps, "user_1", "ada@example.com");

    await expect(ensurePersonalOrg(deps, "user_1", "ada@example.com")).resolves.toEqual([
      { orgId: "org_new", orgName: personalOrgName("ada@example.com") },
    ]);
  });

  it("drops expired entries of users who never return as later reads pass by", async () => {
    let now = 1_000_000;
    let scanned = 0;
    const deps = makeDeps({
      listUserOrganizationMemberships: (userId: string) =>
        Promise.resolve([
          {
            get orgId() {
              scanned += 1;
              return `org_${userId}`;
            },
            orgName: userId,
          },
        ]),
      now: () => now,
    });
    const cachedEntries = () => {
      scanned = 0;
      invalidateOrgCacheForOrganization("org_unrelated");
      return scanned;
    };
    const readFresh = async () => {
      for (let pass = 0; pass < 10; pass += 1)
        await ensurePersonalOrg(deps, "user_0", "ada@example.com", { fresh: true });
    };
    for (let index = 0; index < 40; index += 1)
      await ensurePersonalOrg(deps, `user_${index}`, "ada@example.com");

    now += 59_999;
    await readFresh();
    expect(cachedEntries()).toBe(40);
    const listed = deps.calls.length;
    await ensurePersonalOrg(deps, "user_39", "ada@example.com");
    expect(deps.calls).toHaveLength(listed);

    now += 1;
    await readFresh();
    expect(cachedEntries()).toBe(1);
  });

  it("clearOrgCache forces the next lookup back to WorkOS", async () => {
    const deps = makeDeps({
      listUserOrganizationMemberships: () => Promise.resolve([{ orgId: "org_a", orgName: "Acme" }]),
    });

    await ensurePersonalOrg(deps, "user_1", "ada@example.com");
    clearOrgCache();
    await ensurePersonalOrg(deps, "user_1", "ada@example.com");

    expect(deps.calls.filter((call) => call.startsWith("list:"))).toHaveLength(2);
  });
});
