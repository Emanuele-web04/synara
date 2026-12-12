import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import * as reliability from "./reliability";

import { type AccountHost, EnvironmentId } from "@synara/contracts";
import { decodeJwt } from "jose";

import type { AccountClient } from "@synara/shared/account";
import {
  AccountApiError,
  createAccountClient,
  OrganizationRequiredError,
} from "@synara/shared/account";
import { generateAndPersistHostIdentity, readHostIdentity } from "./hostIdentity";

vi.mock("./tailscaleEndpoint", () => ({
  resolveTailscaleEndpoint: vi.fn(async () => undefined),
}));

import {
  accountApiIssuer,
  accountCredentialsPath,
  ensureLocalAccountHostLinked,
  readAccountCredentials,
  readAccountFile,
  recordRemoteBillingPolicy,
  refreshHostRegistration,
  resolveAccountUrl,
  resolveAuthLoginAccountUrl,
  resolveEnvironmentId,
  runAuthLogin,
  runAuthLogout,
  runStatus,
  selectOrganization,
  SessionExpiredError,
  withFreshAccessToken,
  withLockedAccountFile,
  WORKSPACE_CHANGED_MESSAGE,
  WorkspaceAccessChangedError,
  writeAccountCredentials,
} from "./accountAuth.ts";

describe("accountApiIssuer", () => {
  it("derives the Slice A JWT issuer from the account client origin", () => {
    expect(accountApiIssuer("https://accounts.example.test///")).toBe(
      "https://accounts.example.test/api/v1",
    );
  });
});

const temporaryDirectories: string[] = [];
afterEach(() => vi.restoreAllMocks());

function makeBaseDir(): string {
  const value = fs.mkdtempSync(path.join(os.tmpdir(), "synara-account-auth-test-"));
  temporaryDirectories.push(value);
  return value;
}

afterAll(() => {
  for (const directory of temporaryDirectories) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("readAccountFile failure evidence", () => {
  // An absent file is a machine that never signed in. A file the app cannot
  // read or parse is a stored session it just could not see — the one local
  // path that could fake a sign-out. Both still answer "absent" (every caller
  // recovers the same way), but the second now leaves one non-secret log line
  // naming the failure, so it stops looking like an ordinary expiry.
  it("answers absent for an unparseable file and logs why, once", async () => {
    const baseDir = makeBaseDir();
    fs.writeFileSync(accountCredentialsPath(baseDir), "{ not json");
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(readAccountFile(baseDir)).resolves.toBeUndefined();
      await expect(readAccountFile(baseDir)).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith("[account] session credentials_unreadable", {
        failure: "parse",
      });
    } finally {
      warn.mockRestore();
    }
  });

  it("answers absent for an unreadable file and logs the errno, without secrets", async () => {
    const baseDir = makeBaseDir();
    fs.writeFileSync(accountCredentialsPath(baseDir), JSON.stringify(credentials()));
    fs.chmodSync(accountCredentialsPath(baseDir), 0o000);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // Root ignores the permission bits; the branch under test is unreachable.
      if (process.getuid?.() === 0) return;
      await expect(readAccountFile(baseDir)).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledWith("[account] session credentials_unreadable", {
        failure: "read",
        code: "EACCES",
      });
      expect(JSON.stringify(warn.mock.calls)).not.toContain("refresh");
    } finally {
      fs.chmodSync(accountCredentialsPath(baseDir), 0o600);
      warn.mockRestore();
    }
  });

  it("still answers absent silently for a pre-WorkOS file", async () => {
    const baseDir = makeBaseDir();
    fs.writeFileSync(
      accountCredentialsPath(baseDir),
      JSON.stringify({ deviceToken: "legacy-token" }),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await expect(readAccountFile(baseDir)).resolves.toBeUndefined();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});

function makeStdout() {
  const chunks: string[] = [];
  return {
    write: (text: string) => {
      chunks.push(text);
    },
    text: () => chunks.join(""),
  };
}

const host: AccountHost = {
  id: "host_1",
  environmentId: EnvironmentId.makeUnsafe("env-uuid"),
  name: "workstation",
  platform: "darwin",
  kind: "local",
  endpoints: [{ url: "http://192.168.1.10:3773", transport: "lan" }],
  appVersion: "0.6.4",
  ownerUserId: "user_1",
  discoverable: true,
  linked: true,
  keyGeneration: 1,
  createdAt: "2026-08-01T00:00:00.000Z",
  lastSeenAt: "2026-08-03T12:00:00.000Z",
};

const ORGANIZATION = { id: "org_1", name: "Personal — ada@example.com" };

/** What `/me` returns for a caller acting inside {@link ORGANIZATION}. */
function meResponse(overrides: Record<string, unknown> = {}) {
  return {
    id: "user_1",
    name: "Ada Lovelace",
    email: "ada@example.com",
    organization: ORGANIZATION,
    ...overrides,
  };
}

function organizationRequired(
  organizations: ReadonlyArray<{ id: string; name: string }> = [ORGANIZATION],
): OrganizationRequiredError {
  return new OrganizationRequiredError({ message: "Pick a workspace", organizations });
}

function unimplemented(name: string) {
  return () => Promise.reject(new Error(`${name} should not be called`));
}

const CLIENT_ID = "client_01ABC";
const WORKOS_API_URL = "https://api.workos.example";

/** A credentials file with a live session, as `synara auth` leaves it. */
function base64UrlJson(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function credentials(overrides: Record<string, unknown> = {}) {
  const { linkedHost: linkedHostValue, ...currentOverrides } = overrides;
  return {
    accountUrl: "https://accounts.example.com",
    workosClientId: CLIENT_ID,
    workosApiUrl: WORKOS_API_URL,
    organizationId: ORGANIZATION.id,
    userId: "user_1",
    accessToken: "access-1",
    refreshToken: "refresh-1",
    ...currentOverrides,
    ...(linkedHostValue === true
      ? {
          hostId: typeof currentOverrides.hostId === "string" ? currentOverrides.hostId : "host_1",
          hostOwnerUserId: "user_1",
          hostKeyGeneration: 1,
        }
      : {}),
  };
}

type AccountClientOverrides = Partial<AccountClient> & {
  readonly linkHost?: (token: string, request: any) => Promise<{ host: AccountHost }>;
  readonly unlinkHostFlow?: (proof: string, hostId: string) => Promise<void>;
  readonly reportEndpoints?: (
    proof: string,
    hostId: string,
    request: { readonly endpoints: readonly unknown[]; readonly appVersion?: string },
  ) => Promise<AccountHost>;
};

function makeClient(overrides: AccountClientOverrides): AccountClient {
  let pendingLink: Promise<{ host: AccountHost }> | undefined;
  const linkHost = overrides.linkHost;
  const unlinkHostFlow = overrides.unlinkHostFlow;
  const reportEndpoints = overrides.reportEndpoints;
  return {
    instance: unimplemented("instance"),
    sendOtp: unimplemented("sendOtp"),
    authenticateOtp: unimplemented("authenticateOtp"),
    me: unimplemented("me"),
    updateProfile: unimplemented("updateProfile"),
    updateOrganization: unimplemented("updateOrganization"),
    listHosts: unimplemented("listHosts"),
    startHostLink: linkHost
      ? async (token, request) => {
          pendingLink = Promise.resolve(await linkHost(token, request));
          return Promise.resolve({
            challengeId: "2f1f9dd7-56a5-45cf-b847-12e6658f3720",
            nonce: "bm9uY2U",
            expiresAt: new Date(Date.now() + 300_000).toISOString(),
          });
        }
      : unimplemented("startHostLink"),
    completeHostLink: linkHost
      ? async () => ({ host: (await pendingLink!).host as any })
      : unimplemented("completeHostLink"),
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
    ...(linkHost
      ? {
          startHostLink: async (token: string, request: any) => {
            pendingLink = Promise.resolve(await linkHost(token, request));
            return Promise.resolve({
              challengeId: "2f1f9dd7-56a5-45cf-b847-12e6658f3720",
              nonce: "bm9uY2U",
              expiresAt: new Date(Date.now() + 300_000).toISOString(),
            });
          },
          completeHostLink: async () => ({ host: (await pendingLink!).host as any }),
        }
      : {}),
    ...(unlinkHostFlow
      ? {
          unlinkHost: (proof: string, hostId: string) =>
            unlinkHostFlow(proof, hostId).then(() => host),
        }
      : {}),
    ...(reportEndpoints
      ? {
          replaceHostEndpoints: (proof, hostId, endpoints, appVersion) =>
            reportEndpoints(proof, hostId, { endpoints, ...(appVersion ? { appVersion } : {}) }),
        }
      : {}),
  } as AccountClient;
}

async function persistTestHostIdentity(baseDir: string): Promise<void> {
  const secretsDir = path.join(baseDir, "userdata", "secrets");
  fs.mkdirSync(secretsDir, { recursive: true, mode: 0o700 });
  await generateAndPersistHostIdentity(path.join(secretsDir, "host-identity.json"));
}

function unauthorized(): AccountApiError {
  return new AccountApiError({ code: "unauthorized", status: 401, message: "Unauthorized" });
}

/**
 * Renewal backs off on timers and measures its cooldown on the monotonic
 * clock. Fake both, with jitter pinned to its midpoint so every delay is its
 * nominal value (1s, 2s, 4s between attempts; 5s, then 10s, of cooldown).
 */
function useFakeRenewalClock() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.spyOn(Math, "random").mockReturnValue(0.5);
}

/** Settles `promise`, letting real file I/O finish and skipping each backoff sleep it schedules. */
async function settleSkippingSleeps<A>(promise: Promise<A>): Promise<A> {
  const progress = { settled: false };
  const tracked = promise.finally(() => {
    progress.settled = true;
  });
  tracked.catch(() => {});
  while (!progress.settled) {
    const until = Date.now() + 5;
    while (Date.now() < until) await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersToNextTimerAsync();
  }
  return tracked;
}

function transportFailure(): TypeError {
  return new TypeError("fetch failed");
}

function rotatedPair() {
  return {
    accessToken: "access-2",
    refreshToken: "refresh-2",
    user: { id: "user_1", email: "ada@example.com" },
  };
}

describe("account credential store", () => {
  it("round-trips credentials and keeps the file private", async () => {
    const baseDir = makeBaseDir();
    expect(await readAccountCredentials(baseDir)).toBeUndefined();

    const stored = credentials({ linkedHost: true, hostId: "host_1" });
    await writeAccountCredentials(baseDir, stored);

    expect(await readAccountCredentials(baseDir)).toEqual(stored);

    if (process.platform !== "win32") {
      const stat = await fsp.stat(accountCredentialsPath(baseDir));
      expect(stat.mode & 0o777).toBe(0o600);
    }
  });

  it("ignores a corrupt credentials file instead of throwing", async () => {
    const baseDir = makeBaseDir();
    await fsp.writeFile(accountCredentialsPath(baseDir), "{not json", "utf8");
    expect(await readAccountCredentials(baseDir)).toBeUndefined();
  });

  it("treats a pre-WorkOS credentials file as not signed in", async () => {
    const baseDir = makeBaseDir();
    await fsp.writeFile(
      accountCredentialsPath(baseDir),
      JSON.stringify({
        accountUrl: "https://accounts.example.com",
        deviceToken: "legacy-device-token",
        hostId: "host_1",
        hostOwnerUserId: "user_1",
        hostKeyGeneration: 1,
      }),
      "utf8",
    );

    expect(await readAccountFile(baseDir)).toBeUndefined();
    expect(await readAccountCredentials(baseDir)).toBeUndefined();
  });

  /**
   * A v2 file predates organizations. Its refresh token is still live, but
   * every token minted from it would be org-less and refused by the account,
   * so it is treated as signed out — the same as a v1 file, and for the same
   * reason: re-authenticating is the only thing that fixes it.
   */
  it("treats a v2 credentials file with no organizationId as not signed in", async () => {
    const baseDir = makeBaseDir();
    await fsp.writeFile(
      accountCredentialsPath(baseDir),
      JSON.stringify({
        accountUrl: "https://accounts.example.com",
        workosClientId: CLIENT_ID,
        workosApiUrl: WORKOS_API_URL,
        accessToken: "access-1",
        refreshToken: "refresh-1",
        hostId: "host_1",
      }),
      "utf8",
    );

    expect(await readAccountCredentials(baseDir)).toBeUndefined();
    // An incomplete public-key link is ignored.
    expect(await readAccountFile(baseDir)).not.toHaveProperty("hostId");
  });

  it("reads a file whose session was cleared but keeps its host fields", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, {
      accountUrl: "https://accounts.example.com",
      workosClientId: CLIENT_ID,
      workosApiUrl: WORKOS_API_URL,
      hostId: "host_1",
      hostOwnerUserId: "user_1",
      hostKeyGeneration: 1,
    });

    expect(await readAccountFile(baseDir)).toMatchObject({
      hostId: "host_1",
      hostOwnerUserId: "user_1",
      hostKeyGeneration: 1,
    });
    expect(await readAccountCredentials(baseDir)).toBeUndefined();
  });
});

describe("remote billing policy hint", () => {
  const expected = {
    accountUrl: "https://accounts.example.com",
    hostId: "host_1",
    ownerUserId: "user_1",
  };

  it("retains an authenticated policy across restart and permits an explicit rollback", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials({ linkedHost: true }));
    expect(await recordRemoteBillingPolicy(baseDir, expected, true)).toBe(true);
    expect((await readAccountFile(baseDir))?.remoteBillingPolicy).toEqual({
      apiIssuer: accountApiIssuer(expected.accountUrl),
      hostId: expected.hostId,
      ownerUserId: expected.ownerUserId,
      enforced: true,
    });
    expect(await recordRemoteBillingPolicy(baseDir, expected, false)).toBe(true);
    expect((await readAccountFile(baseDir))?.remoteBillingPolicy?.enforced).toBe(false);
  });

  it.each(["accountUrl", "hostId", "ownerUserId"] as const)(
    "ignores a response for a previous %s without changing the current credentials",
    async (field) => {
      const baseDir = makeBaseDir();
      await writeAccountCredentials(baseDir, credentials({ linkedHost: true }));
      const before = await fsp.readFile(accountCredentialsPath(baseDir), "utf8");
      expect(
        await recordRemoteBillingPolicy(baseDir, { ...expected, [field]: "changed" }, true),
      ).toBe(false);
      expect(await fsp.readFile(accountCredentialsPath(baseDir), "utf8")).toBe(before);
    },
  );

  it.each(["apiIssuer", "hostId", "ownerUserId", "enforced", "unlinked"] as const)(
    "does not restore a stale or malformed %s hint",
    async (field) => {
      const baseDir = makeBaseDir();
      const hint = {
        apiIssuer: accountApiIssuer(expected.accountUrl),
        hostId: expected.hostId,
        ownerUserId: expected.ownerUserId,
        enforced: true,
      };
      const stored = credentials({
        linkedHost: field !== "unlinked",
        remoteBillingPolicy: { ...hint, ...(field === "unlinked" ? {} : { [field]: "changed" }) },
      });
      await fsp.writeFile(accountCredentialsPath(baseDir), JSON.stringify(stored), "utf8");
      expect((await readAccountFile(baseDir))?.remoteBillingPolicy).toBeUndefined();
    },
  );

  it("merges a policy after a concurrent token rotation without restoring older tokens", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials({ linkedHost: true }));
    let entered!: () => void;
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const resume = new Promise<void>((resolve) => {
      release = resolve;
    });
    const rotation = withLockedAccountFile(baseDir, async () => {
      entered();
      await resume;
      const current = await readAccountFile(baseDir);
      if (!current) throw new Error("Missing test account");
      await writeAccountCredentials(baseDir, {
        ...current,
        accessToken: "access-2",
        refreshToken: "refresh-2",
      });
    });
    await held;
    const recording = recordRemoteBillingPolicy(baseDir, expected, true);
    release();
    await rotation;
    expect(await recording).toBe(true);
    expect(await readAccountFile(baseDir)).toMatchObject({
      accessToken: "access-2",
      refreshToken: "refresh-2",
      remoteBillingPolicy: { enforced: true },
    });
  });
});

