import type { GitBranch } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  branchMatchesFilter,
  formatBranchDate,
  formatBranchDateFull,
  sortBranchesForHistory,
} from "./branchFilterList";

function branch(name: string, extra: Partial<GitBranch> = {}): GitBranch {
  return {
    name,
    current: false,
    isDefault: false,
    worktreePath: null,
    ...extra,
  };
}

describe("sortBranchesForHistory", () => {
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

    expect(sortBranchesForHistory(branches, "main").map((entry) => entry.name)).toEqual([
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

    expect(sortBranchesForHistory(branches, "main").map((entry) => entry.name)).toEqual([
      "newer",
      "older",
    ]);
  });

  it("treats a remote tracking branch of the default as the default group", () => {
    const branches = [
      branch("feature/unmerged", { mergeState: "unmerged" }),
      branch("origin/main", { isRemote: true, mergeState: "merged" }),
    ];

    expect(sortBranchesForHistory(branches, "main").map((entry) => entry.name)).toEqual([
      "origin/main",
      "feature/unmerged",
    ]);
  });
});

describe("branchMatchesFilter", () => {
  it("matches anywhere in the name, ignoring case and surrounding space", () => {
    expect(branchMatchesFilter("origin/feature/x", "FEATURE")).toBe(true);
    expect(branchMatchesFilter("main", "  ain ")).toBe(true);
    expect(branchMatchesFilter("main", "master")).toBe(false);
    expect(branchMatchesFilter("anything", "")).toBe(true);
    expect(branchMatchesFilter("anything", "   ")).toBe(true);
  });
});

describe("formatBranchDate", () => {
  it("renders a compact date for an older tip, like the commit rows", () => {
    const date = formatBranchDate("2020-03-04T05:06:07Z", "locale", "en-US");
    expect(date).not.toBeNull();
    expect(date).toContain("2020");
    // A short label: month, day and year only, with no clock time.
    expect(date).not.toMatch(/\d{1,2}:\d{2}/);
  });

  it("renders today's tip as a clock time, like the commit rows", () => {
    const date = formatBranchDate(new Date().toISOString(), "locale", "en-US");
    expect(date).toMatch(/\d{1,2}:\d{2}/);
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
