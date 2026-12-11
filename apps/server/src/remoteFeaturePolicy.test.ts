import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SYNARA_CANARY_BUNDLE_ID,
  SYNARA_PRODUCTION_BUNDLE_ID,
  SYNARA_REMOTE_BUNDLE_ID,
} from "@synara/shared/desktopIdentity";
import {
  accountLiveActivityEnabled,
  accountProfileSyncUnavailableReason,
  remoteConnectionsUnavailableReason,
  requireAccountProfileSync,
  REMOTE_IMPORT_SUSPENSION_FILE,
} from "./remoteFeaturePolicy";

afterEach(() => vi.unstubAllEnvs());

describe("Stable remote activation", () => {
  it("requires an explicit opt-in even with a configured account origin", () => {
    vi.stubEnv("SYNARA_DESKTOP_BUNDLE_ID", SYNARA_PRODUCTION_BUNDLE_ID);
    vi.stubEnv("SYNARA_REMOTE_CONNECTIONS", undefined);
    vi.stubEnv("SYNARA_ACCOUNT_URL", "https://account.example.test");
    expect(remoteConnectionsUnavailableReason()).toBe(
      "Remote connections are unavailable in Stable.",
    );
    expect(accountLiveActivityEnabled()).toBe(false);
  });

  it.each([
    undefined,
    "not-a-url",
    "http://account.example.test",
    "https://user:pass@account.example.test",
    "https://account.example.test/api/v1",
    "https://account.example.test/?org=one",
    "https://account.example.test/#account",
    "https://account.example.test?",
    "https://account.example.test#",
  ])("rejects a missing or invalid account origin: %s", (accountUrl) => {
    vi.stubEnv("SYNARA_DESKTOP_BUNDLE_ID", SYNARA_PRODUCTION_BUNDLE_ID);
    vi.stubEnv("SYNARA_REMOTE_CONNECTIONS", "1");
    vi.stubEnv("SYNARA_ACCOUNT_URL", accountUrl);
    expect(remoteConnectionsUnavailableReason()).toBe(
      "Remote connections are unavailable in Stable.",
    );
    expect(accountLiveActivityEnabled()).toBe(false);
  });

  it("keeps Remote suspended when a retired data import left a reconnect marker", () => {
    vi.stubEnv("SYNARA_DESKTOP_BUNDLE_ID", SYNARA_PRODUCTION_BUNDLE_ID);
    vi.stubEnv("SYNARA_REMOTE_CONNECTIONS", "1");
    vi.stubEnv("SYNARA_ACCOUNT_URL", "https://account.example.test");
    const stateDir = mkdtempSync(join(tmpdir(), "synara-import-suspension-"));
    try {
      writeFileSync(join(stateDir, REMOTE_IMPORT_SUSPENSION_FILE), "{}");
      const supportedRuntime = !process.versions.bun && process.versions.node.startsWith("24.");
      expect(remoteConnectionsUnavailableReason(stateDir)).toBe(
        supportedRuntime
          ? "Reconnect this installation after the data import."
          : "Remote connections require the Node 24 server runtime.",
      );
      expect(accountLiveActivityEnabled(stateDir)).toBe(false);
    } finally {
      rmSync(stateDir, { recursive: true, force: true });
    }
  });

  it("allows the configured Stable host only on the supported runtime", () => {
    vi.stubEnv("SYNARA_DESKTOP_BUNDLE_ID", SYNARA_PRODUCTION_BUNDLE_ID);
    vi.stubEnv("SYNARA_REMOTE_CONNECTIONS", "1");
    vi.stubEnv("SYNARA_ACCOUNT_URL", "https://account.example.test");
    const supportedRuntime = !process.versions.bun && process.versions.node.startsWith("24.");
    expect(remoteConnectionsUnavailableReason()).toBe(
      supportedRuntime ? undefined : "Remote connections require the Node 24 server runtime.",
    );
    expect(accountLiveActivityEnabled()).toBe(supportedRuntime);
  });
});

describe("Remote desktop activation", () => {
  it("honors an explicit opt-out even though Remote otherwise enables remote connections", () => {
    vi.stubEnv("SYNARA_DESKTOP_BUNDLE_ID", SYNARA_REMOTE_BUNDLE_ID);
    vi.stubEnv("SYNARA_REMOTE_CONNECTIONS", "0");
    expect(remoteConnectionsUnavailableReason()).toBe("Remote connections are disabled.");
  });
});

describe("account profile activation", () => {
  it.each([SYNARA_PRODUCTION_BUNDLE_ID, SYNARA_REMOTE_BUNDLE_ID])(
    "enables account profiles without operator setup in %s but honors an explicit opt-out",
    (bundleId) => {
      vi.stubEnv("SYNARA_DESKTOP_BUNDLE_ID", bundleId);
      vi.stubEnv("SYNARA_ACCOUNT_PROFILE_SYNC", undefined);
      expect(requireAccountProfileSync).not.toThrow();
      vi.stubEnv("SYNARA_ACCOUNT_PROFILE_SYNC", "0");
      expect(requireAccountProfileSync).toThrow("profile sync is unavailable");
    },
  );
  it("requires an explicit opt-in on other desktop builds", () => {
    vi.stubEnv("SYNARA_DESKTOP_BUNDLE_ID", SYNARA_CANARY_BUNDLE_ID);
    vi.stubEnv("SYNARA_ACCOUNT_PROFILE_SYNC", undefined);
    expect(accountProfileSyncUnavailableReason()).toContain("SYNARA_ACCOUNT_PROFILE_SYNC=1");
    expect(requireAccountProfileSync).toThrow("profile sync is unavailable");
    vi.stubEnv("SYNARA_ACCOUNT_PROFILE_SYNC", "1");
    expect(accountProfileSyncUnavailableReason()).toBeUndefined();
    expect(requireAccountProfileSync).not.toThrow();
  });
});
