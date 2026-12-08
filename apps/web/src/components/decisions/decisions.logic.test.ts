import type { ThreadInboxState } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import type { SidebarThreadSummary } from "../../types";
import {
  buildDecisionGroups,
  countNeedsYouThreads,
  resolveInboxStateForThread,
} from "./decisions.logic";

function thread(id: string, overrides: Partial<SidebarThreadSummary> = {}): SidebarThreadSummary {
  return {
    id,
    projectId: "project-1",
    title: id,
    modelSelection: { provider: "codex", model: "gpt-5" },
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    session: null,
    createdAt: "2026-09-01T08:00:00.000Z",
    updatedAt: "2026-09-01T09:00:00.000Z",
    latestTurn: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    hasLiveTailWork: false,
    pendingBackgroundWorkCount: 0,
    ...overrides,
  } as SidebarThreadSummary;
}

const state = (
  reason: ThreadInboxState["reason"],
  since: string,
  action: ThreadInboxState["action"] = "open",
): ThreadInboxState => ({ reason, action, since });

describe("resolveInboxStateForThread", () => {
  it("uses the server-derived state when the server sends one", () => {
    const derived = state("approval", "2026-09-01T09:30:00.000Z", "approve");
    expect(
      resolveInboxStateForThread(thread("t", { inboxState: derived, hasPendingUserInput: true })),
    ).toEqual(derived);
  });

  it("applies the same structured rules when the server is older", () => {
    expect(resolveInboxStateForThread(thread("t", { hasPendingApprovals: true })).reason).toBe(
      "approval",
    );
    expect(
      resolveInboxStateForThread(
        thread("t", {
          latestTurn: { state: "running" } as SidebarThreadSummary["latestTurn"],
        }),
      ).reason,
    ).toBe("running");
  });
});

describe("buildDecisionGroups", () => {
  it("splits threads across the four buckets", () => {
    const groups = buildDecisionGroups([
      thread("ask", {
        inboxState: state("question", "2026-09-01T09:10:00.000Z", "reply"),
      }),
      thread("run", {
        inboxState: state("running", "2026-09-01T09:20:00.000Z", "none"),
      }),
      thread("fresh", {
        inboxState: state("completed", "2026-09-01T09:30:00.000Z"),
      }),
      thread("seen", {
        inboxState: state("completed", "2026-09-01T09:00:00.000Z"),
        lastVisitedAt: "2026-09-01T09:05:00.000Z",
      }),
      thread("quiet", {
        inboxState: state("idle", "2026-09-01T08:00:00.000Z", "none"),
      }),
    ]);
    expect(groups.needsYou.map((card) => card.thread.id)).toEqual(["ask"]);
    expect(groups.running.map((card) => card.thread.id)).toEqual(["run"]);
    expect(groups.done.map((card) => card.thread.id)).toEqual(["fresh"]);
    expect(groups.idle.map((card) => card.thread.id)).toEqual(["seen", "quiet"]);
  });

  it("leaves archived and snoozed threads out", () => {
    const groups = buildDecisionGroups([
      thread("archived", {
        archivedAt: "2026-09-01T09:30:00.000Z",
        inboxState: state("approval", "2026-09-01T09:30:00.000Z", "approve"),
      }),
      thread("snoozed", {
        snoozedUntil: "2026-09-02T09:00:00.000Z",
        inboxState: state("approval", "2026-09-01T09:30:00.000Z", "approve"),
      }),
    ]);
    expect(groups.needsYou).toHaveLength(0);
    expect(groups.idle).toHaveLength(0);
  });

  it("opens the thread instead of answering when the session is dead", () => {
    const [dead] = buildDecisionGroups([
      thread("dead", {
        inboxState: state("approval", "2026-09-01T09:10:00.000Z", "approve"),
        session: { status: "closed" } as SidebarThreadSummary["session"],
      }),
    ]).needsYou;
    expect(dead?.canAnswer).toBe(false);
    expect(dead?.primaryAction).toBe("open");
    expect(dead?.bucket).toBe("needs-you");
  });

  it("settles a failure the user has already opened", () => {
    const groups = buildDecisionGroups([
      thread("seen-failure", {
        inboxState: state("failed", "2026-09-01T09:00:00.000Z"),
        lastVisitedAt: "2026-09-01T09:30:00.000Z",
      }),
      thread("fresh-failure", {
        inboxState: state("failed", "2026-09-01T09:40:00.000Z"),
        lastVisitedAt: "2026-09-01T09:30:00.000Z",
      }),
    ]);
    expect(groups.needsYou.map((card) => card.thread.id)).toEqual(["fresh-failure"]);
    expect(groups.needsYou[0]?.canDismiss).toBe(true);
    expect(groups.idle.map((card) => card.thread.id)).toEqual(["seen-failure"]);
  });

  it("keeps an open pull request in Done after a visit", () => {
    const groups = buildDecisionGroups([
      thread("pr", {
        inboxState: state("pull-request", "2026-09-01T09:00:00.000Z"),
        lastVisitedAt: "2026-09-01T09:30:00.000Z",
      }),
    ]);
    expect(groups.done.map((card) => card.thread.id)).toEqual(["pr"]);
    expect(groups.done[0]?.canDismiss).toBe(false);
  });

  it("marks only results dismissible", () => {
    const groups = buildDecisionGroups([
      thread("ask", { inboxState: state("approval", "2026-09-01T09:10:00.000Z", "approve") }),
      thread("done", { inboxState: state("completed", "2026-09-01T09:30:00.000Z") }),
    ]);
    expect(groups.needsYou[0]?.canDismiss).toBe(false);
    expect(groups.needsYou[0]?.primaryAction).toBe("approve");
    expect(groups.done[0]?.canDismiss).toBe(true);
  });
});

describe("countNeedsYouThreads", () => {
  it("counts threads that need the user, minus the one open", () => {
    const threads = [
      thread("approval", { inboxState: state("approval", "2026-09-01T09:10:00.000Z", "approve") }),
      thread("failed", { inboxState: state("failed", "2026-09-01T09:20:00.000Z") }),
      thread("run", { inboxState: state("running", "2026-09-01T09:20:00.000Z", "none") }),
      thread("done", { inboxState: state("completed", "2026-09-01T09:30:00.000Z") }),
    ];
    expect(countNeedsYouThreads(threads, null)).toBe(2);
    expect(countNeedsYouThreads(threads, "approval")).toBe(1);
    // A failure the user has opened no longer counts, so the badge stays truthful.
    expect(
      countNeedsYouThreads(
        [
          thread("seen-failure", {
            inboxState: state("failed", "2026-09-01T09:00:00.000Z"),
            lastVisitedAt: "2026-09-01T09:30:00.000Z",
          }),
        ],
        null,
      ),
    ).toBe(0);
  });
});
