// FILE: gitHistorySelection.ts
// Purpose: Pure rules for the Git Graph's branch selection: the smart default (current
//          branch, its upstream, the default branch, then unmerged branches), the row
//          budget, the ref cap the local-git contract enforces, and the drop that keeps one
//          more branch from widening the walk past either limit.
// Layer: Git history UI helper
// Exports: GIT_HISTORY_BRANCH_BUDGET, GIT_HISTORY_DEFAULT_BRANCH_COUNT,
//          GIT_HISTORY_MAX_REFS, GIT_HISTORY_SELECTION_STORAGE_KEY,
//          computeDefaultBranchSelection, expandSelectedRefs, fitBranchSelection,
//          orderBranchSelection, resolveBranchSelection, toggleBranchEntrySelection

import { MAX_GIT_COMMIT_HISTORY_REFS } from "@synara/contracts";

import type { GitHistoryBranchEntry } from "./gitHistoryBranchEntries";
import { entryIsDefaultBranch, isMergedState } from "./gitHistoryBranchEntries";

/**
 * How many branch rows the graph walks at once. A row may walk more than one ref (a local
 * branch and its same-named remotes), so this is the row budget; `GIT_HISTORY_MAX_REFS`
 * bounds the refs those rows add up to.
 */
export const GIT_HISTORY_BRANCH_BUDGET = 24;

/**
 * How many rows the smart default walks before the reader narrows it: the current branch,
 * its upstream, the default branch, then every unmerged branch, most recent first. Sixteen
 * rows fit the unmerged branches of a typical working checkout without opening the filter,
 * while still leaving room in the budget for the reader to add merged branches.
 */
export const GIT_HISTORY_DEFAULT_BRANCH_COUNT = 16;

/** The local-git contract rejects a walk with more refs than this. */
export const GIT_HISTORY_MAX_REFS = MAX_GIT_COMMIT_HISTORY_REFS;

/**
 * The pane persists no other view state, so the branch selection is the one thing it
 * stores itself: one namespaced localStorage key holding a map from repository checkout
 * path to the ordered row keys the user selected. Path-keyed (rather than a key per
 * repository) so switching worktrees never races a key change, and so a deleted
 * checkout's entry is harmless. Legacy values that held ref names resolve to their row.
 */
export const GIT_HISTORY_SELECTION_STORAGE_KEY = "synara:git-history:selected-refs:v1";

interface BranchSelectionLimits {
  readonly entryBudget: number;
  readonly maxRefs: number;
}

function limitsFor(input: { entryBudget?: number; maxRefs?: number }): BranchSelectionLimits {
  return {
    entryBudget: Math.max(1, input.entryBudget ?? GIT_HISTORY_BRANCH_BUDGET),
    maxRefs: Math.max(1, input.maxRefs ?? GIT_HISTORY_MAX_REFS),
  };
}

function entriesByKey(
  entries: readonly GitHistoryBranchEntry[],
): Map<string, GitHistoryBranchEntry> {
  return new Map(entries.map((entry) => [entry.key, entry]));
}

function refCountFor(
  selected: readonly string[],
  byKey: ReadonlyMap<string, GitHistoryBranchEntry>,
): number {
  let count = 0;
  for (const key of selected) count += byKey.get(key)?.refs.length ?? 0;
  return count;
}

/** Keeps only the entries that still exist and puts them in relevance order. */
export function orderBranchSelection(
  selected: readonly string[],
  relevanceOrder: readonly string[],
): string[] {
  const chosen = new Set(selected);
  const ordered: string[] = [];
  for (const key of relevanceOrder) {
    if (!chosen.delete(key)) continue;
    ordered.push(key);
  }
  // A key the caller did not rank (a new branch from a stale render) still stays selected.
  for (const key of selected) {
    if (chosen.delete(key)) ordered.push(key);
  }
  return ordered;
}

/** Every ref the selected rows walk, in row order. */
export function expandSelectedRefs(
  selected: readonly string[],
  entries: readonly GitHistoryBranchEntry[],
): string[] {
  const byKey = entriesByKey(entries);
  return selected.flatMap((key) => byKey.get(key)?.refs ?? []);
}

/**
 * The smart default: the current branch and its upstream, the default branch, then unmerged
 * branches in recency order, then merged branches if room remains. Rows are added whole, so
 * a local branch and the remotes it owns never split across the lane and ref limits.
 */
