import type {
  AutomationDefinition,
  AutomationRun,
  AutomationWatchGateState,
  PullRequestDetail,
} from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  decideWatchGate,
  describeWatchGateChange,
  localDayKey,
  prChecksGateValue,
  watchGateConfigError,
  watchGateWakeNote,
} from "./watchGate.ts";

/** An ISO instant at a local wall-clock time, so day boundaries hold in any time zone. */
const local = (day: number, hour: number) => new Date(2026, 11, day, hour, 0).toISOString();
const ok = (status: string) => ({ ok: true as const, value: { status, body: "abc" } });

function decideAll(statuses: ReadonlyArray<readonly [string, string]>, wakesPerDay?: number) {
  let state: AutomationWatchGateState | null = null;
  return statuses.map(([at, status]) => {
    const decision = decideWatchGate({
      state,
      observation: ok(status),
      now: at,
      ...(wakesPerDay !== undefined ? { wakesPerDay } : {}),
    });
    state = decision.state;
    return decision;
  });
}

describe("decideWatchGate", () => {
  it("records a baseline first and wakes only when the value flips", () => {
    const [baseline, same, flipped, flippedBack] = decideAll([
      [local(10, 9), "200"],
      [local(10, 10), "200"],
      [local(10, 11), "503"],
      [local(10, 12), "200"],
    ]);
    expect(baseline!.wake).toBe(false);
    expect(baseline!.state.value).toEqual({ status: "200", body: "abc" });
    expect(baseline!.state.lastChange).toBeNull();
    expect(same!.wake).toBe(false);
    expect(flipped!.wake).toBe(true);
    expect(flipped!.state.lastChange).toEqual({
      from: { status: "200", body: "abc" },
      to: { status: "503", body: "abc" },
      at: local(10, 11),
      woke: true,
    });
    expect(flippedBack!.wake).toBe(true);
    expect(flippedBack!.state.wakesOnDay).toBe(2);
  });

  it("caps wakes per local day and reports the whole change the next day", () => {
    const decisions = decideAll(
      [
        [local(10, 9), "a"],
        [local(10, 10), "b"],
        [local(10, 11), "c"],
        [local(10, 12), "d"],
        [local(11, 8), "d"],
      ],
      1,
    );
    expect(decisions.map((decision) => decision.wake)).toEqual([false, true, false, false, true]);
    const held = decisions[3]!.state;
    // The model last saw "b": the held-back change stays measured from there.
    expect(held.value).toEqual({ status: "b", body: "abc" });
    expect(held.lastChange?.woke).toBe(false);
    const nextDay = decisions[4]!.state;
    expect(nextDay.lastChange?.from).toEqual({ status: "b", body: "abc" });
    expect(nextDay.lastChange?.to).toEqual({ status: "d", body: "abc" });
    expect(nextDay.wakeDay).toBe(localDayKey(local(11, 8)));
    expect(nextDay.wakesOnDay).toBe(1);
  });

  it("never wakes on a failed check and keeps the recorded value", () => {
    const baseline = decideWatchGate({ state: null, observation: ok("200"), now: local(10, 9) });
    const failed = decideWatchGate({
      state: baseline.state,
      observation: { ok: false, error: "timed out" },
      now: local(10, 10),
    });
    const failedAgain = decideWatchGate({
      state: failed.state,
      observation: { ok: false, error: "timed out" },
      now: local(10, 11),
    });
    const recovered = decideWatchGate({
      state: failedAgain.state,
      observation: ok("200"),
      now: local(10, 12),
    });
    expect([failed.wake, failedAgain.wake, recovered.wake]).toEqual([false, false, false]);
    expect(failedAgain.state.value).toEqual({ status: "200", body: "abc" });
    expect(failedAgain.state.consecutiveErrors).toBe(2);
    expect(failedAgain.state.lastError).toBe("timed out");
    expect(recovered.state.consecutiveErrors).toBe(0);
    expect(recovered.state.lastError).toBeNull();
  });

  it("does not wake when the very first check fails", () => {
    const failed = decideWatchGate({
      state: null,
      observation: { ok: false, error: "dns" },
      now: local(10, 9),
    });
    const baseline = decideWatchGate({
      state: failed.state,
      observation: ok("200"),
      now: local(10, 10),
    });
    expect(failed.state.value).toBeNull();
    expect(baseline.wake).toBe(false);
    expect(baseline.state.value).toEqual({ status: "200", body: "abc" });
  });
});

