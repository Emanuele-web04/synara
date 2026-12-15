import type { ProjectId, ThreadId } from "@synara/contracts";
import { useEffect, useMemo, useRef } from "react";

import { useAppSettings } from "~/appSettings";
import { useNowMs } from "~/hooks/useNowMs";
import { useStableValue } from "~/hooks/useStableValue";
import { useThreadPullRequests } from "~/hooks/useThreadPullRequests";
import { toastManager } from "~/components/ui/toast";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useKanbanUiStore } from "../../kanbanUiStore";
import { isHomeChatContainerProject } from "../../lib/chatProjects";
import { isGroupContainerProject } from "../../lib/groupProjects";
import { useStore } from "../../store";
import {
  createLastActivityTimestampSelector,
  createSidebarDisplayThreadsSelector,
} from "../../storeSelectors";
import { useTerminalStateStore } from "../../terminalStateStore";
import { useWorkspacePathsStore } from "../../workspacePathsStore";
import { sortProjectsForSidebar } from "../Sidebar.logic";
import {
  areKanbanComposerDraftSnapshotsEqual,
  buildKanbanBoard,
  buildKanbanComposerDraftSnapshot,
  hasKanbanAttentionCandidate,
  resolveOptimisticDispatchOutcome,
  shouldToastForExpiredDispatch,
  type KanbanBoard,
  type KanbanComposerDraftSnapshot,
  type KanbanDraftThreadSnapshot,
} from "./kanban.logic";

const OPTIMISTIC_DISPATCH_TIMEOUT_MS = 30_000;
const OPTIMISTIC_DISPATCH_EXPIRY_CHECK_MS = 5_000;

