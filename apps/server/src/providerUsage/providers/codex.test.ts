// FILE: providerUsage/providers/codex.test.ts
// Purpose: Covers Codex usage read through the Codex CLI app-server: Synara never redeems,
// sends or rewrites the CLI's OAuth tokens, maps windows/credits/resets from
// `account/rateLimits/read`, and keeps per-account isolation and durable recovery identity.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import nodePath from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { outboundHttp } from "@synara/shared/outboundHttp";
import { codexUsageFetcher } from "./codex";

const { readKeychainPasswordMock, readCodexAccountUsageMock } = vi.hoisted(() => ({
  readKeychainPasswordMock: vi.fn(),
  readCodexAccountUsageMock: vi.fn(),
}));

vi.mock("../codexResetCredits", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../codexResetCredits")>()),
  readCodexAccountUsage: readCodexAccountUsageMock,
}));

vi.mock("../credentials", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../credentials")>()),
  readKeychainPassword: readKeychainPasswordMock,
}));

const NOW_MS = 1_780_000_000_000;

const tempDirs: string[] = [];

function makeCodexHome(auth: Record<string, unknown>) {
  const codexHome = mkdtempSync(nodePath.join(os.tmpdir(), "synara-codex-usage-"));
  tempDirs.push(codexHome);
  mkdirSync(codexHome, { recursive: true });
  const authPath = nodePath.join(codexHome, "auth.json");
  writeFileSync(authPath, JSON.stringify(auth), "utf8");
  return { codexHome, authPath };
}

function makeCtx(codexHome: string, homeDir?: string) {
  return {
    homeDir: homeDir ?? nodePath.join(codexHome, "no-home"),
    env: { CODEX_HOME: codexHome },
    platform: "linux" as const,
    nowMs: NOW_MS,
  };
}

const CHATGPT_ACCOUNT = {
  account: { type: "chatgpt", email: null, planType: "plus", workspaceName: null },
  userId: null,
  requiresOpenaiAuth: true,
};

function rateLimits(accountId: string | null = "acct-1") {
  return {
    accountId,
    ordinaryUsageAllowed: true,
    rateLimits: {
      planType: "plus",
      primary: { usedPercent: 41, windowDurationMins: 300, resetsAt: 1_780_010_000 },
      secondary: { usedPercent: 12, windowDurationMins: 10_080, resetsAt: null },
      credits: { hasCredits: true, unlimited: false, balance: "62500" },
    },
    rateLimitsByLimitId: null,
    rateLimitResetCredits: {
      availableCount: 1,
      credits: [{ id: "credit-a", status: "available" }],
    },
  };
}

beforeEach(() => {
  readCodexAccountUsageMock.mockResolvedValue({
    account: CHATGPT_ACCOUNT,
    rateLimits: rateLimits(),
  });
  // Any direct HTTP call from the Codex fetcher is a regression: the CLI owns that traffic.
  vi.spyOn(outboundHttp, "request").mockRejectedValue(new Error("unexpected outbound request"));
});

