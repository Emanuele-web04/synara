import { MateCard, ProjectId, ThreadId, type PullRequestDetail } from "@synara/contracts";
import { Option, Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  decideDirectMerge,
  mergeCardDue,
  mergeCardFor,
  mergeCardId,
  pullRequestTextFor,
  SHIP_WINDOW_MS,
  shipCandidate,
  shipCardFor,
  shipCardId,
  shipReadiness,
  type ShipGitState,
} from "./taskPullRequest.ts";

const NOW = Date.parse("2026-12-10T10:00:00.000Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();

describe("shipCandidate", () => {
  const base = {
    state: "idle" as const,
    updatedAt: ago(60_000),
    nowMs: NOW,
    worktreePath: "/tmp/worktrees/fix-picker",
    branch: "fix-picker",
    hasPullRequest: false,
    turnRunning: false,
    lastTurnCompleted: true,
  };

  it("ships a recent idle or completed task with a worktree branch and no pull request", () => {
    expect(shipCandidate(base)).toEqual({ ship: true });
    expect(shipCandidate({ ...base, state: "completed" })).toEqual({ ship: true });
  });

  it("waits for running or failed work, and skips old, PR'd or branchless tasks for good", () => {
    expect(shipCandidate({ ...base, state: "working" })).toMatchObject({
      ship: false,
      retry: true,
    });
    expect(shipCandidate({ ...base, state: "failed" })).toMatchObject({ ship: false, retry: true });
    expect(shipCandidate({ ...base, turnRunning: true })).toMatchObject({
      ship: false,
      retry: true,
    });
    // Stopped by the user (or failed) mid-task: its commits are unfinished work.
    expect(shipCandidate({ ...base, lastTurnCompleted: false })).toEqual({
      ship: false,
      reason: "its last turn did not complete",
      retry: true,
    });
    expect(shipCandidate({ ...base, updatedAt: ago(SHIP_WINDOW_MS + 1_000) })).toMatchObject({
      ship: false,
      retry: false,
    });
    expect(shipCandidate({ ...base, hasPullRequest: true })).toMatchObject({
      ship: false,
      retry: false,
    });
    expect(shipCandidate({ ...base, worktreePath: null })).toMatchObject({
      ship: false,
      retry: false,
    });
  });

  it("holds an explicitly requested task to every rule but the window", () => {
    const stale = { ...base, updatedAt: ago(SHIP_WINDOW_MS + 1_000), requested: true };
    expect(shipCandidate(stale)).toEqual({ ship: true });
    expect(shipCandidate({ ...stale, hasPullRequest: true })).toMatchObject({ ship: false });
    expect(shipCandidate({ ...stale, lastTurnCompleted: false })).toMatchObject({ ship: false });
    expect(shipCandidate({ ...stale, state: "failed" })).toMatchObject({ ship: false });
  });
});

describe("ship card", () => {
  it("asks to push the branch and open a pull request, and decodes", () => {
    const card = shipCardFor({
      taskId: "work-a",
      taskThreadId: ThreadId.makeUnsafe("worker-a"),
      mateId: ProjectId.makeUnsafe("mate-frontend"),
      branch: "fix-picker",
      taskTitle: "Fix the picker",
      createdAt: ago(0),
    });
    expect(card.id).toBe(shipCardId("worker-a"));
    expect(card.kind).toBe("ship-pr");
    expect(card.title).toBe("Open a pull request for fix-picker?");
    expect(card.body).toBe("Fix the picker");
    expect(card.options.map((option) => [option.id, option.label, option.tone])).toEqual([
      ["ship", "Yes now", "primary"],
      ["not-now", "Not now", "dismiss"],
    ]);
    expect(card.task).toEqual({ id: "work-a", threadId: "worker-a", branch: "fix-picker" });
    expect(Option.isSome(Schema.decodeUnknownOption(MateCard)(card))).toBe(true);
  });

  it("names the project with the branch when it is known", () => {
    const card = shipCardFor({
      taskId: "work-a",
      taskThreadId: ThreadId.makeUnsafe("worker-a"),
      mateId: ProjectId.makeUnsafe("mate-frontend"),
      branch: "fix-picker",
      projectName: " synara ",
      taskTitle: "Fix the picker",
      createdAt: ago(0),
    });
    expect(card.title).toBe("Open a pull request for fix-picker in synara?");
    expect(card.task).toEqual({
      id: "work-a",
      threadId: "worker-a",
      branch: "fix-picker",
      projectName: "synara",
    });
    expect(Option.isSome(Schema.decodeUnknownOption(MateCard)(card))).toBe(true);
  });
});

describe("shipReadiness", () => {
  const state: ShipGitState = {
    isRepo: true,
    branch: "fix-picker",
    threadBranch: "fix-picker",
    isDefaultBranch: false,
    upstreamRef: null,
    hasRemote: true,
    hasWorkingTreeChanges: false,
    aheadCount: 2,
    githubReady: true,
  };

  it("ships a clean feature branch with commits ahead, pushed before or not", () => {
    expect(shipReadiness(state)).toEqual({ ready: true });
    expect(shipReadiness({ ...state, upstreamRef: "origin/fix-picker", aheadCount: 0 })).toEqual({
      ready: true,
    });
    expect(shipReadiness({ ...state, upstreamRef: "fork/fix-picker" })).toEqual({ ready: true });
  });

  it("never pushes the default branch or onto another branch's upstream", () => {
    expect(shipReadiness({ ...state, isDefaultBranch: true })).toMatchObject({ ready: false });
    expect(shipReadiness({ ...state, upstreamRef: "origin/main" })).toMatchObject({
      ready: false,
      notable: true,
    });
    expect(shipReadiness({ ...state, branch: "main" })).toMatchObject({ ready: false });
    expect(shipReadiness({ ...state, branch: null })).toMatchObject({ ready: false });
  });

  it("skips repos without a remote, branches with nothing ahead, dirty trees and no gh", () => {
    expect(shipReadiness({ ...state, isRepo: false })).toMatchObject({ ready: false });
    expect(shipReadiness({ ...state, hasRemote: false })).toMatchObject({
      ready: false,
      notable: false,
    });
    expect(shipReadiness({ ...state, aheadCount: 0 })).toMatchObject({
      ready: false,
      notable: false,
    });
    expect(shipReadiness({ ...state, hasWorkingTreeChanges: true })).toMatchObject({
      ready: false,
      notable: true,
    });
    expect(shipReadiness({ ...state, githubReady: false })).toMatchObject({
      ready: false,
      notable: true,
    });
  });
});

describe("pullRequestTextFor", () => {
  it("uses the task's title and result, and says who opened it", () => {
    expect(
      pullRequestTextFor({
        taskTitle: " Fix the picker ",
        result: "Kept it.",
        mateName: "Frontend",
      }),
    ).toEqual({
      title: "Fix the picker",
      body: "Kept it.\n\nOpened by Synara when Frontend's task finished.",
    });
    const long = pullRequestTextFor({ taskTitle: "T", result: "x".repeat(5_000), mateName: "QA" });
    expect(long.body.startsWith(`${"x".repeat(3_999)}…`)).toBe(true);
    expect(pullRequestTextFor({ taskTitle: "T", result: null, mateName: "QA" }).body).toMatch(
      /^The task filed no result\./u,
    );
  });
});

describe("merge card", () => {
  const pr = {
    number: 12,
    title: "Fix the picker",
    url: "https://github.com/o/r/pull/12",
    baseBranch: "main",
    headBranch: "fix-picker",
  };

  it("asks to merge PR #N into its base with Yes, merge and Not now, and decodes", () => {
    const card = mergeCardFor({
      taskThreadId: ThreadId.makeUnsafe("worker-a"),
      mateId: ProjectId.makeUnsafe("mate-frontend"),
      pr,
      headSha: "abc123",
      createdAt: ago(0),
    });
    expect(card.id).toBe(mergeCardId("worker-a", 12));
    expect(card.title).toBe("Merge PR #12 into main?");
    expect(card.options.map((option) => [option.id, option.label, option.tone])).toEqual([
      ["merge", "Yes, merge", "primary"],
      ["not-now", "Not now", "dismiss"],
    ]);
    expect(card.pullRequest).toMatchObject({ threadId: "worker-a", number: 12, headSha: "abc123" });
    expect(Option.isSome(Schema.decodeUnknownOption(MateCard)(card))).toBe(true);
  });

  it("is due only for a recent settled task with an open, ready pull request", () => {
    const input = { state: "idle" as const, updatedAt: ago(1_000), nowMs: NOW };
    expect(mergeCardDue({ ...input, pr: { state: "open" } })).toBe(true);
    expect(mergeCardDue({ ...input, pr: null })).toBe(false);
    expect(mergeCardDue({ ...input, pr: { state: "merged" } })).toBe(false);
    expect(mergeCardDue({ ...input, pr: { state: "open", isDraft: true } })).toBe(false);
    expect(mergeCardDue({ ...input, state: "failed", pr: { state: "open" } })).toBe(false);
    expect(
      mergeCardDue({ ...input, updatedAt: ago(SHIP_WINDOW_MS + 1), pr: { state: "open" } }),
    ).toBe(false);
  });
});

describe("decideDirectMerge", () => {
  const detail: Parameters<typeof decideDirectMerge>[0]["detail"] = {
    state: "open",
    isDraft: false,
    mergeability: "mergeable",
    mergeStateStatus: "CLEAN",
    baseBranch: "main",
    commits: [{ oid: "abc123" }] as unknown as PullRequestDetail["commits"],
    mergeCapabilities: { merge: true, squash: true, rebase: true, deleteBranchOnMerge: false },
  };

  it("merges the head the card asked about, squash first", () => {
    expect(decideDirectMerge({ cardHeadSha: "abc123", cardBaseBranch: "main", detail })).toEqual({
      merge: true,
      method: "squash",
    });
    expect(
      decideDirectMerge({
        cardHeadSha: "abc123",
        cardBaseBranch: "main",
        detail: {
          ...detail,
          mergeability: "unknown",
          mergeStateStatus: null,
          mergeCapabilities: { ...detail.mergeCapabilities, squash: false },
        },
      }),
    ).toEqual({ merge: true, method: "merge" });
  });

  it("refuses a moved head, a missing head, and pull requests GitHub cannot merge", () => {
    const reason = (
      input: Omit<Parameters<typeof decideDirectMerge>[0], "cardBaseBranch"> & {
        readonly cardBaseBranch?: string;
      },
    ) => {
      const decision = decideDirectMerge({ cardBaseBranch: "main", ...input });
      return decision.merge ? null : decision.reason;
    };
    expect(reason({ cardHeadSha: "old", cardBaseBranch: "main", detail })).toMatch(
      /changed since this question/u,
    );
    expect(reason({ cardHeadSha: null, cardBaseBranch: "main", detail })).toMatch(
      /changed since this question/u,
    );
    // Retargeted after the question, same head: the card asked about merging into main.
    expect(
      reason({
        cardHeadSha: "abc123",
        cardBaseBranch: "main",
        detail: { ...detail, baseBranch: "release" },
      }),
    ).toBe("The pull request now targets release, not main. Look at it first.");
    expect(reason({ cardHeadSha: "abc123", detail: { ...detail, state: "merged" } })).toBe(
      "It is already merged.",
    );
    expect(reason({ cardHeadSha: "abc123", detail: { ...detail, state: "closed" } })).toMatch(
      /closed/u,
    );
    expect(reason({ cardHeadSha: "abc123", detail: { ...detail, isDraft: true } })).toMatch(
      /draft/u,
    );
    expect(
      reason({ cardHeadSha: "abc123", detail: { ...detail, mergeability: "conflicting" } }),
    ).toBe("It conflicts with main.");
    expect(
      reason({ cardHeadSha: "abc123", detail: { ...detail, mergeStateStatus: "behind" } }),
    ).toMatch(/behind main/u);
    expect(
      reason({ cardHeadSha: "abc123", detail: { ...detail, mergeStateStatus: "BLOCKED" } }),
    ).toMatch(/blocks the merge/u);
    expect(
      reason({
        cardHeadSha: "abc123",
        detail: {
          ...detail,
          mergeCapabilities: {
            merge: false,
            squash: false,
            rebase: false,
            deleteBranchOnMerge: false,
          },
        },
      }),
    ).toMatch(/no merge method/u);
  });
});
