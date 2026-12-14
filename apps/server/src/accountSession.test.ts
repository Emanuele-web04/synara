import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

import { EnvironmentId, type AccountMe, type SaveInboxRecapRequest } from "@synara/contracts";
import {
  AccountApiError,
  createAccountClient,
  OrganizationRequiredError,
  type AccountClient,
} from "@synara/shared/account";

import {
  accountCredentialsPath,
  readAccountFile,
  WorkspaceAccessChangedError,
  writeAccountCredentials,
} from "./accountAuth.ts";
import { createAccountSession } from "./accountSession.ts";
import { registerAccountUsageReporterNudge } from "./accountUsageReporterRegistry.ts";
import { registerRemoteAccessGrantedWake } from "./hostConnectivitySignals.ts";
import type { AccountBillingStatus } from "@synara/contracts";
import { SYNARA_PRODUCTION_BUNDLE_ID } from "@synara/shared/desktopIdentity";
import { HOST_USAGE_POLICY_FILE } from "@synara/shared/hostUsage";
import { generateAndPersistHostIdentity, readHostIdentity } from "./hostIdentity";
import { importSPKI, jwtVerify } from "jose";

import { isServerBetaFeatureEnabled } from "./betaFeatureGate";
vi.mock("./betaFeatureGate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./betaFeatureGate")>()),
  isServerBetaFeatureEnabled: vi.fn(() => true),
}));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.mocked(isServerBetaFeatureEnabled).mockReturnValue(true);
});

const temporaryDirectories: string[] = [];

function makeBaseDir(): string {
  const value = fs.mkdtempSync(path.join(os.tmpdir(), "synara-account-session-test-"));
  temporaryDirectories.push(value);
  return value;
}

afterAll(() => {
  for (const directory of temporaryDirectories) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

const ACCOUNT_URL = "https://accounts.example.com";
const CLIENT_ID = "client_01ABC";
const WORKOS_API_URL = "https://api.workos.example";
const ORGANIZATION = { id: "org_1", name: "Personal — ada@example.com" };

it("honors desktop telemetry opt-out even when the enabled policy file remains", async () => {
  const baseDir = makeBaseDir();
  await writeAccountCredentials(baseDir, credentials({ userId: "user_1" }));
  const directory = path.join(baseDir, "product-analytics");
  await fs.promises.mkdir(directory);
  await fs.promises.writeFile(
    path.join(directory, HOST_USAGE_POLICY_FILE),
    JSON.stringify({ enabled: true, policyId: "policy" }),
  );
  const preference = path.join(directory, "consent.json");
  const recordOpening = vi.fn(async (_token: string) => {});
  const session = sessionFor(baseDir, makeClient({ recordOpening }));
  await fs.promises.writeFile(preference, JSON.stringify({ enabled: false }));
  await session.recordOpening();
  expect(recordOpening).not.toHaveBeenCalled();
  await fs.promises.writeFile(preference, JSON.stringify({ enabled: true }));
  await session.recordOpening();
  expect(recordOpening).toHaveBeenCalledExactlyOnceWith("access-1");
});

describe("billing account scope", () => {
  const billing: AccountBillingStatus = {
    provider: "polar",
    environment: "sandbox",
    available: false,
    access: "none",
    subscriptionStatus: null,
    validUntil: null,
    cancelAtPeriodEnd: false,
    checkedAt: null,
    plans: [],
    canCheckout: false,
    canManage: false,
  };

  it.each([undefined, "entitlement"] as const)(
    "does not return a billing response after an account switch (view=%s)",
    async (view) => {
      const baseDir = makeBaseDir();
      await writeAccountCredentials(baseDir, credentials({ userId: "user_1" }));
      const client = makeClient({
        billingStatus: async (_token, requestedView) => {
          expect(requestedView).toBe(view);
          await writeAccountCredentials(
            baseDir,
            credentials({ userId: "user_2", accessToken: "access-2", refreshToken: "refresh-2" }),
          );
          return billing;
        },
      });
      await expect(
        createAccountSession({ baseDir, accountUrl: ACCOUNT_URL, client }).billingStatus(view),
      ).rejects.toBeInstanceOf(WorkspaceAccessChangedError);
      expect((await readAccountFile(baseDir))?.userId).toBe("user_2");
    },
  );

  it("lifts a registration refusal when access becomes granted, not on every granted read", async () => {
    vi.stubEnv("SYNARA_REMOTE_CONNECTIONS", "1");
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials({ userId: "user_1" }));
    const registerDevice = vi.fn(() =>
      Promise.reject(
        new AccountApiError({ code: "not_host_owner", status: 403, message: "Refused" }),
      ),
    );
    const session = createAccountSession({
      baseDir,
      accountUrl: ACCOUNT_URL,
      client: makeClient({
        me: async () => meResponse(),
        registerDevice,
        startHostLink: accountServiceUnavailable,
        billingStatus: async () => ({ ...billing, access: "granted" as const }),
      }),
    });
    await session.status();
    expect(registerDevice).toHaveBeenCalledOnce();

    await session.billingStatus();
    await session.status();
    expect(registerDevice).toHaveBeenCalledTimes(2);

    // Still granted, still refused for another reason: the backoff holds.
    await session.billingStatus();
    await session.status();
    expect(registerDevice).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["granted", 1],
    ["none", 0],
  ] as const)(
    "lets a refused host retry only when a billing read says %s access",
    async (access, wakes) => {
      const baseDir = makeBaseDir();
      await writeAccountCredentials(baseDir, credentials({ userId: "user_1" }));
      const wake = vi.fn();
      registerRemoteAccessGrantedWake(wake);
      try {
        const client = makeClient({ billingStatus: async () => ({ ...billing, access }) });
        await expect(
          createAccountSession({ baseDir, accountUrl: ACCOUNT_URL, client }).billingStatus(),
        ).resolves.toMatchObject({ access });
        expect(wake).toHaveBeenCalledTimes(wakes);
      } finally {
        registerRemoteAccessGrantedWake(undefined);
      }
    },
  );

  it.each([
    { change: "host enrollment", userId: "user_1", linkHost: true },
    { change: "legacy user backfill", userId: undefined, linkHost: false },
  ])("opens checkout across token renewal and $change", async ({ userId, linkHost }) => {
    const baseDir = makeBaseDir();
    const stored = credentials({ userId });
    await writeAccountCredentials(baseDir, stored);
    const redirect = {
      environment: "sandbox" as const,
      url: "https://sandbox.polar.sh/checkout/test",
    };
    const client = makeClient({
      async billingCheckout(token) {
        if (token === "access-1") {
          // Enrollment completes while checkout is waiting for its first response.
          if (linkHost) await writeAccountCredentials(baseDir, { ...stored, ...linkedHostFields });
          throw new AccountApiError({ code: "unauthorized", status: 401, message: "Expired" });
        }
        expect(token).toBe("access-2");
        return redirect;
      },
      refreshAccessToken: async () => ({
        accessToken: "access-2",
        refreshToken: "refresh-2",
        user: { id: "user_1", email: "ada@example.com" },
      }),
    });

    await expect(
      sessionFor(baseDir, client).billingCheckout({ interval: "year" }),
    ).resolves.toEqual(redirect);
  });
});

function unimplemented(name: string) {
  return () => Promise.reject(new Error(`${name} should not be called`));
}

function makeClient(overrides: Partial<AccountClient>): AccountClient {
  return {
    instance: () =>
      Promise.resolve({
        version: "0.6.4",
        authMode: "workos" as const,
        clientId: CLIENT_ID,
        workosApiUrl: WORKOS_API_URL,
      }),
    sendOtp: unimplemented("sendOtp"),
    authenticateOtp: unimplemented("authenticateOtp"),
    me: unimplemented("me"),
    updateProfile: unimplemented("updateProfile"),
    uploadAvatar: unimplemented("uploadAvatar"),
    deleteAvatar: unimplemented("deleteAvatar"),
    updateOrganization: unimplemented("updateOrganization"),
    listHosts: unimplemented("listHosts"),
    startHostLink: unimplemented("startHostLink"),
    completeHostLink: unimplemented("completeHostLink"),
    startDeviceHostLink: unimplemented("startDeviceHostLink"),
    approveDeviceHostLink: unimplemented("approveDeviceHostLink"),
    exchangeDeviceHostLink: unimplemented("exchangeDeviceHostLink"),
    getApiJwks: unimplemented("getApiJwks"),
    replaceHostEndpoints: unimplemented("replaceHostEndpoints"),
    getHostAuthorization: unimplemented("getHostAuthorization"),
    unlinkHost: unimplemented("unlinkHost"),
    updateHost: unimplemented("updateHost"),
    deleteHost: unimplemented("deleteHost"),
    requestAuthorizeUrl: unimplemented("requestAuthorizeUrl"),
    exchangeAuthorizeCode: unimplemented("exchangeAuthorizeCode"),
    refreshAccessToken: unimplemented("refreshAccessToken"),
    ...overrides,
  } as AccountClient;
}

function accountServiceUnavailable(): Promise<never> {
  return Promise.reject(new Error("Account service unavailable"));
}

function meResponse(overrides: Partial<AccountMe> = {}): AccountMe {
  return {
    id: "user_1",
    name: "Ada Lovelace",
    email: "ada@example.com",
    organization: ORGANIZATION,
    profile: null,
    ...overrides,
  } as AccountMe;
}

/** A stored file with a live session, as a completed sign-in leaves it. */
function credentials(overrides: Record<string, unknown> = {}) {
  return {
    accountUrl: ACCOUNT_URL,
    workosClientId: CLIENT_ID,
    workosApiUrl: WORKOS_API_URL,
    organizationId: ORGANIZATION.id,
    accessToken: "access-1",
    refreshToken: "refresh-1",
    ...overrides,
  };
}

const linkedHostFields = {
  hostId: "host_1",
  hostOwnerUserId: "user_1",
  hostKeyGeneration: 1,
} as const;

const linkedHost = {
  id: "host_1",
  environmentId: EnvironmentId.makeUnsafe("env_1"),
  name: "Ada's Mac",
  platform: "darwin" as const,
  kind: "local" as const,
  endpoints: [],
  ownerUserId: "user_1",
  discoverable: false,
  linked: true,
  keyGeneration: 1,
  mine: true,
  createdAt: "2026-08-14T12:00:00.000Z",
  lastSeenAt: "2026-08-14T12:00:00.000Z",
};

function sessionFor(baseDir: string, client: AccountClient) {
  return createAccountSession({ baseDir, accountUrl: ACCOUNT_URL, client });
}

describe("host enrollment requests", () => {
  it.each([
    { state: "the local host is absent", hosts: [], acknowledged: false, memberReads: 0 },
    { state: "consent was answered", hosts: [linkedHost], acknowledged: true, memberReads: 0 },
    { state: "consent is pending", hosts: [linkedHost], acknowledged: false, memberReads: 1 },
  ])(
    "reads the organization only as needed when $state",
    async ({ hosts, acknowledged, memberReads }) => {
      const baseDir = makeBaseDir();
      await writeAccountCredentials(
        baseDir,
        credentials({
          ...linkedHostFields,
          discoverabilityAcknowledgedByHostId: { [linkedHost.id]: acknowledged },
        }),
      );
      const listHosts = vi.fn(async () => ({ hosts }));
      const countOrganizationMembers = vi.fn(async () => 2);
      const session = sessionFor(baseDir, makeClient({ listHosts, countOrganizationMembers }));

      await expect(session.enrollment()).resolves.toEqual({
        host: hosts[0] ?? null,
        discoverabilityAcknowledged: acknowledged,
        organizationMemberCount: memberReads ? 2 : null,
      });
      expect(listHosts).toHaveBeenCalledOnce();
      expect(countOrganizationMembers).toHaveBeenCalledTimes(memberReads);
    },
  );

  it("only sends the member count request with the renewed access token", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials({ userId: "user_1", ...linkedHostFields }));
    const expired = new AccountApiError({ code: "unauthorized", status: 401, message: "Expired" });
    const listHosts = vi.fn(async (token: string) => {
      if (token === "access-1") throw expired;
      return { hosts: [linkedHost] };
    });
    const countOrganizationMembers = vi.fn(async (token: string) => {
      if (token === "access-1") throw expired;
      return 2;
    });
    const refreshAccessToken = vi.fn(async () => ({
      accessToken: "access-2",
      refreshToken: "refresh-2",
      user: { id: "user_1", email: "ada@example.com" },
    }));
    const session = sessionFor(
      baseDir,
      makeClient({ listHosts, countOrganizationMembers, refreshAccessToken }),
    );

    await expect(session.enrollment()).resolves.toMatchObject({ organizationMemberCount: 2 });
    expect(refreshAccessToken).toHaveBeenCalledOnce();
    expect(listHosts.mock.calls).toEqual([["access-1"], ["access-2"]]);
    expect(countOrganizationMembers.mock.calls).toEqual([["access-2"]]);
  });
});

