// FILE: useGitHistoryBranchSelection.ts
// Purpose: React state for the Git Graph branch list: the persisted per-repository row
//          selection, the deterministic default (current branch, upstream, default branch,
//          then unmerged branches), and the budgeted toggle that reports which row it
//          dropped. One row may walk a local branch and its same-named remotes together.
// Layer: Git history UI hook

import * as Schema from "effect/Schema";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import type { GitHistoryBranchEntry } from "./gitHistoryBranchEntries";
import {
  GIT_HISTORY_BRANCH_BUDGET,
  GIT_HISTORY_DEFAULT_BRANCH_COUNT,
  GIT_HISTORY_MAX_REFS,
  GIT_HISTORY_SELECTION_STORAGE_KEY,
  computeDefaultBranchSelection,
  expandSelectedRefs,
  fitBranchSelection,
  resolveBranchSelection,
  toggleBranchEntrySelection,
} from "./gitHistorySelection";

const SELECTION_BY_REPO_SCHEMA = Schema.Record(Schema.String, Schema.Array(Schema.String));
type SelectionByRepo = typeof SELECTION_BY_REPO_SCHEMA.Type;
type SelectionByRepoEncoded = typeof SELECTION_BY_REPO_SCHEMA.Encoded;
/** Mutable copy of the persisted map, for the one place that removes a key. */
type MutableSelectionByRepo = Record<string, readonly string[]>;

// Module-scope so the storage hook's effects keep one identity across renders.
const EMPTY_SELECTION_BY_REPO: SelectionByRepo = {};

function sameKeys(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((key, index) => key === right[index]);
}

function isMergedEntry(entry: GitHistoryBranchEntry): boolean {
  return (
    entry.mergeState === "merged" ||
    entry.mergeState === "rebase-merged" ||
    entry.mergeState === "squash-merged"
  );
}

export interface GitHistoryBranchSelection {
  /** Every ref the selected rows walk, in row order. */
  readonly selectedRefs: readonly string[];
  /** The selected row keys, most relevant first. */
  readonly selectedKeys: readonly string[];
  /** False while the selection already equals the smart default. */
  readonly canReset: boolean;
  /** Row the last toggle dropped for the budget; its row explains the drop. */
  readonly dropped: string | null;
  readonly toggle: (entryKey: string) => void;
  readonly showOnly: (entryKey: string) => void;
  readonly hideRest: (entryKey: string) => void;
  readonly showAll: () => void;
  /** Forgets the stored set for this repository, so the smart default returns. */
  readonly reset: () => void;
}

