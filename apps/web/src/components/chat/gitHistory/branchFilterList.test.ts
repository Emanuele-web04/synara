import type { GitBranch } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  formatBranchDate,
  formatBranchDateFull,
  sortBranchEntriesForHistory,
} from "./branchFilterList";
import { buildBranchEntries } from "./gitHistoryBranchEntries";

function branch(name: string, extra: Partial<GitBranch> = {}): GitBranch {
  return {
    name,
    current: false,
    isDefault: false,
    worktreePath: null,
    ...extra,
  };
}

function sortedLabels(
  branches: GitBranch[],
  defaultBranch: string | null,
  groupByMergeState = true,
): string[] {
  return sortBranchEntriesForHistory(
    buildBranchEntries(branches),
    defaultBranch,
    groupByMergeState,
  ).map((entry) => entry.label);
}

describe("sortBranchEntriesForHistory", () => {
  it("orders current, default, unmerged, unknown and merged branches", () => {
    const branches = [
      branch("old-merged", { mergeState: "merged" }),
      branch("feature/unknown"),
      branch("main", { isDefault: true }),
      branch("feature/rebased", { mergeState: "rebase-merged" }),
      branch("feature/squashed", { mergeState: "squash-merged" }),
      branch("feature/current", { current: true, mergeState: "unmerged" }),
      branch("feature/unmerged", { mergeState: "unmerged" }),
    ];

    expect(sortedLabels(branches, "main")).toEqual([
      "feature/current",
      "main",
      "feature/unmerged",
      "feature/unknown",
      "old-merged",
      "feature/rebased",
      "feature/squashed",
    ]);
  });

  it("keeps git's recency order inside a group", () => {
    const branches = [
      branch("newer", { mergeState: "unmerged" }),
      branch("older", { mergeState: "unmerged" }),
    ];

    expect(sortedLabels(branches, "main")).toEqual(["newer", "older"]);
  });

  it("treats a remote tracking branch of the default as the default group", () => {
    const branches = [
      branch("feature/unmerged", { mergeState: "unmerged" }),
      branch("origin/main", { isRemote: true, remoteName: "origin", mergeState: "merged" }),
    ];

    expect(sortedLabels(branches, "main")).toEqual(["origin/main", "feature/unmerged"]);
  });

  it("pins only current and default when merge-state grouping is off", () => {
    const branches = [
      branch("old-merged", { mergeState: "merged" }),
      branch("feature/unmerged", { mergeState: "unmerged" }),
      branch("main", { isDefault: true }),
      branch("feature/current", { current: true, mergeState: "unmerged" }),
    ];

    // Off: the current and default rows stay pinned, everything else follows git's order.
    expect(sortedLabels(branches, "main", false)).toEqual([
      "feature/current",
      "main",
      "old-merged",
      "feature/unmerged",
    ]);
  });
});

describe("formatBranchDate", () => {
  it("renders a compact date for an older tip, like the commit rows", () => {
    expect(formatBranchDate("2020-03-04T05:06:07Z", "locale", "en-US")).toContain("2020");
  });

  it("renders today's tip as a clock time, like the commit rows", () => {
    expect(formatBranchDate(new Date().toISOString(), "locale", "en-US")).toMatch(/\d{1,2}:\d{2}/);
  });

  it("renders nothing for a missing or unparseable value", () => {
    expect(formatBranchDate(undefined, "locale", "en-US")).toBeNull();
    expect(formatBranchDate("", "locale", "en-US")).toBeNull();
    expect(formatBranchDate("not-a-date", "locale", "en-US")).toBeNull();
  });
});

describe("formatBranchDateFull", () => {
  it("always names the calendar date, for the hover title", () => {
    expect(formatBranchDateFull("2020-03-04T05:06:07Z", "en-US")).toContain("2020");
  });

  it("renders nothing for a missing or unparseable value", () => {
    expect(formatBranchDateFull(undefined, "en-US")).toBeNull();
    expect(formatBranchDateFull("not-a-date", "en-US")).toBeNull();
  });
});
