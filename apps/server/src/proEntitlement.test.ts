// FILE: proEntitlement.test.ts
// Purpose: The Synara Pro decision: granted, none, signed out, offline within and past the
//          grace, invalid data, the per-authority record across a restart, and the account source.
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { AccountBillingStatus } from "@synara/contracts";
import { AccountApiError } from "@synara/shared/account";
import { afterEach, describe, expect, it, vi } from "vitest";

import { accountApiIssuer, SessionExpiredError, writeAccountCredentials } from "./accountAuth";
import {
  accountProBillingSource,
  billingStatusGrantsPro,
  createProEntitlementMonitor,
  decideProEntitlement,
  parseProEntitlementRecord,
  PRO_OFFLINE_GRACE_MS,
  proEntitlementRecordPath,
  type ProAccountIdentity,
  type ProBillingRead,
  type ProEntitlementRecord,
} from "./proEntitlement";

const HOUR = 60 * 60 * 1000;
const NOW = Date.parse("2026-11-28T12:00:00.000Z");
const ISSUER = "https://account.example.test";
const ALICE: ProAccountIdentity = {
  apiIssuer: ISSUER,
  userId: "user-alice",
  organizationId: "org-a",
};
const BOB: ProAccountIdentity = { apiIssuer: ISSUER, userId: "user-bob", organizationId: "org-b" };

const status = (overrides: Partial<AccountBillingStatus> = {}): AccountBillingStatus => ({
  provider: "polar",
  environment: "production",
  available: true,
  access: "granted",
  subscriptionStatus: "active",
  validUntil: new Date(NOW + 30 * 24 * HOUR).toISOString(),
  cancelAtPeriodEnd: false,
  checkedAt: new Date(NOW).toISOString(),
  canCheckout: false,
  canManage: true,
  plans: [],
  ...overrides,
});

const record = (overrides: Partial<ProEntitlementRecord> = {}): ProEntitlementRecord => ({
  version: 1,
  ...ALICE,
  access: "granted",
  validUntil: new Date(NOW + 24 * HOUR).toISOString(),
  checkedAt: NOW,
  ...overrides,
});

const directories: string[] = [];
const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(stops.splice(0).map((stop) => stop()));
  await Promise.all(
    directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })),
  );
});

async function tempDir() {
  const directory = await mkdtemp(path.join(tmpdir(), "synara-pro-"));
  directories.push(directory);
  return directory;
}

/** A monitor over a scripted billing service and a movable clock. */
async function monitorFor(input: {
  stateDir: string;
  identity?: ProAccountIdentity | null;
  read: () => Promise<ProBillingRead>;
  clock?: { now: number };
}) {
  const clock = input.clock ?? { now: NOW };
  const onChange = vi.fn();
  const monitor = createProEntitlementMonitor({
    stateDir: input.stateDir,
    readIdentity: async () => (input.identity === undefined ? ALICE : input.identity),
    readBillingStatus: input.read,
    now: () => clock.now,
    pollIntervalMs: 60 * 60 * 1000,
    onChange,
  });
  stops.push(() => monitor.stop());
  await monitor.start();
  await monitor.refresh();
  return { monitor, clock, onChange };
}

