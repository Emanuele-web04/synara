import type { GitBranch } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  buildBranchEntries,
  entryIsDefault,
  entryIsDefaultBranch,
  isMergedState,
  entryMatchesFilter,
} from "./gitHistoryBranchEntries";

function branch(name: string, extra: Partial<GitBranch> = {}): GitBranch {
  return {
    name,
    current: false,
    isDefault: false,
    worktreePath: null,
    ...extra,
  };
}

function remote(name: string, remoteName: string, extra: Partial<GitBranch> = {}): GitBranch {
  return branch(name, { isRemote: true, remoteName, ...extra });
}

describe("buildBranchEntries", () => {
  it("merges a local branch and its same-named remotes into one row", () => {
    const entries = buildBranchEntries([
      branch("main", { current: true, isDefault: true }),
      remote("origin/main", "origin", { mergeState: "merged" }),
      remote("fork/main", "fork", { mergeState: "merged" }),
    ]);

    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      key: "local:main",
      label: "main",
      shortName: "main",
      refs: ["main", "origin/main", "fork/main"],
      current: true,
      isDefault: true,
    });
  });

  it("keeps a remote ref without a local branch in its own row with its full name", () => {
    const entries = buildBranchEntries([
      remote("origin/feature/x", "origin", { mergeState: "unmerged" }),
    ]);

    expect(entries.map((entry) => [entry.key, entry.label, entry.refs])).toEqual([
      ["remote:origin/feature/x", "origin/feature/x", ["origin/feature/x"]],
    ]);
  });

  it("keeps remote-only refs separate even when they share a short name", () => {
    const entries = buildBranchEntries([
      remote("origin/release", "origin"),
      remote("fork/release", "fork"),
    ]);

    expect(entries.map((entry) => entry.label)).toEqual(["origin/release", "fork/release"]);
  });

  it("takes the newest tip and the least merged state across the row", () => {
    const entries = buildBranchEntries([
      branch("feature/x", {
        lastCommitAt: "2026-01-01T00:00:00Z",
        mergeState: "merged",
      }),
      remote("origin/feature/x", "origin", {
        lastCommitAt: "2026-02-01T00:00:00Z",
        mergeState: "unmerged",
      }),
    ]);

    expect(entries).toHaveLength(1);
    expect(entries[0]?.mergeState).toBe("unmerged");
    expect(entries[0]?.lastCommitAt).toBe("2026-02-01T00:00:00Z");
  });

  it("keeps the local merged variant as the badge when every ref is merged", () => {
    const entries = buildBranchEntries([
      branch("feature/x", { mergeState: "squash-merged" }),
      remote("origin/feature/x", "origin", { mergeState: "merged" }),
    ]);

    expect(entries[0]?.mergeState).toBe("squash-merged");
  });

  it("keeps an unmerged remote ref open even when the local branch is merged", () => {
    // Rebuilding a row from refined branches must fold its refs the same way as the plain
    // build: a remote the base does not contain means the row still has commits outside it.
    const entries = buildBranchEntries([
      branch("feature/x", { mergeState: "merged" }),
      remote("origin/feature/x", "origin", { mergeState: "unmerged" }),
    ]);

    expect(entries).toHaveLength(1);
    expect(entries[0]?.mergeState).toBe("unmerged");
  });
});

describe("isMergedState", () => {
  it("treats every state that puts the branch's work in the base as merged", () => {
    expect(isMergedState("merged")).toBe(true);
    expect(isMergedState("rebase-merged")).toBe(true);
    expect(isMergedState("squash-merged")).toBe(true);
    expect(isMergedState("unmerged")).toBe(false);
    expect(isMergedState("unknown")).toBe(false);
    expect(isMergedState(undefined)).toBe(false);
  });
});

describe("entryIsDefault", () => {
  it("recognizes the reported default and the conventional names", () => {
    const [main] = buildBranchEntries([branch("main")]);
    expect(entryIsDefault(main!, "main")).toBe(true);
    expect(entryIsDefault(main!, "trunk")).toBe(false);
    expect(entryIsDefaultBranch(main!, "trunk")).toBe(true);
  });

  it("recognizes a remote-only main when no local default exists", () => {
    const [originMain] = buildBranchEntries([remote("origin/main", "origin")]);
    expect(entryIsDefault(originMain!, null)).toBe(true);
  });
});

describe("entryMatchesFilter", () => {
  it("matches the label or any ref a row carries", () => {
    const [entry] = buildBranchEntries([branch("main"), remote("origin/main", "origin")]);
    expect(entryMatchesFilter(entry!, "MAIN")).toBe(true);
    expect(entryMatchesFilter(entry!, "origin/")).toBe(true);
    expect(entryMatchesFilter(entry!, "feature")).toBe(false);
    expect(entryMatchesFilter(entry!, "  ")).toBe(true);
  });
});