describe("withFreshAccessToken", () => {
  it.each(["accountUrl", "userId", "organizationId", "hostId"] as const)(
    "refuses a background upload after its %s changes, before passing any token to the client",
    async (field) => {
      const baseDir = makeBaseDir();
      const expected = { ...credentials(), userId: "user_1", hostId: "host_1" };
      await writeAccountCredentials(baseDir, { ...expected, [field]: "changed" });
      const upload = vi.fn(async () => undefined);
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const attempt = () =>
        withFreshAccessToken(
          { baseDir, client: makeClient({}), expectedIdentity: expected },
          upload,
        );
      await expect(attempt()).rejects.toBeInstanceOf(WorkspaceAccessChangedError);
      // A background poller repeating the refused call logs the fence once.
      await expect(attempt()).rejects.toBeInstanceOf(WorkspaceAccessChangedError);
      expect(upload).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledExactlyOnceWith("[account] session identity_fence", {
        fence: "expected_identity_before_send",
        field,
      });
    },
  );

  it("passes the stored access token straight through when it is accepted", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials());

    const seen: string[] = [];
    const result = await withFreshAccessToken(
      { baseDir, client: makeClient({}) },
      (accessToken) => {
        seen.push(accessToken);
        return Promise.resolve("ok");
      },
    );

    expect(result).toBe("ok");
    expect(seen).toEqual(["access-1"]);
  });

  it("persists the rotated pair before retrying, so a crash mid-retry cannot lose it", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials({ linkedHost: true }));

    // Read back inside the retry, not after it: a helper that wrote the new
    // pair only once `fn` resolved would still pass an after-the-fact
    // assertion while leaving a window where the spent token is all that is
    // on disk.
    let onDiskDuringRetry: unknown;
    const attempts: string[] = [];
    const result = await withFreshAccessToken(
      {
        baseDir,
        client: makeClient({
          refreshAccessToken: (options) => {
            // The organization must ride along on every renewal: without it
            // the provider mints an org-less token and the very next call 403s.
            expect(options).toEqual({
              refreshToken: "refresh-1",
              organizationId: ORGANIZATION.id,
            });
            return Promise.resolve({
              accessToken: "access-2",
              refreshToken: "refresh-2",
              user: { id: "user_1", email: "ada@example.com" },
            });
          },
        }),
      },
      async (accessToken) => {
        attempts.push(accessToken);
        if (attempts.length === 1) throw unauthorized();
        onDiskDuringRetry = await readAccountCredentials(baseDir);
        return "ok";
      },
    );

    expect(result).toBe("ok");
    expect(attempts).toEqual(["access-1", "access-2"]);
    expect(onDiskDuringRetry).toEqual(
      credentials({ accessToken: "access-2", refreshToken: "refresh-2", linkedHost: true }),
    );
  });

  describe("renewing before a doomed request", () => {
    const lifetimeSeconds = 300;
    const jwt = (iatSeconds: number) =>
      `${base64UrlJson({ alg: "none" })}.${base64UrlJson({
        iat: iatSeconds,
        exp: iatSeconds + lifetimeSeconds,
      })}.fixture`;
    const renewal = () =>
      vi.fn(async () => ({
        accessToken: "access-2",
        refreshToken: "refresh-2",
        user: { id: "user_1", email: "ada@example.com" },
      }));

    afterEach(() => {
      vi.useRealTimers();
    });

    it("keeps sending a token the wall clock calls expired when the account accepts it", async () => {
      // This machine's clock runs an hour ahead: by its clock the token expired long ago.
      const baseDir = makeBaseDir();
      const token = jwt(Math.floor(Date.now() / 1_000) - 3_600);
      await writeAccountCredentials(baseDir, credentials({ accessToken: token }));
      const refreshAccessToken = renewal();
      const client = makeClient({ refreshAccessToken });
      for (let call = 0; call < 3; call++)
        await withFreshAccessToken({ baseDir, client }, async (accessToken) => {
          expect(accessToken).toBe(token);
        });
      expect(refreshAccessToken).not.toHaveBeenCalled();
    });

    it("renews once, before sending, after holding the token for its whole lifetime", async () => {
      vi.useFakeTimers({ toFake: ["performance"] });
      const baseDir = makeBaseDir();
      const token = jwt(Math.floor(Date.now() / 1_000));
      await writeAccountCredentials(baseDir, credentials({ accessToken: token }));
      const refreshAccessToken = renewal();
      const client = makeClient({ refreshAccessToken });
      const sent: string[] = [];
      const send = () =>
        withFreshAccessToken({ baseDir, client }, async (accessToken) => {
          sent.push(accessToken === token ? "first" : accessToken);
        });
      await send();
      vi.advanceTimersByTime(lifetimeSeconds * 1_000 - 1);
      await send();
      vi.advanceTimersByTime(1);
      await send();
      await send();
      expect(sent).toEqual(["first", "first", "access-2", "access-2"]);
      expect(refreshAccessToken).toHaveBeenCalledOnce();
    });

    // Waking a laptop renews before sending; being offline for that moment
    // must not cost the session.
    it.each([
      { name: "this machine is offline", offline: transportFailure() },
      {
        name: "the account service is restarting",
        offline: new AccountApiError({
          code: "internal_error",
          status: 503,
          message: "Account service temporarily unavailable",
        }),
      },
      {
        name: "the account service never started the refresh",
        offline: new AccountApiError({
          code: "refresh_not_attempted",
          status: 429,
          message: "Account service temporarily unavailable — the refresh was not attempted",
        }),
      },
    ])("keeps the session when the early renewal fails because $name", async ({ offline }) => {
      useFakeRenewalClock();
      vi.spyOn(console, "warn").mockImplementation(() => {});
      const baseDir = makeBaseDir();
      const token = jwt(Math.floor(Date.now() / 1_000));
      const stored = credentials({ accessToken: token });
      await writeAccountCredentials(baseDir, stored);
      const refreshAccessToken = vi
        .fn<AccountClient["refreshAccessToken"]>()
        .mockRejectedValue(offline);
      const client = makeClient({ refreshAccessToken });
      const sent: string[] = [];
      const send = () =>
        settleSkippingSleeps(
          withFreshAccessToken({ baseDir, client }, async (accessToken) => {
            sent.push(accessToken === token ? "first" : accessToken);
          }),
        );
      await send();
      vi.advanceTimersByTime(lifetimeSeconds * 1_000);

      const caught = await send().catch((error: unknown) => error);
      expect(caught).toBe(offline);
      expect(caught).not.toBeInstanceOf(SessionExpiredError);
      expect(sent).toEqual(["first"]);
      expect(await readAccountFile(baseDir)).toEqual(stored);

      refreshAccessToken.mockReset().mockResolvedValue(rotatedPair());
      vi.advanceTimersByTime(5_000);
      await send();
      expect(sent).toEqual(["first", "access-2"]);
    });
  });

  it("retries only once, surfacing a second rejection to the caller", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials());

    let attempts = 0;
    await expect(
      withFreshAccessToken(
        {
          baseDir,
          client: makeClient({
            refreshAccessToken: () =>
              Promise.resolve({
                accessToken: "access-2",
                refreshToken: "refresh-2",
                user: { id: "user_1", email: "ada@example.com" },
              }),
          }),
        },
        () => {
          attempts += 1;
          return Promise.reject(unauthorized());
        },
      ),
    ).rejects.toBeInstanceOf(AccountApiError);
    expect(attempts).toBe(2);
  });

  it.each([
    { name: "a network failure", error: new Error("ECONNREFUSED") },
    {
      name: "an organization rename refusal",
      error: new AccountApiError({
        code: "organization_rename_not_allowed",
        status: 403,
        message: "Only personal workspaces can be renamed",
      }),
    },
    {
      name: "a subscription refusal",
      error: new AccountApiError({
        code: "subscription_required",
        status: 403,
        message: "Remote access requires an active Synara Alto subscription",
      }),
    },
  ])("does not refresh on $name", async ({ error }) => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials());

    await expect(
      withFreshAccessToken({ baseDir, client: makeClient({}) }, () => Promise.reject(error)),
    ).rejects.toBe(error);
    expect(await readAccountCredentials(baseDir)).toEqual(credentials());
  });

  describe("when renewal fails without a terminal refusal", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    // WorkOS answers a replay of the just-rotated token with the same pair, so
    // a lost reply is recovered by presenting the same token again.
    it("replays the same refresh token after a lost rotation response and keeps the session", async () => {
      useFakeRenewalClock();
      const reports = vi.spyOn(reliability, "reportReliabilityIssue").mockImplementation(() => {});
      const baseDir = makeBaseDir();
      await writeAccountCredentials(baseDir, credentials({ linkedHost: true }));
      const refreshAccessToken = vi
        .fn<AccountClient["refreshAccessToken"]>()
        .mockRejectedValueOnce(transportFailure())
        .mockRejectedValueOnce(
          new AccountApiError({ code: "internal_error", status: 503, message: "Unavailable" }),
        )
        .mockResolvedValueOnce(rotatedPair());

      const result = await settleSkippingSleeps(
        withFreshAccessToken(
          { baseDir, client: makeClient({ refreshAccessToken }) },
          (accessToken) =>
            accessToken === "access-1" ? Promise.reject(unauthorized()) : Promise.resolve("ok"),
        ),
      );

      expect(result).toBe("ok");
      expect(refreshAccessToken).toHaveBeenCalledTimes(3);
      for (const call of refreshAccessToken.mock.calls)
        expect(call).toEqual([{ refreshToken: "refresh-1", organizationId: ORGANIZATION.id }]);
      expect(await readAccountFile(baseDir)).toEqual(
        credentials({ accessToken: "access-2", refreshToken: "refresh-2", linkedHost: true }),
      );
      expect(reports).not.toHaveBeenCalled();
    });

    it("replays a rotated token within the provider grace when the first response stalls", async () => {
      useFakeRenewalClock();
      vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(new DOMException("Timed out", "TimeoutError")), ms);
        return controller.signal;
      });
      const baseDir = makeBaseDir();
      const stored = credentials();
      await writeAccountCredentials(baseDir, stored);
      let rotatedAt: number | undefined;
      vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
        expect(JSON.parse(String(init?.body)).refreshToken).toBe(stored.refreshToken);
        if (rotatedAt === undefined) {
          rotatedAt = performance.now();
          const signal = init!.signal!;
          return new Promise((_resolve, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          });
        }
        if (performance.now() - rotatedAt >= 30_000)
          return Response.json({ error: "unauthorized", message: "Spent" }, { status: 401 });
        return Response.json(rotatedPair());
      });
      const client = createAccountClient({ baseUrl: stored.accountUrl });

      await expect(
        settleSkippingSleeps(
          withFreshAccessToken({ baseDir, client }, async (token) => {
            if (token === stored.accessToken) throw unauthorized();
            return token;
          }),
        ),
      ).resolves.toBe("access-2");
      expect(await readAccountFile(baseDir)).toMatchObject({
        accessToken: "access-2",
        refreshToken: "refresh-2",
      });
    });

    // The failure must reach the caller unchanged: reporting it as an expired
    // session would send the user to re-authenticate over an outage.
    it.each([
      { name: "a transport failure", error: transportFailure() },
      {
        name: "a client timeout",
        error: new AccountApiError({ code: "internal_error", status: 408, message: "Timeout" }),
      },
      {
        name: "upstream contention",
        error: new AccountApiError({ code: "rate_limited", status: 429, message: "Slow down" }),
      },
      {
        name: "a provider outage",
        error: new AccountApiError({ code: "internal_error", status: 503, message: "Down" }),
      },
    ])("keeps the stored pair after $name exhausts the retries", async ({ error }) => {
      useFakeRenewalClock();
      const reports = vi.spyOn(reliability, "reportReliabilityIssue").mockImplementation(() => {});
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const baseDir = makeBaseDir();
      await writeAccountCredentials(baseDir, credentials({ linkedHost: true }));
      const refreshAccessToken = vi
        .fn<AccountClient["refreshAccessToken"]>()
        .mockRejectedValue(error);

      const caught = await settleSkippingSleeps(
        withFreshAccessToken({ baseDir, client: makeClient({ refreshAccessToken }) }, () =>
          Promise.reject(unauthorized()),
        ),
      ).catch((failure: unknown) => failure);

      expect(caught).toBe(error);
      expect(caught).not.toBeInstanceOf(SessionExpiredError);
      expect(refreshAccessToken).toHaveBeenCalledTimes(4);
      for (const call of refreshAccessToken.mock.calls)
        expect(call).toEqual([{ refreshToken: "refresh-1", organizationId: ORGANIZATION.id }]);
      expect(await readAccountFile(baseDir)).toEqual(credentials({ linkedHost: true }));
      expect(reports).toHaveBeenCalledExactlyOnceWith("account.refresh_uncertain");
      expect(warn).toHaveBeenCalledExactlyOnceWith("[account] session refresh_failed", {
        ...(error instanceof AccountApiError
          ? { status: error.status, code: error.code }
          : { failure: "TypeError" }),
        outcome: "transient",
        attempts: 4,
        failedSeries: 1,
        retryInMs: 5_000,
        legacyPendingMarker: false,
      });
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/refresh-1|access-1|user_1|org_1|ada@/);
    });

    it("makes later callers wait out a growing cooldown, then retries the same token", async () => {
      useFakeRenewalClock();
      const baseDir = makeBaseDir();
      await writeAccountCredentials(baseDir, credentials());
      // The account service answers but its identity provider does not, so a
      // caller it just answered has no reason to expect a different outcome.
      const outage = new AccountApiError({
        code: "internal_error",
        status: 502,
        message: "Identity provider is unavailable",
      });
      const refreshAccessToken = vi
        .fn<AccountClient["refreshAccessToken"]>()
        .mockRejectedValue(outage);
      const client = makeClient({ refreshAccessToken });
      const operation = () =>
        settleSkippingSleeps(
          withFreshAccessToken({ baseDir, client }, (accessToken) =>
            accessToken === "access-1" ? Promise.reject(unauthorized()) : Promise.resolve("ok"),
          ),
        );

      await expect(operation()).rejects.toBe(outage);
      expect(refreshAccessToken).toHaveBeenCalledTimes(4);

      // Pollers arriving during the cooldown fail fast without a request.
      await expect(operation()).rejects.toBe(outage);
      vi.advanceTimersByTime(4_999);
      await expect(operation()).rejects.toBe(outage);
      expect(refreshAccessToken).toHaveBeenCalledTimes(4);

      // The next series runs once it passes, and a second failure doubles the wait.
      vi.advanceTimersByTime(1);
      await expect(operation()).rejects.toBe(outage);
      expect(refreshAccessToken).toHaveBeenCalledTimes(8);
      vi.advanceTimersByTime(9_999);
      await expect(operation()).rejects.toBe(outage);
      expect(refreshAccessToken).toHaveBeenCalledTimes(8);

      refreshAccessToken.mockReset().mockResolvedValue(rotatedPair());
      vi.advanceTimersByTime(1);
      await expect(operation()).resolves.toBe("ok");
      expect(refreshAccessToken).toHaveBeenCalledExactlyOnceWith({
        refreshToken: "refresh-1",
        organizationId: ORGANIZATION.id,
      });
      expect(await readAccountFile(baseDir)).toEqual(
        credentials({ accessToken: "access-2", refreshToken: "refresh-2" }),
      );
    });

    it("renews early, once, when the service that was unreachable answers again", async () => {
      useFakeRenewalClock();
      const baseDir = makeBaseDir();
      await writeAccountCredentials(baseDir, credentials());
      const outage = transportFailure();
      const refreshAccessToken = vi
        .fn<AccountClient["refreshAccessToken"]>()
        .mockRejectedValue(outage);
      const client = makeClient({ refreshAccessToken });
      // The service answering 401 is what makes the renewal run.
      const answered = () =>
        settleSkippingSleeps(
          withFreshAccessToken({ baseDir, client }, (accessToken) =>
            accessToken === "access-1" ? Promise.reject(unauthorized()) : Promise.resolve("ok"),
          ),
        );

      await expect(answered()).rejects.toBe(outage);
      expect(refreshAccessToken).toHaveBeenCalledTimes(4);

      // Still inside the cooldown, the service answers this caller: one early series.
      await expect(answered()).rejects.toBe(outage);
      expect(refreshAccessToken).toHaveBeenCalledTimes(8);
      // That early series is spent; later callers wait out the (doubled) cooldown.
      await expect(answered()).rejects.toBe(outage);
      vi.advanceTimersByTime(9_999);
      await expect(answered()).rejects.toBe(outage);
      expect(refreshAccessToken).toHaveBeenCalledTimes(8);

      // The next ordinary series fails too, which allows one early series again.
      vi.advanceTimersByTime(1);
      await expect(answered()).rejects.toBe(outage);
      expect(refreshAccessToken).toHaveBeenCalledTimes(12);
      refreshAccessToken.mockReset().mockResolvedValue(rotatedPair());
      await expect(answered()).resolves.toBe("ok");
      expect(refreshAccessToken).toHaveBeenCalledTimes(1);
      expect(await readAccountFile(baseDir)).toEqual(
        credentials({ accessToken: "access-2", refreshToken: "refresh-2" }),
      );
    });

    it("keeps the recovery probe available for a response received after the failure", async () => {
      useFakeRenewalClock();
      const baseDir = makeBaseDir();
      await writeAccountCredentials(baseDir, credentials());
      const outage = transportFailure();
      const started = Promise.withResolvers<void>();
      const queued = Promise.withResolvers<void>();
      const refreshAccessToken = vi.fn<AccountClient["refreshAccessToken"]>(async () => {
        started.resolve();
        throw outage;
      });
      const client = makeClient({ refreshAccessToken });
      const first = withFreshAccessToken({ baseDir, client }, async () => {
        throw unauthorized();
      });
      await started.promise;
      const second = withFreshAccessToken({ baseDir, client }, async () => {
        queued.resolve();
        throw unauthorized();
      });
      await queued.promise;
      await settleSkippingSleeps(Promise.allSettled([first, second]));
      expect(refreshAccessToken).toHaveBeenCalledTimes(4);

      refreshAccessToken.mockResolvedValue(rotatedPair());
      await expect(
        withFreshAccessToken({ baseDir, client }, async (token) => {
          if (token === "access-1") throw unauthorized();
          return token;
        }),
      ).resolves.toBe("access-2");
    });

    it("waits for the next renewal, without an in-call retry, when the account API never sent the token", async () => {
      useFakeRenewalClock();
      const reports = vi.spyOn(reliability, "reportReliabilityIssue").mockImplementation(() => {});
      const baseDir = makeBaseDir();
      const stored = credentials({ linkedHost: true });
      await writeAccountCredentials(baseDir, stored);
      const rateLimit = new AccountApiError({
        code: "refresh_not_attempted",
        status: 429,
        message: "Too many refresh attempts — wait a minute",
      });
      const refreshAccessToken = vi
        .fn<AccountClient["refreshAccessToken"]>()
        .mockRejectedValueOnce(rateLimit)
        .mockResolvedValueOnce(rotatedPair());
      const client = makeClient({ refreshAccessToken });
      const operation = () =>
        settleSkippingSleeps(
          withFreshAccessToken({ baseDir, client }, async (token) => {
            if (token === stored.accessToken) throw unauthorized();
            return token;
          }),
        );

      await expect(operation()).rejects.toBe(rateLimit);
      expect(refreshAccessToken).toHaveBeenCalledTimes(1);
      expect(reports).toHaveBeenCalledExactlyOnceWith("account.refresh_rate_limited");
      expect(await readAccountFile(baseDir)).toEqual(stored);

      vi.advanceTimersByTime(5_000);
      await expect(operation()).resolves.toBe("access-2");
      expect(refreshAccessToken).toHaveBeenNthCalledWith(2, {
        refreshToken: stored.refreshToken,
        organizationId: stored.organizationId,
      });
      expect(await readAccountFile(baseDir)).toEqual({
        ...stored,
        accessToken: "access-2",
        refreshToken: "refresh-2",
      });
    });

    it("keeps the session, without an in-call retry, when a proxy does not recognize the refresh endpoint", async () => {
      useFakeRenewalClock();
      const baseDir = makeBaseDir();
      const stored = credentials({ linkedHost: true });
      await writeAccountCredentials(baseDir, stored);
      const refusal = new AccountApiError({
        status: 404,
        code: "internal_error",
        message: "Refresh endpoint unavailable",
      });
      const refreshAccessToken = vi
        .fn<AccountClient["refreshAccessToken"]>()
        .mockRejectedValue(refusal);
      const client = makeClient({ refreshAccessToken });
      const operation = () =>
        settleSkippingSleeps(
          withFreshAccessToken({ baseDir, client }, () => Promise.reject(unauthorized())),
        );

      await expect(operation()).rejects.toBe(refusal);
      expect(refreshAccessToken).toHaveBeenCalledTimes(1);
      expect(await readAccountFile(baseDir)).toEqual(stored);
      vi.advanceTimersByTime(5_000);
      await expect(operation()).rejects.toBe(refusal);
      expect(refreshAccessToken).toHaveBeenCalledTimes(2);
      expect(await readAccountFile(baseDir)).toEqual(stored);
    });
  });

  describe("a file left with a released version's pending-refresh marker", () => {
    const legacyFile = () => ({
      ...credentials({ linkedHost: true }),
      refreshPendingTokenHash: createHash("sha256").update("refresh-1").digest("hex"),
    });

    it("loads, retries the same token and drops the marker with the rotation", async () => {
      const baseDir = makeBaseDir();
      await writeAccountCredentials(baseDir, legacyFile());
      expect(await readAccountCredentials(baseDir)).toEqual(legacyFile());
      const refreshAccessToken = vi
        .fn<AccountClient["refreshAccessToken"]>()
        .mockResolvedValue(rotatedPair());

      await expect(
        withFreshAccessToken(
          { baseDir, client: makeClient({ refreshAccessToken }) },
          (accessToken) =>
            accessToken === "access-1" ? Promise.reject(unauthorized()) : Promise.resolve("ok"),
        ),
      ).resolves.toBe("ok");

      expect(refreshAccessToken).toHaveBeenCalledExactlyOnceWith({
        refreshToken: "refresh-1",
        organizationId: ORGANIZATION.id,
      });
      expect(await readAccountFile(baseDir)).toEqual(
        credentials({ accessToken: "access-2", refreshToken: "refresh-2", linkedHost: true }),
      );
      expect(fs.readFileSync(accountCredentialsPath(baseDir), "utf8")).not.toContain(
        "refreshPendingTokenHash",
      );
    });

    it("signs out, keeping the host fields, when the provider refuses that token", async () => {
      const baseDir = makeBaseDir();
      await writeAccountCredentials(baseDir, legacyFile());

      await expect(
        withFreshAccessToken(
          {
            baseDir,
            client: makeClient({ refreshAccessToken: () => Promise.reject(unauthorized()) }),
          },
          () => Promise.reject(unauthorized()),
        ),
      ).rejects.toBeInstanceOf(SessionExpiredError);

      expect(await readAccountFile(baseDir)).toEqual({
        accountUrl: "https://accounts.example.com",
        workosClientId: CLIENT_ID,
        workosApiUrl: WORKOS_API_URL,
        hostId: "host_1",
        hostOwnerUserId: "user_1",
        hostKeyGeneration: 1,
      });
    });
  });

  it("signs the session out but keeps the host fields when the refresh token is spent", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials({ linkedHost: true, hostId: "host_1" }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    await expect(
      withFreshAccessToken(
        {
          baseDir,
          client: makeClient({
            refreshAccessToken: () =>
              Promise.reject(
                new AccountApiError({
                  code: "unauthorized",
                  status: 401,
                  message: "Refresh token is invalid",
                }),
              ),
          }),
        },
        () => Promise.reject(unauthorized()),
      ),
    ).rejects.toBeInstanceOf(SessionExpiredError);

    expect(await readAccountCredentials(baseDir)).toBeUndefined();
    expect(await readAccountFile(baseDir)).toEqual({
      accountUrl: "https://accounts.example.com",
      workosClientId: CLIENT_ID,
      workosApiUrl: WORKOS_API_URL,
      hostId: "host_1",
      hostOwnerUserId: "user_1",
      hostKeyGeneration: 1,
    });
    expect(warn).toHaveBeenCalledExactlyOnceWith("[account] session refresh_rejected", {
      status: 401,
      code: "unauthorized",
      attempt: 1,
      failedSeriesBefore: 0,
      legacyPendingMarker: false,
    });
  });

  // The double-spend race: WorkOS refresh tokens are single-use, so two
  // concurrent expired-token operations that both consumed the stored token
  // must not both redeem it — and the loser must not clear the winner's
  // rotated pair off disk. Renewal is serialized and compare-and-swapped, so
  // the loser re-reads and rides the winner's stored pair instead.
  it("lets concurrent expired-token operations share one rotation instead of double-spending", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials({ linkedHost: true }));

    // Single-use semantics, as WorkOS enforces them: only the stored token
    // redeems, exactly once.
    let liveRefreshToken = "refresh-1";
    let refreshCalls = 0;
    const client = makeClient({
      refreshAccessToken: (options) => {
        refreshCalls += 1;
        if (options.refreshToken !== liveRefreshToken) {
          return Promise.reject(
            new AccountApiError({
              code: "unauthorized",
              status: 401,
              message: "Refresh token is invalid or spent",
            }),
          );
        }
        liveRefreshToken = "refresh-2";
        return Promise.resolve({
          accessToken: "access-2",
          refreshToken: "refresh-2",
          user: { id: "user_1", email: "ada@example.com" },
        });
      },
    });

    // Both operations reject their first (stale) token, forcing both into
    // renewal with the same consumed refresh token.
    const operation = () =>
      withFreshAccessToken({ baseDir, client }, (accessToken) =>
        accessToken === "access-1" ? Promise.reject(unauthorized()) : Promise.resolve(accessToken),
      );

    const [first, second] = await Promise.all([operation(), operation()]);

    expect(first).toBe("access-2");
    expect(second).toBe("access-2");
    // Exactly one redemption: the loser saw the rotated pair on re-read and
    // never presented the spent token.
    expect(refreshCalls).toBe(1);
    expect(await readAccountCredentials(baseDir)).toEqual(
      credentials({ accessToken: "access-2", refreshToken: "refresh-2", linkedHost: true }),
    );
  });

  // A caller that decided "this session is dead" from a stale snapshot must
  // not clear the fresh session another caller stored since: the clear is
  // compare-and-swapped on the refresh token it consumed.
  it("does not let a stale workspace-changed clear overwrite a newly rotated session", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials({ linkedHost: true }));

    let releaseFn: ((error: unknown) => void) | undefined;
    const gate = new Promise<never>((_, reject) => {
      releaseFn = reject;
    });

    // Operation A: stalls inside `fn` holding the stale snapshot, then fails
    // with the workspace-changed refusal.
    const stale = withFreshAccessToken({ baseDir, client: makeClient({}) }, () => gate).catch(
      (error: unknown) => error,
    );

    // Meanwhile the session rotates and a host link is stored.
    await writeAccountCredentials(
      baseDir,
      credentials({
        accessToken: "access-2",
        refreshToken: "refresh-2",
        linkedHost: true,
        hostId: "host_2",
      }),
    );

    releaseFn?.(organizationRequired());
    const caught = await stale;
    expect(caught).toBeInstanceOf(WorkspaceAccessChangedError);

    // The stale clear was skipped: the rotated session and its host fields
    // survive untouched.
    expect(await readAccountCredentials(baseDir)).toEqual(
      credentials({
        accessToken: "access-2",
        refreshToken: "refresh-2",
        linkedHost: true,
        hostId: "host_2",
      }),
    );
  });
});