describe("decideProEntitlement", () => {
  it("grants a confirmed subscription and keeps it through the offline grace", () => {
    expect(decideProEntitlement({ identity: ALICE, record: record(), now: NOW })).toEqual({
      pro: true,
      reason: "pro",
      validUntil: record().validUntil,
    });
    const periodEnd = Date.parse(record().validUntil!);
    // Past the paid period but within the 72 h grace: still Pro.
    expect(
      decideProEntitlement({ identity: ALICE, record: record(), now: periodEnd + 71 * HOUR }).pro,
    ).toBe(true);
    expect(
      decideProEntitlement({ identity: ALICE, record: record(), now: periodEnd + 72 * HOUR }),
    ).toMatchObject({ pro: false, reason: "expired" });
    expect(PRO_OFFLINE_GRACE_MS).toBe(72 * HOUR);
  });

  it("counts the grace from the check when the service named no period end", () => {
    const pastDue = record({ validUntil: null });
    expect(
      decideProEntitlement({ identity: ALICE, record: pastDue, now: NOW + 71 * HOUR }).pro,
    ).toBe(true);
    expect(
      decideProEntitlement({ identity: ALICE, record: pastDue, now: NOW + 73 * HOUR }).reason,
    ).toBe("expired");
  });

  it("locks when signed out, not subscribed, for another account, or with an untrusted clock", () => {
    expect(decideProEntitlement({ identity: null, record: record(), now: NOW }).reason).toBe(
      "signed-out",
    );
    expect(
      decideProEntitlement({ identity: ALICE, record: record({ access: "none" }), now: NOW }),
    ).toMatchObject({ pro: false, reason: "not-subscribed" });
    expect(decideProEntitlement({ identity: BOB, record: record(), now: NOW }).reason).toBe(
      "unverified",
    );
    expect(decideProEntitlement({ identity: ALICE, record: null, now: NOW }).reason).toBe(
      "unverified",
    );
    // The clock moved back well before the confirmation: no grant from it.
    expect(
      decideProEntitlement({ identity: ALICE, record: record(), now: NOW - 6 * 60_000 }).pro,
    ).toBe(false);
    expect(
      decideProEntitlement({
        identity: ALICE,
        record: record({ validUntil: "not a date" }),
        now: NOW,
      }).pro,
    ).toBe(false);
  });

  it("grants only a valid, available, granted billing answer", () => {
    expect(billingStatusGrantsPro(status())).toBe(true);
    expect(billingStatusGrantsPro(status({ access: "none" }))).toBe(false);
    expect(billingStatusGrantsPro(status({ available: false }))).toBe(false);
    expect(billingStatusGrantsPro(status({ validUntil: "soon" }))).toBe(false);
    expect(billingStatusGrantsPro(status({ validUntil: null }))).toBe(true);
  });

  it("reads a persisted record strictly", () => {
    expect(parseProEntitlementRecord(JSON.stringify(record()))).toEqual(record());
    expect(parseProEntitlementRecord("{not json")).toBeNull();
    expect(parseProEntitlementRecord(JSON.stringify({ ...record(), version: 2 }))).toBeNull();
    expect(parseProEntitlementRecord(JSON.stringify({ ...record(), access: "yes" }))).toBeNull();
    expect(parseProEntitlementRecord(JSON.stringify({ ...record(), userId: "" }))).toBeNull();
    expect(parseProEntitlementRecord(JSON.stringify({ ...record(), checkedAt: "now" }))).toBeNull();
    expect(
      parseProEntitlementRecord(JSON.stringify({ ...record(), validUntil: "tomorrow" })),
    ).toBeNull();
  });
});

