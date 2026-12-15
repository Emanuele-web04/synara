import type {
  ProjectId,
  ProviderInstanceId,
  ProviderKind,
  ThreadEnvironmentMode,
  ThreadId,
} from "@synara/contracts";
import { buildPromptThreadTitleFallback } from "@synara/shared/chatThreads";
import {
  deriveKanbanAttention as deriveKanbanAttentionShared,
  deriveKanbanColumnV2 as deriveKanbanColumnV2Shared,
  hasKanbanLiveWork as hasKanbanLiveWorkShared,
  type KanbanAttentionFlag,
  type KanbanColumnV2Key,
  type KanbanThreadDerivationInput,
} from "@synara/shared/kanban";
import { isPendingThreadWorktree } from "@synara/shared/threadEnvironment";
import { composerDraftHasAttachments } from "../../composerDraftDomain";
import type { ComposerThreadDraftState } from "../../composerDraftStore";
import {
  canSessionAnswerPendingRequests,
  deriveActiveWorkStartedAt,
  hasLiveLatestTurn,
} from "../../session-logic";
import type { Project, SidebarThreadSummary } from "../../types";

export type KanbanColumnKey = KanbanClassicColumnKey | "awaitingYou";

export type KanbanClassicColumnKey = "draft" | "inProgress" | "done";

export const KANBAN_FALLBACK_DRAFT_TITLE = "New thread";

export interface KanbanComposerDraftSnapshot {
  prompt: string;
  hasAttachments: boolean;
  providerInstanceId: ProviderInstanceId | null;
  provider: ProviderKind | null;
}

type KanbanComposerDraftSource = Pick<
  ComposerThreadDraftState,
  | "prompt"
  | "files"
  | "images"
  | "persistedAttachments"
  | "terminalContexts"
  | "assistantSelections"
  | "fileComments"
  | "pastedTexts"
  | "activeProvider"
  | "modelSelectionByProvider"
> &
  Partial<Pick<ComposerThreadDraftState, "browserAnnotations">>;

export function buildKanbanComposerDraftSnapshot(
  draft: KanbanComposerDraftSource | null | undefined,
): KanbanComposerDraftSnapshot | null {
  if (!draft) {
    return null;
  }
  return {
    prompt: draft.prompt,
    hasAttachments:
      composerDraftHasAttachments(draft) ||
      draft.pastedTexts.some((pasted) => pasted.text.trim().length > 0),
    providerInstanceId: draft.activeProvider,
    provider: draft.activeProvider
      ? (draft.modelSelectionByProvider[draft.activeProvider]?.provider ?? null)
      : null,
  };
}

export interface KanbanOptimisticDispatchSnapshot {
  projectId: ProjectId;
  title: string;
  provider: ProviderKind | null;
  providerInstanceId: ProviderInstanceId | null;
  baselineTurnId: string | null;
  droppedAtMs: number;
}

export function areKanbanComposerDraftSnapshotsEqual(
  left: Readonly<Record<string, KanbanComposerDraftSnapshot>>,
  right: Readonly<Record<string, KanbanComposerDraftSnapshot>>,
): boolean {
  const leftKeys = Object.keys(left);
  if (leftKeys.length !== Object.keys(right).length) {
    return false;
  }
  for (const key of leftKeys) {
    const leftSnapshot = left[key];
    const rightSnapshot = right[key];
    if (
      !leftSnapshot ||
      !rightSnapshot ||
      leftSnapshot.prompt !== rightSnapshot.prompt ||
      leftSnapshot.hasAttachments !== rightSnapshot.hasAttachments ||
      leftSnapshot.providerInstanceId !== rightSnapshot.providerInstanceId ||
      leftSnapshot.provider !== rightSnapshot.provider
    ) {
      return false;
    }
  }
  return true;
}

