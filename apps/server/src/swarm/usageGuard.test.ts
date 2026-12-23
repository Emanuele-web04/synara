import type { ServerProviderUsageSnapshot } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import { readAccountUsage, usageHoldFor } from "./usageGuard";

const NOW = Date.parse("2026-12-01T10:00:00.000Z");
const LATER = "2026-12-01T12:00:00.000Z";
const account = { provider: "claudeAgent" } as const;
const snapshot = (
  overrides: Partial<ServerProviderUsageSnapshot> = {},
): ServerProviderUsageSnapshot => ({
  provider: "claudeAgent",
  updatedAt: "2026-12-01T10:00:00.000Z",
  limits: [],
  usageLines: [],
  source: "test",
  status: "ok",
  ...overrides,
});

describe("readAccountUsage", () => {
  it("uses the fullest window that has not reset yet", () => {
    const limits = [
      { window: "Session", usedPercent: 20, resetsAt: LATER },
      { window: "Weekly", usedPercent: 85, resetsAt: LATER },
      { window: "Old", usedPercent: 99, resetsAt: "2026-12-01T09:00:00.000Z" },
    ];
    expect(readAccountUsage([snapshot({ limits })], account, NOW)).toEqual({
      kind: "metered",
      usedPercent: 85,
      resetsAt: LATER,
    });
  });

  it("never reads another account of the same provider", () => {
    const other = snapshot({
      instanceId: "work" as NonNullable<ServerProviderUsageSnapshot["instanceId"]>,
      limits: [{ window: "Session", usedPercent: 99 }],
    });
    expect(readAccountUsage([other], account, NOW).kind).toBe("unmetered");
  });

  it("tells a failed reading apart from a provider without usage", () => {
    expect(readAccountUsage([snapshot({ status: "error" })], account, NOW).kind).toBe("unreadable");
    expect(readAccountUsage([snapshot({ status: "unsupported" })], account, NOW).kind).toBe(
      "unmetered",
    );
  });
});

describe("usageHoldFor", () => {
  const hold = (usedPercent: number) =>
    usageHoldFor({
      account,
      reading: { kind: "metered", usedPercent, resetsAt: null },
      stopPercent: 80,
      unmeteredProviders: [],
    });

  it("holds at the approved percentage and not below it", () => {
    expect(hold(79.9)).toBeNull();
    expect(hold(80)?.usedPercent).toBe(80);
  });

  it("holds when usage stops being readable, unless the plan said it was not covered", () => {
    const unreadable = { account, reading: { kind: "unreadable" as const }, stopPercent: 80 };
    expect(usageHoldFor({ ...unreadable, unmeteredProviders: [] })?.usedPercent).toBeNull();
    expect(usageHoldFor({ ...unreadable, unmeteredProviders: ["claudeAgent"] })).toBeNull();
  });
});