export function useGitHistoryBranchSelection(input: {
  cwd: string | null;
  /** One row per local branch plus one per remote-only ref. */
  entries: readonly GitHistoryBranchEntry[];
  currentBranch: string | null;
  upstreamBranch: string | null;
  defaultBranch: string | null;
  /** Row budget; the contract's ref cap is applied on top. */
  entryBudget?: number;
  /** Rows the smart default may pick before the reader narrows it. */
  defaultEntryCount?: number;
  maxRefs?: number;
}): GitHistoryBranchSelection {
  const entryBudget = input.entryBudget ?? GIT_HISTORY_BRANCH_BUDGET;
  const defaultEntryCount = input.defaultEntryCount ?? GIT_HISTORY_DEFAULT_BRANCH_COUNT;
  const maxRefs = input.maxRefs ?? GIT_HISTORY_MAX_REFS;
  const { cwd, entries, currentBranch, upstreamBranch, defaultBranch } = input;
  const [selectionByRepo, setSelectionByRepo] = useLocalStorage<
    SelectionByRepo,
    SelectionByRepoEncoded
  >(GIT_HISTORY_SELECTION_STORAGE_KEY, EMPTY_SELECTION_BY_REPO, SELECTION_BY_REPO_SCHEMA);
  const [dropped, setDropped] = useState<string | null>(null);

  const currentKey = useMemo(() => {
    if (currentBranch === null) return null;
    return (
      entries.find((entry) => entry.localBranch?.name === currentBranch)?.key ??
      entries.find((entry) => entry.refs.includes(currentBranch))?.key ??
      null
    );
  }, [currentBranch, entries]);

  const upstreamKey = useMemo(() => {
    if (upstreamBranch === null) return null;
    return (
      entries.find(
        (entry) => entry.refs.includes(upstreamBranch) || entry.shortName === upstreamBranch,
      )?.key ?? null
    );
  }, [entries, upstreamBranch]);

  const defaultKeys = useMemo(
    () =>
      computeDefaultBranchSelection({
        entries,
        currentBranch,
        upstreamBranch,
        defaultBranch,
        entryBudget: defaultEntryCount,
        maxRefs,
      }),
    [defaultBranch, defaultEntryCount, entries, currentBranch, maxRefs, upstreamBranch],
  );

  // Relevance order for the budget: the current row and its upstream first, then the
  // default branch, then unmerged, merged, and every remaining row. A full selection drops
  // from the end.
  const relevanceOrder = useMemo(() => {
    const ordered: string[] = [];
    const push = (key: string | null | undefined) => {
      if (key && !ordered.includes(key)) ordered.push(key);
    };
    push(currentKey);
    push(upstreamKey);
    for (const key of defaultKeys) push(key);
    for (const entry of entries) if (entry.mergeState === "unmerged") push(entry.key);
    for (const entry of entries) if (isMergedEntry(entry)) push(entry.key);
    for (const entry of entries) push(entry.key);
    return ordered;
  }, [currentKey, defaultKeys, entries, upstreamKey]);

  // Drop rows that are no longer candidates (a deleted branch, or remote-only rows when the
  // "Show remote branches" switch turns off) and fold legacy ref values into their row. An
  // entry that loses every row is removed, so the next render falls back to the default.
  useEffect(() => {
    if (!cwd) return;
    setSelectionByRepo((previous) => {
      const stored = previous[cwd];
      if (!stored || stored.length === 0) return previous;
      const resolved = fitBranchSelection({
        selected: resolveBranchSelection(stored, entries),
        entries,
        relevanceOrder,
        entryBudget,
        maxRefs,
      });
      if (sameKeys(resolved, stored)) return previous;
      if (resolved.length === 0) {
        const remaining: MutableSelectionByRepo = { ...previous };
        delete remaining[cwd];
        return remaining;
      }
      return { ...previous, [cwd]: resolved };
    });
  }, [cwd, entries, entryBudget, maxRefs, relevanceOrder, setSelectionByRepo]);

  // A branch notice belongs to one repository, so it does not survive a worktree switch.
  useEffect(() => {
    setDropped(null);
  }, [cwd]);

  const selectedKeys = useMemo(() => {
    const stored = cwd ? selectionByRepo[cwd] : undefined;
    if (!stored || stored.length === 0) return defaultKeys;
    const resolved = fitBranchSelection({
      selected: resolveBranchSelection(stored, entries),
      entries,
      relevanceOrder,
      entryBudget,
      maxRefs,
    });
    return resolved.length > 0 ? resolved : defaultKeys;
  }, [cwd, defaultKeys, entries, entryBudget, maxRefs, relevanceOrder, selectionByRepo]);

  const selectedRefs = useMemo(
    () => expandSelectedRefs(selectedKeys, entries),
    [entries, selectedKeys],
  );

  const canReset = !sameKeys(selectedKeys, defaultKeys);

  const apply = useCallback(
    (next: readonly string[], nextDropped: string | null) => {
      if (!cwd) return;
      setSelectionByRepo((previous) => ({ ...previous, [cwd]: [...next] }));
      setDropped(nextDropped);
    },
    [cwd, setSelectionByRepo],
  );

  const toggle = useCallback(
    (entryKey: string) => {
      const entry = entries.find((candidate) => candidate.key === entryKey);
      if (!entry) return;
      const result = toggleBranchEntrySelection({
        selected: selectedKeys,
        entry,
        entries,
        relevanceOrder,
        entryBudget,
        maxRefs,
      });
      apply(result.selected, result.dropped);
    },
    [apply, entries, entryBudget, maxRefs, relevanceOrder, selectedKeys],
  );

  const showOnly = useCallback(
    (entryKey: string) => {
      const selected = fitBranchSelection({
        selected: [entryKey],
        entries,
        relevanceOrder,
        entryBudget,
        maxRefs,
      });
      if (selected.length > 0) apply(selected, null);
    },
    [apply, entries, entryBudget, maxRefs, relevanceOrder],
  );

  // Keep the clicked row and the checked-out branch; hide every other selected row.
  const hideRest = useCallback(
    (entryKey: string) => {
      const keep = currentKey && currentKey !== entryKey ? [currentKey, entryKey] : [entryKey];
      apply(
        fitBranchSelection({
          selected: keep,
          entries,
          relevanceOrder,
          entryBudget,
          maxRefs,
        }),
        null,
      );
    },
    [apply, currentKey, entries, entryBudget, maxRefs, relevanceOrder],
  );

  // As many rows as both limits allow, most relevant first.
  const showAll = useCallback(() => {
    apply(
      fitBranchSelection({
        selected: relevanceOrder,
        entries,
        relevanceOrder,
        entryBudget,
        maxRefs,
      }),
      null,
    );
  }, [apply, entries, entryBudget, maxRefs, relevanceOrder]);

  // Drop the stored set for this repository instead of writing the default into it: the
  // next render falls back to the smart default, which follows the current branch and its
  // upstream even after they move.
  const reset = useCallback(() => {
    if (!cwd) return;
    setSelectionByRepo((previous) => {
      if (!(cwd in previous)) return previous;
      const remaining: MutableSelectionByRepo = { ...previous };
      delete remaining[cwd];
      return remaining;
    });
    setDropped(null);
  }, [cwd, setSelectionByRepo]);

  return {
    selectedRefs,
    selectedKeys,
    canReset,
    dropped,
    toggle,
    showOnly,
    hideRest,
    showAll,
    reset,
  };
}