describe("selectOrganization", () => {
  it("returns the only workspace", async () => {
    await expect(selectOrganization([ORGANIZATION])).resolves.toEqual(ORGANIZATION);
  });

  // V1 is personal-org-only, matching the in-app flow: several workspaces
  // fail closed with the same classified error, so the CLI and desktop paths
  // are indistinguishable — no interactive picker until workspace selection
  // ships for both.
  it("fails closed when the account offers several workspaces", async () => {
    const caught = await selectOrganization([ORGANIZATION, { id: "org_2", name: "Acme" }]).catch(
      (error: unknown) => error,
    );
    expect(caught).toBeInstanceOf(AccountApiError);
    expect(caught).toMatchObject({
      code: "multiple_organizations_unsupported",
      status: 403,
      message: "Multiple workspaces aren't supported yet",
    });
  });

  it("explains rather than crashing when the account offers no workspace at all", async () => {
    await expect(selectOrganization([])).rejects.toThrow("no workspace");
  });
});

describe("withFreshAccessToken and workspace access", () => {
  /**
   * Membership revoked mid-session. Renewing would mint another token for the
   * same dead organization, so the refresh is skipped entirely — a retry here
   * would be a guaranteed second failure and a spent refresh token.
   */
  it.each([
    { when: "on the original request", renewed: false },
    { when: "after renewal", renewed: true },
  ])("clears the session when the workspace is refused $when", async ({ renewed }) => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials({ linkedHost: true, hostId: "host_1" }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const refreshAccessToken = vi.fn().mockResolvedValue(rotatedPair());
    await expect(
      withFreshAccessToken(
        {
          baseDir,
          client: makeClient({ refreshAccessToken }),
        },
        (token) => {
          if (renewed && token === "access-1") return Promise.reject(unauthorized());
          return Promise.reject(organizationRequired([]));
        },
      ),
    ).rejects.toBeInstanceOf(WorkspaceAccessChangedError);

    expect(refreshAccessToken).toHaveBeenCalledTimes(renewed ? 1 : 0);
    expect(warn).toHaveBeenCalledExactlyOnceWith("[account] session workspace_refused", {
      cleared: true,
      organizations: 0,
    });
    expect(await readAccountCredentials(baseDir)).toBeUndefined();
    // The host registration survives, and so does everything but the session
    // — including the now-meaningless organization choice.
    expect(await readAccountFile(baseDir)).toEqual({
      accountUrl: "https://accounts.example.com",
      workosClientId: CLIENT_ID,
      workosApiUrl: WORKOS_API_URL,
      hostId: "host_1",
      hostOwnerUserId: "user_1",
      hostKeyGeneration: 1,
    });
  });

  it("keeps the organization across a token rotation", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials());

    const attempts: string[] = [];
    await withFreshAccessToken(
      {
        baseDir,
        client: makeClient({
          refreshAccessToken: () =>
            Promise.resolve({
              accessToken: "access-2",
              refreshToken: "refresh-2",
              user: { id: "user_1", email: "ada@example.com" },
            }),
        }),
      },
      (accessToken) => {
        attempts.push(accessToken);
        return attempts.length === 1 ? Promise.reject(unauthorized()) : Promise.resolve("ok");
      },
    );

    // Losing it here would leave the next command unable to refresh into the
    // workspace this machine's hosts actually belong to.
    expect(await readAccountCredentials(baseDir)).toEqual(
      credentials({ accessToken: "access-2", refreshToken: "refresh-2" }),
    );
  });
});

