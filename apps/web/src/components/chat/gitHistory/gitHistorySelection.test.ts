import type { GitBranch } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import { buildBranchEntries, type GitHistoryBranchEntry } from "./gitHistoryBranchEntries";
import {
  GIT_HISTORY_DEFAULT_BRANCH_COUNT,
  computeDefaultBranchSelection,
  expandSelectedRefs,
  fitBranchSelection,
  orderBranchSelection,
  resolveBranchSelection,
  toggleBranchEntrySelection,
} from "./gitHistorySelection";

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

function entries(...branches: GitBranch[]): GitHistoryBranchEntry[] {
  return buildBranchEntries(branches);
}

function keys(branchEntries: readonly GitHistoryBranchEntry[]): string[] {
  return branchEntries.map((entry) => entry.key);
}

describe("computeDefaultBranchSelection", () => {
  it("starts from the current branch and its upstream as one row", () => {
    const branchEntries = entries(
      branch("main", { current: true, isDefault: true }),
      remote("origin/main", "origin"),
      branch("feature/a"),
    );

    expect(
      computeDefaultBranchSelection({
        entries: branchEntries,
        currentBranch: "main",
        upstreamBranch: "origin/main",
        defaultBranch: "main",
      }),
    ).toEqual(["local:main"]);
  });

  it("keeps the default branch alongside a topic branch that has no upstream", () => {
    const branchEntries = entries(
      branch("main", { isDefault: true }),
      remote("origin/main", "origin"),
      branch("feature/a"),
    );

    expect(
      computeDefaultBranchSelection({
        entries: branchEntries,
        currentBranch: "feature/a",
        upstreamBranch: null,
        defaultBranch: "main",
      }),
    ).toEqual(["local:feature/a", "local:main"]);
  });

  it("falls back to the default branch on a detached HEAD", () => {
    const branchEntries = entries(
      branch("main", { isDefault: true }),
      remote("origin/main", "origin"),
    );

    expect(
      computeDefaultBranchSelection({
        entries: branchEntries,
        currentBranch: null,
        upstreamBranch: null,
        defaultBranch: "main",
      }),
    ).toEqual(["local:main"]);
  });

  it("finds the upstream row even when the current branch is gone", () => {
    const branchEntries = entries(
      branch("main", { isDefault: true }),
      remote("origin/main", "origin"),
      branch("feature/a"),
    );

    expect(
      computeDefaultBranchSelection({
        entries: branchEntries,
        currentBranch: "gone",
        upstreamBranch: "origin/main",
        defaultBranch: null,
      }),
    ).toEqual(["local:main"]);
  });

  it("fills the default with unmerged branches before merged ones", () => {
    const branchEntries = entries(
      branch("main", { current: true, isDefault: true, mergeState: "merged" }),
      remote("origin/main", "origin", { mergeState: "merged" }),
      branch("feature/a", { mergeState: "unmerged" }),
      branch("feature/b", { mergeState: "unmerged" }),
      branch("feature/done", { mergeState: "merged" }),
    );

    expect(
      computeDefaultBranchSelection({
        entries: branchEntries,
        currentBranch: "main",
        upstreamBranch: "origin/main",
        defaultBranch: "main",
      }),
    ).toEqual(["local:main", "local:feature/a", "local:feature/b", "local:feature/done"]);
  });

  it("selects the same rows before and after a refinement proves them", () => {
    // Phase one answers `merged` or `unmerged` from ancestry alone; the refinement later
    // upgrades some of those rows to `rebase-merged` or `squash-merged`. The selection must
    // not depend on which side of that upgrade a row is on, or the graph would re-walk and
    // re-lay out its lanes under the reader when the refinement landed.
    const input = { currentBranch: "main", upstreamBranch: "origin/main", defaultBranch: "main" };
    const phaseOne = entries(
      branch("main", { current: true, isDefault: true, mergeState: "merged" }),
      remote("origin/main", "origin", { mergeState: "merged" }),
      branch("feature/a", { mergeState: "unmerged" }),
      branch("feature/b", { mergeState: "unmerged" }),
      branch("feature/done", { mergeState: "merged" }),
    );
    const afterRefinement = entries(
      branch("main", { current: true, isDefault: true, mergeState: "merged" }),
      remote("origin/main", "origin", { mergeState: "merged" }),
      branch("feature/a", { mergeState: "rebase-merged" }),
      branch("feature/b", { mergeState: "squash-merged" }),
      branch("feature/done", { mergeState: "merged" }),
    );

    const selection = computeDefaultBranchSelection({ ...input, entries: phaseOne });
    // Every row fits the default budget, and the state decides the order: the rows still
    // outside the base come before the ones it already contains.
    expect(selection).toEqual([
      "local:main",
      "local:feature/a",
      "local:feature/b",
      "local:feature/done",
    ]);
    expect(computeDefaultBranchSelection({ ...input, entries: afterRefinement })).toEqual(
      selection,
    );
  });

  it("stops the default set at the default count", () => {
    const extras = Array.from({ length: 20 }, (_value, index) =>
      branch(`feature/${index}`, { mergeState: "unmerged" }),
    );
    const branchEntries = entries(
      branch("main", { current: true, isDefault: true }),
      remote("origin/main", "origin"),
      ...extras,
    );

    const selection = computeDefaultBranchSelection({
      entries: branchEntries,
      currentBranch: "main",
      upstreamBranch: "origin/main",
      defaultBranch: "main",
    });

    expect(selection).toHaveLength(GIT_HISTORY_DEFAULT_BRANCH_COUNT);
    expect(selection).toEqual([
      "local:main",
      ...extras
        .slice(0, GIT_HISTORY_DEFAULT_BRANCH_COUNT - 1)
        .map((entry) => `local:${entry.name}`),
    ]);
  });

  it("stops at the row budget as well as the ref cap", () => {
    const branchEntries = entries(
      branch("main", { current: true, isDefault: true }),
      remote("origin/main", "origin"),
      branch("feature/a", { mergeState: "unmerged" }),
      branch("feature/b", { mergeState: "unmerged" }),
    );

    expect(
      computeDefaultBranchSelection({
        entries: branchEntries,
        currentBranch: "main",
        upstreamBranch: "origin/main",
        defaultBranch: "main",
        entryBudget: 2,
      }),
    ).toEqual(["local:main", "local:feature/a"]);

    expect(
      computeDefaultBranchSelection({
        entries: branchEntries,
        currentBranch: "main",
        upstreamBranch: "origin/main",
        defaultBranch: "main",
        maxRefs: 2,
      }),
    ).toEqual(["local:main"]);
  });
});