afterEach(() => {
  vi.restoreAllMocks();
  readKeychainPasswordMock.mockReset();
  readCodexAccountUsageMock.mockReset();
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("codexUsageFetcher", () => {
  it("never reads the default login when a selected account home has no credential", async () => {
    const { codexHome } = makeCodexHome({
      tokens: { access_token: "personal-token", account_id: "personal" },
    });
    const homeDir = nodePath.join(codexHome, "user");
    mkdirSync(nodePath.join(homeDir, ".codex"), { recursive: true });
    writeFileSync(
      nodePath.join(homeDir, ".codex", "auth.json"),
      JSON.stringify({ tokens: { access_token: "personal-token", account_id: "personal" } }),
    );
    readKeychainPasswordMock.mockResolvedValue(
      JSON.stringify({ tokens: { access_token: "global-keychain-token", account_id: "personal" } }),
    );

    const snapshot = await codexUsageFetcher.fetch({
      ...makeCtx(nodePath.join(codexHome, "missing-account"), homeDir),
      isolateCredentials: true,
    });

    expect(snapshot.status).toBe("needs-auth");
    expect(readCodexAccountUsageMock).not.toHaveBeenCalled();
    expect(readKeychainPasswordMock).not.toHaveBeenCalled();
  });

  it("reads usage through the CLI and leaves an expired login untouched", async () => {
    const auth = {
      tokens: {
        access_token: "expired-access-token",
        refresh_token: "single-use-refresh-token",
        account_id: "acct-1",
      },
      last_refresh: "2026-01-01T00:00:00.000Z",
    };
    const { codexHome, authPath } = makeCodexHome(auth);
    const before = readFileSync(authPath, "utf8");

    const snapshot = await codexUsageFetcher.fetch({
      ...makeCtx(codexHome),
      codexBinaryPath: "/opt/codex",
    });

    expect(readCodexAccountUsageMock).toHaveBeenCalledWith({
      binaryPath: "/opt/codex",
      env: { CODEX_HOME: codexHome },
      cwd: nodePath.join(codexHome, "no-home"),
    });
    expect(outboundHttp.request).not.toHaveBeenCalled();
    expect(readFileSync(authPath, "utf8")).toBe(before);
    expect(snapshot).toMatchObject({
      status: "ok",
      source: "codex-app-server",
      planName: "Plus",
      resetCredits: { availableCount: 1, accountId: "acct-1", canUse: false },
    });
    expect(snapshot.limits).toEqual([
      {
        window: "5h",
        usedPercent: 41,
        resetsAt: new Date(1_780_010_000_000).toISOString(),
        windowDurationMins: 300,
      },
      { window: "Weekly", usedPercent: 12, windowDurationMins: 10_080 },
    ]);
    expect(snapshot.usageLines).toContainEqual({
      label: "Credits",
      value: "62,500 remaining (≈ $2,500.00)",
    });
  });

  it("uses a keychain-only login without reading or sending its tokens", async () => {
    const codexHome = mkdtempSync(nodePath.join(os.tmpdir(), "synara-codex-keychain-"));
    tempDirs.push(codexHome);
    readKeychainPasswordMock.mockResolvedValue(
      JSON.stringify({ tokens: { access_token: "keychain-token", account_id: "acct-1" } }),
    );

    const snapshot = await codexUsageFetcher.fetch({ ...makeCtx(codexHome), platform: "darwin" });

    expect(snapshot.status).toBe("ok");
    expect(readKeychainPasswordMock).toHaveBeenCalledTimes(1);
    expect(outboundHttp.request).not.toHaveBeenCalled();
  });

  it("asks for sign-in when the CLI reports no account", async () => {
    const { codexHome } = makeCodexHome({ tokens: { access_token: "t", account_id: "acct-1" } });
    readCodexAccountUsageMock.mockResolvedValue({
      account: { account: null, userId: null, requiresOpenaiAuth: true },
      rateLimits: undefined,
    });

    const snapshot = await codexUsageFetcher.fetch(makeCtx(codexHome));
    expect(snapshot.status).toBe("needs-auth");
  });

  it("reports API-key accounts as unsupported, whether from auth.json or the CLI", async () => {
    const apiKeyHome = makeCodexHome({ OPENAI_API_KEY: "sk-test" });
    expect((await codexUsageFetcher.fetch(makeCtx(apiKeyHome.codexHome))).status).toBe(
      "unsupported",
    );
    expect(readCodexAccountUsageMock).not.toHaveBeenCalled();

    const { codexHome } = makeCodexHome({ tokens: { access_token: "t", account_id: "acct-1" } });
    readCodexAccountUsageMock.mockResolvedValue({
      account: { account: { type: "apiKey" }, userId: null, requiresOpenaiAuth: true },
      rateLimits: undefined,
    });
    expect((await codexUsageFetcher.fetch(makeCtx(codexHome))).status).toBe("unsupported");
  });

  it("returns an error snapshot when the CLI cannot be read", async () => {
    const { codexHome } = makeCodexHome({ tokens: { access_token: "t", account_id: "acct-1" } });
    readCodexAccountUsageMock.mockRejectedValue(new Error("spawn codex ENOENT"));

    const snapshot = await codexUsageFetcher.fetch(makeCtx(codexHome));
    expect(snapshot.status).toBe("error");
    expect(snapshot.detail).toBe("Could not read usage from the Codex CLI.");
  });

  it("does not report usage for a different account than the stored login", async () => {
    const { codexHome } = makeCodexHome({ tokens: { access_token: "t", account_id: "acct-1" } });
    readCodexAccountUsageMock.mockResolvedValue({
      account: CHATGPT_ACCOUNT,
      rateLimits: rateLimits("acct-2"),
    });

    const snapshot = await codexUsageFetcher.fetch(makeCtx(codexHome));
    expect(snapshot.status).toBe("error");
    expect(snapshot.limits).toEqual([]);
    expect(snapshot.resetCredits).toBeUndefined();
  });
});

describe("codexUsageFetcher durable recovery identity", () => {
  it("retains native account identity across access and refresh token rotation", async () => {
    const { codexHome, authPath } = makeCodexHome({
      tokens: {
        account_id: "native-account-a",
        access_token: "access-before",
        refresh_token: "refresh-before",
      },
    });
    const context = makeCtx(codexHome);
    const first = await codexUsageFetcher.recoveryIdentity!(context);
    writeFileSync(
      authPath,
      JSON.stringify({
        tokens: {
          account_id: "native-account-a",
          access_token: "access-after",
          refresh_token: "refresh-after",
        },
      }),
      "utf8",
    );
    expect(await codexUsageFetcher.recoveryIdentity!(context)).toBe(first);
    writeFileSync(
      authPath,
      JSON.stringify({
        tokens: {
          account_id: "native-account-b",
          access_token: "access-after",
          refresh_token: "refresh-after",
        },
      }),
      "utf8",
    );
    expect(await codexUsageFetcher.recoveryIdentity!(context)).not.toBe(first);
  });

  it("requires a native account id and refuses API-key overrides instead of using tokens", async () => {
    const { codexHome, authPath } = makeCodexHome({
      tokens: {
        access_token: "unidentified-access",
        refresh_token: "unidentified-refresh",
      },
    });
    const context = makeCtx(codexHome);
    expect(await codexUsageFetcher.recoveryIdentity!(context)).toBeNull();
    writeFileSync(
      authPath,
      JSON.stringify({
        tokens: {
          account_id: "native-account-a",
          access_token: "access",
          refresh_token: "refresh",
        },
      }),
      "utf8",
    );
    expect(
      await codexUsageFetcher.recoveryIdentity!({
        ...context,
        env: { ...context.env, OPENAI_API_KEY: "override-key" },
      }),
    ).toBeNull();
    writeFileSync(authPath, JSON.stringify({ OPENAI_API_KEY: "file-key" }), "utf8");
    expect(await codexUsageFetcher.recoveryIdentity!(context)).toBeNull();
  });
});