describe("resolveEnvironmentId", () => {
  it("reuses the id the server persisted", async () => {
    const baseDir = makeBaseDir();
    const stateDir = path.join(baseDir, "userdata");
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(stateDir, "environment-id"), "persisted-env-id\n", "utf8");

    expect(await resolveEnvironmentId(baseDir)).toBe("persisted-env-id");
  });

  it("generates and persists an id the server will later read back", async () => {
    const baseDir = makeBaseDir();
    const generated = await resolveEnvironmentId(baseDir);
    expect(generated).toMatch(/^[0-9a-f-]{36}$/u);
    expect(fs.readFileSync(path.join(baseDir, "userdata", "environment-id"), "utf8")).toBe(
      `${generated}\n`,
    );
    expect(await resolveEnvironmentId(baseDir)).toBe(generated);
  });

  // First-time creation is exclusive: `synara auth` and a starting server can
  // both see the file missing, and last-writer-wins would leave one of them
  // registering a host under an id nobody persisted (a phantom host).
  it("resolves concurrent first-time callers to one persisted id", async () => {
    const baseDir = makeBaseDir();
    const ids = await Promise.all(Array.from({ length: 8 }, () => resolveEnvironmentId(baseDir)));

    const persisted = fs
      .readFileSync(path.join(baseDir, "userdata", "environment-id"), "utf8")
      .trim();
    expect(persisted).toMatch(/^[0-9a-f-]{36}$/u);
    // Every caller — winners and losers alike — got the persisted id.
    expect(new Set(ids)).toEqual(new Set([persisted]));
  });
});

