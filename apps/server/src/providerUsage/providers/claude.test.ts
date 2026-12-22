import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import nodePath from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { outboundHttp } from "@synara/shared/outboundHttp";
import {
  __resetClaudeUsageRateLimitState,
  __setClaudeSessionUsageReaderForTests,
  claudeUsageFetcher,
  hasNativeClaudeChatProfile,
} from "./claude";

const { readKeychainPasswordMock, managedFragments } = vi.hoisted(() => ({
  readKeychainPasswordMock: vi.fn(),
  managedFragments: { present: false },
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    stat: (path: string) => {
      if (managedFragments.present && path === "/etc/claude-code/managed-settings.d") {
        return Promise.resolve({ isDirectory: () => true, isFile: () => false });
      }
      if (
        path.startsWith("/etc/claude-code/") ||
        path.startsWith("/Library/Application Support/ClaudeCode/")
      ) {
        return Promise.reject(
          Object.assign(new Error("Synthetic policy is absent"), { code: "ENOENT" }),
        );
      }
      return actual.stat(path);
    },
  };
});

vi.mock("../credentials", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../credentials")>()),
  readKeychainPassword: readKeychainPasswordMock,
}));

const NOW_MS = 1_780_000_000_000;

const tempDirs: string[] = [];

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function rateLimitedResponse(retryAfterSeconds?: number): Response {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (retryAfterSeconds !== undefined) {
    headers["Retry-After"] = String(retryAfterSeconds);
  }
  return new Response(JSON.stringify({ error: "rate_limited" }), { status: 429, headers });
}

function cloudflareBlockResponse(): Response {
  return new Response("<html><title>Attention Required! | Cloudflare</title></html>", {
    status: 403,
    headers: { "Content-Type": "text/html; charset=UTF-8", "cf-mitigated": "challenge" },
  });
}

function stubOutboundFetch(
  fetchMock: (url: string | URL | Request, init?: RequestInit) => Promise<Response>,
): void {
  vi.spyOn(outboundHttp, "request").mockImplementation(async (input) => {
    const response = await fetchMock(input.url, {
      ...(input.method === undefined ? {} : { method: input.method }),
      headers: input.headers,
      ...(input.body === undefined ? {} : { body: input.body }),
    });
    return {
      status: response.status,
      headers: response.headers,
      body: new Uint8Array(await response.arrayBuffer()),
      url: String(input.url),
    };
  });
}

function makeClaudeHome(creds: Record<string, unknown>) {
  const homeDir = mkdtempSync(nodePath.join(os.tmpdir(), "synara-claude-usage-"));
  tempDirs.push(homeDir);
  const claudeDir = nodePath.join(homeDir, ".claude");
  mkdirSync(claudeDir, { recursive: true });
  const credentialsPath = nodePath.join(claudeDir, ".credentials.json");
  writeFileSync(credentialsPath, JSON.stringify({ claudeAiOauth: creds }), "utf8");
  return { homeDir, credentialsPath };
}

function makeClaudeConfigDir(creds: Record<string, unknown>) {
  const configDir = mkdtempSync(nodePath.join(os.tmpdir(), "synara-claude-config-"));
  tempDirs.push(configDir);
  const credentialsPath = nodePath.join(configDir, ".credentials.json");
  writeFileSync(credentialsPath, JSON.stringify({ claudeAiOauth: creds }), "utf8");
  return { configDir, credentialsPath };
}

function writeClaudeCreds(credentialsPath: string, creds: Record<string, unknown>): void {
  writeFileSync(credentialsPath, JSON.stringify({ claudeAiOauth: creds }), "utf8");
}

/** Install a session usage reader so no test starts a real `claude` process; by default the session has no usage to report. */
function stubSessionUsage(
  reader: Parameters<typeof __setClaudeSessionUsageReaderForTests>[0] = async () => null,
) {
  const readerMock = vi.fn(reader!);
  __setClaudeSessionUsageReaderForTests(readerMock);
  return readerMock;
}