describe("resolveBranchSelection", () => {
  it("folds legacy ref values into their row and drops unknown names", () => {
    const branchEntries = entries(
      branch("main", { isDefault: true }),
      remote("origin/main", "origin"),
      remote("fork/main", "fork"),
      branch("feature/a"),
    );

    expect(
      resolveBranchSelection(
        ["main", "origin/main", "fork/main", "feature/a", "gone"],
        branchEntries,
      ),
    ).toEqual(["local:main", "local:feature/a"]);
  });
});

describe("orderBranchSelection", () => {
  it("puts the selection in relevance order and keeps unknown keys", () => {
    expect(orderBranchSelection(["b", "c", "a"], ["c", "a"])).toEqual(["c", "a", "b"]);
  });
});

describe("fitBranchSelection", () => {
  it("drops the least relevant rows until both limits fit", () => {
    const branchEntries = entries(
      branch("main"),
      remote("origin/main", "origin"),
      branch("feature/a"),
      branch("feature/b"),
    );
    const relevanceOrder = ["local:main", "local:feature/a", "local:feature/b"];

    expect(
      fitBranchSelection({
        selected: relevanceOrder,
        entries: branchEntries,
        relevanceOrder,
        entryBudget: 2,
      }),
    ).toEqual(["local:main", "local:feature/a"]);

    // main walks two refs, so a 3-ref cap leaves room for one single-ref row.
    expect(
      fitBranchSelection({
        selected: relevanceOrder,
        entries: branchEntries,
        relevanceOrder,
        maxRefs: 3,
      }),
    ).toEqual(["local:main", "local:feature/a"]);
  });
});

describe("expandSelectedRefs", () => {
  it("walks every ref a selected row owns", () => {
    const branchEntries = entries(
      branch("main", { isDefault: true }),
      remote("origin/main", "origin"),
      remote("fork/main", "fork"),
    );

    expect(expandSelectedRefs(["local:main"], branchEntries)).toEqual([
      "main",
      "origin/main",
      "fork/main",
    ]);
  });
});

describe("toggleBranchEntrySelection", () => {
  it("turns a row on and off", () => {
    const branchEntries = entries(branch("main"), branch("feature/a"));
    const [main, feature] = branchEntries;
    const relevanceOrder = keys(branchEntries);

    const added = toggleBranchEntrySelection({
      selected: [main!.key],
      entry: feature!,
      entries: branchEntries,
      relevanceOrder,
    });
    expect(added).toEqual({ selected: [main!.key, feature!.key], dropped: null });

    const removed = toggleBranchEntrySelection({
      selected: added.selected,
      entry: feature!,
      entries: branchEntries,
      relevanceOrder,
    });
    expect(removed).toEqual({ selected: [main!.key], dropped: null });
  });

  it("never turns off the last selected row", () => {
    const branchEntries = entries(branch("main"));
    expect(
      toggleBranchEntrySelection({
        selected: [branchEntries[0]!.key],
        entry: branchEntries[0]!,
        entries: branchEntries,
        relevanceOrder: keys(branchEntries),
      }),
    ).toEqual({ selected: ["local:main"], dropped: null });
  });

  it("drops the least relevant row when the row budget is exceeded", () => {
    const branchEntries = entries(branch("main"), branch("a"), branch("b"));
    const [main, a, b] = branchEntries;

    expect(
      toggleBranchEntrySelection({
        selected: [main!.key, a!.key],
        entry: b!,
        entries: branchEntries,
        relevanceOrder: keys(branchEntries),
        entryBudget: 2,
      }),
    ).toEqual({ selected: [main!.key, b!.key], dropped: a!.key });
  });

  it("drops enough rows when a multi-ref row exceeds the ref cap", () => {
    const branchEntries = entries(
      branch("main"),
      remote("origin/main", "origin"),
      branch("a"),
      branch("b"),
    );
    const [main, a, b] = branchEntries;

    expect(
      toggleBranchEntrySelection({
        selected: [a!.key, b!.key],
        entry: main!,
        entries: branchEntries,
        relevanceOrder: keys(branchEntries),
        maxRefs: 3,
      }),
    ).toEqual({ selected: [main!.key, a!.key], dropped: b!.key });
  });
});