describe("resolveAccountUrl", () => {
  it("prefers the flag, falls back to the environment, and trims", () => {
    expect(
      resolveAccountUrl({
        flag: "https://flag.example ",
        env: { SYNARA_ACCOUNT_URL: "https://env" },
      }),
    ).toBe("https://flag.example");
    expect(resolveAccountUrl({ env: { SYNARA_ACCOUNT_URL: " https://env " } })).toBe("https://env");
    expect(resolveAccountUrl({ env: {} })).toBeUndefined();
    expect(resolveAccountUrl({ flag: "  ", env: { SYNARA_ACCOUNT_URL: "" } })).toBeUndefined();
  });
});

describe("resolveAuthLoginAccountUrl", () => {
  // The signed-in session already recorded which service minted its tokens;
  // `synara auth` must use it even with no env/flag configured at all.
  it("uses the persisted session's accountUrl when no explicit URL is given", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials());

    await expect(resolveAuthLoginAccountUrl({ baseDir, explicitUrl: undefined })).resolves.toBe(
      "https://accounts.example.com",
    );
  });

  it("accepts an explicit URL that matches the persisted session", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials());

    await expect(
      resolveAuthLoginAccountUrl({ baseDir, explicitUrl: "https://accounts.example.com" }),
    ).resolves.toBe("https://accounts.example.com");
  });

  // Sending the stored token to a DIFFERENT service is exactly what this
  // resolution exists to prevent: refuse loudly, do not pick either side.
  it("refuses a conflicting explicit URL instead of sending the stored token elsewhere", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials());

    await expect(
      resolveAuthLoginAccountUrl({ baseDir, explicitUrl: "https://other.example.com" }),
    ).rejects.toThrow(/signed in to https:\/\/accounts\.example\.com.*synara auth logout/su);
  });

  it("passes the explicit URL through unchanged when no session exists", async () => {
    const baseDir = makeBaseDir();

    await expect(
      resolveAuthLoginAccountUrl({ baseDir, explicitUrl: "https://accounts.example.com" }),
    ).resolves.toBe("https://accounts.example.com");
    await expect(
      resolveAuthLoginAccountUrl({ baseDir, explicitUrl: undefined }),
    ).resolves.toBeUndefined();
  });

  // A session-less file (host fields only, or expired session) is not a
  // session: the explicit-URL requirement stays in force.
  it("ignores a stored file that carries no usable session", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, {
      accountUrl: "https://accounts.example.com",
      workosClientId: CLIENT_ID,
      workosApiUrl: WORKOS_API_URL,
      hostId: "host_1",
      hostOwnerUserId: "user_1",
      hostKeyGeneration: 1,
    });

    await expect(
      resolveAuthLoginAccountUrl({ baseDir, explicitUrl: undefined }),
    ).resolves.toBeUndefined();
  });
});