export interface KanbanDraftThreadSnapshot {
  threadId: ThreadId;
  projectId: ProjectId;
  createdAt: string;
  branch: string | null;
  envMode?: ThreadEnvironmentMode | null;
  worktreePath?: string | null;
}

export interface KanbanCard {
  cardId: string;
  threadId: ThreadId;
  projectId: ProjectId;
  column: KanbanColumnKey;
  title: string;
  provider: ProviderKind | null;
  providerInstanceId: ProviderInstanceId | null;
  isTerminal: boolean;
  branch: string | null;
  envMode: ThreadEnvironmentMode | null;
  worktreePath: string | null;
  thread: SidebarThreadSummary | null;
  draftPrompt: string;
  draftHasAttachments: boolean;
  sortTimestamp: number;
  timestamp: string | null;
  activeWorkStartedAt: string | null;
  isOptimisticDispatch: boolean;
  attention?: KanbanAttentionFlag[] | undefined;
  needsReview?: boolean | undefined;
}

export interface KanbanProjectBoard {
  projectId: ProjectId;
  projectName: string;
  projectKind: Project["kind"];
  draft: KanbanCard[];
  inProgress: KanbanCard[];
  awaitingYou: KanbanCard[];
  done: KanbanCard[];
  totalCount: number;
  hiddenCount: number;
}

export interface KanbanBoard {
  projects: KanbanProjectBoard[];
  totalCount: number;
}

export interface KanbanV2BuildOptions {
  now: number;
  needsReviewByThreadId?: Readonly<Record<string, boolean | undefined>>;
  isNeedsReviewActive?: boolean;
  uncapped?: boolean;
  lastActivityTimestampMsByThreadId?: Readonly<Record<string, number | null>>;
}

export interface BuildKanbanBoardInput {
  projects: readonly Pick<Project, "id" | "kind" | "name">[];
  threads: readonly SidebarThreadSummary[];
  draftThreads: readonly KanbanDraftThreadSnapshot[];
  composerDraftByThreadId: Readonly<Record<string, KanbanComposerDraftSnapshot | undefined>>;
  draftOrderByProjectId: Readonly<Record<string, readonly string[] | undefined>>;
  projectIdAliases?: Readonly<Record<string, ProjectId | undefined>>;
  terminalEntryThreadIds?: ReadonlySet<string>;
  optimisticDispatchByThreadId?: Readonly<
    Record<string, KanbanOptimisticDispatchSnapshot | undefined>
  >;
}

export function kanbanThreadCardId(threadId: ThreadId): string {
  return `thread:${threadId}`;
}

export function kanbanDraftCardId(threadId: ThreadId): string {
  return `draft:${threadId}`;
}

export function isKanbanDraftOnlyCard(
  card: Pick<KanbanCard, "cardId" | "threadId" | "column">,
): boolean {
  return card.column === "draft" && card.cardId === kanbanDraftCardId(card.threadId);
}

