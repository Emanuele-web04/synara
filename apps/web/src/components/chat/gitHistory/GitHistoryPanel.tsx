// FILE: GitHistoryPanel.tsx
// Purpose: Commit history for the Git pane: branch-filtered, paged commit list with a
//          lane graph on the left and the selected commit's patch underneath.
// Layer: Git history UI

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";

import type {
  ContextMenuItem,
  GitCommitRef,
  GitHistoryCommit,
  GitListBranchesResult,
  GitStashEntry,
} from "@synara/contracts";
import { useAppSettings } from "~/appSettings";
import {
  gitBranchesQueryOptions,
  gitBranchMergeStatesQueryOptions,
  gitCommitHistoryQueryOptions,
  gitFetchMutationOptions,
  gitStashApplyMutationOptions,
  gitStashListQueryOptions,
  gitStatusQueryOptions,
  gitWorkingTreeDiffStatsQueryOptions,
  refreshGitQueriesForCwd,
} from "~/lib/gitReactQuery";
import { copyTextToClipboard } from "~/hooks/useCopyToClipboard";
import { basenameOfPath } from "~/file-icons";
import { serverWorktreesQueryOptions } from "~/lib/serverReactQuery";
import { useStore } from "~/store";
import { createWorktreePathOwnershipSelector } from "~/storeSelectors";
import { readNativeApi } from "~/nativeApi";
import { contextMenuGroup, type ContextMenuGroupChild } from "~/lib/contextMenuGroup";
import { GitCommitIcon } from "~/lib/icons";
import { cn } from "~/lib/utils";
import { calendarDayOf, formatShortDateTimestamp, formatShortTimestamp } from "~/timestampFormat";
import { useTranslation } from "~/i18n";
import { Alert } from "../../ui/alert";
import { Button } from "../../ui/button";
import { toastManager } from "../../ui/toast";
import { PanelStateMessage } from "../PanelStateMessage";
import { GitCommitDetail } from "./GitCommitDetail";
import { GitStashDetail } from "./GitStashDetail";
import { GitBranchActionDialog, type GitBranchAction } from "./GitBranchActionDialog";
import { GitDeleteRefDialog, type GitDeleteRefKind } from "./GitDeleteRefDialog";
import { GitDeleteStashDialog } from "./GitDeleteStashDialog";
import { GitStashDialog, type GitStashScope } from "./GitStashDialog";
import { useGitCommitActions } from "./useGitCommitActions";
import {
  GIT_COMMIT_DOT_RADIUS,
  GIT_COMMIT_DOT_RADIUS_CHECKED_OUT,
  GIT_GRAPH_ROW_INSET_PX,
  GIT_HISTORY_DAY_ROW_HEIGHT,
  GIT_WORKING_TREE_DOT_RADIUS,
  GitCommitFlatRow,
  GitDayHeaderRow,
  GitGraphCommitRow,
  GitStashRow,
  GitWorkingTreeRow,
  SQUASH_LINK_DASH,
  WORKING_TREE_DASH,
  gitGraphColumnWidth,
  laneCenter,
} from "./GitGraphRow";
import { GitWorkingTreeDetail } from "./GitWorkingTreeDetail";
import { GitHistoryToolbar, type GitWorktreeOption } from "./GitHistoryToolbar";
import { branchColorsFromLayout, gitGraphLaneColor } from "./gitBranchColors";
import { GIT_HISTORY_BRANCH_BUDGET } from "./gitHistorySelection";
import { buildBranchEntries } from "./gitHistoryBranchEntries";
import { useGitHistoryBranchSelection } from "./useGitHistoryBranchSelection";
import { useGitHistoryBranchGrouping } from "./useGitHistoryBranchGrouping";
import {
  GIT_GRAPH_LANE_WIDTH,
  GIT_GRAPH_ROW_HEIGHT,
  layoutGitGraph,
  type GitGraphLane,
  type GitGraphRow,
} from "./gitGraphLayout";

type GitHistorySelection =
  | { kind: "commit"; sha: string }
  | { kind: "workingTree"; scope: "staged" | "unstaged" }
  | { kind: "stash"; sha: string };

type GitHistoryEntry =
  | { kind: "workingTree" }
  | { kind: "stash"; stash: GitStashEntry }
  | {
      kind: "day";
      /** The first commit of the day: a day can repeat in a rebased walk, a commit cannot. */
      firstSha: string;
      label: string;
      lanes: ReadonlyArray<GitGraphLane>;
    }
  | { kind: "commit"; commit: GitHistoryCommit };

function historyEntryKey(entry: GitHistoryEntry): string {
  switch (entry.kind) {
    case "commit":
      return entry.commit.sha;
    case "stash":
      return `stash:${entry.stash.sha}`;
    case "day":
      return `day:${entry.firstSha}`;
    case "workingTree":
      return "workingTree";
  }
}

/** The checked-out commit: decorated `HEAD`, or carrying the checked-out branch. */
function isCheckedOutCommit(commit: GitHistoryCommit): boolean {
  return commit.refs.some(
    (ref) => ref.kind === "head" || (ref.kind === "branch" && ref.checkedOut === true),
  );
}

/**
 * Push target for a local branch: the branch's configured upstream remote, else origin,
 * else the only remote. Null hides push until a remote exists to push to. Shared by the
 * commit-row ref menu and the chip context menu so both offer push under the same rule.
 */
function resolvePushTarget(
  branchList: GitBranchList | undefined,
  branchName: string,
): { remote: string; hasUpstream: boolean } | null {
  const branch = branchList?.branches.find(
    (candidate) => candidate.isRemote !== true && candidate.name === branchName,
  );
  if (branch?.upstreamRemote) return { remote: branch.upstreamRemote, hasUpstream: true };
  if (branchList?.hasOriginRemote) return { remote: "origin", hasUpstream: false };
  const remoteNames = branchList?.remoteNames ?? [];
  if (remoteNames.length === 1) return { remote: remoteNames[0]!, hasUpstream: false };
  return null;
}

/** The query data `resolvePushTarget` reads; named so the helper does not repeat the shape. */
type GitBranchList = GitListBranchesResult;