describe("runAuthLogin", () => {
  // Sign-in is app-only now: with no stored session there is nothing to link
  // a host with, and the CLI must say where sign-in actually lives.
  it("points a signed-out user at the Synara app instead of signing in", async () => {
    const baseDir = makeBaseDir();
    const stdout = makeStdout();

    await runAuthLogin({
      accountUrl: "https://accounts.example.com",
      baseDir,
      stdout: stdout.write,
      client: makeClient({}),
    });

    expect(stdout.text()).toContain("Not signed in");
    expect(stdout.text()).toContain("sign in from the Synara app");
    expect(await readAccountFile(baseDir)).toBeUndefined();
  });

  // A file with host fields but no session is still signed out: the app must
  // sign in first, and the stored registration is left exactly as found.
  it("treats a session-less file with host fields as not signed in", async () => {
    const baseDir = makeBaseDir();
    const stored = {
      accountUrl: "https://accounts.example.com",
      workosClientId: CLIENT_ID,
      workosApiUrl: WORKOS_API_URL,
      hostId: "host_1",
      hostOwnerUserId: "user_1",
      hostKeyGeneration: 1,
    };
    await writeAccountCredentials(baseDir, stored);
    const stdout = makeStdout();

    await runAuthLogin({
      accountUrl: "https://accounts.example.com",
      baseDir,
      stdout: stdout.write,
      client: makeClient({}),
    });

    expect(stdout.text()).toContain("Not signed in");
    expect(await readAccountFile(baseDir)).toEqual(stored);
  });

  it("refuses to re-link when a fully registered session already exists", async () => {
    const baseDir = makeBaseDir();
    await persistTestHostIdentity(baseDir);
    await writeAccountCredentials(baseDir, credentials({ linkedHost: true, hostId: "host_1" }));
    const stdout = makeStdout();

    await runAuthLogin({
      accountUrl: "https://accounts.example.com",
      baseDir,
      stdout: stdout.write,
      client: makeClient({}),
    });

    expect(stdout.text()).toContain("Already signed in");
    expect(stdout.text()).toContain("this host is linked");
    expect(stdout.text()).toContain("synara auth logout");
  });

  it("registers this host from the app's session, using the persisted environment id", async () => {
    const baseDir = makeBaseDir();
    const stateDir = path.join(baseDir, "userdata");
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(stateDir, "environment-id"), "persisted-env-id\n", "utf8");
    await writeAccountCredentials(baseDir, credentials());
    const stdout = makeStdout();

    const registered: Array<{ token: string; request: unknown }> = [];
    const client = makeClient({
      linkHost: (token, request) => {
        registered.push({ token, request });
        return Promise.resolve({ host, linkedHost: true });
      },
    });

    await runAuthLogin({
      accountUrl: "https://accounts.example.com",
      baseDir,
      client,
      stdout: stdout.write,
      platform: "darwin",
      hostname: "workstation",
      appVersion: "0.6.4",
    });

    expect(stdout.text()).toContain("completing host link");
    expect(registered).toHaveLength(1);
    expect(registered[0]?.token).toBe("access-1");
    expect(registered[0]?.request).toMatchObject({
      environmentId: "persisted-env-id",
      name: "workstation",
      platform: "darwin",
      kind: "local",
    });

    expect(await readAccountCredentials(baseDir)).toEqual(
      credentials({ linkedHost: true, hostId: "host_1" }),
    );
  });

  it("maps win32 to the windows platform literal", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials());
    const stdout = makeStdout();
    const requests: Array<{ platform: string }> = [];

    await runAuthLogin({
      accountUrl: "https://accounts.example.com",
      baseDir,
      stdout: stdout.write,
      platform: "win32",
      hostname: "pc",
      client: makeClient({
        linkHost: (_token, request) => {
          requests.push({ platform: request.platform });
          return Promise.resolve({
            host: { ...host, platform: "windows" },
            linkedHost: true,
          });
        },
      }),
    });

    expect(requests[0]?.platform).toBe("windows");
  });

  it("keeps the session and explains when the platform is unsupported", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials());
    const stdout = makeStdout();

    await runAuthLogin({
      accountUrl: "https://accounts.example.com",
      baseDir,
      stdout: stdout.write,
      platform: "freebsd",
      hostname: "bsd",
      client: makeClient({}),
    });

    expect(stdout.text()).toContain("freebsd");
    const stored = await readAccountCredentials(baseDir);
    expect(stored?.accessToken).toBe("access-1");
    expect(stored?.refreshToken).toBe("refresh-1");
    expect(stored?.hostId).toBeUndefined();
  });

  it("renews an expired access token while completing an interrupted registration", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials());

    const tokens: string[] = [];
    const client = makeClient({
      refreshAccessToken: () =>
        Promise.resolve({
          accessToken: "access-2",
          refreshToken: "refresh-2",
          user: { id: "user_1", email: "ada@example.com", name: "Ada Lovelace" },
        }),
      linkHost: (token) => {
        tokens.push(token);
        if (token === "access-1") return Promise.reject(unauthorized());
        return Promise.resolve({ host, linkedHost: true });
      },
    });

    await runAuthLogin({
      accountUrl: "https://accounts.example.com",
      baseDir,
      stdout: makeStdout().write,
      platform: "darwin",
      hostname: "workstation",
      client,
    });

    expect(tokens).toEqual(["access-1", "access-2"]);
    // The rotated pair must survive: writing the host fields back over a
    // captured pre-refresh copy would spend the session for nothing.
    expect(await readAccountCredentials(baseDir)).toEqual(
      credentials({
        accessToken: "access-2",
        refreshToken: "refresh-2",
        linkedHost: true,
        hostId: "host_1",
      }),
    );
  });
});

