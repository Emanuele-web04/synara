// FILE: gitHistoryBranchEntries.ts
// Purpose: Collapse a local branch and its same-named remote refs into one row for the
//          Git Graph's branch list and selection. One row walks every ref it names, so a
//          local branch that is behind its remote still shows the remote-only commits.
// Layer: Git history UI helper
// Exports: GitHistoryBranchEntry, branchShortName, buildBranchEntries, entryIsDefault,
//          entryIsDefaultBranch, entryMatchesFilter, isMergedState

import type { GitBranch, GitBranchMergeState } from "@synara/contracts";

/** Conventional names of a repository's default branch. */
const DEFAULT_BRANCH_NAMES = new Set(["main", "master"]);

/**
 * One row of the branch list. A local branch owns the row; every remote ref with the same
 * short name is walked with it. A remote ref without a local branch owns its own row and
 * keeps its full `origin/…` name, so no two rows read the same.
 */
export interface GitHistoryBranchEntry {
  /** Stable selection key; storage keeps keys, never refs. */
  readonly key: string;
  /** The row's label: the local name, or the full remote ref for a remote-only row. */
  readonly label: string;
  /** The branch name without its remote prefix, used to match the default branch. */
  readonly shortName: string;
  /** The local branch when one exists, otherwise the remote ref. */
  readonly branch: GitBranch;
  readonly localBranch: GitBranch | null;
  /** Every ref the row walks, local first, then the same-named remote refs. */
  readonly refs: readonly string[];
  readonly current: boolean;
  readonly isDefault: boolean;
  readonly mergeState?: GitBranchMergeState;
  readonly lastCommitAt?: string;
}

/** The branch name without its configured remote prefix. */
export function branchShortName(branch: GitBranch): string {
  if (branch.isRemote !== true) return branch.name;
  const remoteName = branch.remoteName;
  if (!remoteName) return branch.name;
  const prefix = `${remoteName}/`;
  return branch.name.startsWith(prefix) ? branch.name.slice(prefix.length) : branch.name;
}

/**
 * Merge state for a row. A row is only merged when every ref it walks is in the default:
 * an unmerged remote ref means the row still has commits outside it. The local branch's
 * own state wins among the merged variants because that is the branch the reader works on.
 */
function entryMergeState(branches: readonly GitBranch[]): GitBranchMergeState | undefined {
  if (branches.some((branch) => branch.mergeState === "unmerged")) return "unmerged";
  if (branches.some((branch) => branch.mergeState === "unknown")) return "unknown";
  const local = branches.find(
    (branch) => branch.isRemote !== true && branch.mergeState !== undefined,
  );
  if (local?.mergeState) return local.mergeState;
  return branches.find((branch) => branch.mergeState !== undefined)?.mergeState;
}

/** The most recent tip in the row, used for its date column. */
function entryLastCommitAt(branches: readonly GitBranch[]): string | undefined {
  let latest: string | undefined;
  let latestTime = Number.NEGATIVE_INFINITY;
  for (const branch of branches) {
    const value = branch.lastCommitAt;
    if (!value) continue;
    const time = new Date(value).getTime();
    if (Number.isNaN(time)) {
      latest ??= value;
      continue;
    }
    if (time > latestTime) {
      latest = value;
      latestTime = time;
    }
  }
  return latest;
}

function makeEntry(input: {
  key: string;
  label: string;
  shortName: string;
  branch: GitBranch;
  localBranch: GitBranch | null;
  remoteBranches: readonly GitBranch[];
}): GitHistoryBranchEntry {
  const branches = input.localBranch
    ? [input.localBranch, ...input.remoteBranches]
    : [input.branch, ...input.remoteBranches];
  const mergeState = entryMergeState(branches);
  const lastCommitAt = entryLastCommitAt(branches);
  return {
    key: input.key,
    label: input.label,
    shortName: input.shortName,
    branch: input.branch,
    localBranch: input.localBranch,
    refs: branches.map((branch) => branch.name),
    current: input.localBranch?.current === true,
    isDefault: input.localBranch?.isDefault === true,
    ...(mergeState ? { mergeState } : {}),
    ...(lastCommitAt ? { lastCommitAt } : {}),
  };
}

/**
 * Builds one row per local branch, plus one per remote-only ref. Remote refs attach to the
 * local branch with the same short name; that is what removes the repeated `main` rows.
 */
export function buildBranchEntries(branches: readonly GitBranch[]): GitHistoryBranchEntry[] {
  const localByName = new Map<string, GitBranch>();
  for (const branch of branches) {
    if (branch.isRemote !== true) localByName.set(branch.name, branch);
  }

  const remotesByLocalName = new Map<string, GitBranch[]>();
  const remoteOnly: GitBranch[] = [];
  for (const branch of branches) {
    if (branch.isRemote !== true) continue;
    const shortName = branchShortName(branch);
    if (!localByName.has(shortName)) {
      remoteOnly.push(branch);
      continue;
    }
    const remotes = remotesByLocalName.get(shortName) ?? [];
    remotes.push(branch);
    remotesByLocalName.set(shortName, remotes);
  }

  const entries: GitHistoryBranchEntry[] = [];
  for (const branch of branches) {
    if (branch.isRemote === true) continue;
    entries.push(
      makeEntry({
        key: `local:${branch.name}`,
        label: branch.name,
        shortName: branch.name,
        branch,
        localBranch: branch,
        remoteBranches: remotesByLocalName.get(branch.name) ?? [],
      }),
    );
  }
  for (const branch of remoteOnly) {
    entries.push(
      makeEntry({
        key: `remote:${branch.name}`,
        label: branch.name,
        shortName: branchShortName(branch),
        branch,
        localBranch: null,
        remoteBranches: [],
      }),
    );
  }
  return entries;
}

/** True when the row names the repository's default branch. */
export function entryIsDefault(
  entry: GitHistoryBranchEntry,
  defaultBranch: string | null,
): boolean {
  if (entry.isDefault) return true;
  if (defaultBranch !== null) return entry.shortName === defaultBranch;
  // A repository without a local default branch still recognizes `origin/main`.
  return DEFAULT_BRANCH_NAMES.has(entry.shortName);
}

/**
 * True when the row names the default branch or a conventional `main`/`master`. The smart
 * selection uses this so a renamed default does not hide the conventional branch.
 */
export function entryIsDefaultBranch(
  entry: GitHistoryBranchEntry,
  defaultBranch: string | null,
): boolean {
  return entryIsDefault(entry, defaultBranch) || DEFAULT_BRANCH_NAMES.has(entry.shortName);
}

/**
 * True when the state means "already in the default branch". A plain merge, a rebase, and a
 * squash all leave the branch's work in the base; they differ only in how it got there. Every
 * grouping and ordering rule reads this one predicate.
 */
export function isMergedState(state: GitBranchMergeState | undefined): boolean {
  return state === "merged" || state === "rebase-merged" || state === "squash-merged";
}

/** True when the query is blank or appears in the row's label or any of its refs. */
export function entryMatchesFilter(entry: GitHistoryBranchEntry, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return true;
  return (
    entry.label.toLowerCase().includes(needle) ||
    entry.refs.some((ref) => ref.toLowerCase().includes(needle))
  );
}
