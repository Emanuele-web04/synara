import type { ThreadInboxState } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  groupThreadInboxEntries,
  resolveThreadInboxReason,
  resolveThreadInboxState,
  threadInboxBucket,
} from "./threadInbox";

const base = {
  updatedAt: "2026-09-01T10:00:00.000Z",
} as const;

describe("resolveThreadInboxReason", () => {
  it("ranks a pending approval over a running turn", () => {
    expect(
      resolveThreadInboxReason({
        ...base,
        hasPendingApprovals: true,
        session: { status: "running" },
        latestTurn: { state: "running" },
      }),
    ).toBe("approval");
  });

  it("reports a pending question, then a ready plan", () => {
    expect(resolveThreadInboxReason({ ...base, hasPendingUserInput: true })).toBe("question");
    expect(
      resolveThreadInboxReason({
        ...base,
        hasActionableProposedPlan: true,
        interactionMode: "plan",
      }),
    ).toBe("plan");
  });

  it("keeps a durably pending ask in Needs you after its session died", () => {
    expect(
      resolveThreadInboxReason({
        ...base,
        hasPendingApprovals: true,
        hasPendingUserInput: true,
        session: { status: "closed" },
        latestTurn: { state: "completed", completedAt: base.updatedAt },
      }),
    ).toBe("approval");
    expect(
      resolveThreadInboxReason({
        ...base,
        hasPendingUserInput: true,
        session: { status: "closed" },
      }),
    ).toBe("question");
  });

  it("reports running for live sessions and outstanding background work", () => {
    expect(resolveThreadInboxReason({ ...base, session: { status: "running" } })).toBe("running");
    expect(resolveThreadInboxReason({ ...base, latestTurn: { state: "running" } })).toBe("running");
    expect(resolveThreadInboxReason({ ...base, pendingBackgroundTaskCount: 2 })).toBe("running");
  });

  it("reports failed turns and retired errors as failed", () => {
    expect(resolveThreadInboxReason({ ...base, latestTurn: { state: "error" } })).toBe("failed");
    expect(resolveThreadInboxReason({ ...base, latestTurn: { state: "interrupted" } })).toBe(
      "failed",
    );
    expect(resolveThreadInboxReason({ ...base, session: { status: "error" } })).toBe("failed");
  });

  it("distinguishes a finished turn from one that left an open pull request", () => {
    expect(
      resolveThreadInboxReason({
        ...base,
        latestTurn: { state: "completed", completedAt: base.updatedAt },
      }),
    ).toBe("completed");
    expect(
      resolveThreadInboxReason({
        ...base,
        latestTurn: { state: "completed", completedAt: base.updatedAt },
        lastKnownPr: { state: "open", number: 12 },
      }),
    ).toBe("pull-request");
    expect(
      resolveThreadInboxReason({
        ...base,
        latestTurn: { state: "completed", completedAt: base.updatedAt },
        lastKnownPr: { state: "merged", number: 12 },
      }),
    ).toBe("completed");
  });

  it("falls back to idle", () => {
    expect(resolveThreadInboxReason(base)).toBe("idle");
    expect(resolveThreadInboxReason({ ...base, latestTurn: null })).toBe("idle");
  });
});

describe("resolveThreadInboxState", () => {
  it("carries the action and the instant the state began", () => {
    expect(
      resolveThreadInboxState({
        ...base,
        latestTurn: {
          state: "completed",
          startedAt: "2026-09-01T09:00:00.000Z",
          completedAt: "2026-09-01T09:30:00.000Z",
        },
      }),
    ).toEqual({ reason: "completed", action: "open", since: "2026-09-01T09:30:00.000Z" });
    expect(resolveThreadInboxState({ ...base, hasPendingApprovals: true })).toEqual({
      reason: "approval",
      action: "approve",
      since: base.updatedAt,
    });
    expect(resolveThreadInboxState({ ...base, hasPendingUserInput: true }).action).toBe("reply");
    expect(resolveThreadInboxState({ ...base }).action).toBe("none");
  });
});