export function useKanbanBoard(): KanbanBoard {
  const { settings } = useAppSettings();
  // Memoized so the selector keeps its reference cache; an inline one returned a fresh array each render and rebuilt the board every second.
  const hideAutomationRunThreads = !settings.showAutomationRunThreads;
  const selectDisplayThreads = useMemo(
    () => createSidebarDisplayThreadsSelector({ hideAutomationRunThreads }),
    [hideAutomationRunThreads],
  );
  const threads = useStore(selectDisplayThreads);
  const allProjects = useStore((state) => state.projects);
  const threadsHydrated = useStore((state) => state.threadsHydrated);
  const selectLastActivityTimestamps = useMemo(() => createLastActivityTimestampSelector(), []);
  const lastActivityTimestampMsByThreadId = useStore(selectLastActivityTimestamps);
  const homeDir = useWorkspacePathsStore((state) => state.homeDir);
  const chatWorkspaceRoot = useWorkspacePathsStore((state) => state.chatWorkspaceRoot);
  const studioWorkspaceRoot = useWorkspacePathsStore((state) => state.studioWorkspaceRoot);
  const groupsWorkspaceRoot = useWorkspacePathsStore((state) => state.groupsWorkspaceRoot);
  const projectSortOrder = settings.sidebarProjectSortOrder;
  const kanbanViewMode = useKanbanUiStore((state) => state.kanbanViewMode);
  const kanbanNeedsReviewFilter = useKanbanUiStore((state) => state.kanbanNeedsReviewFilter);
  const hasRevealedReviewFold = useKanbanUiStore((state) => state.hasRevealedReviewFold);

  const { projects, projectIdAliases } = useMemo(() => {
    const chatContainers = allProjects.filter((project) =>
      isHomeChatContainerProject(project, { homeDir, chatWorkspaceRoot }),
    );
    const otherProjects = allProjects.filter(
      (project) =>
        !isHomeChatContainerProject(project, { homeDir, chatWorkspaceRoot }) &&
        !isGroupContainerProject(project, {
          homeDir,
          chatWorkspaceRoot,
          studioWorkspaceRoot,
          groupsWorkspaceRoot,
        }),
    );
    const canonicalContainer =
      chatContainers.find((project) => project.kind === "chat") ?? chatContainers[0] ?? null;
    const aliases: Record<string, ProjectId> = {};
    for (const container of chatContainers) {
      if (canonicalContainer && container.id !== canonicalContainer.id) {
        aliases[container.id] = canonicalContainer.id;
      }
    }
    return {
      projects: [
        ...sortProjectsForSidebar(otherProjects, threads, projectSortOrder),
        ...(canonicalContainer
          ? [{ id: canonicalContainer.id, kind: canonicalContainer.kind, name: "Chats" }]
          : []),
      ],
      projectIdAliases: aliases,
    };
  }, [
    allProjects,
    chatWorkspaceRoot,
    groupsWorkspaceRoot,
    homeDir,
    projectSortOrder,
    studioWorkspaceRoot,
    threads,
  ]);
  const draftsByThreadId = useComposerDraftStore((state) => state.draftsByThreadId);
  const draftThreadsByThreadId = useComposerDraftStore((state) => state.draftThreadsByThreadId);
  const draftOrderByProjectId = useKanbanUiStore((state) => state.draftOrderByProjectId);
  const optimisticDispatchByThreadId = useKanbanUiStore(
    (state) => state.optimisticDispatchByThreadId,
  );
  const terminalStateByThreadId = useTerminalStateStore((state) => state.terminalStateByThreadId);

  const terminalEntryThreadIds = useMemo(() => {
    const ids = new Set<string>();
    for (const [threadId, terminalState] of Object.entries(terminalStateByThreadId)) {
      if (terminalState.entryPoint === "terminal") {
        ids.add(threadId);
      }
    }
    return ids;
  }, [terminalStateByThreadId]);

  useEffect(() => {
    if (!threadsHydrated) {
      return;
    }
    const knownProjectIds = new Set<string>(allProjects.map((project) => project.id));
    const kanbanUi = useKanbanUiStore.getState();
    for (const projectId of Object.keys(kanbanUi.draftOrderByProjectId)) {
      if (!knownProjectIds.has(projectId)) {
        kanbanUi.clearDraftOrder(projectId);
      }
    }
  }, [allProjects, threadsHydrated]);

  useEffect(() => {
    const entries = Object.entries(optimisticDispatchByThreadId);
    if (entries.length === 0) {
      return;
    }
    const kanbanUi = useKanbanUiStore.getState();
    const threadById = new Map(threads.map((candidate) => [candidate.id as string, candidate]));
    for (const [threadId, entry] of entries) {
      const thread = threadById.get(threadId);
      if (!thread) {
        continue;
      }
      const outcome = resolveOptimisticDispatchOutcome(entry, thread);
      if (outcome === "pending") {
        continue;
      }
      kanbanUi.clearOptimisticDispatch(threadId);
      if (outcome === "failed") {
        toastManager.add({
          type: "error",
          title: "Task didn't start",
          description: thread.session?.lastError ?? `${entry.title} was moved back to Draft.`,
        });
      }
    }
  }, [optimisticDispatchByThreadId, threads]);

  // Keyed on a boolean so new entries don't reset the interval and stretch older deadlines; the interval reads threads through a ref.
  const threadsRef = useRef(threads);
  useEffect(() => {
    threadsRef.current = threads;
  }, [threads]);
  const hasOptimisticDispatches = Object.keys(optimisticDispatchByThreadId).length > 0;
  useEffect(() => {
    if (!hasOptimisticDispatches) {
      return;
    }
    const intervalId = window.setInterval(() => {
      const expired = useKanbanUiStore
        .getState()
        .expireOptimisticDispatches(Date.now() - OPTIMISTIC_DISPATCH_TIMEOUT_MS);
      const threadById = new Map(
        threadsRef.current.map((candidate) => [candidate.id as string, candidate]),
      );
      for (const [threadId, entry] of expired) {
        const thread = threadById.get(threadId);
        if (!shouldToastForExpiredDispatch(thread)) {
          continue;
        }
        toastManager.add({
          type: "error",
          title: "Task didn't start",
          description: `${entry.title} was moved back to Draft.`,
        });
      }
    }, OPTIMISTIC_DISPATCH_EXPIRY_CHECK_MS);
    return () => window.clearInterval(intervalId);
  }, [hasOptimisticDispatches]);

  const computedComposerDraftByThreadId = useMemo(() => {
    const snapshots: Record<string, KanbanComposerDraftSnapshot> = {};
    for (const [threadId, draft] of Object.entries(draftsByThreadId)) {
      const snapshot = buildKanbanComposerDraftSnapshot(draft);
      if (snapshot && (snapshot.prompt.trim().length > 0 || snapshot.hasAttachments)) {
        snapshots[threadId] = snapshot;
      }
    }
    return snapshots;
  }, [draftsByThreadId]);
  const composerDraftByThreadId = useStableValue(
    computedComposerDraftByThreadId,
    areKanbanComposerDraftSnapshotsEqual,
  );

  const draftThreads = useMemo(() => {
    const snapshots: KanbanDraftThreadSnapshot[] = [];
    for (const [threadId, draftThread] of Object.entries(draftThreadsByThreadId)) {
      if (draftThread.promotedTo || draftThread.isTemporary || draftThread.entryPoint !== "chat") {
        continue;
      }
      snapshots.push({
        threadId: threadId as ThreadId,
        projectId: draftThread.projectId,
        createdAt: draftThread.createdAt,
        branch: draftThread.branch,
        envMode: draftThread.envMode,
        worktreePath: draftThread.worktreePath,
      });
    }
    return snapshots;
  }, [draftThreadsByThreadId]);

  const hasAttentionCandidate = threads.some((thread) =>
    hasKanbanAttentionCandidate(thread, lastActivityTimestampMsByThreadId[thread.id]),
  );
  const nowMs = useNowMs(kanbanViewMode === "v2" && hasAttentionCandidate);

  const projectCwdById = useMemo(
    () => new Map(allProjects.map((project) => [project.id, project.cwd] as const)),
    [allProjects],
  );
  const needsReviewSeedThreads = useMemo(
    () =>
      kanbanViewMode === "v2"
        ? threads.filter((t) => t.worktreePath !== null && t.lastKnownPr?.state === "open")
        : [],
    [kanbanViewMode, threads],
  );
  const needsReviewPrLookup = useThreadPullRequests({
    threads: needsReviewSeedThreads,
    projectCwdById,
    requireLiveStatus: true,
  });
  const needsReviewByThreadId = useMemo(() => {
    const map: Record<string, boolean> = {};
    for (const thread of threads) {
      if (thread.worktreePath === null) {
        continue;
      }
      const livePr = needsReviewPrLookup.get(thread.id);
      if (livePr?.state === "open") {
        map[thread.id] = true;
      }
    }
    return map;
  }, [needsReviewPrLookup, threads]);

  const board = useMemo(
    () =>
      buildKanbanBoard(
        {
          projects,
          threads,
          draftThreads,
          composerDraftByThreadId,
          draftOrderByProjectId,
          projectIdAliases,
          terminalEntryThreadIds,
          optimisticDispatchByThreadId,
        },
        kanbanViewMode === "v2"
          ? {
              now: nowMs,
              needsReviewByThreadId,
              isNeedsReviewActive: kanbanNeedsReviewFilter,
              uncapped: hasRevealedReviewFold,
              lastActivityTimestampMsByThreadId,
            }
          : undefined,
      ),
    [
      projects,
      threads,
      draftThreads,
      composerDraftByThreadId,
      draftOrderByProjectId,
      projectIdAliases,
      terminalEntryThreadIds,
      optimisticDispatchByThreadId,
      kanbanViewMode,
      nowMs,
      needsReviewByThreadId,
      kanbanNeedsReviewFilter,
      hasRevealedReviewFold,
      lastActivityTimestampMsByThreadId,
    ],
  );
  return board;
}
