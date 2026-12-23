import type { ServerProviderStatus } from "@synara/contracts";
import { describe, expect, it } from "vitest";
import {
  canStartAccountSignIn,
  providerAccountStatusSummary,
  providerSetupStatusLabel,
} from "./providerSetupStatus";

const connected: ServerProviderStatus = {
  provider: "opencode",
  instanceId: "opencode",
  driver: "opencode",
  available: true,
  status: "ready",
  authStatus: "authenticated",
  checkedAt: "2026-09-16T21:46:18.000Z",
};

describe("providerSetupStatusLabel", () => {
  it("reports account health without translating server diagnostics or identity", () => {
    const status = {
      ...connected,
      status: "error" as const,
      available: false,
      message: "Settings: /repo/Read",
    };
    expect(providerAccountStatusSummary({ status, enabled: true })).toMatchObject({
      detail: "Settings: /repo/Read",
      tone: "error",
    });
    expect(status.message).toBe("Settings: /repo/Read");
    expect(status.provider).toBe("opencode");
  });
  it.each([
    [undefined, false, false, "Checking setup"],
    [connected, true, true, "Disabled · enable to check setup"],
    [{ ...connected, available: false, authStatus: "unknown" }, true, false, "Unavailable"],
    [{ ...connected, available: false, status: "error" }, true, false, "Unavailable"],
    [{ ...connected, authStatus: "unauthenticated" }, true, false, "Needs sign-in"],
    [
      { ...connected, authStatus: "unknown" },
      true,
      false,
      "Installed · authentication managed by OpenCode",
    ],
    [
      { ...connected, provider: "codex", driver: "codex", authStatus: "unknown" },
      true,
      false,
      "Installed · sign-in not verified",
    ],
    [{ ...connected, status: "warning" }, true, false, "Needs attention"],
    [connected, true, false, "Connected"],
  ] as const)(
    "classifies setup without treating enablement as connection: %s",
    (status, reconciled, disabled, expected) => {
      expect(providerSetupStatusLabel({ status, reconciled, disabled })).toBe(expected);
    },
  );

  it("keeps installation-only OpenCode checks neutral for named accounts", () => {
    const status = { ...connected, instanceId: "opencode:work", authStatus: "unknown" as const };
    expect(providerSetupStatusLabel({ status, reconciled: true, disabled: false })).toBe(
      "Installed · authentication managed by OpenCode",
    );
  });
});

describe("providerAccountStatusSummary", () => {
  it.each([
    [undefined, true, "idle", "Checking account status"],
    [connected, false, "idle", "Disabled"],
    [{ ...connected, available: false, status: "error" }, true, "error", "Unavailable"],
    [{ ...connected, authStatus: "unauthenticated" }, true, "warning", "Not authenticated"],
    [{ ...connected, status: "error" }, true, "error", "Unavailable"],
    [{ ...connected, status: "warning" }, true, "warning", "Needs attention"],
    [connected, true, "ready", "Authenticated"],
    [{ ...connected, authLabel: "ChatGPT Pro" }, true, "ready", "Authenticated · ChatGPT Pro"],
    [{ ...connected, authType: "apiKey" }, true, "ready", "Authenticated · apiKey"],
    [{ ...connected, authStatus: "unknown" }, true, "ready", "Available"],
  ] as const)("titles an account row: %s enabled=%s", (status, enabled, tone, headline) => {
    expect(providerAccountStatusSummary({ status, enabled })).toMatchObject({ tone, headline });
  });

  it("carries the server's diagnosis as the detail", () => {
    expect(
      providerAccountStatusSummary({
        status: { ...connected, authStatus: "unauthenticated", message: "Run codex login." },
        enabled: true,
      }).detail,
    ).toBe("Run codex login.");
  });
});

it("limits the unavailable sign-in exception to enabled signed-out Antigravity accounts", () => {
  const agy: ServerProviderStatus = {
    ...connected,
    provider: "antigravity",
    driver: "antigravity",
    available: false,
    authStatus: "unauthenticated",
    status: "warning",
  };
  expect(canStartAccountSignIn(agy, true)).toBe(true);
  expect(canStartAccountSignIn(agy, false)).toBe(false);
  expect(canStartAccountSignIn({ ...agy, enabled: false }, true)).toBe(false);
  expect(canStartAccountSignIn({ ...agy, installed: false }, true)).toBe(false);
  expect(canStartAccountSignIn({ ...agy, authStatus: "unknown" }, true)).toBe(false);
  expect(canStartAccountSignIn({ ...agy, driver: "codex", provider: "codex" }, true)).toBe(false);
  expect(canStartAccountSignIn(undefined, true)).toBe(true);
});