export function GitHistoryPanel(props: {
  /** The thread's own checkout: the worktree this task runs in. */
  activeCwd: string | null;
  /** The project's primary checkout, shown alongside the managed worktrees. */
  primaryCwd: string | null;
  theme: "light" | "dark";
  className?: string;
}) {
  const { t, formatLocale } = useTranslation();
  const { settings } = useAppSettings();
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [search, setSearch] = useState("");
  const [selection, setSelection] = useState<GitHistorySelection | null>(null);
  // The pane can browse any worktree of the same repository. It follows the
  // thread's active worktree until the reader picks another one.
  const [viewCwd, setViewCwd] = useState<string | null>(props.activeCwd);
  const [showAllWorktrees, setShowAllWorktrees] = useState(false);
  // Remote branches stay in the graph by default; turning them off keeps the walk to
  // local refs so a repository with hundreds of agent branches stays readable.
  const [showRemoteBranches, setShowRemoteBranches] = useState(true);
  // The branch list groups unmerged rows first by default; the switch is global because it
  // describes how the reader scans a list, not anything about this repository.
  const [groupBranchMergeState, setGroupBranchMergeState] = useGitHistoryBranchGrouping();
  const worktreeOwnership = useStore(useMemo(() => createWorktreePathOwnershipSelector(), []));
  // Focus mode: the selected commit's details take the pane, and the list returns
  // when the reader collapses them again.
  const [detailExpanded, setDetailExpanded] = useState(false);
  const selectedSha = selection?.kind === "commit" ? selection.sha : null;
  const selectedStash = selection?.kind === "stash" ? selection.sha : null;
  const [deleteRef, setDeleteRef] = useState<{ kind: GitDeleteRefKind; name: string } | null>(null);
  const [branchAction, setBranchAction] = useState<GitBranchAction | null>(null);
  const [stashScope, setStashScope] = useState<GitStashScope | null>(null);
  const [deleteStash, setDeleteStash] = useState<GitStashEntry | null>(null);
  const queryClient = useQueryClient();
  const commitActions = useGitCommitActions({ cwd: viewCwd });
  const deferredSearch = useDeferredValue(search);
  const fetchMutation = useMutation(gitFetchMutationOptions({ cwd: viewCwd, queryClient }));

  const fetchRemote = useCallback(async () => {
    if (!viewCwd) return;
    try {
      const result = await fetchMutation.mutateAsync();
      toastManager.add({
        type: "success",
        title: t("git:historyFetched", { value0: result.remote }),
      });
      await refreshGitQueriesForCwd(queryClient, viewCwd);
    } catch (cause) {
      toastManager.add({
        type: "error",
        title: t("git:historyFetchFailed"),
        description: cause instanceof Error ? cause.message : String(cause),
      });
    }
  }, [fetchMutation, queryClient, viewCwd, t]);

  const stashApplyMutation = useMutation(
    gitStashApplyMutationOptions({ cwd: viewCwd, queryClient }),
  );

  const applyStash = useCallback(
    async (stash: GitStashEntry, mode: "apply" | "pop") => {
      try {
        const result = await stashApplyMutation.mutateAsync({
          stashRef: stash.stashRef,
          mode,
        });
        if (result.status === "conflicted") {
          // The changes are in the working tree with conflict markers and the entry is
          // kept, so this is a warning that needs a human rather than a failure to retry.
          toastManager.add({
            type: "warning",
            title: t("git:historyStashConflicted", { value0: stash.stashRef }),
            ...(result.detail ? { description: result.detail } : {}),
          });
          return;
        }
        toastManager.add({
          type: "success",
          title: t(mode === "pop" ? "git:historyStashPopped" : "git:historyStashApplied", {
            value0: stash.stashRef,
          }),
        });
      } catch (cause) {
        toastManager.add({
          type: "error",
          title: t("git:historyStashApplyFailed"),
          description: cause instanceof Error ? cause.message : String(cause),
        });
      }
    },
    [stashApplyMutation, t],
  );

  const showStashContextMenu = useCallback(
    async (stash: GitStashEntry, event: ReactMouseEvent) => {
      event.preventDefault();
      const api = readNativeApi();
      if (!api) return;
      const action = await api.contextMenu.show(
        [
          { id: "stash-apply" as const, label: t("git:historyStashApply") },
          { id: "stash-pop" as const, label: t("git:historyStashPop") },
          {
            id: "stash-delete" as const,
            label: t("git:historyStashDelete"),
            separatorBefore: true,
            destructive: true,
          },
        ],
        { x: event.clientX, y: event.clientY },
      );
      if (action === "stash-apply") void applyStash(stash, "apply");
      else if (action === "stash-pop") void applyStash(stash, "pop");
      else if (action === "stash-delete") setDeleteStash(stash);
    },
    [applyStash, t],
  );

  useEffect(() => {
    setViewCwd(props.activeCwd);
  }, [props.activeCwd]);

  const worktreesQuery = useQuery(serverWorktreesQueryOptions());
  const branchesQuery = useQuery(gitBranchesQueryOptions(viewCwd, { includeMergeState: true }));
  const localBranches = useMemo(
    () => (branchesQuery.data?.branches ?? []).filter((branch) => branch.isRemote !== true),
    [branchesQuery.data],
  );
  const remoteBranches = useMemo(
    () =>
      showRemoteBranches
        ? (branchesQuery.data?.branches ?? []).filter((branch) => branch.isRemote === true)
        : [],
    [branchesQuery.data, showRemoteBranches],
  );
  const currentBranch = useMemo(
    () => branchesQuery.data?.branches.find((branch) => branch.current)?.name ?? null,
    [branchesQuery.data],
  );
  // A single configured remote lets the ref chips drop the `origin/` prefix; with
  // several remotes the prefix is what tells the chips apart.
  const remoteNames = useMemo(() => branchesQuery.data?.remoteNames ?? [], [branchesQuery.data]);
  const defaultBranch = useMemo(
    () => branchesQuery.data?.branches.find((branch) => branch.isDefault)?.name ?? null,
    [branchesQuery.data],
  );
  // The branch list shows local branches, plus remote branches while the switch is on.
  const candidateBranches = useMemo(
    () => [...localBranches, ...remoteBranches],
    [localBranches, remoteBranches],
  );
  // One row per local branch plus one per remote-only ref. A local branch and its
  // same-named remotes are one row and walk together, so `main` is listed once while the
  // graph still shows the remote-only commits.
  const branchEntries = useMemo(() => buildBranchEntries(candidateBranches), [candidateBranches]);
  // The selected refs are what the graph walks; `git log <refs...>` keeps every lane a
  // chosen row draws. The status read supplies the current branch's upstream, which the
  // default selection follows. The pane persists the selection per repository.
  const statusQuery = useQuery(gitStatusQueryOptions(viewCwd));
  const upstreamBranch = statusQuery.data?.upstreamBranch ?? null;
  const branchSelection = useGitHistoryBranchSelection({
    cwd: viewCwd,
    entries: branchEntries,
    currentBranch,
    upstreamBranch,
    defaultBranch,
  });
  const selectedRefs = branchSelection.selectedRefs;
  // The refinement proves `rebase-merged` and `squash-merged` for the rows the graph walks.
  // It runs after the branch read, so the graph has already painted with the final
  // selection, and it feeds badges only: the rows, their order and the walk never change.
  // Each request names a ref tip, so a branch that moved asks again instead of reusing its
  // old proof. Only the walked refs are asked for: a row the graph does not draw costs
  // nothing, and the set is already inside the ref cap the contract enforces.
  const refineTips = useMemo(() => {
    const selected = new Set(selectedRefs);
    const tips: Array<readonly [ref: string, tipSha: string]> = [];
    for (const branch of candidateBranches) {
      if (branch.tipSha === undefined || !selected.has(branch.name)) continue;
      tips.push([branch.name, branch.tipSha]);
    }
    return tips;
  }, [candidateBranches, selectedRefs]);
  const branchMergeStatesQuery = useQuery(
    gitBranchMergeStatesQueryOptions({
      cwd: viewCwd,
      tips: refineTips,
      // The dashed squash hint needs the landing commit, which only the target lookup
      // supplies. It is bounded (one shared 800 ms budget) and runs after the first paint.
      includeSquashTargets: true,
      enabled: !branchesQuery.isLoading,
    }),
  );
  // The badge, the squash hint, and the branch list read one entry list: the ancestry state
  // from the branch read upgraded in place by whatever the refinement proved. The rows are
  // rebuilt from the upgraded branches, so a row still folds its refs the same way (an
  // unmerged remote keeps the row unmerged) instead of picking whichever proof came first.
  // Selection above keeps the phase-one entries, so this upgrade cannot re-select or
  // reorder a row.
  const decoratedEntries = useMemo(() => {
    const refined = new Map(
      (branchMergeStatesQuery.data?.entries ?? []).map((entry) => [entry.ref, entry]),
    );
    if (refined.size === 0) return branchEntries;
    let changed = false;
    const upgraded = candidateBranches.map((branch) => {
      // The request names each ref the way the branch payload does, and the response echoes
      // that name, so a proof maps back to the branch by name.
      const proof = refined.get(branch.name);
      // The branch payload never carries a landing commit; only the proof can change the badge.
      if (!proof || proof.mergeState === branch.mergeState) return branch;
      changed = true;
      return { ...branch, mergeState: proof.mergeState };
    });
    // A proof that changed no badge keeps the previous list identity, so the toolbar and the
    // graph do not re-render for an answer that looks exactly like what they already show.
    return changed ? buildBranchEntries(upgraded) : branchEntries;
  }, [branchEntries, branchMergeStatesQuery.data, candidateBranches]);
  // A squash merge leaves no ancestry edge, so the graph has to say where the branch landed.
  // The server resolves the base commit that first carried its content; the panel only needs
  // the ref-to-commit mapping, and an empty map draws nothing.
  const squashTargetByRef = useMemo(() => {
    const refined = new Map(
      (branchMergeStatesQuery.data?.entries ?? []).map((entry) => [entry.ref, entry]),
    );
    const targets = new Map<string, string>();
    for (const entry of decoratedEntries) {
      if (entry.mergeState !== "squash-merged" || entry.localBranch === null) continue;
      const target = refined.get(entry.localBranch.name)?.mergeTargetSha;
      if (target !== undefined) targets.set(entry.localBranch.name, target);
    }
    return targets;
  }, [decoratedEntries, branchMergeStatesQuery.data]);

  const worktreeEntries = useMemo(() => {
    const branchByPath = new Map<string, string>();
    for (const branch of branchesQuery.data?.branches ?? []) {
      if (branch.worktreePath) branchByPath.set(branch.worktreePath, branch.name);
    }
    const entries: Array<Omit<GitWorktreeOption, "archived"> & { archived: boolean }> = [];
    const seen = new Set<string>();
    const push = (path: string | null) => {
      if (!path || seen.has(path)) return;
      seen.add(path);
      entries.push({
        path,
        label: basenameOfPath(path),
        branch: branchByPath.get(path) ?? null,
        active: path === props.activeCwd,
        archived: !worktreeOwnership.active.has(path) && worktreeOwnership.archived.has(path),
      });
    };
    push(props.primaryCwd);
    for (const worktree of worktreesQuery.data?.worktrees ?? []) push(worktree.path);
    // The active worktree is not always in the managed list (a plain checkout or a
    // worktree created outside Synara), so make sure the thread's own is offered.
    push(props.activeCwd);
    return entries;
  }, [
    branchesQuery.data,
    props.activeCwd,
    props.primaryCwd,
    worktreeOwnership,
    worktreesQuery.data,
  ]);

  const worktreeOptions = useMemo<ReadonlyArray<GitWorktreeOption>>(
    () =>
      worktreeEntries.filter(
        (entry) =>
          showAllWorktrees ||
          entry.active ||
          entry.path === viewCwd ||
          entry.path === props.primaryCwd ||
          worktreeOwnership.active.has(entry.path),
      ),
    [props.primaryCwd, showAllWorktrees, viewCwd, worktreeEntries, worktreeOwnership],
  );
  const hiddenWorktreeCount = worktreeEntries.length - worktreeOptions.length;

  const historyQuery = useInfiniteQuery(
    gitCommitHistoryQueryOptions({
      cwd: viewCwd,
      ref: null,
      // Only a non-empty selection narrows the walk; an empty one (no branches at all)
      // falls back to every ref, matching how a commit graph is usually browsed.
      refs: selectedRefs.length > 0 ? selectedRefs : null,
      includeRemoteBranches: showRemoteBranches,
      // The selection needs the branch list and the current branch's upstream. Walking the
      // all-refs graph while those reads are pending drew a full graph and then redrew it
      // when the smart selection landed; staying in the loading state draws only the final
      // graph. `isLoading` (not `isPending`) keeps a query that is disabled for a missing
      // cwd from holding the pane in loading forever.
      enabled: !branchesQuery.isLoading && !statusQuery.isLoading,
    }),
  );

  // Working-tree changes appear as pseudo-commits above the real history; the stats
  // query keeps that row's file count and +/− badge cheap while a turn is running.
  const unstagedStatsQuery = useQuery(
    gitWorkingTreeDiffStatsQueryOptions({ cwd: viewCwd, scope: "unstaged" }),
  );
  const stagedStatsQuery = useQuery(
    gitWorkingTreeDiffStatsQueryOptions({
      cwd: viewCwd,
      scope: "staged",
      // Serialize behind the unstaged read. Opening a working-tree detail adds a
      // patch read, and three expensive reads at once exceed the connection's
      // budget; two at a time always fits.
      enabled: !unstagedStatsQuery.isPending,
    }),
  );
  const unstagedStats = unstagedStatsQuery.data ?? null;
  const stagedStats = stagedStatsQuery.data ?? null;
  const stashesQuery = useQuery(gitStashListQueryOptions({ cwd: viewCwd }));
  const stashes = useMemo(() => stashesQuery.data?.stashes ?? [], [stashesQuery.data]);

  // Pages are offset-based, so a commit landing between two page reads shifts the
  // later pages and repeats entries; flatten by sha to keep one row per commit.
  const commits = useMemo(() => {
    const seen = new Set<string>();
    const unique: GitHistoryCommit[] = [];
    for (const page of historyQuery.data?.pages ?? []) {
      for (const commit of page.commits) {
        if (seen.has(commit.sha)) continue;
        seen.add(commit.sha);
        unique.push(commit);
      }
    }
    return unique;
  }, [historyQuery.data]);

  const layout = useMemo(
    () => layoutGitGraph(commits.map((commit) => ({ sha: commit.sha, parents: commit.parents }))),
    [commits],
  );

  // One width for the graph column of every row (commit, stash, working tree). A fixed
  // column instead of a pane-width row means the list never re-measures when a scrollbar
  // appears, and the commit text never has to share the row with a scrollbar.
  const graphColumnWidthValue = gitGraphColumnWidth(layout);

  const normalizedSearch = deferredSearch.trim().toLowerCase();
  const isSearching = normalizedSearch.length > 0;
  const visibleCommits = useMemo(() => {
    if (!isSearching) return commits;
    return commits.filter((commit) => {
      if (commit.subject.toLowerCase().includes(normalizedSearch)) return true;
      if (commit.authorName.toLowerCase().includes(normalizedSearch)) return true;
      if (commit.sha.startsWith(normalizedSearch)) return true;
      return commit.refs.some((ref) => ref.name.toLowerCase().includes(normalizedSearch));
    });
  }, [commits, isSearching, normalizedSearch]);

  const rowBySha = useMemo(() => {
    const map = new Map<string, (typeof layout.rows)[number]>();
    for (const row of layout.rows) map.set(row.sha, row);
    return map;
  }, [layout.rows]);

  // A junction is a commit where branches meet or split: a merge (several parents) or a
  // fork (several children in the loaded walk). The lane layout cannot be the only signal,
  // because a duplicate child lane is deduplicated before it reaches the parent.
  const junctionShas = useMemo(() => {
    const childCounts = new Map<string, number>();
    for (const commit of commits) {
      for (const parent of commit.parents) {
        childCounts.set(parent, (childCounts.get(parent) ?? 0) + 1);
      }
    }
    const junctions = new Set<string>();
    for (const commit of commits) {
      const row = rowBySha.get(commit.sha);
      const handoff =
        row?.passthrough.some((edge) => edge.input !== edge.output && edge.output === row.lane) ??
        false;
      if (
        commit.parents.length > 1 ||
        (childCounts.get(commit.sha) ?? 0) > 1 ||
        (row?.convergingLanes.length ?? 0) > 0 ||
        handoff
      ) {
        junctions.add(commit.sha);
      }
    }
    return junctions;
  }, [commits, rowBySha]);

  // A chip's colour comes from the lane its commit actually draws, so the chip and the line
  // in the graph can never disagree. Reading it from the whole walk (not only the visible
  // rows) keeps a branch's colour stable while it is scrolled out of view.
  const branchColors = useMemo(
    () =>
      branchColorsFromLayout(
        commits,
        new Map(layout.rows.map((row) => [row.sha, row.color] as const)),
      ),
    [commits, layout.rows],
  );

  const canResetBranches = branchSelection.canReset;

  // Staged and unstaged work share one row; the detail switches between the two scopes.
  const workingTree = useMemo(() => {
    const stagedCount = stagedStats?.fileCount ?? 0;
    const unstagedCount = unstagedStats?.fileCount ?? 0;
    if (stagedCount + unstagedCount === 0) return null;
    return {
      stagedCount,
      unstagedCount,
      additions: (stagedStats?.additions ?? 0) + (unstagedStats?.additions ?? 0),
      deletions: (stagedStats?.deletions ?? 0) + (unstagedStats?.deletions ?? 0),
    };
  }, [stagedStats, unstagedStats]);

  const headRow = useMemo(() => {
    const head = commits.find(isCheckedOutCommit);
    return head ? (rowBySha.get(head.sha) ?? null) : null;
  }, [commits, rowBySha]);

  // One flat list for the virtualizer: the working-tree row, the stashes, and the commits
  // with a label row wherever the day changes. A text filter hides the working tree and the
  // stashes, whose text is not part of the commit search.
  const entries = useMemo<ReadonlyArray<GitHistoryEntry>>(() => {
    const result: GitHistoryEntry[] = [];
    const showWorkingTree = !isSearching && workingTree !== null;
    if (showWorkingTree) result.push({ kind: "workingTree" });
    if (!isSearching) {
      for (const stash of stashes) result.push({ kind: "stash", stash });
    }
    const now = new Date();
    let previousDayKey: string | null = null;
    let previousRow: GitGraphRow | undefined;
    visibleCommits.forEach((commit) => {
      const day = calendarDayOf(commit.committedAt, now, formatLocale);
      if (day.key !== previousDayKey) {
        previousDayKey = day.key;
        result.push({
          kind: "day",
          firstSha: commit.sha,
          label:
            day.daysAgo === 0
              ? t("git:historyDayToday")
              : day.daysAgo === 1
                ? t("git:historyDayYesterday")
                : day.label,
          lanes: isSearching ? [] : (previousRow?.outputLanes ?? []),
        });
      }
      result.push({ kind: "commit", commit });
      previousRow = rowBySha.get(commit.sha);
    });
    return result;
  }, [formatLocale, isSearching, rowBySha, stashes, t, visibleCommits, workingTree]);

  // One dashed hint per squash-merged branch whose tip and landing commit are both in the
  // walk. Y comes from the flat entry list because day rows and stashes sit between commits.
  const squashLinks = useMemo(() => {
    if (isSearching || squashTargetByRef.size === 0) return [];
    const centerY = new Map<string, number>();
    let rowTop = 0;
    for (const entry of entries) {
      if (entry.kind === "commit") {
        centerY.set(entry.commit.sha, rowTop + GIT_GRAPH_ROW_HEIGHT / 2);
      }
      rowTop += entry.kind === "day" ? GIT_HISTORY_DAY_ROW_HEIGHT : GIT_GRAPH_ROW_HEIGHT;
    }
    const links: Array<{ readonly key: string; readonly d: string; readonly color: string }> = [];
    const seen = new Set<string>();
    for (const commit of visibleCommits) {
      for (const ref of commit.refs) {
        if (ref.kind !== "branch") continue;
        const targetSha = squashTargetByRef.get(ref.name);
        if (targetSha === undefined || targetSha === commit.sha) continue;
        const fromY = centerY.get(commit.sha);
        const toY = centerY.get(targetSha);
        const fromRow = rowBySha.get(commit.sha);
        const toRow = rowBySha.get(targetSha);
        if (fromY === undefined || toY === undefined || !fromRow || !toRow) continue;
        const key = `${commit.sha}->${targetSha}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const fromX = GIT_GRAPH_ROW_INSET_PX + laneCenter(fromRow.lane, GIT_GRAPH_LANE_WIDTH);
        const toX = GIT_GRAPH_ROW_INSET_PX + laneCenter(toRow.lane, GIT_GRAPH_LANE_WIDTH);
        const direction = toY > fromY ? 1 : -1;
        const startY = fromY + direction * GIT_COMMIT_DOT_RADIUS;
        const endY = toY - direction * GIT_COMMIT_DOT_RADIUS;
        const bend = Math.min(28, Math.abs(endY - startY) / 2);
        links.push({
          key,
          color: gitGraphLaneColor(fromRow.color),
          d: `M ${fromX} ${startY} C ${fromX} ${startY + direction * bend}, ${toX} ${endY - direction * bend}, ${toX} ${endY}`,
        });
      }
    }
    return links;
  }, [entries, isSearching, rowBySha, squashTargetByRef, visibleCommits]);

  // The dashed link joins the working tree to the checked-out commit while that commit is the
  // first one in the walk. It is one path over the whole list, not a segment per row: stashes
  // and the day label sit in between, and drawing each row separately restarts the dash phase
  // (and lets the stash icon cover the line), which reads as a break.
  const linkToHead =
    !isSearching &&
    workingTree !== null &&
    headRow !== null &&
    visibleCommits[0]?.sha === headRow.sha;
  const workingTreeLink = useMemo(() => {
    if (!linkToHead || headRow === null) return null;
    let startY: number | null = null;
    let endY: number | null = null;
    let rowTop = 0;
    for (const entry of entries) {
      if (entry.kind === "workingTree") {
        startY = rowTop + GIT_GRAPH_ROW_HEIGHT / 2 + GIT_WORKING_TREE_DOT_RADIUS;
      }
      if (entry.kind === "commit" && entry.commit.sha === headRow.sha) {
        endY = rowTop + GIT_GRAPH_ROW_HEIGHT / 2 - GIT_COMMIT_DOT_RADIUS_CHECKED_OUT;
        break;
      }
      rowTop += entry.kind === "day" ? GIT_HISTORY_DAY_ROW_HEIGHT : GIT_GRAPH_ROW_HEIGHT;
    }
    if (startY === null || endY === null || endY <= startY) return null;
    const x = GIT_GRAPH_ROW_INSET_PX + laneCenter(headRow.lane, GIT_GRAPH_LANE_WIDTH);
    return {
      d: `M ${x} ${startY} L ${x} ${endY}`,
      color: gitGraphLaneColor(headRow.color),
      width: Math.max(graphColumnWidthValue, x + 8),
    };
  }, [entries, graphColumnWidthValue, headRow, linkToHead]);

  // Keyed by entry, so inserting a day label or the working-tree row recomputes the offsets
  // below it instead of reusing the previous list's positions by index.
  const getEntryKey = useCallback(
    (index: number) => {
      const entry = entries[index];
      return entry ? historyEntryKey(entry) : index;
    },
    [entries],
  );
  const virtualizer = useVirtualizer({
    count: entries.length,
    estimateSize: (index) =>
      entries[index]?.kind === "day" ? GIT_HISTORY_DAY_ROW_HEIGHT : GIT_GRAPH_ROW_HEIGHT,
    getItemKey: getEntryKey,
    getScrollElement: () => scrollRef.current,
    overscan: 16,
    initialRect: { height: 320, width: 0 },
  });

  const selectedCommit = selectedSha
    ? (commits.find((commit) => commit.sha === selectedSha) ?? null)
    : null;
  const selectedStashEntry = selectedStash
    ? (stashes.find((stash) => stash.sha === selectedStash) ?? null)
    : null;

  // The working-tree row stashes either scope that has files. The dialog asks for the
  // stash title; only a staged stash offers "include unstaged".
  const showWorkingTreeContextMenu = useCallback(
    async (event: ReactMouseEvent) => {
      event.preventDefault();
      const api = readNativeApi();
      if (!api || !workingTree) return;
      const action = await api.contextMenu.show(
        [
          ...(workingTree.unstagedCount > 0
            ? [{ id: "stash-unstaged" as const, label: t("git:historyStashUnstagedChanges") }]
            : []),
          ...(workingTree.stagedCount > 0
            ? [{ id: "stash-staged" as const, label: t("git:historyStashStagedChanges") }]
            : []),
        ],
        { x: event.clientX, y: event.clientY },
      );
      if (action === "stash-unstaged") setStashScope("unstaged");
      else if (action === "stash-staged") setStashScope("staged");
    },
    [t, workingTree],
  );

  // Branch and tag chips open the same kind of actions the branch picker offers;
  // without this there is no way to check out a branch from the graph.
  const showRefContextMenu = useCallback(
    async (commit: GitHistoryCommit, ref: GitCommitRef, event: ReactMouseEvent) => {
      event.preventDefault();
      const api = readNativeApi();
      if (!api || !viewCwd || ref.kind === "head") return;

      const branchList = branchesQuery.data;
      const remoteNames = branchList?.remoteNames ?? [];
      const resolveLocalRemote = (branchName: string) => resolvePushTarget(branchList, branchName);
      const remoteBranchEntry = branchList?.branches.find(
        (candidate) => candidate.isRemote === true && candidate.name === ref.name,
      );
      // Split `remote/branch` with a known remote name, since branch names may contain
      // slashes of their own. Empty means the chip is not a remote branch at all.
      const remotePrefix =
        remoteBranchEntry?.remoteName ??
        remoteNames.find((name) => ref.name.startsWith(`${name}/`)) ??
        (ref.name.includes("/") ? ref.name.slice(0, ref.name.indexOf("/")) : "");
      const remoteBranchName = remotePrefix ? ref.name.slice(remotePrefix.length + 1) : ref.name;

      // The branch menu resolves each action to the exact command it will confirm, so
      // the dialog never shows a command the server would not run.
      const branchActionByMenuId = new Map<string, GitBranchAction>();
      const branchActions: ContextMenuGroupChild<string>[] = [];
      if (ref.kind === "branch") {
        const local = resolveLocalRemote(ref.name);
        if (local) {
          branchActionByMenuId.set("branch-push", {
            kind: "push",
            cwd: viewCwd,
            branch: ref.name,
            remote: local.remote,
            hasUpstream: local.hasUpstream,
          });
          branchActions.push({ id: "branch-push", label: t("git:historyPushBranch") });
        }
        if (ref.checkedOut) {
          if (local?.hasUpstream) {
            branchActionByMenuId.set("branch-pull", {
              kind: "pull",
              cwd: viewCwd,
              remote: local.remote,
              branch: ref.name,
              currentBranch: ref.name,
            });
            branchActions.push({ id: "branch-pull", label: t("git:historyPullBranch") });
          }
        } else if (currentBranch && ref.name !== currentBranch) {
          branchActionByMenuId.set("branch-merge", {
            kind: "merge",
            cwd: viewCwd,
            ref: ref.name,
            currentBranch,
          });
          branchActions.push({
            id: "branch-merge",
            label: t("git:historyMergeBranch", { value0: currentBranch }),
          });
          branchActionByMenuId.set("branch-rebase", {
            kind: "rebase",
            cwd: viewCwd,
            ref: ref.name,
            currentBranch,
          });
          branchActions.push({
            id: "branch-rebase",
            label: t("git:historyRebaseBranch", { value0: currentBranch, value1: ref.name }),
          });
        }
      } else if (ref.kind === "remote" && currentBranch && remotePrefix) {
        if (remoteBranchName === currentBranch) {
          branchActionByMenuId.set("branch-pull", {
            kind: "pull",
            cwd: viewCwd,
            remote: remotePrefix,
            branch: remoteBranchName,
            currentBranch,
          });
          branchActions.push({ id: "branch-pull", label: t("git:historyPullBranch") });
        } else {
          branchActionByMenuId.set("branch-merge", {
            kind: "merge",
            cwd: viewCwd,
            ref: ref.name,
            currentBranch,
          });
          branchActions.push({
            id: "branch-merge",
            label: t("git:historyMergeBranch", { value0: currentBranch }),
          });
          branchActionByMenuId.set("branch-rebase", {
            kind: "rebase",
            cwd: viewCwd,
            ref: ref.name,
            currentBranch,
          });
          branchActions.push({
            id: "branch-rebase",
            label: t("git:historyRebaseBranch", { value0: currentBranch, value1: ref.name }),
          });
        }
      }

      const items: ContextMenuItem<string>[] =
        ref.kind === "tag"
          ? [
              { id: "checkout-tag", label: t("git:historyCheckoutTag") },
              { id: "create-branch", label: t("git:historyCreateBranchHere") },
              { id: "copy-name", label: t("git:historyCopyRefName") },
              {
                id: "delete-tag",
                label: t("git:historyDeleteTag"),
                separatorBefore: true,
                destructive: true,
              },
            ]
          : [
              // A branch that is already checked out has no checkout row to offer.
              ...(ref.kind === "branch" && ref.checkedOut
                ? []
                : [{ id: "checkout-branch", label: t("git:historyCheckoutBranch") }]),
              ...contextMenuGroup(
                { id: "branch-actions", label: t("git:historyBranchActions") },
                branchActions,
              ),
              { id: "create-branch", label: t("git:historyCreateBranchHere") },
              { id: "copy-name", label: t("git:historyCopyRefName") },
              ...(ref.kind === "branch"
                ? [
                    {
                      id: "delete-branch",
                      label: t("git:historyDeleteBranch"),
                      separatorBefore: true,
                      destructive: true,
                    },
                  ]
                : []),
            ];

      const action = await api.contextMenu.show(items, { x: event.clientX, y: event.clientY });
      if (!action) return;

      const resolvedAction = branchActionByMenuId.get(action);
      if (resolvedAction) {
        setBranchAction(resolvedAction);
        return;
      }

      if (action === "copy-name") {
        await copyTextToClipboard(ref.name);
        toastManager.add({ type: "success", title: t("git:historyRefNameCopied") });
        return;
      }
      if (action === "create-branch") {
        await commitActions.run(commit, "create-branch");
        return;
      }
      if (action === "delete-branch") {
        setDeleteRef({ kind: "branch", name: ref.name });
        return;
      }
      if (action === "delete-tag") {
        setDeleteRef({ kind: "tag", name: ref.name });
        return;
      }

      try {
        if (action === "checkout-tag") {
          await api.git.checkoutCommit({ cwd: viewCwd, sha: commit.sha });
          toastManager.add({
            type: "success",
            title: t("git:historyTagCheckedOut", { value0: ref.name }),
          });
        } else if (ref.kind === "remote") {
          // A plain `git checkout origin/x` detaches HEAD. Confirm the fetch +
          // fast-forward flow so the user lands on the updated local branch.
          const localName = ref.name.slice(ref.name.indexOf("/") + 1);
          const confirmed = await api.dialogs.confirm(
            t("git:historyCheckoutRemoteConfirm", { value0: ref.name, value1: localName }),
          );
          if (!confirmed) return;
          const result = await api.git.checkoutRemoteBranch({
            cwd: viewCwd,
            remoteBranch: ref.name,
          });
          toastManager.add({
            type: "success",
            title: t("git:historyRemoteBranchCheckedOut", { value0: result.branch }),
          });
        } else {
          await api.git.checkout({ cwd: viewCwd, branch: ref.name });
          toastManager.add({
            type: "success",
            title: t("git:historyBranchCheckedOut", { value0: ref.name }),
          });
        }
        await refreshGitQueriesForCwd(queryClient, viewCwd);
      } catch (cause) {
        toastManager.add({
          type: "error",
          title: t("git:historyRefActionFailed"),
          description: cause instanceof Error ? cause.message : String(cause),
        });
      }
    },
    [commitActions, viewCwd, queryClient, t, currentBranch, branchesQuery.data],
  );

  // Right-click on a commit row offers the same actions as its detail menu.
  const showCommitContextMenu = useCallback(
    async (commit: GitHistoryCommit, event: ReactMouseEvent) => {
      event.preventDefault();
      const target = event.target;
      if (target instanceof Element && target.closest("[data-git-ref-chip]") !== null) {
        return;
      }
      const api = readNativeApi();
      if (!api) return;
      const action = await api.contextMenu.show(
        commitActions.items.map((item) => ({
          id: item.id,
          label: item.label,
          ...(item.separatorBefore ? { separatorBefore: true } : {}),
          ...(item.children
            ? { children: item.children.map((child) => ({ id: child.id, label: child.label })) }
            : {}),
        })),
        { x: event.clientX, y: event.clientY },
      );
      if (!action) return;
      await commitActions.run(commit, action);
    },
    [commitActions],
  );

  // Clicking the open row again collapses the detail pane; the pane's X was
  // redundant with the dock tab's close affordance.
  const selectEntry = useCallback((next: GitHistorySelection) => {
    // Leaving focus mode when the selection changes keeps the next commit's detail
    // from inheriting the previous commit's expanded layout.
    setDetailExpanded(false);
    setSelection((current) => {
      if (current === null || current.kind !== next.kind) return next;
      if (current.kind === "commit" && next.kind === "commit" && current.sha === next.sha)
        return null;
      if (current.kind === "stash" && next.kind === "stash" && current.sha === next.sha)
        return null;
      // One row holds both scopes, so a second click closes it whichever scope is shown.
      if (current.kind === "workingTree" && next.kind === "workingTree") return null;
      return next;
    });
  }, []);

  const refreshing = historyQuery.isFetching && !historyQuery.isFetchingNextPage;

  // A chip's push/pull open the same GitBranchActionDialog the commit-row ref menu opens,
  // resolved with the same rules, so both surfaces show the command the server would run.
  // The chip menu asks these per branch, so a row only appears where the action would run:
  // push needs a resolvable remote for that branch, pull needs it to be the current branch
  // with an upstream. Returning `null` hides the row instead of offering a no-op.
  const resolvePushActionForChip = useCallback(
    (branch: string): (() => void) | null => {
      if (!viewCwd) return null;
      // A remote ref is not something this checkout pushes. Without this guard the fallbacks
      // in `resolvePushTarget` answer for any name and `origin/main` got a push row.
      const known = branchesQuery.data?.branches.find((candidate) => candidate.name === branch);
      if (!known || known.isRemote === true) return null;
      const target = resolvePushTarget(branchesQuery.data, branch);
      if (!target) return null;
      return () =>
        setBranchAction({
          kind: "push",
          cwd: viewCwd,
          branch,
          remote: target.remote,
          hasUpstream: target.hasUpstream,
        });
    },
    [branchesQuery.data, viewCwd],
  );
  const resolvePullActionForChip = useCallback(
    (branch: string): (() => void) | null => {
      if (!viewCwd || !currentBranch || branch !== currentBranch) return null;
      const target = resolvePushTarget(branchesQuery.data, branch);
      if (!target?.hasUpstream) return null;
      return () =>
        setBranchAction({
          kind: "pull",
          cwd: viewCwd,
          remote: target.remote,
          branch,
          currentBranch,
        });
    },
    [branchesQuery.data, currentBranch, viewCwd],
  );

  return (
    <div className={cn("flex min-h-0 min-w-0 flex-col", props.className)}>
      <GitHistoryToolbar
        worktrees={worktreeOptions}
        worktreePath={viewCwd ?? ""}
        onWorktreeChange={(path) => {
          setViewCwd(path);
          setSelection(null);
        }}
        showAllWorktrees={showAllWorktrees}
        onShowAllWorktreesChange={setShowAllWorktrees}
        hiddenWorktreeCount={hiddenWorktreeCount}
        branchEntries={decoratedEntries}
        defaultBranch={defaultBranch}
        selectedBranchKeys={branchSelection.selectedKeys}
        branchColors={branchColors}
        droppedBranch={branchSelection.dropped}
        branchBudget={GIT_HISTORY_BRANCH_BUDGET}
        onToggleBranch={branchSelection.toggle}
        onShowOnlyBranch={branchSelection.showOnly}
        onHideRestBranches={branchSelection.hideRest}
        onShowAllBranches={branchSelection.showAll}
        resolvePushAction={resolvePushActionForChip}
        resolvePullAction={resolvePullActionForChip}
        canResetBranches={canResetBranches}
        onResetBranches={branchSelection.reset}
        showRemoteBranches={showRemoteBranches}
        onShowRemoteBranchesChange={setShowRemoteBranches}
        groupBranchMergeState={groupBranchMergeState}
        onGroupBranchMergeStateChange={setGroupBranchMergeState}
        timestampFormat={settings.timestampFormat}
        search={search}
        onSearchChange={setSearch}
        refreshing={refreshing}
        onRefresh={() => void historyQuery.refetch()}
        fetching={fetchMutation.isPending}
        onFetch={() => void fetchRemote()}
      />

      {historyQuery.error ? (
        <Alert variant="error" size="sm" className="mx-1.5 mb-1.5 text-destructive">
          {historyQuery.error instanceof Error
            ? historyQuery.error.message
            : t("git:historyLoadFailed")}
        </Alert>
      ) : null}

      <div
        ref={scrollRef}
        data-git-history-scroll=""
        className={cn(
          // The vertical scrollbar is reserved from the first paint in both axes, so a
          // scrollbar appearing after the first page fits cannot change the list's height
          // (which reset the scroll position) or its width (which re-measured the graph).
          // The bottom gutter keeps the room for the graph's sideways scroll track.
          // The mask fades the first and last few pixels so lanes cross the viewport edge
          // instead of ending in a hard cut while the list is scrolled.
          "min-h-0 overflow-auto px-1.5 [scrollbar-gutter:stable] [-webkit-mask-image:linear-gradient(to_bottom,transparent,black_16px,black_calc(100%_-_16px),transparent)] [mask-image:linear-gradient(to_bottom,transparent,black_16px,black_calc(100%_-_16px),transparent)]",
          selection === null ? "flex-1" : detailExpanded ? "hidden" : "h-[48%] shrink-0",
        )}
      >
        {historyQuery.isPending && viewCwd !== null ? (
          <p className="px-1.5 py-2 text-ui-sm text-muted-foreground/70">
            {t("git:historyLoading")}
          </p>
        ) : entries.length === 0 ? (
          <PanelStateMessage density="compact" fill="flex">
            <p>
              {!isSearching
                ? t("git:historyEmpty")
                : historyQuery.hasNextPage
                  ? // Search runs on the loaded pages only, so say that instead of
                    // implying the whole history was searched.
                    t("git:historyNoMatchesLoaded")
                  : t("git:historyNoMatches")}
            </p>
          </PanelStateMessage>
        ) : (
          <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map((item) => {
              const entry = entries[item.index];
              if (!entry) return null;
              return (
                <div
                  key={item.key}
                  className="absolute left-0 top-0 w-full"
                  style={{ transform: `translateY(${item.start}px)` }}
                >
                  {entry.kind === "day" ? (
                    <GitDayHeaderRow
                      label={entry.label}
                      lanes={entry.lanes}
                      columnWidth={graphColumnWidthValue}
                      flat={isSearching}
                    />
                  ) : entry.kind === "stash" ? (
                    <GitStashRow
                      stash={entry.stash}
                      columnWidth={graphColumnWidthValue}
                      selected={selectedStash === entry.stash.sha}
                      onSelect={(stash) => selectEntry({ kind: "stash", sha: stash.sha })}
                      onContextMenu={(event) => void showStashContextMenu(entry.stash, event)}
                    />
                  ) : entry.kind === "commit" ? (
                    renderCommitRow({
                      commit: entry.commit,
                      junction: junctionShas.has(entry.commit.sha),
                      columnWidth: graphColumnWidthValue,
                      isSearching,
                      row: rowBySha.get(entry.commit.sha),
                      remoteNames,
                      selection,
                      onSelect: selectEntry,
                      timestampFormat: settings.timestampFormat,
                      onRefContextMenu: showRefContextMenu,
                      onCommitContextMenu: showCommitContextMenu,
                    })
                  ) : workingTree ? (
                    <GitWorkingTreeRow
                      label={t("git:historyUncommittedChanges")}
                      summary={[
                        workingTree.stagedCount > 0
                          ? t("git:historyWorkingTreeStagedCount", {
                              value0: workingTree.stagedCount,
                            })
                          : null,
                        workingTree.unstagedCount > 0
                          ? t("git:historyWorkingTreeUnstagedCount", {
                              value0: workingTree.unstagedCount,
                            })
                          : null,
                      ]
                        .filter((part) => part !== null)
                        .join(" · ")}
                      additions={workingTree.additions}
                      deletions={workingTree.deletions}
                      columnWidth={graphColumnWidthValue}
                      headLane={headRow ? { lane: headRow.lane, color: headRow.color } : null}
                      selected={selection?.kind === "workingTree"}
                      onSelect={() =>
                        selectEntry({
                          kind: "workingTree",
                          scope: workingTree.unstagedCount > 0 ? "unstaged" : "staged",
                        })
                      }
                      onContextMenu={(event) => void showWorkingTreeContextMenu(event)}
                    />
                  ) : null}
                </div>
              );
            })}
            {workingTreeLink || squashLinks.length > 0 ? (
              <svg
                className="pointer-events-none absolute left-0 top-0 z-10"
                width={workingTreeLink?.width ?? graphColumnWidthValue}
                height={virtualizer.getTotalSize()}
                aria-hidden="true"
              >
                {workingTreeLink ? (
                  <path
                    data-git-working-tree-link=""
                    d={workingTreeLink.d}
                    stroke={workingTreeLink.color}
                    strokeWidth={2}
                    strokeDasharray={WORKING_TREE_DASH}
                    fill="none"
                  />
                ) : null}
                {squashLinks.map((link) => (
                  <path
                    key={link.key}
                    data-git-squash-link=""
                    d={link.d}
                    stroke={link.color}
                    strokeWidth={1.5}
                    strokeDasharray={SQUASH_LINK_DASH}
                    fill="none"
                  />
                ))}
              </svg>
            ) : null}
          </div>
        )}
      </div>

      {historyQuery.hasNextPage && !detailExpanded ? (
        <div className="flex shrink-0 items-center justify-center border-t border-border/60 px-1.5 py-1">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={historyQuery.isFetchingNextPage}
            onClick={() => {
              void historyQuery.fetchNextPage();
            }}
          >
            {historyQuery.isFetchingNextPage
              ? t("git:historyLoadingMore")
              : t("git:historyLoadMore")}
          </Button>
        </div>
      ) : null}

      {selection?.kind === "commit" ? (
        <GitCommitDetail
          // Remount per commit so per-commit dialog state never leaks across selection.
          key={selection.sha}
          cwd={viewCwd}
          sha={selection.sha}
          remoteNames={remoteNames}
          theme={props.theme}
          listCommit={selectedCommit ?? undefined}
          commitActions={commitActions}
          expanded={detailExpanded}
          onToggleExpanded={() => setDetailExpanded((current) => !current)}
          onRefContextMenu={showRefContextMenu}
        />
      ) : selection?.kind === "stash" && selectedStashEntry ? (
        <GitStashDetail
          key={selection.sha}
          cwd={viewCwd}
          stash={selectedStashEntry}
          theme={props.theme}
          expanded={detailExpanded}
          onToggleExpanded={() => setDetailExpanded((current) => !current)}
        />
      ) : selection?.kind === "workingTree" ? (
        <GitWorkingTreeDetail
          cwd={viewCwd}
          scope={selection.scope}
          onScopeChange={(scope) => setSelection({ kind: "workingTree", scope })}
          theme={props.theme}
          expanded={detailExpanded}
          onToggleExpanded={() => setDetailExpanded((current) => !current)}
        />
      ) : commits.length > 0 || entries.length > 0 ? (
        <div className="flex shrink-0 items-center justify-center border-t border-border/60 px-2 py-1.5 text-ui-xs text-muted-foreground">
          <GitCommitIcon className="mr-1.5 size-3 shrink-0" aria-hidden="true" />
          {t("git:historySelectCommitHint")}
        </div>
      ) : null}

      {deleteRef ? (
        <GitDeleteRefDialog
          open
          kind={deleteRef.kind}
          cwd={viewCwd}
          name={deleteRef.name}
          onOpenChange={(open) => {
            if (!open) setDeleteRef(null);
          }}
        />
      ) : null}

      {stashScope ? (
        <GitStashDialog
          open
          cwd={viewCwd}
          scope={stashScope}
          onOpenChange={(open) => {
            if (!open) setStashScope(null);
          }}
        />
      ) : null}

      {deleteStash ? (
        <GitDeleteStashDialog
          open
          cwd={viewCwd}
          stashRef={deleteStash.stashRef}
          message={deleteStash.message}
          onOpenChange={(open) => {
            if (!open) setDeleteStash(null);
          }}
        />
      ) : null}

      {branchAction ? (
        <GitBranchActionDialog
          open
          action={branchAction}
          onOpenChange={(open) => {
            if (!open) setBranchAction(null);
          }}
        />
      ) : null}

      {commitActions.dialog}
    </div>
  );
}

function renderCommitRow(input: {
  commit: GitHistoryCommit;
  junction: boolean;
  columnWidth: number;
  isSearching: boolean;
  row: ReturnType<typeof layoutGitGraph>["rows"][number] | undefined;
  remoteNames: readonly string[];
  selection: GitHistorySelection | null;
  onSelect: (next: GitHistorySelection) => void;
  timestampFormat: Parameters<typeof formatShortTimestamp>[1];
  onRefContextMenu: (commit: GitHistoryCommit, ref: GitCommitRef, event: ReactMouseEvent) => void;
  onCommitContextMenu: (commit: GitHistoryCommit, event: ReactMouseEvent) => void;
}) {
  const committedAt = input.commit.committedAt;
  // The day label above the row carries the date, so the row keeps the clock time only.
  const timeLabel = formatShortTimestamp(committedAt, input.timestampFormat);
  const dateTimeLabel = formatShortDateTimestamp(committedAt, input.timestampFormat);
  if (input.isSearching || input.row === undefined) {
    return (
      <GitCommitFlatRow
        columnWidth={input.columnWidth}
        commit={input.commit}
        selected={input.selection?.kind === "commit" && input.selection.sha === input.commit.sha}
        onSelect={(sha) => input.onSelect({ kind: "commit", sha })}
        authorLabel={input.commit.authorName}
        timeLabel={timeLabel}
        dateTimeLabel={dateTimeLabel}
        remoteNames={input.remoteNames}
        onRefContextMenu={input.onRefContextMenu}
        onContextMenu={input.onCommitContextMenu}
      />
    );
  }
  return (
    <GitGraphCommitRow
      commit={input.commit}
      row={input.row}
      junction={input.junction}
      columnWidth={input.columnWidth}
      selected={input.selection?.kind === "commit" && input.selection.sha === input.commit.sha}
      onSelect={(sha) => input.onSelect({ kind: "commit", sha })}
      authorLabel={input.commit.authorName}
      timeLabel={timeLabel}
      dateTimeLabel={dateTimeLabel}
      remoteNames={input.remoteNames}
      onRefContextMenu={input.onRefContextMenu}
      onContextMenu={input.onCommitContextMenu}
    />
  );
}
