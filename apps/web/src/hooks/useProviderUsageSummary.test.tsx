import type { ServerProviderUsageSnapshot } from "@synara/contracts";
import { describe, expect, it } from "vitest";
import { t } from "~/i18n";
import { resolveAccountUsage } from "./useProviderUsageSummary";

const now = Date.parse("2026-06-09T12:00:00.000Z");
const snapshot: ServerProviderUsageSnapshot = {
  provider: "claudeAgent",
  instanceId: "claude_work",
  updatedAt: new Date(now).toISOString(),
  limits: [
    {
      window: "Weekly",
      usedPercent: 20,
      windowDurationMins: 10080,
      resetsAt: "2026-06-15T12:00:00.000Z",
    },
  ],
  usageLines: [{ label: "24h", value: "123M tokens" }],
  detail: "  Limited  ",
  source: "test",
};

describe("resolveAccountUsage", () => {
  it("preserves the selected account and its throttle details", () => {
    const { summary, overview } = resolveAccountUsage("claudeAgent", snapshot, t, now);
    expect(summary.rateLimits).toMatchObject([
      { instanceId: "claude_work", limits: [{ usedPercent: 20 }] },
    ]);
    expect(summary.usageLines).toEqual(snapshot.usageLines);
    expect(summary.usageNotice).toBe("Limited");
    expect(overview.kind).toBe("quota");
  });
  it("drops the expired window even when the cached account did not refresh", () => {
    const { overview } = resolveAccountUsage(
      "claudeAgent",
      snapshot,
      t,
      Date.parse(snapshot.limits[0]!.resetsAt!),
    );
    expect(overview.stale).toBe(true);
    expect(overview.primaryRow).toBeNull();
  });
  it("hides stale balances and notices when sign-in is required", () => {
    const { summary, overview } = resolveAccountUsage(
      "claudeAgent",
      { ...snapshot, status: "needs-auth" },
      t,
      now,
    );
    expect(summary.rateLimits).toEqual([]);
    expect(summary.usageLines).toEqual([]);
    expect(summary.usageNotice).toBeUndefined();
    expect(overview.kind).toBe("unavailable");
  });
  it("ignores data from a previous provider during a switch", () => {
    expect(resolveAccountUsage("codex", snapshot, t, now)).toEqual(
      resolveAccountUsage("codex", undefined, t, now),
    );
  });
});