describe("status", () => {
  it("reports signed out with no credential file, without touching the network", async () => {
    const session = sessionFor(makeBaseDir(), makeClient({}));
    expect(await session.status()).toEqual({ state: "signed-out" });
  });

  // The access token outlives `synara auth` by about five minutes, so the
  // common case for a returning user is an expired one.
  it("refreshes an expired access token and persists the rotated pair", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials());
    const session = sessionFor(
      baseDir,
      makeClient({
        me: (token) =>
          token === "access-1"
            ? Promise.reject(
                new AccountApiError({ code: "unauthorized", status: 401, message: "Expired" }),
              )
            : Promise.resolve(meResponse()),
        refreshAccessToken: () =>
          Promise.resolve({
            accessToken: "access-2",
            refreshToken: "refresh-2",
            user: { id: "user_1", email: "ada@example.com" },
          }),
      }),
    );

    expect(await session.status()).toEqual({
      state: "signed-in",
      me: meResponse(),
      accountAuthority: `${ACCOUNT_URL}/api/v1`,
    });
    expect(await readAccountFile(baseDir)).toMatchObject({
      accessToken: "access-2",
      refreshToken: "refresh-2",
    });
  });

  // An expired session is a state the UI already renders, not an error worth
  // raising a failed RPC over.
  it("reports signed out when the refresh token can no longer be redeemed", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials(linkedHostFields));
    const session = sessionFor(
      baseDir,
      makeClient({
        me: () =>
          Promise.reject(
            new AccountApiError({ code: "unauthorized", status: 401, message: "Expired" }),
          ),
        refreshAccessToken: () =>
          Promise.reject(
            new AccountApiError({ code: "unauthorized", status: 401, message: "Spent" }),
          ),
      }),
    );

    expect(await session.status()).toEqual({ state: "signed-out" });
    // The host registration is not part of the session and must survive it.
    expect(await readAccountFile(baseDir)).toMatchObject(linkedHostFields);
  });

  it("keeps a slow status response signed in after another caller rotates the session", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials({ userId: "user_1" }));
    const started = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<AccountMe>();
    let oldTokenReads = 0;
    const session = sessionFor(
      baseDir,
      makeClient({
        me: (token) => {
          if (token !== "access-1") return Promise.resolve(meResponse());
          if (++oldTokenReads === 1) {
            started.resolve();
            return pending.promise;
          }
          return Promise.reject(
            new AccountApiError({ code: "unauthorized", status: 401, message: "Expired" }),
          );
        },
        refreshAccessToken: () =>
          Promise.resolve({
            accessToken: "access-2",
            refreshToken: "refresh-2",
            user: { id: "user_1", email: "ada@example.com" },
          }),
      }),
    );
    const slowStatus = session.status();
    await started.promise;
    expect(await session.status()).toMatchObject({ state: "signed-in" });
    pending.resolve(meResponse());
    expect(await slowStatus).toMatchObject({ state: "signed-in", me: { id: "user_1" } });
    expect(await readAccountFile(baseDir)).toMatchObject({
      accessToken: "access-2",
      refreshToken: "refresh-2",
    });
  });

  it.each(
    (["logout", "different-user", "different-authority", "different-workspace"] as const).flatMap(
      (replacement) =>
        (["success", "unauthorized"] as const).map((outcome) => ({ replacement, outcome })),
    ),
  )(
    "does not reuse a stale account request after $replacement ($outcome)",
    async ({ replacement, outcome }) => {
      const baseDir = makeBaseDir();
      await writeAccountCredentials(baseDir, credentials({ userId: "user_1" }));
      const started = Promise.withResolvers<void>();
      const pending = Promise.withResolvers<Response>();
      const requests: Array<{ url: string; authorization: string | null }> = [];
      // Observe the real client's destination and bearer; this fixture never sends a request.
      const session = sessionFor(
        baseDir,
        createAccountClient({
          baseUrl: ACCOUNT_URL,
          fetch: (async (input, init) => {
            requests.push({
              url: String(input),
              authorization: new Headers(init?.headers).get("authorization"),
            });
            started.resolve();
            return requests.length === 1
              ? pending.promise
              : Response.json({ error: "unauthorized", message: "Expired" }, { status: 401 });
          }) as typeof fetch,
        }),
      );
      const status = session.status();
      await started.promise;
      if (replacement === "logout") fs.unlinkSync(accountCredentialsPath(baseDir));
      else
        await writeAccountCredentials(
          baseDir,
          credentials({
            accessToken: "access-2",
            refreshToken: "refresh-2",
            userId: replacement === "different-user" ? "user_2" : "user_1",
            ...(replacement === "different-authority"
              ? { accountUrl: "https://other.example.com" }
              : {}),
            ...(replacement === "different-workspace" ? { organizationId: "org_2" } : {}),
          }),
        );
      const replacementCredentials = await readAccountFile(baseDir);
      pending.resolve(
        outcome === "success"
          ? Response.json(meResponse())
          : Response.json({ error: "unauthorized", message: "Expired" }, { status: 401 }),
      );
      expect(await status).toEqual({ state: "signed-out" });
      expect(requests).toEqual([
        { url: `${ACCOUNT_URL}/api/v1/me`, authorization: "Bearer access-1" },
      ]);
      expect(await readAccountFile(baseDir)).toEqual(replacementCredentials);
    },
  );

  // An unreachable account is not a signed-out one: reporting it that way
  // would make a network blip look like being logged out.
  it("fails rather than reporting signed out when the account is unreachable", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials());
    const session = sessionFor(
      baseDir,
      makeClient({ me: () => Promise.reject(new Error("ECONNREFUSED")) }),
    );

    await expect(session.status()).rejects.toThrow("ECONNREFUSED");
  });

  it("recovers status after a temporary local credential read failure", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials());
    const session = sessionFor(baseDir, makeClient({ me: async () => meResponse() }));
    const readFile = vi
      .spyOn(fs.promises, "readFile")
      .mockRejectedValueOnce(Object.assign(new Error("Permission denied"), { code: "EACCES" }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(session.status()).rejects.toThrow(
        "Stored account credentials are temporarily unavailable.",
      );
      await expect(session.status()).resolves.toMatchObject({ state: "signed-in" });
    } finally {
      readFile.mockRestore();
      warn.mockRestore();
    }
  });

  it("rechecks a legacy session another caller renewed before the first /me responded", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials());
    const renewed = credentials({
      userId: "user_1",
      accessToken: "access-2",
      refreshToken: "refresh-2",
    });
    const me = vi.fn(async (token: string) => {
      if (token === "access-2") return meResponse();
      await writeAccountCredentials(baseDir, renewed);
      throw new AccountApiError({ code: "unauthorized", status: 401, message: "Expired" });
    });
    const refreshAccessToken = vi.fn(accountServiceUnavailable);
    const session = sessionFor(baseDir, makeClient({ me, refreshAccessToken }));

    await expect(session.status()).rejects.toThrow("changed during verification");
    expect(me).toHaveBeenCalledOnce();
    expect(refreshAccessToken).not.toHaveBeenCalled();
    expect(await readAccountFile(baseDir)).toMatchObject(renewed);
    await expect(session.status()).resolves.toMatchObject({ state: "signed-in" });
  });

  it.each([
    { initial: "current", replacement: "user_1" },
    { initial: "legacy", replacement: "user_1" },
    { initial: "legacy", replacement: "user_2" },
  ])(
    "checks the renewed identity when a $initial session is superseded by $replacement",
    async ({ initial, replacement }) => {
      const baseDir = makeBaseDir();
      const pair = (n: number, userId = "user_1") =>
        credentials({ userId, accessToken: `access-${n}`, refreshToken: `refresh-${n}` });
      await writeAccountCredentials(baseDir, initial === "legacy" ? credentials() : pair(1));
      const session = sessionFor(
        baseDir,
        makeClient({
          me: async (token) => {
            if (token === "access-3") return meResponse();
            if (token === "access-2") await writeAccountCredentials(baseDir, pair(3, replacement));
            throw new AccountApiError({ code: "unauthorized", status: 401, message: "Expired" });
          },
          refreshAccessToken: async () => ({
            ...pair(2),
            user: { id: "user_1", email: "ada@example.com" },
          }),
        }),
      );
      if (replacement !== "user_1") {
        await expect(session.status()).resolves.toEqual({ state: "signed-out" });
        expect(await readAccountFile(baseDir)).toMatchObject(pair(3, replacement));
        return;
      }
      await expect(session.status()).rejects.toThrow("changed during verification");
      await expect(session.status()).resolves.toMatchObject({ state: "signed-in" });
    },
  );

  it("logs once, without secrets, why status reports signed out after a renewed token is refused", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials({ userId: "user_1" }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let rotation = 1;
    const session = sessionFor(
      baseDir,
      makeClient({
        me: () =>
          Promise.reject(
            new AccountApiError({ code: "unauthorized", status: 401, message: "Expired" }),
          ),
        refreshAccessToken: async () => {
          rotation += 1;
          return {
            accessToken: `access-${rotation}`,
            refreshToken: `refresh-${rotation}`,
            user: { id: "user_1", email: "ada@example.com" },
          };
        },
      }),
    );
    try {
      // A status poller asks repeatedly; the log says why once.
      expect(await session.status()).toEqual({ state: "signed-out" });
      expect(await session.status()).toEqual({ state: "signed-out" });
      expect(warn).toHaveBeenCalledExactlyOnceWith("[account] session status_unauthorized", {
        status: 401,
        code: "unauthorized",
      });
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/access-|refresh-|user_1|org_1|ada@/);
    } finally {
      warn.mockRestore();
    }
  });

  it("backs off a refused device registration and retries at once for another workspace", async () => {
    vi.stubEnv("SYNARA_REMOTE_CONNECTIONS", "1");
    vi.useFakeTimers({ toFake: ["performance"] });
    try {
      const baseDir = makeBaseDir();
      await writeAccountCredentials(baseDir, credentials({ userId: "user_1" }));
      const registerDevice = vi.fn(() =>
        Promise.reject(
          new AccountApiError({
            code: "subscription_required",
            status: 403,
            message: "Remote access needs a subscription",
          }),
        ),
      );
      const session = sessionFor(
        baseDir,
        makeClient({
          me: async (token) =>
            meResponse(token === "access-2" ? { organization: { id: "org_2", name: "Team" } } : {}),
          registerDevice,
          startHostLink: accountServiceUnavailable,
        }),
      );

      // Status reads keep reporting signed in, but stop re-posting the refusal.
      for (let read = 0; read < 3; read++)
        expect(await session.status()).toMatchObject({ state: "signed-in" });
      expect(registerDevice).toHaveBeenCalledOnce();

      // The first retry waits at most a minute; the next refusal doubles it.
      vi.advanceTimersByTime(60_000);
      await session.status();
      await session.status();
      expect(registerDevice).toHaveBeenCalledTimes(2);

      // Another workspace is another registration: no waiting.
      await writeAccountCredentials(
        baseDir,
        credentials({ userId: "user_1", organizationId: "org_2", accessToken: "access-2" }),
      );
      expect(await session.status()).toMatchObject({ state: "signed-in" });
      expect(registerDevice).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps retrying a registration that failed without a refusal", async () => {
    vi.stubEnv("SYNARA_REMOTE_CONNECTIONS", "1");
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials({ userId: "user_1" }));
    const registerDevice = vi.fn(accountServiceUnavailable);
    const session = sessionFor(
      baseDir,
      makeClient({
        me: async () => meResponse(),
        registerDevice,
        startHostLink: accountServiceUnavailable,
      }),
    );
    await session.status();
    await session.status();
    expect(registerDevice).toHaveBeenCalledTimes(2);
  });

  // The app reads the status every ten minutes; a transient failure must not wait for that.
  it("retries a failed enrollment in the background, but not a refused one", async () => {
    vi.stubEnv("SYNARA_REMOTE_CONNECTIONS", "1");
    const enroll = async (registerDevice: () => Promise<never>) => {
      const baseDir = makeBaseDir();
      await writeAccountCredentials(baseDir, credentials({ userId: "user_1" }));
      const calls = vi.fn(registerDevice);
      const session = createAccountSession({
        baseDir,
        accountUrl: ACCOUNT_URL,
        client: makeClient({
          me: async () => meResponse(),
          registerDevice: calls,
          startHostLink: () =>
            Promise.reject(
              new AccountApiError({ code: "not_host_owner", status: 403, message: "Refused" }),
            ),
        }),
        enrollmentRetryBaseMs: 10,
      });
      await session.status();
      expect(calls).toHaveBeenCalledOnce();
      return { baseDir, calls };
    };

    const failed = await enroll(accountServiceUnavailable);
    await vi.waitFor(() => expect(failed.calls.mock.calls.length).toBeGreaterThanOrEqual(2));
    // Signing out ends the retries.
    fs.rmSync(failed.baseDir, { recursive: true, force: true });

    const refused = await enroll(() =>
      Promise.reject(
        new AccountApiError({ code: "subscription_required", status: 403, message: "Refused" }),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(refused.calls).toHaveBeenCalledOnce();
  });

  // Renewal runs every few minutes; one that fails without a terminal refusal
  // is an outage to retry, not a sign-out.
  it.each([503, 401])("surfaces refresh errors with status %i", async (statusCode) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    try {
      const baseDir = makeBaseDir();
      await writeAccountCredentials(baseDir, credentials(linkedHostFields));
      const outage = new AccountApiError({
        code: "internal_error",
        status: statusCode,
        message: "Account service temporarily unavailable",
      });
      const session = sessionFor(
        baseDir,
        makeClient({
          me: () =>
            Promise.reject(
              new AccountApiError({ code: "unauthorized", status: 401, message: "Expired" }),
            ),
          refreshAccessToken: () => Promise.reject(outage),
        }),
      );

      const progress = { settled: false };
      const status = session.status().finally(() => {
        progress.settled = true;
      });
      status.catch(() => {});
      // Skip the renewal's backoff sleeps, letting its real file I/O finish between them.
      while (!progress.settled) {
        const until = Date.now() + 5;
        while (Date.now() < until) await new Promise((resolve) => setImmediate(resolve));
        await vi.advanceTimersToNextTimerAsync();
      }

      await expect(status).rejects.toBe(outage);
      expect(await readAccountFile(baseDir)).toEqual(credentials(linkedHostFields));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("OTP sign-in", () => {
  it("isolates dev sign-in, status, refresh and logout from the normal installation", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(
      baseDir,
      credentials({ userId: "production-user", ...linkedHostFields }),
    );
    const productionBytes = fs.readFileSync(accountCredentialsPath(baseDir));
    const client = otpClient();
    const dev = createAccountSession({
      baseDir,
      devUrl: new URL("http://127.0.0.1:59999"),
      accountUrl: ACCOUNT_URL,
      client,
    });
    expect(await dev.status()).toEqual({ state: "signed-out" });
    await dev.authenticateOtp(OTP_INPUT);
    expect(await readAccountFile(path.join(baseDir, "dev"))).toMatchObject({
      userId: "user_1",
      organizationId: ORGANIZATION.id,
    });
    expect(await dev.status()).toMatchObject({ state: "signed-in", me: { id: "user_1" } });
    await dev.signOut();
    expect(await readAccountFile(path.join(baseDir, "dev"))).toBeUndefined();
    expect(fs.readFileSync(accountCredentialsPath(baseDir))).toEqual(productionBytes);
    expect(fs.existsSync(path.join(baseDir, "dev", "dev"))).toBe(false);
  });
  const OTP_INPUT = { email: "ada@example.com", code: "654321" } as const;

  /**
   * A client whose Magic Auth grant succeeds, returning the org-less pair a
   * real grant yields. Everything after that is the shared path SSO also
   * takes.
   */
  function otpClient(overrides: Partial<AccountClient> = {}): AccountClient {
    return makeClient({
      sendOtp: (request) =>
        Promise.resolve({ email: request.email, expiresAt: "2026-08-10T12:10:00.000Z" }),
      authenticateOtp: () =>
        Promise.resolve({
          accessToken: "access-0",
          refreshToken: "refresh-0",
          user: { id: "user_1", email: OTP_INPUT.email, name: "Ada Lovelace" },
        }),
      me: (token) =>
        token === "access-0"
          ? Promise.reject(
              new OrganizationRequiredError({
                message: "Pick a workspace",
                organizations: [ORGANIZATION],
              }),
            )
          : Promise.resolve(meResponse()),
      refreshAccessToken: () =>
        Promise.resolve({
          accessToken: "access-1",
          refreshToken: "refresh-1",
          user: { id: "user_1", email: OTP_INPUT.email },
        }),
      ...overrides,
    });
  }

  it("signs in and persists the scoped session, like the SSO path", async () => {
    const baseDir = makeBaseDir();
    const session = sessionFor(baseDir, otpClient());

    expect(await session.authenticateOtp(OTP_INPUT)).toEqual({
      state: "signed-in",
      accountAuthority: `${ACCOUNT_URL}/api/v1`,
      me: meResponse(),
    });
    expect(await readAccountFile(baseDir)).toMatchObject({
      organizationId: ORGANIZATION.id,
      // The user id rides along with the session: the usage reporter keys
      // its watermark identity on it (multi-member orgs).
      userId: "user_1",
      accessToken: "access-1",
      refreshToken: "refresh-1",
    });
  });

  it("logs each sign-in step's duration once, without secrets", async () => {
    vi.stubEnv("SYNARA_REMOTE_CONNECTIONS", "1");
    const baseDir = makeBaseDir();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const session = sessionFor(
      baseDir,
      otpClient({
        registerDevice: accountServiceUnavailable,
        startHostLink: accountServiceUnavailable,
      }),
    );
    try {
      expect(await session.authenticateOtp(OTP_INPUT)).toMatchObject({ state: "signed-in" });
      const lines = warn.mock.calls.filter(([line]) => line === "[account] session sign_in_timing");
      expect(lines).toHaveLength(1);
      const detail = lines[0]![1] as Record<string, unknown>;
      expect(Object.keys(detail).toSorted()).toEqual([
        "code_exchange_ms",
        "credentials_ms",
        "device_registration_ms",
        "final_me_ms",
        "host_link_ms",
        "instance_ms",
        "outcome",
        "path",
        "returned_ms",
        "workspace_probe_ms",
        "workspace_refresh_ms",
      ]);
      expect(detail).toMatchObject({ path: "otp", outcome: "signed_in" });
      for (const [key, value] of Object.entries(detail))
        if (key.endsWith("_ms")) expect(value).toEqual(expect.any(Number));
      expect(JSON.stringify(lines)).not.toMatch(
        /654321|access-|refresh-|user_1|org_1|ada@|https?:/,
      );
    } finally {
      warn.mockRestore();
    }
  });

  it("logs a failed sign-in's timing with the steps that ran", async () => {
    const baseDir = makeBaseDir();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const session = sessionFor(
      baseDir,
      otpClient({
        authenticateOtp: () =>
          Promise.reject(
            new AccountApiError({
              code: "invalid_verification_code",
              status: 401,
              message: "Wrong code",
            }),
          ),
      }),
    );
    try {
      await expect(session.authenticateOtp(OTP_INPUT)).rejects.toThrow("Wrong code");
      const lines = warn.mock.calls.filter(([line]) => line === "[account] session sign_in_timing");
      expect(lines).toHaveLength(1);
      expect(Object.keys(lines[0]![1] as object)).toEqual([
        "path",
        "outcome",
        "instance_ms",
        "code_exchange_ms",
        "returned_ms",
      ]);
      expect(lines[0]![1]).toMatchObject({ outcome: "failed" });
    } finally {
      warn.mockRestore();
    }
  });

  it("answers before a stalled enrollment finishes; host reads and status wait for it", async () => {
    vi.stubEnv("SYNARA_REMOTE_CONNECTIONS", "1");
    const baseDir = makeBaseDir();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    // A slow early step can take longer than the independent enrollment step.
    const instanceMs = 500;
    const registrationMs = 25;
    let elapsed = 0;
    const now = vi.spyOn(performance, "now").mockImplementation(() => elapsed);
    const client = otpClient();
    let failRegistration!: (error: Error) => void;
    const registerDevice = vi.fn(
      () =>
        new Promise<never>((_resolve, reject) => {
          failRegistration = reject;
        }),
    );
    const startHostLink = vi.fn(accountServiceUnavailable);
    const listHosts = vi.fn(async () => ({ hosts: [] }));
    const session = createAccountSession({
      baseDir,
      accountUrl: ACCOUNT_URL,
      client: otpClient({
        instance: () => {
          elapsed += instanceMs;
          return client.instance();
        },
        registerDevice,
        startHostLink,
        listHosts,
        countOrganizationMembers: async () => 1,
      }),
      signInEnrollmentWaitMs: 20,
    });
    try {
      expect(await session.authenticateOtp(OTP_INPUT)).toMatchObject({ state: "signed-in" });
      await vi.waitFor(() => expect(registerDevice).toHaveBeenCalledOnce());
      expect(startHostLink).not.toHaveBeenCalled();

      const enrollment = session.enrollment();
      const hosts = session.listHosts();
      const status = session.status();
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(listHosts).not.toHaveBeenCalled();

      expect(warn).not.toHaveBeenCalledWith("[account] session sign_in_timing", expect.anything());

      elapsed += registrationMs;
      failRegistration(new Error("Account service unavailable"));
      expect(await enrollment).toMatchObject({ host: null });
      expect(await hosts).toEqual({ hosts: [] });
      expect(await status).toMatchObject({ state: "signed-in" });
      // The status read joined the sign-in's enrollment instead of linking twice.
      expect(startHostLink).toHaveBeenCalledOnce();
      expect(startHostLink.mock.invocationCallOrder[0]).toBeLessThan(
        listHosts.mock.invocationCallOrder[0]!,
      );

      const lines = warn.mock.calls.filter(([line]) => line === "[account] session sign_in_timing");
      expect(lines).toHaveLength(1);
      expect(lines[0]![1]).toMatchObject({
        returned_ms: instanceMs,
        device_registration_ms: registrationMs,
        host_link_ms: expect.any(Number),
      });
    } finally {
      now.mockRestore();
      warn.mockRestore();
    }
  });

  it("nudges the usage reporter only after the sign-in has answered", async () => {
    const nudge = vi.fn();
    registerAccountUsageReporterNudge(nudge);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const session = sessionFor(makeBaseDir(), otpClient());
      expect(await session.authenticateOtp(OTP_INPUT)).toMatchObject({ state: "signed-in" });
      expect(nudge).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(4_999);
      expect(nudge).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(nudge).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
      registerAccountUsageReporterNudge(undefined);
    }
  });

  it("keeps remote enrollment inert while the remote qualification gate is closed", async () => {
    const baseDir = makeBaseDir();
    const registerDevice = vi.fn();
    const startHostLink = vi.fn();
    const completeHostLink = vi.fn();
    const session = sessionFor(
      baseDir,
      otpClient({ registerDevice, startHostLink, completeHostLink }),
    );
    await session.authenticateOtp(OTP_INPUT);
    expect(registerDevice).not.toHaveBeenCalled();
    expect(startHostLink).not.toHaveBeenCalled();
    expect(completeHostLink).not.toHaveBeenCalled();
    expect(await readAccountFile(baseDir)).not.toHaveProperty("hostId");
  });

  // Expiry drops the session's workspace, but the retained owner still identifies the host.
  it.each([ORGANIZATION.id, undefined])(
    "keeps an existing host registration for the same owner (workspace=%s)",
    async (organizationId) => {
      const baseDir = makeBaseDir();
      await writeAccountCredentials(baseDir, {
        accountUrl: ACCOUNT_URL,
        workosClientId: CLIENT_ID,
        workosApiUrl: WORKOS_API_URL,
        ...(organizationId ? { organizationId } : {}),
        ...linkedHostFields,
      });
      const session = sessionFor(baseDir, otpClient());

      await session.authenticateOtp(OTP_INPUT);
      expect(await readAccountFile(baseDir)).toMatchObject({
        ...linkedHostFields,
      });
    },
  );

  it.each([
    {
      label: "another member of the same workspace",
      organizationId: ORGANIZATION.id,
      expired: false,
      flow: "sign-in",
    },
    { label: "another workspace", organizationId: "org_2", expired: false, flow: "sign-in" },
    {
      label: "an expired session",
      organizationId: ORGANIZATION.id,
      expired: true,
      flow: "sign-in",
    },
    {
      label: "a previously mismatched persisted owner",
      organizationId: ORGANIZATION.id,
      expired: false,
      flow: "status",
    },
  ])(
    "detaches the old owner before enrolling after $label",
    async ({ organizationId, expired, flow }) => {
      vi.stubEnv("SYNARA_REMOTE_CONNECTIONS", "1");
      const baseDir = makeBaseDir();
      const identityPath = path.join(baseDir, "userdata", "secrets", "host-identity.json");
      const previousIdentity = await generateAndPersistHostIdentity(identityPath);
      await writeAccountCredentials(
        baseDir,
        credentials({
          userId: flow === "status" ? "user_2" : "user_1",
          ...linkedHostFields,
        }),
      );
      if (expired) {
        const expiredClient = makeClient({
          me: async () => {
            throw new AccountApiError({ code: "unauthorized", status: 401, message: "Expired" });
          },
          refreshAccessToken: async () => {
            throw new AccountApiError({ code: "unauthorized", status: 401, message: "Spent" });
          },
        });
        expect(await sessionFor(baseDir, expiredClient).status()).toEqual({ state: "signed-out" });
        expect((await readAccountFile(baseDir))?.organizationId).toBeUndefined();
      }
      const currentUser = meResponse({
        id: "user_2",
        email: "grace@example.com",
        organization: { ...ORGANIZATION, id: organizationId },
      });
      let linkProof: string | undefined;
      const client = otpClient({
        authenticateOtp: async () => ({
          accessToken: "access-2",
          refreshToken: "refresh-2",
          user: { id: "user_2", email: currentUser.email },
        }),
        me: async () => currentUser,
        startHostLink: async () => {
          // The real API refuses another user's org/environment slot; local authority must still end.
          if (organizationId === ORGANIZATION.id)
            throw new AccountApiError({
              code: "environment_already_linked",
              status: 409,
              message: "This environment belongs to another user",
            });
          return {
            challengeId: "2f1f9dd7-56a5-45cf-b847-12e6658f3720",
            nonce: "bm9uY2U",
            expiresAt: new Date(Date.now() + 300_000).toISOString(),
          };
        },
        completeHostLink: async ({ proof }) => {
          linkProof = proof;
          return { host: { ...linkedHost, id: "host_2", ownerUserId: "user_2", keyGeneration: 1 } };
        },
      });
      const session = sessionFor(baseDir, client);
      const result =
        flow === "status"
          ? await session.status()
          : await session.authenticateOtp({ ...OTP_INPUT, email: currentUser.email });
      expect(result).toMatchObject({ state: "signed-in", me: { id: "user_2" } });
      const stored = await readAccountFile(baseDir);
      expect(stored).toMatchObject({ userId: "user_2", organizationId });
      const currentIdentity = await readHostIdentity(identityPath);
      if (organizationId === ORGANIZATION.id) {
        expect(stored?.hostId).toBeUndefined();
        expect(currentIdentity).toBeUndefined();
        expect(linkProof).toBeUndefined();
        return;
      }
      expect(stored).toMatchObject({ hostId: "host_2", hostOwnerUserId: "user_2" });
      expect(currentIdentity?.publicKeyPem).not.toBe(previousIdentity.publicKeyPem);
      expect(linkProof).toBeDefined();
      const { payload } = await jwtVerify(
        linkProof!,
        await importSPKI(currentIdentity!.publicKeyPem, "EdDSA"),
        {
          audience: `${ACCOUNT_URL}/api/v1`,
        },
      );
      expect(payload.publicKeyJwk).toEqual(currentIdentity!.publicKeyJwk);
    },
  );

  it("clears a mismatched host before an enrollment outage can preserve the old owner", async () => {
    vi.stubEnv("SYNARA_REMOTE_CONNECTIONS", "1");
    const baseDir = makeBaseDir();
    const identityPath = path.join(baseDir, "userdata", "secrets", "host-identity.json");
    await generateAndPersistHostIdentity(identityPath);
    await writeAccountCredentials(baseDir, credentials({ userId: "user_2", ...linkedHostFields }));
    const session = sessionFor(
      baseDir,
      makeClient({
        me: async () => meResponse({ id: "user_2" }),
        startHostLink: async () => {
          throw new Error("Account service unavailable");
        },
      }),
    );
    expect(await session.status()).toMatchObject({ state: "signed-in", me: { id: "user_2" } });
    expect((await readAccountFile(baseDir))?.hostId).toBeUndefined();
    expect(await readHostIdentity(identityPath)).toBeUndefined();
  });

  // A host registration belongs to the identity that made it. Signing in as
  // someone else (a different workspace) must not carry the previous
  // identity's host credentials into the new session's file.
  it("drops the host registration when the sign-in scopes to a different workspace", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, {
      accountUrl: ACCOUNT_URL,
      workosClientId: CLIENT_ID,
      workosApiUrl: WORKOS_API_URL,
      organizationId: "org_other_user",
      ...linkedHostFields,
    });
    const session = sessionFor(baseDir, otpClient());

    await session.authenticateOtp(OTP_INPUT);
    const stored = await readAccountFile(baseDir);
    expect(stored?.hostId).toBeUndefined();
    expect(stored?.hostId).toBeUndefined();
    expect(stored).toMatchObject({ organizationId: ORGANIZATION.id });
  });

  it("drops the host registration when the sign-in targets a different account service", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, {
      accountUrl: "https://other-account.example.com",
      workosClientId: CLIENT_ID,
      workosApiUrl: WORKOS_API_URL,
      organizationId: ORGANIZATION.id,
      ...linkedHostFields,
    });
    const session = sessionFor(baseDir, otpClient());

    await session.authenticateOtp(OTP_INPUT);
    const stored = await readAccountFile(baseDir);
    expect(stored?.hostId).toBeUndefined();
    expect(stored?.hostId).toBeUndefined();
    expect(stored).toMatchObject({ accountUrl: ACCOUNT_URL });
  });

  // The credential file is the one place the code could plausibly end up,
  // since it is the only thing this module writes to disk.
  it("never writes the code to the credential file", async () => {
    const baseDir = makeBaseDir();
    const session = sessionFor(baseDir, otpClient());

    await session.authenticateOtp(OTP_INPUT);

    const raw = fs.readFileSync(accountCredentialsPath(baseDir), "utf8");
    expect(raw).not.toContain(OTP_INPUT.code);
  });

  it("surfaces a refused code as a failure, leaving no session behind", async () => {
    const baseDir = makeBaseDir();
    const session = sessionFor(
      baseDir,
      otpClient({
        authenticateOtp: () =>
          Promise.reject(
            new AccountApiError({
              code: "invalid_verification_code",
              status: 401,
              message: "That code didn't work — check it and try again",
            }),
          ),
      }),
    );

    await expect(session.authenticateOtp(OTP_INPUT)).rejects.toThrow(/didn't work/);
    expect(await session.status()).toEqual({ state: "signed-out" });
  });

  // The single-use code must not be spent into a race that can throw the
  // result away: /instance is fetched BEFORE the grant, so its failure costs
  // a retryable error while the code is still redeemable.
  it("does not consume the code when the instance lookup fails", async () => {
    let redeemed = false;
    const session = sessionFor(
      makeBaseDir(),
      otpClient({
        instance: () => Promise.reject(new Error("instance unavailable")),
        authenticateOtp: () => {
          redeemed = true;
          return Promise.reject(new Error("must not be reached"));
        },
      }),
    );

    await expect(session.authenticateOtp(OTP_INPUT)).rejects.toThrow(/instance unavailable/);
    expect(redeemed).toBe(false);
  });

  // Once the grant succeeded and the scoped pair is on disk, an ancillary
  // failure (the status /me here) must not lose the sign-in: the session is
  // already persisted and status() recovers it.
  it("keeps the persisted session when the post-persist status read fails", async () => {
    const baseDir = makeBaseDir();
    let persistedMeCalls = 0;
    const session = sessionFor(
      baseDir,
      otpClient({
        me: (token) => {
          if (token === "access-0") {
            return Promise.reject(
              new OrganizationRequiredError({
                message: "Pick a workspace",
                organizations: [ORGANIZATION],
              }),
            );
          }
          persistedMeCalls += 1;
          return persistedMeCalls === 1
            ? Promise.reject(new Error("status read blipped"))
            : Promise.resolve(meResponse());
        },
      }),
    );

    await expect(session.authenticateOtp(OTP_INPUT)).rejects.toThrow(/status read blipped/);
    expect(await readAccountFile(baseDir)).toMatchObject({
      organizationId: ORGANIZATION.id,
      accessToken: "access-1",
      refreshToken: "refresh-1",
    });
    expect(await session.status()).toEqual({
      state: "signed-in",
      me: meResponse(),
      accountAuthority: `${ACCOUNT_URL}/api/v1`,
    });
  });
});