beforeEach(() => {
  __resetClaudeUsageRateLimitState();
  managedFragments.present = false;
  readKeychainPasswordMock.mockReset();
  readKeychainPasswordMock.mockResolvedValue(null);
  stubSessionUsage();
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  __resetClaudeUsageRateLimitState();
  __setClaudeSessionUsageReaderForTests(null);
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("claudeUsageFetcher", () => {
  it("does not show stored-account usage for an account using an environment token", async () => {
    const { homeDir } = makeClaudeHome({
      accessToken: "different-account-token",
      expiresAt: NOW_MS + 60 * 60 * 1000,
    });
    const fetchMock = vi.fn(async () => jsonResponse({ five_hour: { utilization: 80 } }));
    stubOutboundFetch(fetchMock);
    const context = {
      homeDir,
      env: { CLAUDE_CODE_OAUTH_TOKEN: "setup-token" },
      platform: "linux" as const,
      nowMs: NOW_MS,
    };
    const snapshot = await claudeUsageFetcher.fetch(context);
    expect(snapshot.status).toBe("unsupported");
    expect(snapshot.detail).toContain("environment-token");
    expect(fetchMock).not.toHaveBeenCalled();
    expect(readKeychainPasswordMock).not.toHaveBeenCalled();
    expect(await claudeUsageFetcher.cacheKey!(context)).not.toBe(
      await claudeUsageFetcher.cacheKey!({ ...context, env: {} }),
    );
  });

  it("explains why inference-only credentials cannot report usage", async () => {
    const { homeDir } = makeClaudeHome({
      accessToken: "inference-token",
      scopes: ["user:inference"],
      expiresAt: NOW_MS + 60 * 60 * 1000,
    });
    const fetchMock = vi.fn();
    stubOutboundFetch(fetchMock);
    const snapshot = await claudeUsageFetcher.fetch({
      homeDir,
      env: {},
      platform: "linux",
      nowMs: NOW_MS,
    });
    expect(snapshot.status).toBe("unsupported");
    expect(snapshot.detail).toContain("user:profile");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("honors an inherited secure-storage directory before default file credentials", async () => {
    const { homeDir } = makeClaudeHome({
      accessToken: "personal-token",
      expiresAt: NOW_MS + 60 * 60 * 1000,
    });
    const { configDir: secureStorageDir } = makeClaudeConfigDir({
      accessToken: "secure-token",
      expiresAt: NOW_MS + 60 * 60 * 1000,
    });
    stubOutboundFetch(async (_url, init) =>
      jsonResponse({
        five_hour: {
          utilization:
            new Headers(init?.headers).get("Authorization") === "Bearer secure-token" ? 31 : 9,
        },
      }),
    );
    const snapshot = await claudeUsageFetcher.fetch({
      homeDir,
      env: { CLAUDE_SECURESTORAGE_CONFIG_DIR: secureStorageDir },
      platform: "linux",
      nowMs: NOW_MS,
    });
    expect(snapshot.limits).toMatchObject([{ usedPercent: 31 }]);
  });

  it("reads the selected macOS account's hashed Keychain service", async () => {
    const homeDir = mkdtempSync(nodePath.join(os.tmpdir(), "synara-claude-keychain-"));
    tempDirs.push(homeDir);
    readKeychainPasswordMock.mockImplementation(async (input) =>
      input.service === "Claude Code-credentials-c3c34646"
        ? JSON.stringify({
            claudeAiOauth: {
              accessToken: "work-token",
              expiresAt: NOW_MS + 60 * 60 * 1000,
            },
          })
        : null,
    );
    const fetchMock = vi.fn(async (_url, init) => {
      expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer work-token");
      return jsonResponse({ five_hour: { utilization: 31 } });
    });
    stubOutboundFetch(fetchMock);

    const snapshot = await claudeUsageFetcher.fetch({
      homeDir,
      env: { CLAUDE_CONFIG_DIR: "/accounts/claude-work", USER: "current-user" },
      platform: "darwin",
      nowMs: NOW_MS,
      isolateCredentials: true,
    });
    expect(snapshot.status).toBe("ok");
    expect(snapshot.limits).toMatchObject([{ usedPercent: 31 }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not replace a rejected selected credential with the default account", async () => {
    const { homeDir } = makeClaudeHome({
      accessToken: "personal-token",
      expiresAt: NOW_MS + 60 * 60 * 1000,
    });
    const { configDir } = makeClaudeConfigDir({
      accessToken: "work-token",
      expiresAt: NOW_MS + 60 * 60 * 1000,
    });
    stubSessionUsage();
    stubOutboundFetch(async (_url, init) =>
      new Headers(init?.headers).get("Authorization") === "Bearer work-token"
        ? jsonResponse({}, 401)
        : jsonResponse({ five_hour: { utilization: 9 } }),
    );

    const snapshot = await claudeUsageFetcher.fetch({
      homeDir,
      env: { CLAUDE_CONFIG_DIR: configDir },
      platform: "linux",
      nowMs: NOW_MS,
      isolateCredentials: true,
    });
    expect(snapshot.status).toBe("needs-auth");
  });

  it("prefers the current macOS account before the service-only keychain fallback", async () => {
    const homeDir = mkdtempSync(nodePath.join(os.tmpdir(), "synara-claude-keychain-"));
    tempDirs.push(homeDir);
    readKeychainPasswordMock.mockResolvedValueOnce(null).mockResolvedValueOnce(
      JSON.stringify({
        claudeAiOauth: {
          accessToken: "keychain-access-token",
          expiresAt: NOW_MS + 60 * 60 * 1000,
          scopes: ["user:profile"],
        },
      }),
    );
    stubOutboundFetch(async (_url, init) => {
      expect((init?.headers as Record<string, string>).Authorization).toBe(
        "Bearer keychain-access-token",
      );
      return jsonResponse({ five_hour: { utilization: 7 } });
    });

    const snapshot = await claudeUsageFetcher.fetch({
      homeDir,
      env: { USER: "current-user" },
      platform: "darwin",
      nowMs: NOW_MS,
    });

    expect(snapshot.status).toBe("ok");
    expect(readKeychainPasswordMock).toHaveBeenNthCalledWith(1, {
      service: "Claude Code-credentials",
      account: "current-user",
      platform: "darwin",
    });
    expect(readKeychainPasswordMock).toHaveBeenNthCalledWith(2, {
      service: "Claude Code-credentials",
      platform: "darwin",
    });
  });

  it("asks a Claude session for usage when the stored credential is expired", async () => {
    const { homeDir } = makeClaudeHome({
      accessToken: "expired-access-token",
      refreshToken: "old-refresh-token",
      expiresAt: NOW_MS - 60_000,
      scopes: ["user:profile"],
      subscriptionType: "pro",
    });
    const reader = vi.fn(async () => ({
      rateLimits: { five_hour: { utilization: 12, resets_at: "2026-06-09T12:00:00Z" } },
      subscriptionType: "team",
    }));
    __setClaudeSessionUsageReaderForTests(reader);
    const fetchMock = vi.fn(async () => jsonResponse({}));
    stubOutboundFetch(fetchMock);

    const snapshot = await claudeUsageFetcher.fetch({
      homeDir,
      env: {},
      platform: "linux",
      nowMs: NOW_MS,
      claudeBinaryPath: "/custom/bin/claude",
    });

    expect(snapshot.status).toBe("ok");
    expect(snapshot.limits.find((limit) => limit.window === "5h")?.usedPercent).toBe(12);
    expect(snapshot.planName).toBe("Team");
    // The expired token is never sent anywhere.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(reader).toHaveBeenCalledTimes(1);
    expect(reader).toHaveBeenCalledWith(
      expect.objectContaining({ claudeBinaryPath: "/custom/bin/claude", homeDir }),
    );
  });

  it("asks a Claude session for usage when the usage endpoint rejects the stored token", async () => {
    const { homeDir } = makeClaudeHome({
      accessToken: "stale-access-token",
      refreshToken: "refresh-after-401",
      expiresAt: NOW_MS + 60 * 60 * 1000,
      scopes: ["user:profile"],
    });
    const reader = vi.fn(async () => ({
      rateLimits: { seven_day: { utilization: 45, resets_at: "2026-06-15T12:00:00Z" } },
    }));
    __setClaudeSessionUsageReaderForTests(reader);
    const fetchMock = vi.fn(async () => jsonResponse({ error: "invalid_token" }, 401));
    stubOutboundFetch(fetchMock);

    const snapshot = await claudeUsageFetcher.fetch({
      homeDir,
      env: {},
      platform: "linux",
      nowMs: NOW_MS,
    });

    expect(snapshot.status).toBe("ok");
    expect(snapshot.limits.find((limit) => limit.window === "Weekly")?.usedPercent).toBe(45);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(reader).toHaveBeenCalledTimes(1);
  });

  it("does not start a Claude session while the stored token works", async () => {
    const { homeDir } = makeClaudeHome({
      accessToken: "good-access-token",
      expiresAt: NOW_MS + 60 * 60 * 1000,
      scopes: ["user:profile"],
    });
    const reader = vi.fn(async () => null);
    __setClaudeSessionUsageReaderForTests(reader);
    stubOutboundFetch(async () => jsonResponse({ five_hour: { utilization: 3 } }));

    const snapshot = await claudeUsageFetcher.fetch({
      homeDir,
      env: {},
      platform: "linux",
      nowMs: NOW_MS,
    });

    expect(snapshot.status).toBe("ok");
    expect(reader).not.toHaveBeenCalled();
  });

  it("reports needs-auth when the session fails to report usage", async () => {
    const { homeDir } = makeClaudeHome({
      accessToken: "expired-access-token",
      expiresAt: NOW_MS - 60_000,
      scopes: ["user:profile"],
    });
    __setClaudeSessionUsageReaderForTests(async () => {
      throw new Error("Claude Code process exited with code 1");
    });
    stubOutboundFetch(async () => jsonResponse({}));

    const snapshot = await claudeUsageFetcher.fetch({
      homeDir,
      env: {},
      platform: "linux",
      nowMs: NOW_MS,
    });

    expect(snapshot.status).toBe("needs-auth");
  });

  it("stops asking a session about an expired login until the credentials change", async () => {
    const expiredLogin = {
      accessToken: "expired-access-token",
      refreshToken: "rejected-refresh-token",
      expiresAt: NOW_MS - 60_000,
      scopes: ["user:profile"],
    };
    const { homeDir } = makeClaudeHome(expiredLogin);
    const reader = vi.fn(async () => {
      throw new Error(
        "Claude Code returned an error result: its sign-in token was still being refreshed",
      );
    });
    __setClaudeSessionUsageReaderForTests(reader);
    stubOutboundFetch(async () => jsonResponse({}));
    const fetchUsage = () =>
      claudeUsageFetcher.fetch({ homeDir, env: {}, platform: "linux", nowMs: NOW_MS });

    expect((await fetchUsage()).status).toBe("needs-auth");
    expect((await fetchUsage()).status).toBe("needs-auth");
    expect(reader).toHaveBeenCalledTimes(1);

    writeFileSync(
      nodePath.join(homeDir, ".claude", ".credentials.json"),
      JSON.stringify({ claudeAiOauth: { ...expiredLogin, refreshToken: "new-refresh-token" } }),
    );
    await fetchUsage();
    expect(reader).toHaveBeenCalledTimes(2);
  });

  it("reports needs-auth for an expired credential when the session has no usage", async () => {
    const { homeDir } = makeClaudeHome({
      accessToken: "expired-access-token",
      refreshToken: "old-refresh-token",
      expiresAt: NOW_MS - 60_000,
      scopes: ["user:profile"],
      subscriptionType: "pro",
    });
    const fetchMock = vi.fn(async () => jsonResponse({}));
    stubOutboundFetch(fetchMock);

    const snapshot = await claudeUsageFetcher.fetch({
      homeDir,
      env: {},
      platform: "linux",
      nowMs: NOW_MS,
    });

    expect(snapshot.status).toBe("needs-auth");
    // Neither the usage endpoint nor the OAuth token endpoint is called.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not retry or refresh when the usage endpoint rejects a stored token", async () => {
    const { homeDir } = makeClaudeHome({
      accessToken: "stale-access-token",
      refreshToken: "refresh-after-401",
      expiresAt: NOW_MS + 60 * 60 * 1000,
      scopes: ["user:profile"],
    });
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      if (String(url).includes("/oauth/token")) {
        throw new Error("must never call the OAuth token endpoint for Claude");
      }
      return jsonResponse({ error: "invalid_token" }, 401);
    });
    stubOutboundFetch(fetchMock);

    const snapshot = await claudeUsageFetcher.fetch({
      homeDir,
      env: {},
      platform: "linux",
      nowMs: NOW_MS,
    });

    expect(snapshot.status).toBe("needs-auth");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls through to the next credential source when the first token is rejected", async () => {
    const { configDir } = makeClaudeConfigDir({
      accessToken: "shadowing-stale-access-token",
      expiresAt: NOW_MS + 60 * 60 * 1000,
      scopes: ["user:profile"],
      subscriptionType: "pro",
    });
    const { homeDir } = makeClaudeHome({
      accessToken: "valid-home-access-token",
      expiresAt: NOW_MS + 60 * 60 * 1000,
      scopes: ["user:profile"],
      subscriptionType: "max",
      rateLimitTier: "claude_max_subscription_5x",
    });

    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      if (headers.Authorization === "Bearer shadowing-stale-access-token") {
        return jsonResponse({ error: "invalid_token" }, 401);
      }
      expect(headers.Authorization).toBe("Bearer valid-home-access-token");
      return jsonResponse({
        five_hour: { utilization: 56, resets_at: "2026-06-09T12:00:00Z" },
      });
    });
    stubOutboundFetch(fetchMock);

    const snapshot = await claudeUsageFetcher.fetch({
      homeDir,
      env: { CLAUDE_CONFIG_DIR: configDir },
      platform: "linux",
      nowMs: NOW_MS,
    });

    expect(snapshot.status).toBe("ok");
    expect(snapshot.planName).toBe("Max (5x)");
    expect(snapshot.limits.find((limit) => limit.window === "5h")?.usedPercent).toBe(56);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps serving the last good usage when Anthropic rate-limits the usage endpoint", async () => {
    const { homeDir } = makeClaudeHome({
      accessToken: "rate-limit-access-token",
      expiresAt: NOW_MS + 60 * 60 * 1000,
      scopes: ["user:profile"],
      subscriptionType: "pro",
    });

    let throttle = false;
    const fetchMock = vi.fn(async () =>
      throttle
        ? rateLimitedResponse(120)
        : jsonResponse({ five_hour: { utilization: 33, resets_at: "2026-06-09T12:00:00Z" } }),
    );
    stubOutboundFetch(fetchMock);

    const ctx = { homeDir, env: {}, platform: "linux" as const, nowMs: NOW_MS };

    const first = await claudeUsageFetcher.fetch(ctx);
    expect(first.status).toBe("ok");
    expect(first.limits.find((limit) => limit.window === "5h")?.usedPercent).toBe(33);

    throttle = true;
    const throttled = await claudeUsageFetcher.fetch(ctx);
    expect(throttled.status).toBe("ok");
    expect(throttled.limits.find((limit) => limit.window === "5h")?.usedPercent).toBe(33);
    expect(throttled.detail).toContain("rate-limiting");
    expect(throttled.detail).toContain("~2m");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const cached = await claudeUsageFetcher.fetch({ ...ctx, nowMs: NOW_MS + 30_000 });
    expect(cached.status).toBe("ok");
    expect(cached.limits.find((limit) => limit.window === "5h")?.usedPercent).toBe(33);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not serve cached cooldown usage after Claude credentials switch", async () => {
    const { homeDir, credentialsPath } = makeClaudeHome({
      accessToken: "first-rate-limit-access-token",
      expiresAt: NOW_MS + 60 * 60 * 1000,
      scopes: ["user:profile"],
      subscriptionType: "pro",
    });

    let throttle = false;
    const authorizations: string[] = [];
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const authorization = (init?.headers as Record<string, string> | undefined)?.Authorization;
      if (authorization === undefined) {
        throw new Error("Claude usage request did not include an Authorization header");
      }
      authorizations.push(authorization);
      return throttle
        ? rateLimitedResponse(120)
        : jsonResponse({ five_hour: { utilization: 33, resets_at: "2026-06-09T12:00:00Z" } });
    });
    stubOutboundFetch(fetchMock);

    const ctx = { homeDir, env: {}, platform: "linux" as const, nowMs: NOW_MS };

    const first = await claudeUsageFetcher.fetch(ctx);
    expect(first.status).toBe("ok");
    expect(first.limits.find((limit) => limit.window === "5h")?.usedPercent).toBe(33);

    throttle = true;
    const throttled = await claudeUsageFetcher.fetch(ctx);
    expect(throttled.status).toBe("ok");
    expect(throttled.limits.find((limit) => limit.window === "5h")?.usedPercent).toBe(33);

    writeClaudeCreds(credentialsPath, {
      accessToken: "second-rate-limit-access-token",
      expiresAt: NOW_MS + 60 * 60 * 1000,
      scopes: ["user:profile"],
      subscriptionType: "pro",
    });

    const afterSwitch = await claudeUsageFetcher.fetch({ ...ctx, nowMs: NOW_MS + 30_000 });
    expect(afterSwitch.status).toBe("error");
    expect(afterSwitch.limits).toHaveLength(0);
    expect(afterSwitch.detail).toContain("rate-limiting");
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(authorizations).toEqual([
      "Bearer first-rate-limit-access-token",
      "Bearer first-rate-limit-access-token",
      "Bearer second-rate-limit-access-token",
    ]);
  });

  it("surfaces a rate-limit error when throttled before any successful fetch", async () => {
    const { homeDir } = makeClaudeHome({
      accessToken: "cold-rate-limit-token",
      expiresAt: NOW_MS + 60 * 60 * 1000,
      scopes: ["user:profile"],
    });

    const fetchMock = vi.fn(async () => rateLimitedResponse());
    stubOutboundFetch(fetchMock);

    const ctx = { homeDir, env: {}, platform: "linux" as const, nowMs: NOW_MS };
    const snapshot = await claudeUsageFetcher.fetch(ctx);

    expect(snapshot.status).toBe("error");
    expect(snapshot.detail).toContain("rate-limiting");
    expect(snapshot.limits).toHaveLength(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const duringCooldown = await claudeUsageFetcher.fetch({ ...ctx, nowMs: NOW_MS + 30_000 });
    expect(duringCooldown.status).toBe("error");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("claudeUsageFetcher Cloudflare edge blocks", () => {
  it("keeps the last values without asking a session or source fallthrough on a Cloudflare 403", async () => {
    const { configDir } = makeClaudeConfigDir({
      accessToken: "edge-blocked-access-token",
      expiresAt: NOW_MS + 60 * 60 * 1000,
      scopes: ["user:profile"],
    });
    const { homeDir } = makeClaudeHome({
      accessToken: "fallback-access-token",
      expiresAt: NOW_MS + 60 * 60 * 1000,
      scopes: ["user:profile"],
    });
    const runMock = stubSessionUsage();

    let blocked = false;
    const fetchMock = vi.fn(async () =>
      blocked
        ? cloudflareBlockResponse()
        : jsonResponse({ five_hour: { utilization: 33, resets_at: "2026-06-09T12:00:00Z" } }),
    );
    stubOutboundFetch(fetchMock);

    const ctx = {
      homeDir,
      env: { CLAUDE_CONFIG_DIR: configDir },
      platform: "linux" as const,
      nowMs: NOW_MS,
    };
    expect((await claudeUsageFetcher.fetch(ctx)).status).toBe("ok");

    blocked = true;
    const snapshot = await claudeUsageFetcher.fetch(ctx);
    expect(snapshot.status).toBe("ok");
    expect(snapshot.stale).toBe(true);
    expect(snapshot.limits.find((limit) => limit.window === "5h")?.usedPercent).toBe(33);
    expect(snapshot.detail).toContain("HTTP 403");
    expect(snapshot.detail).not.toContain("rate-limiting");
    expect(runMock).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await claudeUsageFetcher.fetch({ ...ctx, nowMs: NOW_MS + 30_000 });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await claudeUsageFetcher.fetch({ ...ctx, nowMs: NOW_MS + 61_000 });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("reports a transient error, not needs-auth, when blocked before any successful fetch", async () => {
    const { homeDir } = makeClaudeHome({
      accessToken: "cold-edge-blocked-token",
      expiresAt: NOW_MS + 60 * 60 * 1000,
      scopes: ["user:profile"],
    });
    const runMock = stubSessionUsage();
    stubOutboundFetch(async () => cloudflareBlockResponse());

    const snapshot = await claudeUsageFetcher.fetch({
      homeDir,
      env: {},
      platform: "linux",
      nowMs: NOW_MS,
    });
    expect(snapshot.status).toBe("error");
    expect(snapshot.detail).toContain("HTTP 403");
    expect(runMock).not.toHaveBeenCalled();
  });

  it("still asks a Claude session when Anthropic rejects the token with a JSON 403", async () => {
    const { homeDir } = makeClaudeHome({
      accessToken: "json-403-access-token",
      expiresAt: NOW_MS + 60 * 60 * 1000,
      scopes: ["user:profile"],
    });
    const runMock = stubSessionUsage();
    stubOutboundFetch(async () => jsonResponse({ error: { type: "permission_error" } }, 403));

    const snapshot = await claudeUsageFetcher.fetch({
      homeDir,
      env: {},
      platform: "linux",
      nowMs: NOW_MS,
    });
    expect(snapshot.status).toBe("needs-auth");
    expect(runMock).toHaveBeenCalledTimes(1);
  });
});

describe("claudeUsageFetcher durable recovery identity", () => {
  const ACCOUNT_A = "11111111-1111-4111-8111-111111111111";
  const ACCOUNT_B = "22222222-2222-4222-8222-222222222222";
  const ORG_A = "33333333-3333-4333-8333-333333333333";
  const ORG_B = "44444444-4444-4444-8444-444444444444";
  const profile = (accountUuid = ACCOUNT_A, organizationUuid = ORG_A) => ({
    oauthAccount: { accountUuid, organizationUuid },
  });
  function fixture() {
    const native = makeClaudeHome({ accessToken: "access-before", refreshToken: "refresh-before" });
    const workingDirectory = nodePath.join(native.homeDir, "workspace");
    mkdirSync(nodePath.join(workingDirectory, ".git"), { recursive: true });
    const profilePath = nodePath.join(native.homeDir, ".claude.json");
    writeFileSync(profilePath, JSON.stringify(profile()), "utf8");
    return {
      ...native,
      profilePath,
      context: {
        homeDir: native.homeDir,
        workingDirectory,
        env: {},
        platform: "linux" as const,
        nowMs: NOW_MS,
      },
    };
  }

  it("matches the cached login to the profile without reading credentials or refreshing", async () => {
    const { credentialsPath, profilePath, context } = fixture();
    const refresh = stubSessionUsage();
    const request = vi.spyOn(outboundHttp, "request").mockRejectedValue(new Error("unexpected"));
    const email = "test@example.com";
    const local = { oauthAccount: { ...profile().oauthAccount, emailAddress: email } };
    const matches = (env: NodeJS.ProcessEnv = {}) =>
      hasNativeClaudeChatProfile({ ...context, env }, email);
    rmSync(credentialsPath);
    expect(await matches()).toBe(false);
    writeFileSync(profilePath, JSON.stringify(local));
    expect(await matches()).toBe(true);
    expect(await hasNativeClaudeChatProfile(context, "other@example.com")).toBe(false);
    for (const name of [
      "ANTHROPIC_AUTH_TOKEN",
      "ANTHROPIC_API_KEY",
      "ANTHROPIC_BASE_URL",
      "ANTHROPIC_CUSTOM_HEADERS",
      "CLAUDE_CODE_USE_VERTEX",
      "CLAUDE_CODE_USE_BEDROCK",
      "CLAUDE_CODE_ENTRYPOINT",
      "CLAUDE_AGENT_SDK_CLIENT_APP",
    ]) {
      expect(await matches({ [name]: "override" })).toBe(false);
    }
    writeFileSync(profilePath, JSON.stringify({ ...local, primaryApiKey: "fixture" }));
    expect(await matches()).toBe(false);
    writeFileSync(profilePath, JSON.stringify(local));
    const projectConfig = nodePath.join(context.workingDirectory, ".claude");
    mkdirSync(projectConfig);
    for (const settings of [
      { apiKeyHelper: "fixture" },
      { env: { ANTHROPIC_API_KEY: "fixture" } },
      { env: { CLAUDE_CODE_ENTRYPOINT: "fixture" } },
    ]) {
      writeFileSync(nodePath.join(projectConfig, "settings.json"), JSON.stringify(settings));
      expect(await matches()).toBe(false);
    }
    expect(readKeychainPasswordMock).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
  });

  it("keeps native account+organization identity stable through token rotation and detects both switches", async () => {
    const { profilePath, credentialsPath, context } = fixture();
    const first = await claudeUsageFetcher.recoveryIdentity!(context);
    expect(first).not.toBeNull();
    writeFileSync(
      credentialsPath,
      JSON.stringify({
        claudeAiOauth: { accessToken: "access-after", refreshToken: "refresh-after" },
      }),
      "utf8",
    );
    expect(await claudeUsageFetcher.recoveryIdentity!(context)).toBe(first);
    writeFileSync(profilePath, JSON.stringify(profile(ACCOUNT_B, ORG_A)), "utf8");
    const changedAccount = await claudeUsageFetcher.recoveryIdentity!(context);
    expect(changedAccount).not.toBe(first);
    writeFileSync(profilePath, JSON.stringify(profile(ACCOUNT_B, ORG_B)), "utf8");
    expect(await claudeUsageFetcher.recoveryIdentity!(context)).not.toBe(changedAccount);
  });

  it("reads only the selected native configuration and honors legacy profile precedence", async () => {
    const { context } = fixture();
    const { configDir } = makeClaudeConfigDir({ accessToken: "selected-access" });
    writeFileSync(
      nodePath.join(configDir, ".claude.json"),
      JSON.stringify(profile(ACCOUNT_B, ORG_B)),
      "utf8",
    );
    const selected = {
      ...context,
      isolateCredentials: true,
      env: { CLAUDE_CONFIG_DIR: configDir, CLAUDE_SECURESTORAGE_CONFIG_DIR: configDir },
    };
    expect(await claudeUsageFetcher.recoveryIdentity!(selected)).toBe(
      JSON.stringify([ACCOUNT_B, ORG_B]),
    );
    writeFileSync(nodePath.join(configDir, ".config.json"), JSON.stringify(profile()), "utf8");
    expect(await claudeUsageFetcher.recoveryIdentity!(selected)).toBe(
      JSON.stringify([ACCOUNT_A, ORG_A]),
    );
    writeFileSync(nodePath.join(configDir, ".config.json"), "malformed legacy profile", "utf8");
    expect(await claudeUsageFetcher.recoveryIdentity!(selected)).toBeNull();
  });

  it("checks the authoritative main checkout local settings for a linked worktree", async () => {
    const { context } = fixture();
    const linked = nodePath.join(context.homeDir, "linked-worktree");
    mkdirSync(linked);
    writeFileSync(
      nodePath.join(linked, ".git"),
      "gitdir: /synthetic/untrusted-never-read\n",
      "utf8",
    );
    expect(
      await claudeUsageFetcher.recoveryIdentity!({ ...context, workingDirectory: linked }),
    ).toBeNull();
    const selected = {
      ...context,
      workingDirectory: linked,
      projectRoot: context.workingDirectory,
    };
    expect(await claudeUsageFetcher.recoveryIdentity!(selected)).not.toBeNull();
    const sharedSettings = nodePath.join(context.workingDirectory, ".claude");
    mkdirSync(sharedSettings);
    writeFileSync(
      nodePath.join(sharedSettings, "settings.local.json"),
      JSON.stringify({ apiKeyHelper: "main-checkout-helper" }),
      "utf8",
    );
    expect(await claudeUsageFetcher.recoveryIdentity!(selected)).toBeNull();
  });

  it("only identifies chats in a matching worktree with both settings scopes clear", async () => {
    const { context, profilePath } = fixture();
    const email = "test@example.com";
    writeFileSync(
      profilePath,
      JSON.stringify({
        oauthAccount: { ...profile().oauthAccount, emailAddress: email },
      }),
    );
    const projectRoot = context.workingDirectory;
    const workingDirectory = nodePath.join(context.homeDir, "linked");
    mkdirSync(workingDirectory);
    const pointer = nodePath.join(workingDirectory, ".git");
    const selected = { ...context, workingDirectory, projectRoot };
    writeFileSync(pointer, "gitdir: /another/repo/.git/worktrees/example\n");
    expect(await hasNativeClaudeChatProfile(selected, email)).toBe(false);
    writeFileSync(pointer, `gitdir: ${projectRoot}/.git/worktrees/example\n`);
    expect(await hasNativeClaudeChatProfile({ ...context, workingDirectory }, email)).toBe(false);
    expect(await hasNativeClaudeChatProfile(selected, email)).toBe(true);
    for (const root of [projectRoot, workingDirectory]) {
      mkdirSync(nodePath.join(root, ".claude"));
      const settings = nodePath.join(root, ".claude", "settings.local.json");
      writeFileSync(settings, JSON.stringify({ apiKeyHelper: "custom" }));
      expect(await hasNativeClaudeChatProfile(selected, email)).toBe(false);
      rmSync(settings);
    }
    expect(readKeychainPasswordMock).not.toHaveBeenCalled();
  });

  it("matches a worktree to its checkout through a symlinked or nested project root", async () => {
    const { context, profilePath } = fixture();
    const email = "test@example.com";
    writeFileSync(
      profilePath,
      JSON.stringify({ oauthAccount: { ...profile().oauthAccount, emailAddress: email } }),
    );
    const checkout = realpathSync(context.workingDirectory);
    const workingDirectory = nodePath.join(context.homeDir, "linked");
    mkdirSync(workingDirectory);
    writeFileSync(
      nodePath.join(workingDirectory, ".git"),
      `gitdir: ${checkout}/.git/worktrees/example\n`,
    );
    const alias = nodePath.join(context.homeDir, "alias");
    symlinkSync(checkout, alias);
    const nested = nodePath.join(checkout, "packages", "app");
    mkdirSync(nested, { recursive: true });
    for (const projectRoot of [alias, nested]) {
      expect(
        await hasNativeClaudeChatProfile({ ...context, workingDirectory, projectRoot }, email),
      ).toBe(true);
    }
    const other = nodePath.join(context.homeDir, "other");
    mkdirSync(nodePath.join(other, ".git"), { recursive: true });
    writeFileSync(
      nodePath.join(workingDirectory, ".git"),
      `gitdir: ${realpathSync(other)}/.git/worktrees/example\n`,
    );
    for (const projectRoot of [alias, nested]) {
      expect(
        await hasNativeClaudeChatProfile({ ...context, workingDirectory, projectRoot }, email),
      ).toBe(false);
    }
  });

  it.each([
    "CLAUDE_CODE_OAUTH_TOKEN",
    "ANTHROPIC_API_KEY",
    "CLAUDE_CODE_CUSTOM_OAUTH_URL",
    "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
    "ANTHROPIC_PROFILE",
  ])("does not adopt a stored native login while %s selects another auth mode", async (name) => {
    const { context } = fixture();
    expect(
      await claudeUsageFetcher.recoveryIdentity!({
        ...context,
        env: { [name]: "synthetic-override" },
      }),
    ).toBeNull();
  });

  it.each([
    "global helper",
    "project helper",
    "project environment",
    "implicit profile",
    "managed fragments",
  ])("%s keeps authentication mode manual", async (mode) => {
    const { context } = fixture();
    if (mode === "managed fragments") managedFragments.present = true;
    const configHome = nodePath.join(context.homeDir, ".claude");
    const projectConfig = nodePath.join(context.workingDirectory, ".claude");
    mkdirSync(projectConfig);
    if (mode === "global helper")
      writeFileSync(
        nodePath.join(configHome, "settings.json"),
        JSON.stringify({ apiKeyHelper: "synthetic-helper" }),
        "utf8",
      );
    if (mode === "project helper")
      writeFileSync(
        nodePath.join(projectConfig, "settings.local.json"),
        JSON.stringify({ apiKeyHelper: "synthetic-helper" }),
        "utf8",
      );
    if (mode === "project environment")
      writeFileSync(
        nodePath.join(projectConfig, "settings.json"),
        JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: "synthetic-other-account" } }),
        "utf8",
      );
    if (mode === "implicit profile") {
      const profileHome = nodePath.join(context.homeDir, ".config", "anthropic");
      mkdirSync(profileHome, { recursive: true });
      writeFileSync(nodePath.join(profileHome, "profiles.json"), "{}", "utf8");
    }
    expect(await claudeUsageFetcher.recoveryIdentity!(context)).toBeNull();
  });

  it("does not treat an empty Anthropic profile home as a profile", async () => {
    const { context } = fixture();
    const profileHome = nodePath.join(context.homeDir, ".config", "anthropic");
    mkdirSync(profileHome, { recursive: true });
    expect(await claudeUsageFetcher.recoveryIdentity!(context)).not.toBeNull();
    writeFileSync(nodePath.join(profileHome, "profiles.json"), "{}", "utf8");
    expect(await claudeUsageFetcher.recoveryIdentity!(context)).toBeNull();
  });

  it("requires native credentials, both UUIDs and a known absolute workspace/configuration", async () => {
    const { profilePath, credentialsPath, context } = fixture();
    const { workingDirectory: _workingDirectory, ...unknownWorkspace } = context;
    expect(await claudeUsageFetcher.recoveryIdentity!(unknownWorkspace)).toBeNull();
    expect(
      await claudeUsageFetcher.recoveryIdentity!({
        ...context,
        env: { CLAUDE_CONFIG_DIR: "relative-config" },
      }),
    ).toBeNull();
    expect(
      await claudeUsageFetcher.recoveryIdentity!({ ...context, env: { CLAUDE_CONFIG_DIR: "" } }),
    ).toBeNull();
    writeFileSync(
      profilePath,
      JSON.stringify({ oauthAccount: { accountUuid: ACCOUNT_A } }),
      "utf8",
    );
    expect(await claudeUsageFetcher.recoveryIdentity!(context)).toBeNull();
    writeFileSync(profilePath, JSON.stringify(profile()), "utf8");
    rmSync(credentialsPath);
    expect(await claudeUsageFetcher.recoveryIdentity!(context)).toBeNull();
  });
});