describe("threadInboxBucket", () => {
  const completed = (since: string): ThreadInboxState => ({
    reason: "completed",
    action: "open",
    since,
  });

  it("shows a completion only until the thread is visited", () => {
    const state = completed("2026-09-01T10:00:00.000Z");
    expect(threadInboxBucket(state, undefined)).toBe("done");
    expect(threadInboxBucket(state, "2026-09-01T09:59:59.000Z")).toBe("done");
    expect(threadInboxBucket(state, "2026-09-01T10:00:00.000Z")).toBe("idle");
    expect(threadInboxBucket(state, "2026-09-01T11:00:00.000Z")).toBe("idle");
  });

  it("keeps asks and running work out of the done bucket", () => {
    const state = (reason: ThreadInboxState["reason"]): ThreadInboxState => ({
      reason,
      action: "open",
      since: base.updatedAt,
    });
    // An open ask survives a visit; only an answer settles it.
    expect(threadInboxBucket(state("approval"), "2026-09-02T00:00:00.000Z")).toBe("needs-you");
    expect(threadInboxBucket(state("question"), "2026-09-02T00:00:00.000Z")).toBe("needs-you");
    expect(threadInboxBucket(state("running"), undefined)).toBe("running");
  });

  it("lets a failure settle once the thread is opened after it", () => {
    const failed: ThreadInboxState = {
      reason: "failed",
      action: "open",
      since: "2026-09-01T10:00:00.000Z",
    };
    expect(threadInboxBucket(failed, undefined)).toBe("needs-you");
    expect(threadInboxBucket(failed, "2026-09-01T09:59:00.000Z")).toBe("needs-you");
    expect(threadInboxBucket(failed, "2026-09-01T10:00:00.000Z")).toBe("idle");
    expect(threadInboxBucket(failed, "2026-09-01T11:00:00.000Z")).toBe("idle");
  });

  it("keeps an open pull request in Done however often it is visited", () => {
    const pr: ThreadInboxState = {
      reason: "pull-request",
      action: "open",
      since: "2026-09-01T10:00:00.000Z",
    };
    expect(threadInboxBucket(pr, undefined)).toBe("done");
    expect(threadInboxBucket(pr, "2026-09-01T11:00:00.000Z")).toBe("done");
  });
});

describe("groupThreadInboxEntries", () => {
  const entry = (
    threadId: string,
    reason: ThreadInboxState["reason"],
    since: string,
    lastVisitedAt?: string,
  ) =>
    ({
      threadId,
      state: {
        reason,
        action: "open",
        since,
      } as ThreadInboxState,
      lastVisitedAt,
    }) as const;

  it("lands each thread in exactly one bucket", () => {
    const groups = groupThreadInboxEntries([
      entry("ask", "question", "2026-09-01T10:00:00.000Z"),
      entry("run", "running", "2026-09-01T10:01:00.000Z"),
      entry("fresh", "completed", "2026-09-01T10:02:00.000Z"),
      entry("seen", "completed", "2026-09-01T09:00:00.000Z", "2026-09-01T09:30:00.000Z"),
      entry("quiet", "idle", "2026-09-01T08:00:00.000Z"),
    ]);
    expect(groups.needsYou.map((item) => item.threadId)).toEqual(["ask"]);
    expect(groups.running.map((item) => item.threadId)).toEqual(["run"]);
    expect(groups.done.map((item) => item.threadId)).toEqual(["fresh"]);
    expect(groups.idle.map((item) => item.threadId)).toEqual(["seen", "quiet"]);
  });

  it("orders asks by urgency, then both results by recency", () => {
    const groups = groupThreadInboxEntries([
      entry("plan", "plan", "2026-09-01T10:00:00.000Z"),
      entry("failed", "failed", "2026-09-01T10:05:00.000Z"),
      entry("approval-old", "approval", "2026-09-01T09:00:00.000Z"),
      entry("approval-new", "approval", "2026-09-01T11:00:00.000Z"),
      entry("done-old", "completed", "2026-09-01T08:00:00.000Z"),
      entry("done-new", "pull-request", "2026-09-01T12:00:00.000Z"),
    ]);
    expect(groups.needsYou.map((item) => item.threadId)).toEqual([
      "approval-new",
      "approval-old",
      "plan",
      "failed",
    ]);
    expect(groups.done.map((item) => item.threadId)).toEqual(["done-new", "done-old"]);
  });
});