describe("PKCE SSO sign-in", () => {
  /**
   * A client whose authorize/exchange legs succeed, recording what they were
   * given. The recorded authorize input is how a test plays the browser: it
   * fetches the loopback redirect URI with a code and the flow's own state.
   */
  function ssoClient(overrides: Partial<AccountClient> = {}) {
    const authorizeInputs: Array<{
      provider: string;
      redirectUri: string;
      codeChallenge: string;
      state: string;
    }> = [];
    const exchangeInputs: Array<{ code: string; codeVerifier: string }> = [];
    const client = makeClient({
      requestAuthorizeUrl: (input) => {
        authorizeInputs.push(input);
        return Promise.resolve({
          authorizeUrl: `https://auth.example.com/authorize?provider=${input.provider}&state=${input.state}`,
        });
      },
      exchangeAuthorizeCode: (input) => {
        exchangeInputs.push(input);
        return Promise.resolve({
          accessToken: "access-0",
          refreshToken: "refresh-0",
          user: { id: "user_1", email: "ada@example.com", name: "Ada Lovelace" },
        });
      },
      me: (token) =>
        token === "access-0"
          ? Promise.reject(
              new OrganizationRequiredError({
                message: "Pick a workspace",
                organizations: [ORGANIZATION],
              }),
            )
          : Promise.resolve(meResponse()),
      refreshAccessToken: () =>
        Promise.resolve({
          accessToken: "access-1",
          refreshToken: "refresh-1",
          user: { id: "user_1", email: "ada@example.com" },
        }),
      ...overrides,
    });
    return { client, authorizeInputs, exchangeInputs };
  }

  /** Plays the browser: delivers `code` to the attempt's loopback listener. */
  function deliverCallback(redirectUri: string, params: Record<string, string>) {
    const url = new URL(redirectUri);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return fetch(url);
  }

  it("begins with a loopback redirect, S256 challenge, and the chosen provider", async () => {
    const { client, authorizeInputs } = ssoClient();
    const session = sessionFor(makeBaseDir(), client);

    const begun = await session.beginSso({ provider: "github" });
    expect(begun.ssoId.length).toBeGreaterThan(0);
    expect(begun.authorizeUrl).toContain("provider=github");

    const input = authorizeInputs[0];
    if (!input) throw new Error("no authorize request was made");
    expect(input.provider).toBe("github");
    const redirect = new URL(input.redirectUri);
    expect(redirect.hostname).toBe("127.0.0.1");
    expect(redirect.protocol).toBe("http:");
    // base64url S256 output is 43 characters, no padding.
    expect(input.codeChallenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(input.state.length).toBeGreaterThan(0);

    await session.cancelSso({ ssoId: begun.ssoId });
  });

  it("completes end to end: callback, proxied exchange, scoped persistence", async () => {
    const baseDir = makeBaseDir();
    const { client, authorizeInputs, exchangeInputs } = ssoClient();
    const session = sessionFor(baseDir, client);

    const begun = await session.beginSso({ provider: "google" });
    const input = authorizeInputs[0];
    if (!input) throw new Error("no authorize request was made");

    const completion = session.completeSso({ ssoId: begun.ssoId });
    const delivered = await deliverCallback(input.redirectUri, {
      code: "authz_code_1",
      state: input.state,
    });
    expect(delivered.status).toBe(200);

    expect(await completion).toEqual({
      state: "signed-in",
      me: meResponse(),
      accountAuthority: `${ACCOUNT_URL}/api/v1`,
    });
    // The exchange went through the account client — never the provider
    // directly — and carried the verifier matching the challenge.
    expect(exchangeInputs).toHaveLength(1);
    expect(exchangeInputs[0]?.code).toBe("authz_code_1");
    const { createHash } = await import("node:crypto");
    expect(
      createHash("sha256")
        .update(exchangeInputs[0]?.codeVerifier ?? "")
        .digest("base64url"),
    ).toBe(input.codeChallenge);
    // Scoped pair persisted, as on every other path.
    expect(await readAccountFile(baseDir)).toMatchObject({
      organizationId: ORGANIZATION.id,
      accessToken: "access-1",
      refreshToken: "refresh-1",
    });
  });

  it("rejects a callback whose state does not match, exchanging nothing", async () => {
    const { client, authorizeInputs, exchangeInputs } = ssoClient();
    const session = sessionFor(makeBaseDir(), client);

    const begun = await session.beginSso({ provider: "google" });
    const input = authorizeInputs[0];
    if (!input) throw new Error("no authorize request was made");

    // The assertion attaches its handler before the callback can reject the
    // completion, so the rejection is never momentarily unhandled.
    const completion = expect(session.completeSso({ ssoId: begun.ssoId })).rejects.toThrow(
      /did not match/,
    );
    await deliverCallback(input.redirectUri, { code: "authz_stolen", state: "forged" });

    await completion;
    expect(exchangeInputs).toHaveLength(0);
  });

  it("cancelSso closes the listener so a late callback lands on nothing", async () => {
    const { client, authorizeInputs } = ssoClient();
    const session = sessionFor(makeBaseDir(), client);

    const begun = await session.beginSso({ provider: "google" });
    const input = authorizeInputs[0];
    if (!input) throw new Error("no authorize request was made");

    await session.cancelSso({ ssoId: begun.ssoId });
    await expect(
      deliverCallback(input.redirectUri, { code: "late", state: input.state }),
    ).rejects.toThrow();
    await expect(session.completeSso({ ssoId: begun.ssoId })).rejects.toThrow(/expired/);
  });

  it("allows opening the authorize URL it issued, and only that", async () => {
    const { client } = ssoClient();
    const session = sessionFor(makeBaseDir(), client);
    const begun = await session.beginSso({ provider: "google" });

    expect(await session.isVerificationUrlAllowed(begun.authorizeUrl)).toBe(true);
    expect(await session.isVerificationUrlAllowed("https://evil.example.com/authorize")).toBe(
      false,
    );
    await session.cancelSso({ ssoId: begun.ssoId });
    expect(await session.isVerificationUrlAllowed(begun.authorizeUrl)).toBe(false);
  });
});

describe("transient sign-in recovery", () => {
  const OTP_INPUT = { email: "ada@example.com", code: "654321" } as const;

  it("reports signed-in, not an error, when a timed-out grant actually persisted", async () => {
    const baseDir = makeBaseDir();
    // The grant leg times out client-side — but the session was persisted
    // anyway (as when the provider finishes after our abort and a concurrent
    // completion stored it).
    const client = makeClient({
      authenticateOtp: async () => {
        await writeAccountCredentials(baseDir, credentials());
        throw new AccountApiError({
          code: "internal_error",
          status: 408,
          message: "Request to /api/v1/auth/otp/authenticate timed out",
        });
      },
      me: () => Promise.resolve(meResponse()),
    });
    const session = sessionFor(baseDir, client);

    expect(await session.authenticateOtp(OTP_INPUT)).toEqual({
      state: "signed-in",
      accountAuthority: `${ACCOUNT_URL}/api/v1`,
      me: meResponse(),
    });
  });

  it("surfaces a retryable provider-slow error when nothing was persisted", async () => {
    const session = sessionFor(
      makeBaseDir(),
      makeClient({
        authenticateOtp: () =>
          Promise.reject(
            new AccountApiError({ code: "internal_error", status: 504, message: "Timed out" }),
          ),
      }),
    );

    const caught = await session.authenticateOtp(OTP_INPUT).catch((error: unknown) => error);
    expect(caught).toBeInstanceOf(AccountApiError);
    // Retryable status preserved; message says slow + code may still be
    // valid, never the flat "unavailable".
    expect((caught as AccountApiError).status).toBe(504);
    expect((caught as AccountApiError).message).toMatch(/slowly/);
    expect((caught as AccountApiError).message).toMatch(/still/);
    expect((caught as AccountApiError).message).not.toMatch(/unavailable/i);
  });
});

describe("account profile sync policy", () => {
  it.each([
    { bundleId: undefined, configured: "1" },
    { bundleId: SYNARA_PRODUCTION_BUNDLE_ID, configured: undefined },
  ])("updates an existing private profile in $bundleId", async ({ bundleId, configured }) => {
    vi.stubEnv("SYNARA_DESKTOP_BUNDLE_ID", bundleId);
    vi.stubEnv("SYNARA_ACCOUNT_PROFILE_SYNC", configured);
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials());
    const profile = { handle: "ada", displayName: "Ada", avatarColor: "#22c55e", public: false };
    const written = meResponse({ profile });
    const updateProfile = vi.fn(async () => written);
    const session = sessionFor(baseDir, makeClient({ updateProfile }));
    await expect(session.updateProfile(profile)).resolves.toEqual(written);
    expect(updateProfile).toHaveBeenCalledWith(expect.any(String), profile);
  });

  it("refuses profile and avatar mutations before contacting the account service", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials());
    vi.stubEnv("SYNARA_ACCOUNT_PROFILE_SYNC", undefined);
    const updateProfile = vi.fn();
    const updateOrganization = vi.fn();
    const uploadAvatar = vi.fn();
    const deleteAvatar = vi.fn();
    const session = sessionFor(
      baseDir,
      makeClient({ updateProfile, updateOrganization, uploadAvatar, deleteAvatar }),
    );
    await expect(
      session.updateProfile({
        handle: "ada",
        displayName: "Ada",
        avatarColor: "#22c55e",
        workspaceName: "Unchanged",
      }),
    ).rejects.toThrow("profile sync is unavailable");
    await expect(
      session.uploadAvatar({ bytes: "aGVsbG8=", contentType: "image/webp" }),
    ).rejects.toThrow("profile sync is unavailable");
    await expect(session.deleteAvatar()).rejects.toThrow("profile sync is unavailable");
    for (const call of [updateProfile, updateOrganization, uploadAvatar, deleteAvatar])
      expect(call).not.toHaveBeenCalled();
  });
});