describe("ensureLocalAccountHostLinked", () => {
  it("does not restore an old owner's link when the account changes during completion", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials());
    const client = makeClient({
      startHostLink: async () => ({
        challengeId: "2f1f9dd7-56a5-45cf-b847-12e6658f3720",
        nonce: "bm9uY2U",
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
      }),
      completeHostLink: async () => {
        await writeAccountCredentials(
          baseDir,
          credentials({ userId: "user_2", accessToken: "access-2", refreshToken: "refresh-2" }),
        );
        return { host };
      },
    });
    await expect(
      ensureLocalAccountHostLinked({
        accountUrl: "https://accounts.example.com",
        baseDir,
        client,
        platform: "darwin",
        stdout: () => {},
      }),
    ).rejects.toBeInstanceOf(WorkspaceAccessChangedError);
    const stored = await readAccountFile(baseDir);
    expect(stored).toMatchObject({ userId: "user_2", accessToken: "access-2" });
    expect(stored?.hostId).toBeUndefined();
  });

  it("keeps the stored generation matched to the persisted key when two links overlap", async () => {
    const baseDir = makeBaseDir();
    const stateDir = path.join(baseDir, "userdata");
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(stateDir, "environment-id"), "concurrent-environment\n", "utf8");
    await writeAccountCredentials(baseDir, credentials());

    let markSlowCompleteStarted: (() => void) | undefined;
    const slowCompleteStarted = new Promise<void>((resolve) => {
      markSlowCompleteStarted = resolve;
    });
    let releaseSlowComplete: (() => void) | undefined;
    const slowCompleteGate = new Promise<void>((resolve) => {
      releaseSlowComplete = resolve;
    });
    let slowPublicKey: unknown;
    let fastPublicKey: unknown;
    const challenge = {
      challengeId: "2f1f9dd7-56a5-45cf-b847-12e6658f3720",
      nonce: "bm9uY2U",
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    };
    const slowClient = makeClient({
      startHostLink: async () => challenge,
      completeHostLink: async ({ proof }) => {
        slowPublicKey = decodeJwt(proof).publicKeyJwk;
        markSlowCompleteStarted?.();
        await slowCompleteGate;
        return { host: { ...host, keyGeneration: 1 } };
      },
    });
    const fastClient = makeClient({
      startHostLink: async () => challenge,
      completeHostLink: async ({ proof }) => {
        fastPublicKey = decodeJwt(proof).publicKeyJwk;
        return { host: { ...host, keyGeneration: 2 } };
      },
    });
    const flowOptions = {
      accountUrl: "https://accounts.example.com",
      baseDir,
      platform: "darwin",
      hostname: "workstation",
      stdout: () => {},
    };

    const slow = ensureLocalAccountHostLinked({ ...flowOptions, client: slowClient });
    await slowCompleteStarted;
    await ensureLocalAccountHostLinked({ ...flowOptions, client: fastClient });
    releaseSlowComplete?.();
    await slow;

    const stored = await readAccountFile(baseDir);
    const persistedIdentity = await readHostIdentity(
      path.join(baseDir, "userdata", "secrets", "host-identity.json"),
    );
    expect(slowPublicKey).not.toEqual(fastPublicKey);
    expect(stored?.hostKeyGeneration).toBe(2);
    expect(persistedIdentity?.publicKeyJwk).toEqual(fastPublicKey);
  });
});

describe("runAuthLogout", () => {
  it("removes the host, then removes the credentials file", async () => {
    const baseDir = makeBaseDir();
    await persistTestHostIdentity(baseDir);
    await writeAccountCredentials(baseDir, credentials({ linkedHost: true, hostId: "host_1" }));
    const stdout = makeStdout();
    const deleted: Array<[string, string]> = [];

    await runAuthLogout({
      baseDir,
      stdout: stdout.write,
      client: makeClient({
        unlinkHostFlow: (token, hostId) => {
          deleted.push([token, hostId]);
          return Promise.resolve();
        },
      }),
    });

    expect(deleted).toHaveLength(1);
    expect(deleted[0]?.[1]).toBe("host_1");
    expect(await readAccountCredentials(baseDir)).toBeUndefined();
    expect(fs.existsSync(accountCredentialsPath(baseDir))).toBe(false);
    expect(stdout.text()).toContain("expires on its own");
  });

  it("signs out a file whose session already expired", async () => {
    const baseDir = makeBaseDir();
    await persistTestHostIdentity(baseDir);
    await writeAccountCredentials(baseDir, {
      accountUrl: "https://accounts.example.com",
      workosClientId: CLIENT_ID,
      workosApiUrl: WORKOS_API_URL,
      hostId: "host_1",
      hostOwnerUserId: "user_1",
      hostKeyGeneration: 1,
    });
    const stdout = makeStdout();
    const deleted: Array<[string, string]> = [];

    await runAuthLogout({
      baseDir,
      stdout: stdout.write,
      client: makeClient({
        unlinkHostFlow: (token, hostId) => {
          deleted.push([token, hostId]);
          return Promise.resolve();
        },
      }),
    });

    expect(deleted).toHaveLength(1);
    expect(deleted[0]?.[1]).toBe("host_1");
    expect(fs.existsSync(accountCredentialsPath(baseDir))).toBe(false);
  });

  it("still removes local credentials when the network calls fail", async () => {
    const baseDir = makeBaseDir();
    await persistTestHostIdentity(baseDir);
    await writeAccountCredentials(baseDir, credentials({ linkedHost: true, hostId: "host_1" }));
    const stdout = makeStdout();

    await runAuthLogout({
      baseDir,
      stdout: stdout.write,
      client: makeClient({
        unlinkHostFlow: () => Promise.reject(new Error("network down")),
      }),
    });

    expect(await readAccountCredentials(baseDir)).toBeUndefined();
    expect(stdout.text()).toContain("network down");
    expect(stdout.text()).toContain("Signed out");
  });

  it("signs out against the stored account URL with no ambient one configured", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(
      baseDir,
      credentials({ accountUrl: "https://stored.example.com" }),
    );
    const stdout = makeStdout();

    await runAuthLogout({
      baseDir,
      stdout: stdout.write,
      client: makeClient({}),
    });

    expect(stdout.text()).toContain("Signed out of https://stored.example.com");
    expect(await readAccountCredentials(baseDir)).toBeUndefined();
  });

  it("deletes a pre-WorkOS credentials file instead of silently no-opping", async () => {
    const baseDir = makeBaseDir();
    await fsp.writeFile(
      accountCredentialsPath(baseDir),
      JSON.stringify({
        accountUrl: "https://accounts.example.com",
        deviceToken: "legacy-device-token",
        linkedHost: true,
        hostId: "host_1",
      }),
      "utf8",
    );
    const stdout = makeStdout();

    await runAuthLogout({ baseDir, stdout: stdout.write, client: makeClient({}) });

    // The legacy host link cannot authenticate against the new API, so the
    // host record is the user's to clean up — but the file must still go.
    expect(fs.existsSync(accountCredentialsPath(baseDir))).toBe(false);
    expect(stdout.text()).toContain("stale credentials");
    expect(stdout.text()).toContain("manual removal");
  });

  it("reports when there is nothing to sign out of", async () => {
    const stdout = makeStdout();
    await runAuthLogout({
      baseDir: makeBaseDir(),
      stdout: stdout.write,
      client: makeClient({}),
    });
    expect(stdout.text()).toContain("Not signed in");
  });

  it("waits for a concurrent credential-lock holder and tears down what it stored", async () => {
    const baseDir = makeBaseDir();
    await persistTestHostIdentity(baseDir);
    await writeAccountCredentials(baseDir, credentials({ linkedHost: true, hostId: "host_1" }));

    // A slow refresh/host-registration holding the lock mid-flight. If logout
    // deleted the file without the lock, this holder's write would land after
    // the deletion and silently recreate the credentials logout just reported
    // deleted.
    let releaseHolder!: () => void;
    const released = new Promise<void>((resolve) => {
      releaseHolder = resolve;
    });
    let holderAcquired!: () => void;
    const acquired = new Promise<void>((resolve) => {
      holderAcquired = resolve;
    });
    const holder = withLockedAccountFile(baseDir, async () => {
      holderAcquired();
      await released;
      await writeAccountCredentials(
        baseDir,
        credentials({
          accessToken: "access-2",
          refreshToken: "refresh-2",
          linkedHost: true,
          hostId: "host_2",
        }),
      );
    });
    await acquired;

    const deleted: Array<[string, string]> = [];
    const stdout = makeStdout();
    const logout = runAuthLogout({
      baseDir,
      stdout: stdout.write,
      client: makeClient({
        unlinkHostFlow: (token, hostId) => {
          deleted.push([token, hostId]);
          return Promise.resolve();
        },
      }),
    });

    // While the holder owns the lock, logout must be queued behind it — no
    // host teardown, no file deletion mid-flight.
    await new Promise<void>((resolve) => setTimeout(resolve, 50));
    expect(deleted).toEqual([]);
    expect(fs.existsSync(accountCredentialsPath(baseDir))).toBe(true);

    releaseHolder();
    await Promise.all([holder, logout]);

    // Logout re-read inside the lock, so the host it tore down is the one the
    // holder committed — not the stale pre-rotation snapshot.
    expect(deleted).toHaveLength(1);
    expect(deleted[0]?.[1]).toBe("host_2");
    expect(fs.existsSync(accountCredentialsPath(baseDir))).toBe(false);
    expect(stdout.text()).toContain("Signed out");
  });
});