describe("createProEntitlementMonitor", () => {
  it("grants on a confirmed subscription and persists it for the account's authority", async () => {
    const stateDir = await tempDir();
    const { monitor, onChange } = await monitorFor({
      stateDir,
      read: async () => ({ kind: "status", identity: ALICE, status: status() }),
    });
    expect(monitor.current()).toMatchObject({ pro: true, reason: "pro" });
    expect(onChange).toHaveBeenCalled();
    const saved = parseProEntitlementRecord(
      await readFile(proEntitlementRecordPath(stateDir, ISSUER), "utf8"),
    );
    expect(saved).toMatchObject({ ...ALICE, access: "granted", checkedAt: NOW });
  });

  it("lets a reader wait for a billing read in flight without starting one", async () => {
    let reads = 0;
    let holdNext = false;
    let answer: ((read: ProBillingRead) => void) | undefined;
    const { monitor } = await monitorFor({
      stateDir: await tempDir(),
      read: () => {
        reads += 1;
        if (!holdNext) {
          return Promise.resolve({ kind: "status", identity: ALICE, status: status() });
        }
        return new Promise<ProBillingRead>((resolve) => {
          answer = resolve;
        });
      },
    });
    const before = reads;
    await monitor.settled?.();
    expect(reads).toBe(before);
    holdNext = true;
    void monitor.refresh();
    let settled = false;
    const waiting = monitor.settled?.().then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(settled).toBe(false);
    answer?.({ kind: "status", identity: ALICE, status: status({ access: "none" }) });
    await waiting;
    expect(monitor.current()).toMatchObject({ pro: false });
  });

  it("locks without a subscription, when signed out, and on a refusal from the service", async () => {
    const none = await monitorFor({
      stateDir: await tempDir(),
      read: async () => ({ kind: "status", identity: ALICE, status: status({ access: "none" }) }),
    });
    expect(none.monitor.current()).toMatchObject({ pro: false, reason: "not-subscribed" });

    const signedOut = await monitorFor({
      stateDir: await tempDir(),
      identity: null,
      read: async () => ({ kind: "signed-out" }),
    });
    expect(signedOut.monitor.current()).toMatchObject({ pro: false, reason: "signed-out" });

    const refused = await monitorFor({
      stateDir: await tempDir(),
      read: async () => ({ kind: "refused", identity: ALICE }),
    });
    expect(refused.monitor.current()).toMatchObject({ pro: false, reason: "unverified" });
  });

  it("keeps a non-renewing grant through an unavailable response without extending it, then honors revocation", async () => {
    const stateDir = await tempDir();
    const validUntil = new Date(NOW + HOUR).toISOString();
    let answer = status({ cancelAtPeriodEnd: true, validUntil });
    const { monitor, clock } = await monitorFor({
      stateDir,
      read: async () => ({ kind: "status", identity: ALICE, status: answer }),
    });
    const file = proEntitlementRecordPath(stateDir, ISSUER);
    const original = await readFile(file, "utf8");
    clock.now += HOUR / 2;
    answer = status({ available: false, access: "none", validUntil: null });
    await monitor.refresh();
    expect(monitor.current()).toMatchObject({ pro: true, validUntil });
    expect(await readFile(file, "utf8")).toBe(original);
    answer = status({ access: "none", validUntil });
    await monitor.refresh();
    expect(monitor.current().reason).toBe("not-subscribed");
    expect(parseProEntitlementRecord(await readFile(file, "utf8"))?.access).toBe("none");
  });

  it("retries an inconclusive first check automatically and stops retrying after success", async () => {
    const stateDir = await tempDir();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const read = vi
        .fn<() => Promise<ProBillingRead>>()
        .mockResolvedValueOnce({
          kind: "status",
          identity: ALICE,
          status: status({ available: false, access: "none" }),
        })
        .mockResolvedValue({ kind: "status", identity: ALICE, status: status() });
      const monitor = createProEntitlementMonitor({
        stateDir,
        readIdentity: async () => ALICE,
        readBillingStatus: read,
        now: () => NOW,
      });
      stops.push(() => monitor.stop());
      await monitor.start();
      await monitor.settled?.();
      expect(monitor.current().reason).toBe("unverified");
      await vi.advanceTimersByTimeAsync(6000);
      await monitor.settled?.();
      expect(monitor.current().pro).toBe(true);
      await vi.advanceTimersByTimeAsync(60000);
      expect(read).toHaveBeenCalledTimes(2);
      await monitor.stop();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("never grants on invalid billing data", async () => {
    for (const answer of [
      status({ available: false }),
      status({ validUntil: "next month" }),
      status({ access: "none", validUntil: null }),
    ]) {
      const { monitor } = await monitorFor({
        stateDir: await tempDir(),
        read: async () => ({ kind: "status", identity: ALICE, status: answer }),
      });
      expect(monitor.current().pro, JSON.stringify(answer)).toBe(false);
    }
  });

  it("keeps a confirmed subscription offline until its period end plus the grace, then locks", async () => {
    let online = true;
    const validUntil = new Date(NOW + 2 * HOUR).toISOString();
    const { monitor, clock, onChange } = await monitorFor({
      stateDir: await tempDir(),
      read: async () => {
        if (!online) throw new TypeError("fetch failed");
        return { kind: "status", identity: ALICE, status: status({ validUntil }) };
      },
    });
    expect(monitor.current().pro).toBe(true);
    online = false;
    clock.now = Date.parse(validUntil) + 71 * HOUR;
    await monitor.refresh();
    expect(monitor.current()).toMatchObject({ pro: true, reason: "pro" });
    clock.now = Date.parse(validUntil) + 72 * HOUR;
    // Gates read the decision live, before any refresh.
    expect(monitor.current()).toMatchObject({ pro: false, reason: "expired" });
    onChange.mockClear();
    await monitor.refresh();
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("honours the persisted grace across a restart while offline, only for the same account", async () => {
    const stateDir = await tempDir();
    await monitorFor({
      stateDir,
      read: async () => ({ kind: "status", identity: ALICE, status: status({ validUntil: null }) }),
    });
    const offline = async (): Promise<ProBillingRead> => {
      throw new AccountApiError({ code: "internal_error", status: 503, message: "unavailable" });
    };

    const restarted = await monitorFor({
      stateDir,
      read: offline,
      clock: { now: NOW + 70 * HOUR },
    });
    expect(restarted.monitor.current()).toMatchObject({ pro: true, reason: "pro" });

    const tooLate = await monitorFor({ stateDir, read: offline, clock: { now: NOW + 73 * HOUR } });
    expect(tooLate.monitor.current()).toMatchObject({ pro: false, reason: "expired" });

    const otherAccount = await monitorFor({ stateDir, identity: BOB, read: offline });
    expect(otherAccount.monitor.current()).toMatchObject({ pro: false, reason: "unverified" });

    const signedOut = await monitorFor({ stateDir, identity: null, read: offline });
    expect(signedOut.monitor.current()).toMatchObject({ pro: false, reason: "signed-out" });
  });

  it("never grants from a corrupt record on disk", async () => {
    const stateDir = await tempDir();
    await writeFile(
      proEntitlementRecordPath(stateDir, ISSUER),
      JSON.stringify({ ...record(), access: "granted", version: "1" }),
    );
    const { monitor } = await monitorFor({
      stateDir,
      read: async () => {
        throw new TypeError("fetch failed");
      },
    });
    expect(monitor.current()).toMatchObject({ pro: false, reason: "unverified" });
  });

  it("locks at sign-out at once, even while a read for the old account is in flight", async () => {
    let release: (read: ProBillingRead) => void = () => {};
    let calls = 0;
    const onChange = vi.fn();
    const stateDir = await tempDir();
    const monitor = createProEntitlementMonitor({
      stateDir,
      readIdentity: async () => ALICE,
      readBillingStatus: () => {
        calls += 1;
        if (calls === 1)
          return Promise.resolve({ kind: "status", identity: ALICE, status: status() });
        if (calls === 2) return new Promise<ProBillingRead>((resolve) => (release = resolve));
        return Promise.resolve({ kind: "signed-out" });
      },
      now: () => NOW,
      onChange,
    });
    stops.push(() => monitor.stop());
    await monitor.start();
    // The first read (granted) has settled and been saved.
    await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    expect(monitor.current().pro).toBe(true);
    const pending = monitor.refresh();
    await vi.waitFor(() => expect(calls).toBe(2));
    monitor.signedOut();
    expect(monitor.current()).toMatchObject({ pro: false, reason: "signed-out" });
    monitor.refresh();
    release({ kind: "status", identity: ALICE, status: status() });
    await pending;
    expect(monitor.current()).toMatchObject({ pro: false, reason: "signed-out" });
    expect(calls).toBe(3);
  });

  it("re-reads the subscription when Settings sees a different answer", async () => {
    let answer = status({ access: "none" });
    const read = vi.fn(
      async (): Promise<ProBillingRead> => ({
        kind: "status",
        identity: ALICE,
        status: answer,
      }),
    );
    const { monitor } = await monitorFor({ stateDir: await tempDir(), read });
    expect(monitor.current().pro).toBe(false);
    const calls = read.mock.calls.length;
    monitor.observe(status({ access: "none" }));
    expect(read.mock.calls.length).toBe(calls);
    answer = status();
    monitor.observe(status());
    await vi.waitFor(() => expect(monitor.current().pro).toBe(true));
    expect(read.mock.calls.length).toBe(calls + 1);
  });
});

describe("accountProBillingSource", () => {
  async function signedIn(userId = "user-alice") {
    const baseDir = await tempDir();
    await writeAccountCredentials(baseDir, {
      accountUrl: ISSUER,
      workosClientId: "client",
      workosApiUrl: "https://api.workos.test",
      organizationId: "org-a",
      userId,
      accessToken: "access",
      refreshToken: "refresh",
    });
    return baseDir;
  }

  it("reads the signed-in identity and requests only its current entitlement", async () => {
    const baseDir = await signedIn();
    const billingStatus = vi.fn(async () => status());
    const source = accountProBillingSource({
      baseDir,
      session: { billingStatus },
    });
    const identity = {
      apiIssuer: accountApiIssuer(ISSUER),
      userId: "user-alice",
      organizationId: "org-a",
    };
    expect(await source.readIdentity()).toEqual(identity);
    expect(await source.readBillingStatus()).toEqual({
      kind: "status",
      identity,
      status: status(),
    });
    expect(billingStatus).toHaveBeenCalledExactlyOnceWith("entitlement");
  });

  it("classifies sign-out, refusals and outages", async () => {
    const signedOutDir = await tempDir();
    const never = vi.fn(async () => status());
    expect(
      await accountProBillingSource({
        baseDir: signedOutDir,
        session: { billingStatus: never },
      }).readBillingStatus(),
    ).toEqual({ kind: "signed-out" });
    expect(never).not.toHaveBeenCalled();

    const baseDir = await signedIn();
    const failing = (error: unknown) =>
      accountProBillingSource({
        baseDir,
        session: {
          billingStatus: async () => {
            throw error;
          },
        },
      }).readBillingStatus();
    expect(await failing(new SessionExpiredError())).toEqual({ kind: "signed-out" });
    expect(
      await failing(
        new AccountApiError({ code: "billing_unavailable", status: 404, message: "missing" }),
      ),
    ).toMatchObject({ kind: "refused" });
    await expect(
      failing(new AccountApiError({ code: "rate_limited", status: 429, message: "slow down" })),
    ).rejects.toThrow();
    await expect(failing(new TypeError("fetch failed"))).rejects.toThrow();
  });

  it("refuses an answer when the account changed during the read", async () => {
    const baseDir = await signedIn();
    const source = accountProBillingSource({
      baseDir,
      session: {
        billingStatus: async () => {
          await writeAccountCredentials(baseDir, {
            accountUrl: ISSUER,
            workosClientId: "client",
            workosApiUrl: "https://api.workos.test",
            organizationId: "org-a",
            userId: "user-bob",
            accessToken: "access",
            refreshToken: "refresh",
          });
          return status();
        },
      },
    });
    await expect(source.readBillingStatus()).rejects.toThrow(/account changed/);
    // Nothing was written for the wrong account.
    expect((await readdir(baseDir)).some((name) => name.startsWith("pro-entitlement-"))).toBe(
      false,
    );
  });
});