describe("watchGateConfigError", () => {
  const heartbeat = {
    mode: "heartbeat",
    schedule: { type: "interval", everySeconds: 300 },
  } as const;

  it("allows a gate only on a repeating heartbeat", () => {
    const gate = { type: "branch-head", branch: "main" } as const;
    expect(watchGateConfigError({ ...heartbeat, watchGate: gate })).toBeNull();
    expect(watchGateConfigError({ ...heartbeat, watchGate: null })).toBeNull();
    expect(watchGateConfigError({ ...heartbeat, mode: "dedicated", watchGate: gate })).toMatch(
      /heartbeat/,
    );
    expect(
      watchGateConfigError({
        mode: "heartbeat",
        schedule: { type: "once", runAt: "2099-01-01T00:00:00.000Z" },
        watchGate: gate,
      }),
    ).toMatch(/repeating/);
  });

  it("takes only plain https URLs", () => {
    const check = (url: string) =>
      watchGateConfigError({ ...heartbeat, watchGate: { type: "url", url } });
    expect(check("https://example.com/status")).toBeNull();
    expect(check("http://example.com/")).toMatch(/https/);
    expect(check("file:///etc/passwd")).toMatch(/https/);
    expect(check("https://user:secret@example.com/")).toMatch(/credentials/);
    expect(check("not a url")).toMatch(/valid/);
  });
});

describe("prChecksGateValue", () => {
  const detail = (overrides: Partial<PullRequestDetail>) =>
    ({
      state: "open",
      isDraft: false,
      mergeability: "mergeable",
      mergeStateStatus: "BLOCKED",
      checks: [],
      ...overrides,
    }) as PullRequestDetail;

  it("reads the PR state, checks in one word with failing names, and merge state", () => {
    expect(
      prChecksGateValue(
        detail({
          checks: [
            { name: "test", status: "failure" },
            { name: "lint", status: "cancelled" },
            { name: "build", status: "success" },
          ] as unknown as PullRequestDetail["checks"],
        }),
      ),
    ).toEqual({ pr: "open", checks: "failing (lint, test)", merge: "blocked" });
    expect(
      prChecksGateValue(
        detail({
          checks: [{ name: "test", status: "pending" }] as unknown as PullRequestDetail["checks"],
          isDraft: true,
        }),
      ),
    ).toEqual({ pr: "draft", checks: "pending", merge: "blocked" });
    expect(prChecksGateValue(detail({ state: "merged" }))).toEqual({
      pr: "merged",
      checks: "none",
      merge: "n/a",
    });
  });
});

describe("watchGateWakeNote", () => {
  const change = {
    from: { checks: "pending", merge: "blocked" },
    to: { checks: "failing (test)", merge: "blocked" },
    at: "2026-12-10T10:05:00.000Z",
    woke: true,
  };
  const gated = {
    watchGate: { type: "pr-checks", repository: "acme/app", number: 12 },
    watchGateState: {
      value: change.to,
      checkedAt: change.at,
      lastChange: change,
      wakeDay: "2026-12-10",
      wakesOnDay: 1,
      consecutiveErrors: 0,
      lastError: null,
    },
  } as Pick<AutomationDefinition, "watchGate" | "watchGateState">;
  const scheduled = {
    trigger: { type: "scheduled" },
    scheduledFor: "2026-12-10T10:05:00.000Z",
  } as Pick<AutomationRun, "trigger" | "scheduledFor">;

  it("tells the woken scheduled run what changed, changed fields first", () => {
    expect(watchGateWakeNote(gated, scheduled)).toBe(
      "Watch gate: Synara checked PR acme/app#12 and woke you because it changed at 2026-12-10T10:05:00.000Z: checks: pending → failing (test); merge: blocked. Synara records the new value; you do not need to.",
    );
  });

  it("says nothing to manual runs, later runs, held-back changes or ungated watches", () => {
    expect(watchGateWakeNote(gated, { ...scheduled, trigger: { type: "manual" } })).toBeNull();
    expect(
      watchGateWakeNote(gated, { ...scheduled, scheduledFor: "2026-12-10T10:10:00.000Z" }),
    ).toBeNull();
    expect(
      watchGateWakeNote(
        {
          ...gated,
          watchGateState: { ...gated.watchGateState!, lastChange: { ...change, woke: false } },
        },
        scheduled,
      ),
    ).toBeNull();
    expect(watchGateWakeNote({}, scheduled)).toBeNull();
  });

  it("describes added and removed fields", () => {
    expect(describeWatchGateChange({ head: "abc" }, { head: "def", extra: "x" })).toBe(
      "head: abc → def; extra: none → x",
    );
  });
});