describe("runStatus", () => {
  it("reports when no account URL is configured", async () => {
    const stdout = makeStdout();
    await runStatus({ baseDir: makeBaseDir(), stdout: stdout.write });
    expect(stdout.text()).toContain("SYNARA_ACCOUNT_URL");
    expect(stdout.text()).toContain("not configured");
  });

  it("reports when the account URL is set but no credentials exist", async () => {
    const stdout = makeStdout();
    await runStatus({
      accountUrl: "https://accounts.example.com",
      baseDir: makeBaseDir(),
      stdout: stdout.write,
      client: makeClient({}),
    });
    expect(stdout.text()).toContain("Not signed in");
    expect(stdout.text()).toContain("sign in from the Synara app");
  });

  it("prints the identity, this host, and every registered host", async () => {
    const baseDir = makeBaseDir();
    const stateDir = path.join(baseDir, "userdata");
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(stateDir, "environment-id"), "env-uuid\n", "utf8");
    await writeAccountCredentials(baseDir, credentials({ linkedHost: true, hostId: "host_1" }));
    const stdout = makeStdout();

    await runStatus({
      accountUrl: "https://accounts.example.com",
      baseDir,
      stdout: stdout.write,
      client: makeClient({
        me: () => Promise.resolve(meResponse()),
        listHosts: () =>
          Promise.resolve({
            hosts: [
              host,
              {
                ...host,
                id: "host_2",
                environmentId: EnvironmentId.makeUnsafe("other-env"),
                name: "laptop",
                platform: "linux",
                endpoints: [],
              },
            ],
          }),
      }),
    });

    const text = stdout.text();
    expect(text).toContain("Ada Lovelace");
    expect(text).toContain("ada@example.com");
    expect(text).toContain(`Workspace: ${ORGANIZATION.name}`);
    expect(text).toContain("This host");
    expect(text).toContain("workstation");
    expect(text).toContain("http://192.168.1.10:3773");
    expect(text).toContain("laptop");
    expect(text).toContain("linux");
  });

  it("refreshes a rejected access token and reports the identity without bothering the user", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials());
    const stdout = makeStdout();

    const tokensSeen: string[] = [];
    await runStatus({
      accountUrl: "https://accounts.example.com",
      baseDir,
      stdout: stdout.write,
      client: makeClient({
        me: (token) => {
          tokensSeen.push(token);
          if (token === "access-1") return Promise.reject(unauthorized());
          return Promise.resolve(meResponse());
        },
        listHosts: (token) => {
          tokensSeen.push(token);
          return Promise.resolve({ hosts: [] });
        },
        refreshAccessToken: () =>
          Promise.resolve({
            accessToken: "access-2",
            refreshToken: "refresh-2",
            user: { id: "user_1", email: "ada@example.com" },
          }),
      }),
    });

    expect(stdout.text()).toContain("Ada Lovelace");
    // The listHosts call that follows must use the rotated token, not the one
    // the account just rejected.
    expect(tokensSeen).toEqual(["access-1", "access-2", "access-2"]);
    expect(await readAccountCredentials(baseDir)).toEqual(
      credentials({ accessToken: "access-2", refreshToken: "refresh-2" }),
    );
  });

  it("explains that an unrenewable session needs a fresh sign-in", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials());
    const stdout = makeStdout();

    await runStatus({
      accountUrl: "https://accounts.example.com",
      baseDir,
      stdout: stdout.write,
      client: makeClient({
        me: () => Promise.reject(unauthorized()),
        refreshAccessToken: () =>
          Promise.reject(
            new AccountApiError({
              code: "unauthorized",
              status: 401,
              message: "Refresh token is invalid",
            }),
          ),
      }),
    });

    expect(stdout.text()).toContain("Session expired");
    expect(stdout.text()).toContain("sign in again from the Synara app");
  });

  // Distinct advice from an expired session: the refresh token may be fine,
  // and telling the user their session expired would not explain why signing
  // in again is nonetheless the fix.
  it("reports a changed workspace distinctly from an expired session", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials());
    const stdout = makeStdout();

    await runStatus({
      accountUrl: "https://accounts.example.com",
      baseDir,
      stdout: stdout.write,
      client: makeClient({ me: () => Promise.reject(organizationRequired([])) }),
    });

    expect(stdout.text()).toContain(WORKSPACE_CHANGED_MESSAGE);
    expect(stdout.text()).not.toContain("Session expired");
    expect(await readAccountCredentials(baseDir)).toBeUndefined();
  });

  it("does not advise re-authenticating when the account is merely unreachable", async () => {
    const baseDir = makeBaseDir();
    await writeAccountCredentials(baseDir, credentials());
    const stdout = makeStdout();

    await runStatus({
      accountUrl: "https://accounts.example.com",
      baseDir,
      stdout: stdout.write,
      client: makeClient({ me: () => Promise.reject(new Error("ECONNREFUSED")) }),
    });

    expect(stdout.text()).toContain("could not reach the account");
    expect(stdout.text()).toContain("ECONNREFUSED");
    expect(stdout.text()).not.toContain("sign in again");
  });
});

describe("refreshHostRegistration", () => {
  /**
   * A client that records every method reached instead of rejecting. The
   * default `makeClient` mock rejects, which `refreshHostRegistration`'s own
   * catch swallows — so a "must not call" assertion built on rejection would
   * still pass with the guard deleted. Only an explicit record proves it.
   */
  function makeRecordingClient(): { client: AccountClient; reached: string[] } {
    const reached: string[] = [];
    const record =
      (name: string) =>
      (...args: unknown[]) => {
        reached.push(name);
        void args;
        return Promise.resolve(host);
      };
    const client = {
      instance: record("instance"),
      me: record("me"),
      listHosts: record("listHosts"),
      linkHost: record("linkHost"),
      reportEndpoints: record("reportEndpoints"),
      unlinkHostFlow: record("unlinkHostFlow"),
    } as unknown as AccountClient;
    return { client, reached };
  }

  function writeRuntimeState(baseDir: string, origin: string, host: string): void {
    const stateDir = path.join(baseDir, "userdata");
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      path.join(stateDir, "server-runtime.json"),
      `${JSON.stringify({
        version: 1,
        pid: 1,
        host,
        port: 3773,
        origin,
        startedAt: "2026-08-03T12:00:00.000Z",
        externalMcpRuntimeSecret: "secret",
      })}\n`,
      "utf8",
    );
  }

  it("sends the freshly derived endpoints for the registered host exactly once", async () => {
    const baseDir = makeBaseDir();
    await persistTestHostIdentity(baseDir);
    writeRuntimeState(baseDir, "http://192.168.1.42:3773", "192.168.1.42");
    await writeAccountCredentials(baseDir, credentials({ linkedHost: true, hostId: "host_1" }));

    const calls: Array<{ linkedHost: string; hostId: string; request: unknown }> = [];
    await refreshHostRegistration({
      baseDir,
      appVersion: "0.6.4",
      client: makeClient({
        reportEndpoints: (linkedHost, hostId, request) => {
          calls.push({ linkedHost, hostId, request });
          return Promise.resolve(host);
        },
      }),
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.hostId).toBe("host_1");
    expect(calls[0]?.request).toEqual({
      endpoints: [{ url: "http://192.168.1.42:3773", transport: "lan" }],
      appVersion: "0.6.4",
    });
  });

  it("reports endpoint failure to the retrying caller", async () => {
    const baseDir = makeBaseDir();
    await persistTestHostIdentity(baseDir);
    writeRuntimeState(baseDir, "http://192.168.1.42:3773", "192.168.1.42");
    await writeAccountCredentials(baseDir, credentials({ linkedHost: true, hostId: "host_1" }));

    let attempted = false;
    await expect(
      refreshHostRegistration({
        baseDir,
        client: makeClient({
          reportEndpoints: () => {
            attempted = true;
            return Promise.reject(
              new AccountApiError({
                code: "token_revoked",
                status: 403,
                message: "Host proof invalid",
              }),
            );
          },
        }),
      }),
    ).rejects.toThrow("Host proof invalid");

    // Without this the test would also pass if the refresh never ran at all,
    // which is the opposite of what it is meant to prove.
    expect(attempted).toBe(true);
  });

  it("does not call the account when no credentials are stored", async () => {
    const baseDir = makeBaseDir();
    writeRuntimeState(baseDir, "http://192.168.1.42:3773", "192.168.1.42");

    const { client, reached } = makeRecordingClient();
    await refreshHostRegistration({ baseDir, client });

    expect(reached).toEqual([]);
  });

  it("does not call the account when credentials exist without a host link", async () => {
    const baseDir = makeBaseDir();
    writeRuntimeState(baseDir, "http://192.168.1.42:3773", "192.168.1.42");
    await writeAccountCredentials(baseDir, credentials());

    const { client, reached } = makeRecordingClient();
    await refreshHostRegistration({ baseDir, client });

    expect(reached).toEqual([]);
  });

  it("does not call the account when credentials carry a host link but no host id", async () => {
    const baseDir = makeBaseDir();
    writeRuntimeState(baseDir, "http://192.168.1.42:3773", "192.168.1.42");
    await writeAccountCredentials(baseDir, credentials({ linkedHost: true }));

    const { client, reached } = makeRecordingClient();
    await refreshHostRegistration({ baseDir, client });

    expect(reached).toEqual([]);
  });

  it("clears stale endpoints when the server is only reachable on loopback", async () => {
    const baseDir = makeBaseDir();
    await persistTestHostIdentity(baseDir);
    writeRuntimeState(baseDir, "http://127.0.0.1:3773", "127.0.0.1");
    await writeAccountCredentials(baseDir, credentials({ linkedHost: true, hostId: "host_1" }));

    const requests: unknown[] = [];
    await refreshHostRegistration({
      baseDir,
      appVersion: "0.6.4",
      client: makeClient({
        reportEndpoints: (_linkedHost, _hostId, request) => {
          requests.push(request);
          return Promise.resolve(host);
        },
      }),
    });

    expect(requests).toEqual([{ endpoints: [], appVersion: "0.6.4" }]);
  });
});
