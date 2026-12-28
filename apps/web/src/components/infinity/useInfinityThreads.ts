import type { ProjectId, ProviderKind, ThreadId } from "@synara/contracts";
import { isAgentCreatedChildThread } from "@synara/shared/threadHierarchy";
import { useEffect, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";

import { useComposerDraftStore } from "~/composerDraftStore";
import { useDismissedThreadStatusKeys } from "~/hooks/useDismissedThreadStatusKeys";
import { useStableValue } from "~/hooks/useStableValue";
import { useThrottledStreamingValue } from "~/hooks/useThrottledStreamingValue";
import { LRUCache } from "~/lib/lruCache";
import { registerIdleCacheReclaimer } from "~/lib/rendererIdleCacheRegistry";
import { isHomeChatContainerProject } from "~/lib/chatProjects";
import { isGroupContainerProject } from "~/lib/groupProjects";
import { useTranslation } from "~/i18n";
import { useInfinityStore } from "~/infinityStore";
import { useStore, type AppState } from "~/store";
import { arraysShallowEqual } from "~/storeNormalization";
import { createProjectSelector } from "~/storeSelectors";
import type { ChatMessage, Project, SidebarThreadSummary } from "~/types";
import { useWorkspacePathsStore } from "~/workspacePathsStore";
import type { ChatHeaderProjectCrumbData } from "../chat/ChatHeader";
import {
  resolveThreadProjectLabel,
  resolveThreadStatusPill,
  sortThreadsForSidebar,
  type ThreadStatusPill,
} from "../Sidebar.logic";
import { readSidebarUiStateSnapshot } from "../Sidebar.uiState";
import { resolveActivityPriorityTier } from "../SidebarActivityView.logic";

export type InfinityPaneThread =
  | {
      readonly kind: "thread" | "draft";
      readonly title: string;
      readonly provider: ProviderKind | null;
      readonly projectId: ProjectId;
    }
  | { readonly kind: "missing" };

const MISSING: InfinityPaneThread = { kind: "missing" };

/** A pane's thread as the chrome names it: saved thread, unsent draft, or gone. */
export function useInfinityPaneThread(threadId: ThreadId): InfinityPaneThread {
  const { t } = useTranslation();
  const shell = useStore((state) => state.threadShellById?.[threadId] ?? null);
  const draftThread = useComposerDraftStore(
    (state) => state.draftThreadsByThreadId[threadId] ?? null,
  );
  const draftProvider = useComposerDraftStore((state) => {
    const draft = state.draftsByThreadId[threadId];
    const instanceId = draft?.activeProvider ?? null;
    return instanceId ? (draft?.modelSelectionByProvider[instanceId]?.provider ?? null) : null;
  });
  if (shell) {
    return {
      kind: "thread",
      title: shell.title,
      provider: shell.modelSelection.provider,
      projectId: shell.projectId,
    };
  }
  if (draftThread) {
    return {
      kind: "draft",
      title: t("workspace:sections_newChat"),
      provider: draftProvider,
      projectId: draftThread.projectId,
    };
  }
  return MISSING;
}

// Streaming edits usually leave the entire shell and sidebar indexes unchanged.
export function createInfinityListSelector<
  K extends "threadShellById" | "sidebarThreadSummaryById",
  T,
>(key: K, select: (source: AppState[K]) => T[]) {
  let previous: AppState[K] | null = null;
  let result: T[] = [];
  return (state: AppState) => {
    const source = state[key];
    if (source !== previous) {
      const next = select(source);
      if (!arraysShallowEqual(result, next)) result = next;
      previous = source;
    }
    return result;
  };
}

/**
 * The threads (of those given) that no longer exist: neither a saved thread (archived ones
 * included) nor an unsent draft. Empty until the server's threads have arrived.
 */
export function useInfinityMissingThreadIds(threadIds: readonly ThreadId[]): readonly ThreadId[] {
  const threadsHydrated = useStore((state) => state.threadsHydrated);
  const withoutShellSelector = useMemo(
    () =>
      createInfinityListSelector("threadShellById", (shells) =>
        threadIds.filter((threadId) => shells?.[threadId] === undefined),
      ),
    [threadIds],
  );
  const withoutShell = useStore(withoutShellSelector);
  const withoutDraft = useComposerDraftStore(
    useShallow((state) =>
      withoutShell.filter((threadId) => state.draftThreadsByThreadId[threadId] === undefined),
    ),
  );
  return threadsHydrated ? withoutDraft : NO_THREAD_IDS;
}

const NO_THREAD_IDS: readonly ThreadId[] = [];

export interface InfinityPaneLanding {
  /** A home chat or group container: "What should we work on?" over "Work in a project". */
  readonly container: boolean;
  /** The project an unsent draft would work in, as the empty landing names it. */
  readonly projectName: string | null;
}

/**
 * How an empty (unsent draft) chat's landing names its place, the way ChatView's empty landing
 * does: a home chat or group container asks what to work on; a project draft names the project.
 */
export function useInfinityPaneLanding(projectId: ProjectId | null): InfinityPaneLanding {
  const project = useStore(useMemo(() => createProjectSelector(projectId), [projectId])) ?? null;
  return resolvePaneLanding(project, useWorkspaceRoots());
}

function useWorkspaceRoots() {
  const homeDir = useWorkspacePathsStore((state) => state.homeDir);
  const chatWorkspaceRoot = useWorkspacePathsStore((state) => state.chatWorkspaceRoot);
  const studioWorkspaceRoot = useWorkspacePathsStore((state) => state.studioWorkspaceRoot);
  const groupsWorkspaceRoot = useWorkspacePathsStore((state) => state.groupsWorkspaceRoot);
  return useMemo(
    () => ({ homeDir, chatWorkspaceRoot, studioWorkspaceRoot, groupsWorkspaceRoot }),
    [chatWorkspaceRoot, groupsWorkspaceRoot, homeDir, studioWorkspaceRoot],
  );
}

/**
 * The project a pane's chat names before its title, the way a chat's header does: a project
 * (not a home chat or group container) by its sidebar label.
 */
export function useInfinityPaneProjectCrumb(
  projectId: ProjectId | null,
): ChatHeaderProjectCrumbData | null {
  const project = useStore(useMemo(() => createProjectSelector(projectId), [projectId])) ?? null;
  const roots = useWorkspaceRoots();
  return useMemo(() => {
    if (!project || project.kind !== "project") return null;
    if (resolvePaneLanding(project, roots).container) return null;
    return {
      name: resolveThreadProjectLabel(project),
      cwd: project.cwd,
      appearance: project.appearance ?? null,
    };
  }, [project, roots]);
}

function resolvePaneLanding(
  project: Project | null,
  roots: {
    homeDir: string | null;
    chatWorkspaceRoot: string | null;
    studioWorkspaceRoot: string | null;
    groupsWorkspaceRoot: string | null;
  },
): InfinityPaneLanding {
  const { homeDir, chatWorkspaceRoot, studioWorkspaceRoot, groupsWorkspaceRoot } = roots;
  const homeContainer = isHomeChatContainerProject(project, { homeDir, chatWorkspaceRoot });
  const groupContainer = isGroupContainerProject(project, {
    homeDir,
    chatWorkspaceRoot,
    studioWorkspaceRoot,
    groupsWorkspaceRoot,
  });
  return {
    container: Boolean(homeDir) && (homeContainer || groupContainer),
    projectName: (homeContainer ? project?.folderName : project?.name) ?? null,
  };
}

/** The sidebar's pill: a status the user dismissed there stays dismissed here. */
function statusPillFor(
  summary: SidebarThreadSummary | undefined,
  dismissedStatusKey: string | undefined,
): ThreadStatusPill | null {
  return summary
    ? resolveThreadStatusPill({
        thread: dismissedStatusKey ? { ...summary, dismissedStatusKey } : summary,
        hasPendingApprovals: summary.hasPendingApprovals,
        hasPendingUserInput: summary.hasPendingUserInput,
      })
    : null;
}

/** The sidebar's status pill for each thread, in order (null where it shows none). */
export function useInfinityStatusPills(
  threadIds: readonly ThreadId[],
): (ThreadStatusPill | null)[] {
  const dismissed = useDismissedThreadStatusKeys();
  const ids = useStableValue(threadIds, arraysShallowEqual<ThreadId>);
  const selector = useMemo(
    () =>
      createInfinityListSelector("sidebarThreadSummaryById", (summaries) =>
        ids.map((threadId) => summaries[threadId]),
      ),
    [ids],
  );
  const summaries = useStore(selector);
  return useMemo(
    () => summaries.map((summary, index) => statusPillFor(summary, dismissed[ids[index]!])),
    [dismissed, ids, summaries],
  );
}

export function useInfinityStatusPill(threadId: ThreadId): ThreadStatusPill | null {
  const dismissed = useDismissedThreadStatusKeys()[threadId];
  return statusPillFor(
    useStore((state) => state.sidebarThreadSummaryById[threadId]),
    dismissed,
  );
}

/** The status's text colour alone: a pane re-renders when it changes, not on every summary. */
export function useInfinityStatusColorClass(threadId: ThreadId): string | null {
  const dismissed = useDismissedThreadStatusKeys()[threadId];
  return useStore(
    (state) =>
      statusPillFor(state.sidebarThreadSummaryById[threadId], dismissed)?.colorClass ?? null,
  );
}

/** A thread's pill now, outside React (key handlers, menus). */
export function readInfinityStatusPill(threadId: ThreadId): ThreadStatusPill | null {
  return statusPillFor(
    useStore.getState().sidebarThreadSummaryById[threadId],
    readSidebarUiStateSnapshot().dismissedThreadStatusKeyByThreadId[threadId],
  );
}

/**
 * The sidebar's "needs attention" (what ⌘⌥A cycles through there): waiting on the user (an
 * approval, an answer, a plan to review) or work not seen yet. Snoozed chats never do.
 */
function needsAttention(
  summary: SidebarThreadSummary | undefined,
  pill: ThreadStatusPill | null,
): boolean {
  if (!summary || summary.archivedAt != null || summary.snoozedUntil != null) return false;
  const tier = resolveActivityPriorityTier(pill);
  return tier === "waiting" || tier === "unread";
}

export function readInfinityNeedsAttention(threadId: ThreadId): boolean {
  return needsAttention(
    useStore.getState().sidebarThreadSummaryById[threadId],
    readInfinityStatusPill(threadId),
  );
}

const NO_ATTENTION: ReadonlySet<ThreadId> = new Set();

/** Of the threads given, those that need attention (the sidebar's rules), kept up to date. */
export function useInfinityAttentionThreadIds(
  threadIds: readonly ThreadId[],
): ReadonlySet<ThreadId> {
  const dismissed = useDismissedThreadStatusKeys();
  const selector = useMemo(
    () =>
      createInfinityListSelector("sidebarThreadSummaryById", (summaries) =>
        threadIds.filter((threadId) => {
          const summary = summaries[threadId];
          return needsAttention(summary, statusPillFor(summary, dismissed[threadId]));
        }),
      ),
    [dismissed, threadIds],
  );
  const ids = useStore(selector);
  return useMemo(() => (ids.length === 0 ? NO_ATTENTION : new Set(ids)), [ids]);
}

/**
 * The thread a child hangs under on the canvas: a provider subagent's parent, or the thread
 * whose agent created it through Synara's tools (the sidebar's nesting rule).
 */
export function infinityParentThreadId(
  summary: Pick<
    SidebarThreadSummary,
    "id" | "parentThreadId" | "creationSource" | "sourceThreadId"
  >,
): ThreadId | null {
  if (summary.parentThreadId) return summary.parentThreadId;
  return isAgentCreatedChildThread(summary) ? (summary.sourceThreadId ?? null) : null;
}

/**
 * How many children each parent has working, counted once per change of the summaries (every
 * pane reads its own count from the same result).
 */
let workingChildCountsSource: Record<string, SidebarThreadSummary> | null = null;
let workingChildCounts: ReadonlyMap<string, number> = new Map();
function workingChildCountsOf(
  summaries: Record<string, SidebarThreadSummary>,
): ReadonlyMap<string, number> {
  if (summaries === workingChildCountsSource) return workingChildCounts;
  const counts = new Map<string, number>();
  for (const summary of Object.values(summaries)) {
    const parentThreadId = infinityParentThreadId(summary);
    if (!parentThreadId || summary.archivedAt != null) continue;
    if (resolveActivityPriorityTier(statusPillFor(summary, undefined)) !== "working") continue;
    counts.set(parentThreadId, (counts.get(parentThreadId) ?? 0) + 1);
  }
  workingChildCountsSource = summaries;
  workingChildCounts = counts;
  return counts;
}

/** How many of a thread's children (agent-created threads) are working right now. */
export function useInfinityWorkingChildCount(threadId: ThreadId): number {
  return useStore(
    (state) => workingChildCountsOf(state.sidebarThreadSummaryById).get(threadId) ?? 0,
  );
}

/** Tidy up "By status": 0 needs attention, 1 working, 2 idle (no status), 3 done. */
function statusRankOf(threadId: ThreadId): number {
  const pill = readInfinityStatusPill(threadId);
  if (!pill) return 2;
  if (pill.label === "Completed") return 3;
  return resolveActivityPriorityTier(pill) === "working" ? 1 : 0;
}

/** What Tidy up sorts by, read now: each thread's status rank, and the most recent first. */
export function readInfinityTidyInput(threadIds: readonly ThreadId[]): {
  statusRank: (threadId: ThreadId) => number;
  recentThreadIds: readonly ThreadId[];
} {
  const summaries = useStore.getState().sidebarThreadSummaryById;
  const known = threadIds.flatMap((threadId) => {
    const summary = summaries[threadId];
    return summary ? [summary] : [];
  });
  return {
    statusRank: statusRankOf,
    recentThreadIds: sortThreadsForSidebar(known, "updated_at", { attentionFirst: false }).map(
      (summary) => summary.id,
    ),
  };
}

/** How many of the newest messages the copy shows (the rest would be clipped anyway). */
const STATIC_MESSAGE_LIMIT = 4;
/** Long replies are cut here: the copy shows their head, clamped to a few lines. */
const PREVIEW_TEXT_LIMIT = 600;

/** A reply's head as plain text: markdown marks and runs of whitespace dropped. */
function previewText(text: string): string {
  const preview = text
    .slice(0, PREVIEW_TEXT_LIMIT * 2)
    .replace(/```[\s\S]*?(```|$)/g, " ")
    .replace(/[#>*_`~]+/g, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, PREVIEW_TEXT_LIMIT);
  // A slice can keep a multi-megabyte backing string alive after the transcript is evicted.
  return text.length > PREVIEW_TEXT_LIMIT * 4 ? preview.split("").join("") : preview;
}

export interface InfinityRecentMessage {
  readonly id: string;
  readonly role: "user" | "assistant";
  readonly text: string;
}

const NO_RECENT_MESSAGES: readonly InfinityRecentMessage[] = [];
const NO_CHAT_MESSAGES: readonly ChatMessage[] = [];

// A thread's messages are freed when its chat stops being live (zooming out, panning away),
// so the last messages a live pane showed are kept here for its static copy. Session-only,
// by design: transcript text stays out of the persisted layout. The least recently used
// threads are forgotten past the cap, and a thread's entry goes with its last pane.
const REMEMBERED_MESSAGE_THREAD_CAP = 200;
const rememberedMessages = new LRUCache<readonly InfinityRecentMessage[]>(
  REMEMBERED_MESSAGE_THREAD_CAP,
  Number.POSITIVE_INFINITY,
);

registerIdleCacheReclaimer(() => {
  const activeIds = new Set<string>();
  for (const desktop of useInfinityStore.getState().desktops) {
    for (const pane of desktop.panes) activeIds.add(pane.threadId);
  }
  for (const threadId of rememberedMessages.keys()) {
    if (!activeIds.has(threadId)) rememberedMessages.delete(threadId);
  }
});

function recentMessages(
  ids: readonly string[] | undefined,
  messages: Record<string, ChatMessage> | undefined,
): readonly ChatMessage[] {
  if (!ids || !messages) return NO_CHAT_MESSAGES;
  const recent: ChatMessage[] = [];
  for (let index = ids.length - 1; index >= 0 && recent.length < STATIC_MESSAGE_LIMIT; index -= 1) {
    const message = messages[ids[index]!];
    if (message && message.role !== "system" && message.text.trim().length > 0)
      recent.unshift(message);
  }
  return recent.length === 0 ? NO_CHAT_MESSAGES : recent;
}

function toPreview(message: ChatMessage): InfinityRecentMessage {
  return {
    id: message.id,
    role: message.role === "user" ? "user" : "assistant",
    text: previewText(message.text),
  };
}

export function rememberInfinityRecentMessages(threadId: ThreadId): void {
  const state = useStore.getState();
  if (
    state.deletedThreadIdsById?.[threadId] !== undefined ||
    !useInfinityStore
      .getState()
      .desktops.some((desktop) => desktop.panes.some((pane) => pane.threadId === threadId))
  ) {
    forgetInfinityRememberedMessages(threadId);
    return;
  }
  const recent = recentMessages(
    state.messageIdsByThreadId?.[threadId],
    state.messageByThreadId?.[threadId],
  );
  if (recent.length > 0) rememberedMessages.set(threadId, recent.map(toPreview), 1);
}

/** Forgets a thread's remembered messages (its pane left the canvas for good). */
export function forgetInfinityRememberedMessages(threadId: ThreadId): void {
  rememberedMessages.delete(threadId);
}

/** Test hook: forgets every remembered message. */
export function resetInfinityRememberedMessages(): void {
  rememberedMessages.clear();
}

const STATIC_STREAMING_PREVIEW_INTERVAL_MS = 250;

/**
 * Short previews of the latest user and assistant messages, oldest first: from the loaded
 * transcript, else the ones last seen while the chat was live, else the sidebar's preview of
 * the newest reply. Reads the store only; it opens no stream.
 */
export function useInfinityRecentMessages(threadId: ThreadId): readonly InfinityRecentMessage[] {
  // React Compiler would cache the `rememberedMessages` read per thread and miss later writes.
  "use no memo";
  const loadedSelector = useMemo(() => {
    let prevIds: readonly string[] | undefined;
    let prevMessages: Record<string, ChatMessage> | undefined;
    let prevResult: readonly ChatMessage[] = NO_CHAT_MESSAGES;
    return (state: ReturnType<typeof useStore.getState>) => {
      const ids = state.messageIdsByThreadId?.[threadId];
      const messages = state.messageByThreadId?.[threadId];
      if (ids === prevIds && messages === prevMessages) return prevResult;
      prevIds = ids;
      prevMessages = messages;
      const next = recentMessages(ids, messages);
      if (!arraysShallowEqual(prevResult, next)) prevResult = next;
      return prevResult;
    };
  }, [threadId]);
  const loaded = useStore(loadedSelector);
  const isStreaming = loaded.length > 0 && loaded[loaded.length - 1]?.streaming === true;
  const throttledLoaded = useThrottledStreamingValue(
    loaded,
    isStreaming,
    STATIC_STREAMING_PREVIEW_INTERVAL_MS,
  );
  const latestReply = useStore(
    (state) => state.sidebarThreadSummaryById[threadId]?.latestReplyPreview ?? "",
  );
  const recent = useMemo<readonly InfinityRecentMessage[]>(
    () => (throttledLoaded.length === 0 ? NO_RECENT_MESSAGES : throttledLoaded.map(toPreview)),
    [throttledLoaded],
  );
  useEffect(() => {
    if (recent.length > 0) rememberedMessages.set(threadId, recent, 1);
  }, [recent, threadId]);
  if (recent.length > 0) return recent;
  const remembered = rememberedMessages.get(threadId);
  if (remembered) return remembered;
  return latestReply
    ? [{ id: `${threadId}:latest-reply`, role: "assistant", text: previewText(latestReply) }]
    : NO_RECENT_MESSAGES;
}