describe("account erasure", () => {
  it.each([
    { userId: "different-user", accountAuthority: `${ACCOUNT_URL}/api/v1` },
    { userId: "user_1", accountAuthority: "https://previous-account.example.com/api/v1" },
  ])(
    "refuses a stale deletion target before contacting the account service: %j",
    async (target) => {
      const baseDir = makeBaseDir();
      await writeAccountCredentials(baseDir, credentials({ userId: "user_1" }));
      const deleteAccount = vi.fn(async () => {});
      const session = sessionFor(baseDir, makeClient({ deleteAccount }));

      const error = await session
        .deleteAccount({ ...target, email: "ada@example.com", confirmation: "delete" })
        .then(
          () => undefined,
          (error: unknown) => error,
        );

      // Even matching user IDs and emails cannot authorize erasure in another authority.
      expect(deleteAccount).not.toHaveBeenCalled();
      expect(error).toBeInstanceOf(WorkspaceAccessChangedError);
      expect(await readAccountFile(baseDir)).toMatchObject({
        accountUrl: ACCOUNT_URL,
        userId: "user_1",
        accessToken: "access-1",
      });
    },
  );

  it.each([
    undefined,
    { userId: "user_2", accountUrl: ACCOUNT_URL },
    { userId: "user_1", accountUrl: "https://other-account.example.com" },
  ])("clears only the erased account's credentials (replacement=%j)", async (replacement) => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials({ userId: "user_1" }));
    const localHistory = path.join(baseDir, "local-history.sqlite");
    fs.writeFileSync(localHistory, "synthetic-local-history");
    const entered = Promise.withResolvers<void>();
    const pending = Promise.withResolvers<void>();
    const deleteAccount = vi.fn(async () => {
      entered.resolve();
      await pending.promise;
    });
    const session = sessionFor(baseDir, makeClient({ deleteAccount }));
    const deleting = session.deleteAccount({
      userId: "user_1",
      accountAuthority: `${ACCOUNT_URL}/api/v1`,
      email: "ada@example.com",
      confirmation: "delete",
    });
    await entered.promise;
    if (replacement)
      await writeAccountCredentials(
        baseDir,
        credentials({ ...replacement, accessToken: "replacement" }),
      );
    pending.resolve();
    await deleting;
    expect(deleteAccount).toHaveBeenCalledWith("access-1", {
      confirmation: "delete",
      email: "ada@example.com",
    });
    const remaining = await readAccountFile(baseDir);
    if (replacement)
      expect(remaining).toMatchObject({ ...replacement, accessToken: "replacement" });
    else expect(remaining).toBeUndefined();
    expect(fs.readFileSync(localHistory, "utf8")).toBe("synthetic-local-history");
  });
});