export function computeDefaultBranchSelection(input: {
  entries: readonly GitHistoryBranchEntry[];
  currentBranch: string | null;
  upstreamBranch: string | null;
  defaultBranch: string | null;
  entryBudget?: number;
  maxRefs?: number;
}): string[] {
  const budget = Math.max(1, input.entryBudget ?? GIT_HISTORY_DEFAULT_BRANCH_COUNT);
  const limits = limitsFor(input);
  const selected: string[] = [];
  let refs = 0;
  const add = (entry: GitHistoryBranchEntry | undefined): boolean => {
    if (!entry || selected.includes(entry.key)) return false;
    if (refs + entry.refs.length > limits.maxRefs) return false;
    selected.push(entry.key);
    refs += entry.refs.length;
    return true;
  };
  const findByName = (name: string | null) =>
    name === null
      ? undefined
      : input.entries.find(
          (entry) =>
            entry.localBranch?.name === name ||
            entry.refs.includes(name) ||
            entry.shortName === name,
        );

  if (input.currentBranch !== null) {
    add(findByName(input.currentBranch));
    add(findByName(input.upstreamBranch));
  }

  // The default branch survives the row budget: a reader on a topic branch still expects
  // it in the walk. `main`/`master` is included even when the repository reports another
  // default, so a renamed default does not hide the conventional branch.
  for (const entry of input.entries) {
    if (entryIsDefaultBranch(entry, input.defaultBranch)) add(entry);
  }

  // The default selection reads `mergeState` and nothing else. Phase one already reports
  // `unmerged` for every ref outside the base, and the refinement only upgrades a row to a
  // merged variant, so the selection is final before any badge arrives and a later proof
  // cannot re-select or re-lay out the lanes.
  const extras = [
    ...input.entries.filter((entry) => entry.mergeState === "unmerged"),
    ...input.entries.filter((entry) => isMergedState(entry.mergeState)),
  ];
  for (const entry of extras) {
    if (selected.length >= budget) break;
    add(entry);
  }

  return selected;
}

/**
 * Trims a selection to the row budget and the ref cap, dropping the least relevant rows
 * (the end of `relevanceOrder`) until both fit. The last row is never dropped.
 */
export function fitBranchSelection(input: {
  selected: readonly string[];
  entries: readonly GitHistoryBranchEntry[];
  relevanceOrder: readonly string[];
  entryBudget?: number;
  maxRefs?: number;
}): string[] {
  const limits = limitsFor(input);
  const byKey = entriesByKey(input.entries);
  const ordered = orderBranchSelection(
    input.selected.filter((key) => byKey.has(key)),
    input.relevanceOrder,
  );
  let refs = refCountFor(ordered, byKey);
  while (ordered.length > limits.entryBudget || refs > limits.maxRefs) {
    if (ordered.length <= 1) break;
    const dropped = ordered.pop()!;
    refs -= byKey.get(dropped)?.refs.length ?? 0;
  }
  return ordered;
}

/**
 * Resolves stored values to row keys. A value is either an entry key already or a ref name
 * from the earlier ref-based selection; both map to the row that owns the ref, which also
 * folds the repeated `main` refs into one key.
 */
export function resolveBranchSelection(
  stored: readonly string[],
  entries: readonly GitHistoryBranchEntry[],
): string[] {
  const keyByName = new Map<string, string>();
  for (const entry of entries) {
    keyByName.set(entry.key, entry.key);
    for (const ref of entry.refs) {
      if (!keyByName.has(ref)) keyByName.set(ref, entry.key);
    }
  }
  const keys: string[] = [];
  for (const name of stored) {
    const key = keyByName.get(name);
    if (key && !keys.includes(key)) keys.push(key);
  }
  return keys;
}

/**
 * Turns one branch row on or off.
 *
 * Turning a row on past the row budget or ref cap drops the least relevant already-selected
 * rows (the end of `relevanceOrder`) until both fit; the dropped row is returned so it can
 * say why it turned off. The last selected row is never dropped.
 */
export function toggleBranchEntrySelection(input: {
  selected: readonly string[];
  entry: GitHistoryBranchEntry;
  entries: readonly GitHistoryBranchEntry[];
  relevanceOrder: readonly string[];
  entryBudget?: number;
  maxRefs?: number;
}): { selected: string[]; dropped: string | null } {
  const limits = limitsFor(input);
  if (input.selected.includes(input.entry.key)) {
    if (input.selected.length <= 1) return { selected: [...input.selected], dropped: null };
    return {
      selected: input.selected.filter((name) => name !== input.entry.key),
      dropped: null,
    };
  }

  const byKey = entriesByKey(input.entries);
  let next = orderBranchSelection(
    [...input.selected, input.entry.key],
    input.relevanceOrder,
  ).filter((key) => byKey.has(key));
  let refs = refCountFor(next, byKey);
  let dropped: string | null = null;
  while (next.length > limits.entryBudget || refs > limits.maxRefs) {
    const index = next.findLastIndex((name) => name !== input.entry.key);
    if (index < 0) break;
    dropped = next[index]!;
    refs -= byKey.get(dropped)?.refs.length ?? 0;
    next = next.filter((_name, position) => position !== index);
  }

  return { selected: next, dropped };
}