function toSortableTimestamp(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Status is purely derived from runtime state — kanban columns never override it.
 * Mirrors the sidebar status pill: approvals/input/live work and active sessions
 * count as In Progress; a thread that never ran a turn is a Draft; settled
 * threads land in Done.
 */
export function deriveKanbanColumn(thread: SidebarThreadSummary): KanbanClassicColumnKey {
  const hasActionablePendingRequests =
    (thread.hasPendingApprovals || thread.hasPendingUserInput) &&
    canSessionAnswerPendingRequests(thread.session);
  if (hasActionablePendingRequests || thread.hasLiveTailWork) {
    return "inProgress";
  }
  if (thread.latestTurn?.state === "running") {
    return "inProgress";
  }
  if (hasLiveLatestTurn(thread.latestTurn, thread.session)) {
    return "inProgress";
  }
  if (thread.session?.status === "connecting") {
    return "inProgress";
  }
  if (thread.session?.status === "running" && thread.latestTurn === null) {
    return "inProgress";
  }
  if (thread.latestTurn === null) {
    return "draft";
  }
  return "done";
}

function toKanbanThreadDerivationInput(
  thread: SidebarThreadSummary,
  lastActivityTimestampMs?: number | null,
): KanbanThreadDerivationInput {
  return {
    latestTurn: thread.latestTurn
      ? {
          state: thread.latestTurn.state,
          startedAt: thread.latestTurn.startedAt,
          completedAt: thread.latestTurn.completedAt,
        }
      : null,
    session: thread.session
      ? {
          status: thread.session.orchestrationStatus,
          updatedAt: thread.session.updatedAt,
          lastError: thread.session.lastError ?? null,
        }
      : null,
    threadUpdatedAt: thread.updatedAt ?? null,
    // SidebarThreadSummary.updatedAt freezes on the streaming hot path, so also feed the durable last-activity stamp.
    lastActivityTimestampMs: lastActivityTimestampMs ?? null,
    hasPendingApprovals: thread.hasPendingApprovals,
    hasPendingUserInput: thread.hasPendingUserInput,
    hasLiveTailWork: thread.hasLiveTailWork,
  };
}

export function hasKanbanAttentionCandidate(
  thread: SidebarThreadSummary,
  lastActivityTimestampMs?: number | null,
): boolean {
  return hasKanbanLiveWorkShared(toKanbanThreadDerivationInput(thread, lastActivityTimestampMs));
}

export function refineAttentionFlagsForLivePr(
  attentionFlags: readonly KanbanAttentionFlag[] | undefined,
  livePrState: "open" | "closed" | "merged" | null | undefined,
): KanbanAttentionFlag[] {
  if (!attentionFlags || attentionFlags.length === 0) {
    return [];
  }
  if (livePrState === undefined) {
    return [...attentionFlags];
  }
  const liveNeedsReview = livePrState === "open";
  return attentionFlags.filter((flag) => flag !== "needs-review" || liveNeedsReview);
}

export function deriveKanbanColumnV2(
  thread: SidebarThreadSummary,
  now: number,
  lastActivityTimestampMs?: number | null,
): KanbanColumnV2Key {
  return deriveKanbanColumnV2Shared(
    toKanbanThreadDerivationInput(thread, lastActivityTimestampMs),
    { now },
  );
}

export function deriveKanbanCardAttention(
  thread: SidebarThreadSummary,
  opts: {
    now: number;
    needsReview?: boolean;
    lastActivityTimestampMs?: number | null;
  },
): KanbanAttentionFlag[] {
  const input = toKanbanThreadDerivationInput(thread, opts.lastActivityTimestampMs);
  return deriveKanbanAttentionShared(input, {
    now: opts.now,
    needsReview: opts.needsReview ?? false,
  });
}

function resolveThreadCardTimestamp(
  thread: SidebarThreadSummary,
  column: KanbanColumnKey,
): string | null {
  if (column === "done" && thread.latestTurn?.completedAt) {
    return thread.latestTurn.completedAt;
  }
  if (column === "inProgress" || column === "awaitingYou") {
    const liveTimestamp = thread.latestTurn?.startedAt ?? thread.latestTurn?.requestedAt ?? null;
    if (liveTimestamp) {
      return liveTimestamp;
    }
  }
  return thread.latestUserMessageAt ?? thread.updatedAt ?? thread.createdAt ?? null;
}

function resolveComposerDraft(
  composerDraftByThreadId: BuildKanbanBoardInput["composerDraftByThreadId"],
  threadId: ThreadId,
): {
  prompt: string;
  hasAttachments: boolean;
  provider: ProviderKind | null;
  providerInstanceId: ProviderInstanceId | null;
} {
  const snapshot = composerDraftByThreadId[threadId];
  return {
    prompt: snapshot?.prompt.trim() ?? "",
    hasAttachments: snapshot?.hasAttachments ?? false,
    provider: snapshot?.provider ?? null,
    providerInstanceId: snapshot?.providerInstanceId ?? null,
  };
}

function buildThreadCard(
  thread: SidebarThreadSummary,
  composerDraftByThreadId: BuildKanbanBoardInput["composerDraftByThreadId"],
  isTerminal: boolean,
  v2?: KanbanV2BuildOptions,
): KanbanCard {
  const lastActivityTimestampMs = v2?.lastActivityTimestampMsByThreadId?.[thread.id] ?? null;
  const column = v2
    ? deriveKanbanColumnV2(thread, v2.now, lastActivityTimestampMs)
    : deriveKanbanColumn(thread);
  const composerDraft = resolveComposerDraft(composerDraftByThreadId, thread.id);
  const timestamp = resolveThreadCardTimestamp(thread, column);
  const threadProvider = isTerminal
    ? null
    : (thread.session?.provider ?? thread.modelSelection.provider);
  const attention = v2
    ? deriveKanbanCardAttention(thread, {
        now: v2.now,
        needsReview: v2.needsReviewByThreadId?.[thread.id] ?? false,
        lastActivityTimestampMs,
      })
    : null;
  const isAwaitingStuck = column === "awaitingYou" && attention?.includes("stuck") === true;
  const activeWorkStartedAt =
    column === "inProgress" || isAwaitingStuck
      ? deriveActiveWorkStartedAt(thread.latestTurn, thread.session, timestamp)
      : null;
  return {
    cardId: kanbanThreadCardId(thread.id),
    threadId: thread.id,
    projectId: thread.projectId,
    column,
    title: thread.title,
    provider:
      column === "draft" && composerDraft.provider ? composerDraft.provider : threadProvider,
    providerInstanceId:
      column === "draft" && composerDraft.providerInstanceId
        ? composerDraft.providerInstanceId
        : (thread.session?.providerInstanceId ?? thread.modelSelection.instanceId ?? null),
    isTerminal,
    branch: thread.branch,
    envMode: thread.envMode ?? null,
    worktreePath: thread.worktreePath,
    thread,
    draftPrompt: column === "draft" ? composerDraft.prompt : "",
    draftHasAttachments: column === "draft" ? composerDraft.hasAttachments : false,
    sortTimestamp: toSortableTimestamp(timestamp) ?? Number.NEGATIVE_INFINITY,
    timestamp,
    activeWorkStartedAt,
    isOptimisticDispatch: false,
    ...(v2
      ? {
          attention: attention ?? [],
          needsReview: v2.needsReviewByThreadId?.[thread.id] ?? false,
        }
      : {}),
  };
}

function buildUnsentPromptCard(
  thread: SidebarThreadSummary,
  composerDraftByThreadId: BuildKanbanBoardInput["composerDraftByThreadId"],
  isTerminal: boolean,
): KanbanCard | null {
  const composerDraft = resolveComposerDraft(composerDraftByThreadId, thread.id);
  if (composerDraft.prompt.length === 0 && !composerDraft.hasAttachments) {
    return null;
  }
  const titleSeed = composerDraft.prompt.length > 0 ? composerDraft.prompt : "Attached references";
  const threadProvider = isTerminal
    ? null
    : (thread.session?.provider ?? thread.modelSelection.provider);
  return {
    cardId: kanbanDraftCardId(thread.id),
    threadId: thread.id,
    projectId: thread.projectId,
    column: "draft",
    title: buildPromptThreadTitleFallback(titleSeed),
    provider: composerDraft.provider ?? threadProvider,
    providerInstanceId:
      composerDraft.providerInstanceId ??
      thread.session?.providerInstanceId ??
      thread.modelSelection.instanceId ??
      null,
    isTerminal,
    branch: thread.branch,
    envMode: thread.envMode ?? null,
    worktreePath: thread.worktreePath,
    thread,
    draftPrompt: composerDraft.prompt,
    draftHasAttachments: composerDraft.hasAttachments,
    sortTimestamp:
      toSortableTimestamp(thread.latestUserMessageAt ?? thread.updatedAt ?? thread.createdAt) ??
      Number.NEGATIVE_INFINITY,
    timestamp: thread.latestUserMessageAt ?? thread.updatedAt ?? thread.createdAt ?? null,
    activeWorkStartedAt: null,
    isOptimisticDispatch: false,
  };
}

function buildLocalDraftCard(
  draftThread: KanbanDraftThreadSnapshot,
  composerDraftByThreadId: BuildKanbanBoardInput["composerDraftByThreadId"],
): KanbanCard {
  const composerDraft = resolveComposerDraft(composerDraftByThreadId, draftThread.threadId);
  return {
    cardId: kanbanDraftCardId(draftThread.threadId),
    threadId: draftThread.threadId,
    projectId: draftThread.projectId,
    column: "draft",
    title:
      composerDraft.prompt.length > 0
        ? buildPromptThreadTitleFallback(composerDraft.prompt)
        : composerDraft.hasAttachments
          ? "Attached references"
          : KANBAN_FALLBACK_DRAFT_TITLE,
    provider: composerDraft.provider,
    providerInstanceId: composerDraft.providerInstanceId,
    isTerminal: false,
    branch: draftThread.branch,
    envMode: draftThread.envMode ?? null,
    worktreePath: draftThread.worktreePath ?? null,
    thread: null,
    draftPrompt: composerDraft.prompt,
    draftHasAttachments: composerDraft.hasAttachments,
    sortTimestamp: toSortableTimestamp(draftThread.createdAt) ?? Number.NEGATIVE_INFINITY,
    timestamp: draftThread.createdAt,
    activeWorkStartedAt: null,
    isOptimisticDispatch: false,
  };
}

function forceOptimisticInProgressCard(
  card: KanbanCard,
  entry: KanbanOptimisticDispatchSnapshot,
): KanbanCard {
  return {
    ...card,
    column: "inProgress",
    isOptimisticDispatch: true,
    title:
      card.title === KANBAN_FALLBACK_DRAFT_TITLE && entry.title.length > 0
        ? entry.title
        : card.title,
    draftPrompt: "",
    draftHasAttachments: false,
    provider: entry.provider ?? card.provider,
    providerInstanceId: entry.providerInstanceId ?? card.providerInstanceId,
    sortTimestamp: entry.droppedAtMs,
    timestamp: null,
    activeWorkStartedAt: new Date(entry.droppedAtMs).toISOString(),
  };
}

function buildSyntheticOptimisticCard(
  threadId: ThreadId,
  entry: KanbanOptimisticDispatchSnapshot,
): KanbanCard {
  return {
    cardId: kanbanThreadCardId(threadId),
    threadId,
    projectId: entry.projectId,
    column: "inProgress",
    title: entry.title,
    provider: entry.provider,
    providerInstanceId: entry.providerInstanceId,
    isTerminal: false,
    branch: null,
    envMode: null,
    worktreePath: null,
    thread: null,
    draftPrompt: "",
    draftHasAttachments: false,
    sortTimestamp: entry.droppedAtMs,
    timestamp: null,
    activeWorkStartedAt: new Date(entry.droppedAtMs).toISOString(),
    isOptimisticDispatch: true,
  };
}

export type KanbanOptimisticDispatchOutcome = "pending" | "settled" | "failed";

export function shouldToastForExpiredDispatch(thread: SidebarThreadSummary | undefined): boolean {
  return thread !== undefined && deriveKanbanColumn(thread) !== "inProgress";
}

export function resolveOptimisticDispatchOutcome(
  entry: Pick<KanbanOptimisticDispatchSnapshot, "baselineTurnId" | "droppedAtMs">,
  thread: SidebarThreadSummary,
): KanbanOptimisticDispatchOutcome {
  if ((thread.latestTurn?.turnId ?? null) !== entry.baselineTurnId) {
    return "settled";
  }
  // A "connecting" session is pre-init and must not settle the entry: provider init can still fail and the failed toast would be skipped.
  if (deriveKanbanColumn(thread) === "inProgress" && thread.session?.status !== "connecting") {
    return "settled";
  }
  // The timestamp guard counts only terminal states at or after the drop, so stale ones from an earlier run cannot revert a fresh dispatch.
  const sessionStatus = thread.session?.status;
  if (sessionStatus === "error" || sessionStatus === "closed") {
    const endedAtMs = Date.parse(thread.session?.updatedAt ?? "");
    if (Number.isFinite(endedAtMs) && endedAtMs >= entry.droppedAtMs) {
      return "failed";
    }
  }
  return "pending";
}

function compareByRecencyDesc(left: KanbanCard, right: KanbanCard): number {
  if (right.sortTimestamp !== left.sortTimestamp) {
    return right.sortTimestamp > left.sortTimestamp ? 1 : -1;
  }
  return right.cardId.localeCompare(left.cardId);
}

export function orderDraftCards(
  cards: readonly KanbanCard[],
  manualOrder: readonly string[] | undefined,
): KanbanCard[] {
  const recencySorted = cards.toSorted(compareByRecencyDesc);
  if (!manualOrder || manualOrder.length === 0) {
    return recencySorted;
  }
  const manualIndexByCardId = new Map<string, number>();
  for (const [index, cardId] of manualOrder.entries()) {
    if (!manualIndexByCardId.has(cardId)) {
      manualIndexByCardId.set(cardId, index);
    }
  }
  return recencySorted.toSorted((left, right) => {
    const leftIndex = manualIndexByCardId.get(left.cardId);
    const rightIndex = manualIndexByCardId.get(right.cardId);
    if (leftIndex !== undefined && rightIndex !== undefined) {
      return leftIndex - rightIndex;
    }
    if (leftIndex !== undefined) return -1;
    if (rightIndex !== undefined) return 1;
    return 0;
  });
}

export function reorderDraftCardIds(
  visibleCardIds: readonly string[],
  activeCardId: string,
  overCardId: string,
): string[] | null {
  const fromIndex = visibleCardIds.indexOf(activeCardId);
  const toIndex = visibleCardIds.indexOf(overCardId);
  if (fromIndex === -1 || toIndex === -1 || fromIndex === toIndex) {
    return null;
  }
  const next = [...visibleCardIds];
  const [moved] = next.splice(fromIndex, 1);
  if (moved === undefined) {
    return null;
  }
  next.splice(toIndex, 0, moved);
  return next;
}

export function reorderDraftCardIdsInFullOrder(
  storedOrder: readonly string[] | undefined,
  visibleCardIds: readonly string[],
  activeCardId: string,
  overCardId: string,
): string[] | null {
  const nextVisible = reorderDraftCardIds(visibleCardIds, activeCardId, overCardId);
  if (nextVisible === null) {
    return null;
  }
  if (storedOrder === undefined || storedOrder.length === 0) {
    return nextVisible;
  }
  const visibleSet = new Set(visibleCardIds);
  const slots = storedOrder.filter((cardId) => visibleSet.has(cardId));
  if (slots.length !== visibleCardIds.length) {
    return nextVisible;
  }
  const moved = new Map(nextVisible.map((cardId, index) => [slots[index]!, cardId]));
  return storedOrder.map((cardId) => moved.get(cardId) ?? cardId);
}

interface KanbanProjectBuckets {
  draft: KanbanCard[];
  inProgress: KanbanCard[];
  awaitingYou: KanbanCard[];
  done: KanbanCard[];
}

const EMPTY_BUCKETS: KanbanProjectBuckets = {
  draft: [],
  inProgress: [],
  awaitingYou: [],
  done: [],
};

export const KANBAN_NEEDS_REVIEW_CAP = 30;

export function buildKanbanBoard(
  input: BuildKanbanBoardInput,
  v2?: KanbanV2BuildOptions,
): KanbanBoard {
  const threadIds = new Set<string>();
  const cardsByProjectId = new Map<ProjectId, KanbanProjectBuckets>();
  const knownProjectIds = new Set<string>(input.projects.map((project) => project.id));
  const optimisticDispatchByThreadId = input.optimisticDispatchByThreadId ?? {};
  const handledOptimisticThreadIds = new Set<string>();

  const resolveBoardProjectId = (projectId: ProjectId): ProjectId =>
    input.projectIdAliases?.[projectId] ?? projectId;

  const bucketFor = (projectId: ProjectId): KanbanProjectBuckets => {
    let bucket = cardsByProjectId.get(projectId);
    if (!bucket) {
      bucket = { draft: [], inProgress: [], awaitingYou: [], done: [] };
      cardsByProjectId.set(projectId, bucket);
    }
    return bucket;
  };

  const needsReviewActive = v2?.isNeedsReviewActive === true;
  const cardPassesNeedsReviewFilter = (card: KanbanCard): boolean =>
    !needsReviewActive || card.needsReview === true;

  for (const thread of input.threads) {
    const boardProjectId = resolveBoardProjectId(thread.projectId);
    if (!knownProjectIds.has(boardProjectId)) {
      continue;
    }
    threadIds.add(thread.id);
    const bucket = bucketFor(boardProjectId);
    const isTerminal = input.terminalEntryThreadIds?.has(thread.id) ?? false;
    const card = buildThreadCard(thread, input.composerDraftByThreadId, isTerminal, v2);
    const optimisticEntry = optimisticDispatchByThreadId[thread.id];
    if (optimisticEntry) {
      handledOptimisticThreadIds.add(thread.id);
      if (card.column !== "inProgress") {
        if (!needsReviewActive) {
          bucket.inProgress.push(forceOptimisticInProgressCard(card, optimisticEntry));
          continue;
        }
      }
    }
    if (!cardPassesNeedsReviewFilter(card)) {
      continue;
    }
    bucket[card.column].push(card);
    if (card.column === "done" || card.column === "awaitingYou") {
      const unsentPromptCard = buildUnsentPromptCard(
        thread,
        input.composerDraftByThreadId,
        isTerminal,
      );
      if (unsentPromptCard && cardPassesNeedsReviewFilter(unsentPromptCard)) {
        bucket.draft.push(unsentPromptCard);
      }
    }
  }

  for (const draftThread of input.draftThreads) {
    if (needsReviewActive) {
      continue;
    }
    const boardProjectId = resolveBoardProjectId(draftThread.projectId);
    if (threadIds.has(draftThread.threadId) || !knownProjectIds.has(boardProjectId)) {
      continue;
    }
    const optimisticEntry = optimisticDispatchByThreadId[draftThread.threadId];
    const composerDraft = resolveComposerDraft(input.composerDraftByThreadId, draftThread.threadId);
    if (!optimisticEntry && composerDraft.prompt.length === 0 && !composerDraft.hasAttachments) {
      continue;
    }
    const card = buildLocalDraftCard(draftThread, input.composerDraftByThreadId);
    if (optimisticEntry) {
      handledOptimisticThreadIds.add(draftThread.threadId);
      bucketFor(boardProjectId).inProgress.push(
        forceOptimisticInProgressCard(card, optimisticEntry),
      );
      continue;
    }
    bucketFor(boardProjectId).draft.push(card);
  }

  for (const [threadId, optimisticEntry] of Object.entries(optimisticDispatchByThreadId)) {
    if (needsReviewActive || !optimisticEntry || handledOptimisticThreadIds.has(threadId)) {
      continue;
    }
    const boardProjectId = resolveBoardProjectId(optimisticEntry.projectId);
    if (!knownProjectIds.has(boardProjectId)) {
      continue;
    }
    bucketFor(boardProjectId).inProgress.push(
      buildSyntheticOptimisticCard(threadId as ThreadId, optimisticEntry),
    );
  }

  let totalCount = 0;
  const projects = input.projects.map((project): KanbanProjectBoard => {
    const bucket = cardsByProjectId.get(project.id) ?? EMPTY_BUCKETS;
    const cap = needsReviewActive && !v2?.uncapped ? KANBAN_NEEDS_REVIEW_CAP : Infinity;
    const draft = orderDraftCards(bucket.draft, input.draftOrderByProjectId[project.id]).slice(
      0,
      cap,
    );
    const inProgress = bucket.inProgress.toSorted(compareByRecencyDesc).slice(0, cap);
    const awaitingYou = bucket.awaitingYou.toSorted(compareByRecencyDesc).slice(0, cap);
    const done = bucket.done.toSorted(compareByRecencyDesc).slice(0, cap);
    const projectTotalCount =
      bucket.draft.length +
      bucket.inProgress.length +
      bucket.awaitingYou.length +
      bucket.done.length;
    totalCount += projectTotalCount;
    return {
      projectId: project.id,
      projectName: project.name,
      projectKind: project.kind,
      draft,
      inProgress,
      awaitingYou,
      done,
      totalCount: projectTotalCount,
      hiddenCount: Math.max(
        0,
        bucket.draft.length -
          draft.length +
          (bucket.inProgress.length - inProgress.length) +
          (bucket.awaitingYou.length - awaitingYou.length) +
          (bucket.done.length - done.length),
      ),
    };
  });

  return { projects, totalCount };
}

export function shouldShowReviewFoldToggle(hasRevealed: boolean, hiddenCount: number): boolean {
  return hasRevealed || hiddenCount > 0;
}

export function resolveReviewFoldToggleLabel(hasRevealed: boolean, hiddenCount: number): string {
  return hasRevealed ? "Show fewer" : `Show ${hiddenCount} more`;
}

const OVERVIEW_RENDER_CAP = 20;

export function overviewVisibleKanbanCards(
  board: KanbanProjectBoard,
  v2?: boolean,
): {
  visibleCards: KanbanCard[];
  hiddenCount: number;
} {
  const cappedDraft = board.draft.slice(0, OVERVIEW_RENDER_CAP);
  const cappedInProgress = board.inProgress.slice(0, OVERVIEW_RENDER_CAP);
  const cappedAwaitingYou = board.awaitingYou.slice(0, OVERVIEW_RENDER_CAP);
  const cappedDone = board.done.slice(0, OVERVIEW_RENDER_CAP);
  const visibleCards = v2
    ? [...cappedInProgress, ...cappedAwaitingYou, ...cappedDraft, ...cappedDone]
    : [...cappedInProgress, ...cappedDraft, ...cappedDone];
  const hiddenCount =
    board.draft.length -
    cappedDraft.length +
    (board.inProgress.length - cappedInProgress.length) +
    (board.awaitingYou.length - cappedAwaitingYou.length) +
    (board.done.length - cappedDone.length) +
    board.hiddenCount;
  return { visibleCards, hiddenCount };
}

export type KanbanDraftOpenThreadReason = "not-draft" | "empty" | "worktree-pending";
export type KanbanDraftDropAction = "dispatch" | "open-thread";

export function resolveKanbanDraftOpenThreadReason(
  card: KanbanCard,
): KanbanDraftOpenThreadReason | null {
  if (card.column !== "draft") {
    return "not-draft";
  }
  if (card.draftPrompt.length === 0 && !card.draftHasAttachments) {
    return "empty";
  }
  if (isPendingThreadWorktree({ envMode: card.envMode, worktreePath: card.worktreePath })) {
    return "worktree-pending";
  }
  return null;
}

export function resolveDraftDropAction(card: KanbanCard): KanbanDraftDropAction {
  return resolveKanbanDraftOpenThreadReason(card) ? "open-thread" : "dispatch";
}