describe("account cleanup", () => {
  it.each(["unlinkLocalHost", "signOut"] as const)(
    "sends the %s host proof only to the saved account authority",
    async (operation) => {
      const baseDir = makeBaseDir();
      await writeAccountCredentials(baseDir, credentials(linkedHostFields));
      await generateAndPersistHostIdentity(
        path.join(baseDir, "userdata", "secrets", "host-identity.json"),
      );
      const request = vi.fn(async () => Response.json({ host: { ...linkedHost, linked: false } }));
      vi.stubGlobal("fetch", request);
      try {
        const session = createAccountSession({
          baseDir,
          accountUrl: "https://new-accounts.example.com",
        });
        await session[operation]();

        expect(request).toHaveBeenCalledExactlyOnceWith(
          `${ACCOUNT_URL}/api/v1/hosts/host_1/unlink`,
          expect.objectContaining({
            method: "POST",
            headers: { authorization: expect.stringMatching(/^HostProof eyJ/) },
          }),
        );
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("unlinks local account state, including the host link", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials(linkedHostFields));
    await generateAndPersistHostIdentity(
      path.join(baseDir, "userdata", "secrets", "host-identity.json"),
    );
    const unlinkHost = vi.fn(() => Promise.resolve(linkedHost));
    const session = sessionFor(baseDir, makeClient({ unlinkHost }));

    await session.signOut();

    expect(unlinkHost).toHaveBeenCalledWith(expect.stringMatching(/^eyJ/), "host_1");
    expect(await readAccountFile(baseDir)).toBeUndefined();
    expect(await session.status()).toEqual({ state: "signed-out" });
  });

  it("is a no-op when there is nothing stored", async () => {
    const session = sessionFor(makeBaseDir(), makeClient({}));
    await expect(session.signOut()).resolves.toBeUndefined();
  });
});

describe("private saved recaps", () => {
  it("refuses save, history and deletion when the host gate is closed", async () => {
    vi.mocked(isServerBetaFeatureEnabled).mockReturnValue(false);
    const session = sessionFor(makeBaseDir(), makeClient({}));
    const denied = {
      message: "Saved Inbox history is unavailable on this host.",
      code: "FEATURE_UNAVAILABLE",
    };
    expect(() =>
      session.saveInboxRecap({
        request: {} as SaveInboxRecapRequest,
        expectedUserId: "user_1",
        expectedOrganizationId: "org_1",
      }),
    ).toThrow(denied.message);
    expect(() => session.listInboxRecaps({})).toThrow(denied.message);
    expect(() => session.deleteInboxRecap({ id: "missing" })).toThrow(denied.message);
  });

  it.each([
    { id: "different-user", organization: ORGANIZATION },
    { id: "user_1", organization: { id: "different-org", name: "Other workspace" } },
  ])("refuses an in-flight save when the broker login no longer matches %j", async (identity) => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials());
    const upload = vi.fn();
    const session = sessionFor(
      baseDir,
      makeClient({
        me: async () => meResponse(identity),
        saveInboxRecap: upload,
      }),
    );
    await expect(
      session.saveInboxRecap({
        request: {} as SaveInboxRecapRequest,
        expectedUserId: "user_1",
        expectedOrganizationId: "org_1",
      }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(upload).not.toHaveBeenCalled();
  });
});
