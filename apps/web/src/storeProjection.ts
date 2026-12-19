import {
  type MessageId,
  type OrchestrationReadModel,
  type OrchestrationShellSnapshot,
  type OrchestrationShellStreamEvent,
  type OrchestrationSpaceShell,
  type ThreadId,
  type TurnId,
} from "@synara/contracts";
import { deriveThreadSummaryMetadata } from "@synara/shared/threadSummary";

import {
  clearThreadDetailResumeCursor,
  resetThreadDetailResumeCursors,
  retainThreadDetailResumeCursors,
} from "./threadDetailResumeCursors";
import { getThreadFromState } from "./threadDerivation";
import {
  arraysShallowEqual,
  capThreadActivities,
  dedupeActivitiesByIdAfterAppend,
  deepEqualJson,
  mapProjects,
  mapSpaces,
  mergeReadModelThreadDetailWithLiveHotPath,
  normalizeProject,
  normalizeSpace,
  normalizeThreadFromReadModel,
  normalizeThreadShellSnapshot,
  recordsShallowEqual,
  resolveThreadSidebarMetadata,
  threadSessionsEqual,
  threadShellsEqual,
  threadTurnStatesEqual,
  type ProjectNormalizationInput,
} from "./storeNormalization";
import {
  forgetProjectState,
  projectCwdKey,
  rememberProjectState,
  resetStaleRememberedProjectState,
} from "./storePersistence";
import {
  EMPTY_ACTIVITY_BY_THREAD,
  EMPTY_ACTIVITY_IDS_BY_THREAD,
  EMPTY_MESSAGE_BY_THREAD,
  EMPTY_MESSAGE_IDS_BY_THREAD,
  EMPTY_PROPOSED_PLAN_BY_THREAD,
  EMPTY_PROPOSED_PLAN_IDS_BY_THREAD,
  EMPTY_THREAD_IDS,
  EMPTY_THREAD_SESSION_BY_ID,
  EMPTY_THREAD_SHELL_BY_ID,
  EMPTY_THREAD_TURN_STATE_BY_ID,
  EMPTY_TURN_DIFF_BY_THREAD,
  EMPTY_TURN_DIFF_IDS_BY_THREAD,
  initialState,
  type AppState,
  type ThreadDetailSyncState,
} from "./storeState";
import type {
  ChatMessage,
  Project,
  Space,
  SidebarThreadSummary,
  Thread,
  ThreadSession,
  ThreadShell,
  ThreadTurnState,
} from "./types";

type ReadModelThread = OrchestrationReadModel["threads"][number];
export type ProjectMatchPolicy = "id-only" | "id-or-cwd";

function toThreadShell(thread: Thread): ThreadShell {
  return {
    id: thread.id,
    codexThreadId: thread.codexThreadId,
    projectId: thread.projectId,
    title: thread.title,
    modelSelection: thread.modelSelection,
    runtimeMode: thread.runtimeMode,
    interactionMode: thread.interactionMode,
    error: thread.error,
    createdAt: thread.createdAt,
    archivedAt: thread.archivedAt ?? null,
    settledAt: thread.settledAt ?? null,
    snoozedUntil: thread.snoozedUntil ?? null,
    snoozeReminderAt: thread.snoozeReminderAt ?? null,
    updatedAt: thread.updatedAt,
    isPinned: thread.isPinned ?? false,
    envMode: thread.envMode,
    branch: thread.branch,
    worktreePath: thread.worktreePath,
    workingDirectory: thread.workingDirectory ?? null,
    associatedWorktreePath: thread.associatedWorktreePath ?? null,
    associatedWorktreeBranch: thread.associatedWorktreeBranch ?? null,
    associatedWorktreeRef: thread.associatedWorktreeRef ?? null,
    createBranchFlowCompleted: thread.createBranchFlowCompleted ?? false,
    parentThreadId: thread.parentThreadId ?? null,
    creationSource: thread.creationSource ?? null,
    sourceThreadId: thread.sourceThreadId ?? null,
    subagentAgentId: thread.subagentAgentId ?? null,
    subagentNickname: thread.subagentNickname ?? null,
    subagentRole: thread.subagentRole ?? null,
    forkSourceThreadId: thread.forkSourceThreadId ?? null,
    sidechatSourceThreadId: thread.sidechatSourceThreadId ?? null,
    sidechatContext: thread.sidechatContext ?? null,
    sidechatLastActivityAt: thread.sidechatLastActivityAt ?? null,
    sidechatExpiredAt: thread.sidechatExpiredAt ?? null,
    lastKnownPr: thread.lastKnownPr ?? null,
    pullRequests: thread.pullRequests ?? [],
    handoff: thread.handoff ?? null,
    ...(thread.isProjectImport ? { isProjectImport: true } : {}),
    usageLimitRecovery: thread.usageLimitRecovery ?? null,
    ...(thread.usageLimitRecoverySequence !== undefined
      ? { usageLimitRecoverySequence: thread.usageLimitRecoverySequence }
      : {}),
    claudeCacheReview: thread.claudeCacheReview ?? null,
    ...(thread.snoozeSequence !== undefined ? { snoozeSequence: thread.snoozeSequence } : {}),
    ...(thread.claudeCacheReviewSequence !== undefined
      ? { claudeCacheReviewSequence: thread.claudeCacheReviewSequence }
      : {}),
    ...(thread.pinnedMessages !== undefined ? { pinnedMessages: thread.pinnedMessages } : {}),
    ...(thread.notes !== undefined ? { notes: thread.notes } : {}),
    ...(thread.goal !== undefined ? { goal: thread.goal } : {}),
    ...(thread.goalStartedAt !== undefined ? { goalStartedAt: thread.goalStartedAt } : {}),
    ...(thread.goalPausedAt !== undefined ? { goalPausedAt: thread.goalPausedAt } : {}),
    ...(thread.goalAchievements !== undefined ? { goalAchievements: thread.goalAchievements } : {}),
    ...(thread.latestHumanMessageAt !== undefined
      ? { latestHumanMessageAt: thread.latestHumanMessageAt }
      : {}),
    ...(thread.latestUserMessageAt !== undefined
      ? { latestUserMessageAt: thread.latestUserMessageAt }
      : {}),
    ...(thread.hasPendingApprovals !== undefined
      ? { hasPendingApprovals: thread.hasPendingApprovals }
      : {}),
    ...(thread.hasPendingUserInput !== undefined
      ? { hasPendingUserInput: thread.hasPendingUserInput }
      : {}),
    ...(thread.hasActionableProposedPlan !== undefined
      ? { hasActionableProposedPlan: thread.hasActionableProposedPlan }
      : {}),
    ...(thread.pendingBackgroundTaskCount !== undefined
      ? { pendingBackgroundTaskCount: thread.pendingBackgroundTaskCount }
      : {}),
    ...(thread.latestReplyPreview !== undefined
      ? { latestReplyPreview: thread.latestReplyPreview }
      : {}),
    ...(thread.pendingInteractions !== undefined
      ? { pendingInteractions: thread.pendingInteractions }
      : {}),
    ...(thread.lastVisitedAt !== undefined ? { lastVisitedAt: thread.lastVisitedAt } : {}),
  };
}
function toThreadTurnState(thread: Thread): ThreadTurnState {
  return {
    latestTurn: thread.latestTurn,
    ...(thread.pendingSourceProposedPlan
      ? { pendingSourceProposedPlan: thread.pendingSourceProposedPlan }
      : {}),
    ...(thread.pendingTurnStartMessageId !== undefined
      ? { pendingTurnStartMessageId: thread.pendingTurnStartMessageId }
      : {}),
  };
}

interface NormalizedSlice<TId extends string, TValue> {
  readonly ids: TId[];
  readonly byId: Record<TId, TValue>;
}

function buildNormalizedSlice<TId extends string, TValue>(
  items: readonly TValue[],
  getId: (item: TValue) => TId,
  previousItems: readonly TValue[] | undefined,
  previousIds: TId[] | undefined,
  previousById: Record<TId, TValue> | undefined,
): NormalizedSlice<TId, TValue> {
  let reusableIds: TId[] | undefined;
  if (
    previousItems !== undefined &&
    previousIds !== undefined &&
    previousById !== undefined &&
    previousItems.length === items.length &&
    previousIds.length === items.length
  ) {
    let firstChangedIndex = -1;
    for (let index = 0; index < items.length; index += 1) {
      if (previousItems[index] !== items[index]) {
        firstChangedIndex = index;
        break;
      }
    }
    if (firstChangedIndex < 0) {
      return { ids: previousIds, byId: previousById };
    }
    reusableIds = previousIds;
    for (let index = firstChangedIndex; index < items.length; index += 1) {
      if (previousIds[index] !== getId(items[index]!)) {
        reusableIds = undefined;
        break;
      }
    }
  }

  const byId = {} as Record<TId, TValue>;
  if (reusableIds !== undefined) {
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index]!;
      byId[getId(item)] = item;
    }
    return { ids: reusableIds, byId };
  }

  const ids: TId[] = [];
  for (let index = 0; index < items.length; index += 1) {
    const item = items[index]!;
    const id = getId(item);
    ids.push(id);
    byId[id] = item;
  }
  return { ids, byId };
}

const messageId = (message: ChatMessage): MessageId => message.id;
const activityId = (activity: Thread["activities"][number]): string => activity.id;
const proposedPlanId = (plan: Thread["proposedPlans"][number]): string => plan.id;
const turnDiffId = (summary: Thread["turnDiffSummaries"][number]): TurnId => summary.turnId;

export function upsertProject(
  state: AppState,
  incoming: ProjectNormalizationInput,
  matchPolicy: ProjectMatchPolicy,
): AppState {
  if (state.deletedProjectIdsById?.[incoming.id] !== undefined) {
    return state;
  }
  const existingProject =
    state.projects.find((project) => project.id === incoming.id) ??
    (matchPolicy === "id-or-cwd"
      ? state.projects.find(
          (project) => projectCwdKey(project.cwd) === projectCwdKey(incoming.workspaceRoot),
        )
      : undefined);
  const nextProject = normalizeProject(incoming, existingProject);

  if (existingProject) {
    if (existingProject === nextProject) {
      return state;
    }
    return {
      ...state,
      projects: state.projects.map((project) =>
        project.id === existingProject.id ? nextProject : project,
      ),
    };
  }

  return {
    ...state,
    projects: [...state.projects, nextProject],
  };
}

export function upsertSpace(
  state: AppState,
  incoming: OrchestrationReadModel["spaces"][number] | OrchestrationSpaceShell,
): AppState {
  const existing = state.spaces.find((space) => space.id === incoming.id);
  const nextSpace = normalizeSpace(incoming, existing);
  if (existing === nextSpace) return state;
  const spaces = existing
    ? state.spaces.map((space) => (space.id === incoming.id ? nextSpace : space))
    : [...state.spaces, nextSpace];
  return {
    ...state,
    spaces: spaces.toSorted(
      (left, right) => left.sortOrder - right.sortOrder || left.id.localeCompare(right.id),
    ),
  };
}

export function removeSpace(
  state: AppState,
  spaceId: Space["id"],
  assignmentUpdatedAt?: string,
): AppState {
  const spaces = state.spaces.filter((space) => space.id !== spaceId);
  let projectsChanged = false;
  const projects = state.projects.map((project) => {
    if ((project.spaceId ?? null) !== spaceId) return project;
    projectsChanged = true;
    return {
      ...project,
      spaceId: null,
      ...(assignmentUpdatedAt !== undefined
        ? {
            updatedAt:
              project.updatedAt && project.updatedAt > assignmentUpdatedAt
                ? project.updatedAt
                : assignmentUpdatedAt,
          }
        : {}),
    };
  });
  if (spaces.length === state.spaces.length && !projectsChanged) return state;
  return { ...state, spaces, projects: projectsChanged ? projects : state.projects };
}

export function applySpaceOrder(
  state: AppState,
  orderedSpaceIds: ReadonlyArray<Space["id"]>,
  updatedAt?: string,
): AppState {
  const orderById = new Map(orderedSpaceIds.map((spaceId, index) => [spaceId, index] as const));
  const spaces = state.spaces
    .map((space) => {
      const sortOrder = orderById.get(space.id);
      return sortOrder === undefined || sortOrder === space.sortOrder
        ? space
        : { ...space, sortOrder, ...(updatedAt !== undefined ? { updatedAt } : {}) };
    })
    .toSorted((left, right) => left.sortOrder - right.sortOrder || left.id.localeCompare(right.id));
  return arraysShallowEqual(spaces, state.spaces) ? state : { ...state, spaces };
}

function sidebarThreadSummariesEqual(
  left: SidebarThreadSummary | undefined,
  right: SidebarThreadSummary,
): boolean {
  return (
    left !== undefined &&
    left.id === right.id &&
    left.projectId === right.projectId &&
    left.title === right.title &&
    left.modelSelection === right.modelSelection &&
    left.interactionMode === right.interactionMode &&
    left.envMode === right.envMode &&
    left.branch === right.branch &&
    left.worktreePath === right.worktreePath &&
    (left.workingDirectory ?? null) === (right.workingDirectory ?? null) &&
    (left.associatedWorktreePath ?? null) === (right.associatedWorktreePath ?? null) &&
    (left.associatedWorktreeBranch ?? null) === (right.associatedWorktreeBranch ?? null) &&
    (left.associatedWorktreeRef ?? null) === (right.associatedWorktreeRef ?? null) &&
    left.session === right.session &&
    left.createdAt === right.createdAt &&
    (left.archivedAt ?? null) === (right.archivedAt ?? null) &&
    (left.settledAt ?? null) === (right.settledAt ?? null) &&
    (left.snoozedUntil ?? null) === (right.snoozedUntil ?? null) &&
    (left.snoozeReminderAt ?? null) === (right.snoozeReminderAt ?? null) &&
    left.updatedAt === right.updatedAt &&
    (left.isPinned ?? false) === (right.isPinned ?? false) &&
    left.latestTurn === right.latestTurn &&
    left.lastVisitedAt === right.lastVisitedAt &&
    (left.parentThreadId ?? null) === (right.parentThreadId ?? null) &&
    (left.creationSource ?? null) === (right.creationSource ?? null) &&
    (left.sourceThreadId ?? null) === (right.sourceThreadId ?? null) &&
    (left.subagentAgentId ?? null) === (right.subagentAgentId ?? null) &&
    (left.subagentNickname ?? null) === (right.subagentNickname ?? null) &&
    (left.subagentRole ?? null) === (right.subagentRole ?? null) &&
    left.latestUserMessageAt === right.latestUserMessageAt &&
    left.latestHumanMessageAt === right.latestHumanMessageAt &&
    left.hasPendingApprovals === right.hasPendingApprovals &&
    left.hasPendingUserInput === right.hasPendingUserInput &&
    left.hasActionableProposedPlan === right.hasActionableProposedPlan &&
    left.hasLiveTailWork === right.hasLiveTailWork &&
    left.pendingBackgroundWorkCount === right.pendingBackgroundWorkCount &&
    left.hasUsageLimitRecovery === right.hasUsageLimitRecovery &&
    left.hasClaudeCacheReview === right.hasClaudeCacheReview &&
    (left.forkSourceThreadId ?? null) === (right.forkSourceThreadId ?? null) &&
    (left.sidechatSourceThreadId ?? null) === (right.sidechatSourceThreadId ?? null) &&
    (left.sidechatContext?.url ?? null) === (right.sidechatContext?.url ?? null) &&
    (left.sidechatLastActivityAt ?? null) === (right.sidechatLastActivityAt ?? null) &&
    (left.sidechatExpiredAt ?? null) === (right.sidechatExpiredAt ?? null) &&
    deepEqualJson(left.lastKnownPr ?? null, right.lastKnownPr ?? null) &&
    deepEqualJson(left.pullRequests ?? [], right.pullRequests ?? []) &&
    (left.handoff ?? null) === (right.handoff ?? null) &&
    left.latestReplyPreview === right.latestReplyPreview
  );
}

function buildSidebarThreadSummary(
  thread: Thread,
  previous?: SidebarThreadSummary,
): SidebarThreadSummary {
  const metadata = resolveThreadSidebarMetadata(thread);
  const nextSummary: SidebarThreadSummary = {
    id: thread.id,
    projectId: thread.projectId,
    title: thread.title,
    modelSelection: thread.modelSelection,
    interactionMode: thread.interactionMode,
    envMode: thread.envMode,
    branch: thread.branch,
    worktreePath: thread.worktreePath,
    workingDirectory: thread.workingDirectory ?? null,
    associatedWorktreePath: thread.associatedWorktreePath ?? null,
    associatedWorktreeBranch: thread.associatedWorktreeBranch ?? null,
    associatedWorktreeRef: thread.associatedWorktreeRef ?? null,
    session: thread.session,
    createdAt: thread.createdAt,
    archivedAt: thread.archivedAt ?? null,
    settledAt: thread.settledAt ?? null,
    snoozedUntil: thread.snoozedUntil ?? null,
    snoozeReminderAt: thread.snoozeReminderAt ?? null,
    updatedAt: thread.updatedAt,
    isPinned: thread.isPinned ?? false,
    latestTurn: thread.latestTurn,
    lastVisitedAt: thread.lastVisitedAt,
    parentThreadId: thread.parentThreadId ?? null,
    creationSource: thread.creationSource ?? null,
    sourceThreadId: thread.sourceThreadId ?? null,
    subagentAgentId: thread.subagentAgentId ?? null,
    subagentNickname: thread.subagentNickname ?? null,
    subagentRole: thread.subagentRole ?? null,
    latestUserMessageAt: metadata.latestUserMessageAt,
    latestHumanMessageAt: metadata.latestHumanMessageAt ?? null,
    hasPendingApprovals: metadata.hasPendingApprovals,
    hasPendingUserInput: metadata.hasPendingUserInput,
    hasActionableProposedPlan: metadata.hasActionableProposedPlan,
    hasLiveTailWork: metadata.hasLiveTailWork,
    pendingBackgroundWorkCount: metadata.pendingBackgroundWorkCount,
    hasUsageLimitRecovery: thread.usageLimitRecovery != null,
    hasClaudeCacheReview: thread.claudeCacheReview != null,
    forkSourceThreadId: thread.forkSourceThreadId ?? null,
    sidechatSourceThreadId: thread.sidechatSourceThreadId ?? null,
    sidechatContext: thread.sidechatContext ?? null,
    sidechatLastActivityAt: thread.sidechatLastActivityAt ?? null,
    sidechatExpiredAt: thread.sidechatExpiredAt ?? null,
    lastKnownPr: thread.lastKnownPr ?? null,
    pullRequests: thread.pullRequests ?? [],
    handoff: thread.handoff ?? null,
    ...(thread.latestReplyPreview !== undefined
      ? { latestReplyPreview: thread.latestReplyPreview }
      : {}),
  };
  if (previous && sidebarThreadSummariesEqual(previous, nextSummary)) {
    return previous;
  }
  return nextSummary;
}

/** A fresh array per snapshot made every threadIds memoizer recompute and the nothing-changed fast path never fire; seed the finished order. */
function reuseThreadIdRegistry(
  previous: ThreadId[] | undefined,
  nextThreadIds: ReadonlySet<ThreadId>,
): ThreadId[] {
  if (previous && previous.length === nextThreadIds.size) {
    let index = 0;
    let identical = true;
    for (const threadId of nextThreadIds) {
      if (previous[index] !== threadId) {
        identical = false;
        break;
      }
      index += 1;
    }
    if (identical) {
      return previous;
    }
  }
  return [...nextThreadIds];
}

function ensureThreadRegistered(state: AppState, threadId: ThreadId): AppState {
  const threadIds = state.threadIds ?? EMPTY_THREAD_IDS;
  if (threadIds.includes(threadId)) {
    return state;
  }
  return {
    ...state,
    threadIds: [...threadIds, threadId],
  };
}

function retainThreadScopedRecord<T>(
  record: Record<ThreadId, T> | undefined,
  nextThreadIds: ReadonlySet<ThreadId>,
): Record<ThreadId, T> {
  if (!record) {
    return {};
  }
  let retained = record;
  for (const id of Object.keys(record) as ThreadId[]) {
    if (!nextThreadIds.has(id)) {
      if (retained === record) retained = { ...record };
      delete retained[id];
    }
  }
  return retained;
}

function resolveShellEntry(previous: ThreadShell | undefined, next: ThreadShell): ThreadShell {
  return previous !== undefined && threadShellsEqual(previous, next) ? previous : next;
}

/** undefined means store no key: event and snapshot paths must agree on record shape or equal records compare unequal and force rebuilds. */
function resolveSessionEntry(
  previous: ThreadSession | null | undefined,
  next: ThreadSession | null,
): ThreadSession | undefined {
  if (next === null) {
    return undefined;
  }
  return previous != null && threadSessionsEqual(previous, next) ? previous : next;
}

function resolveTurnStateEntry(
  previous: ThreadTurnState | undefined,
  next: ThreadTurnState,
): ThreadTurnState {
  return previous !== undefined && threadTurnStatesEqual(previous, next) ? previous : next;
}

function writeThreadShellProjection(
  state: AppState,
  nextThread: {
    shell: ThreadShell;
    session: ThreadSession | null;
    turnState: ThreadTurnState;
  },
  batchBase?: AppState,
): AppState {
  const threadId = nextThread.shell.id;
  let nextState = ensureThreadRegistered(state, threadId);

  const previousShellById = nextState.threadShellById ?? EMPTY_THREAD_SHELL_BY_ID;
  const shell = resolveShellEntry(previousShellById[threadId], nextThread.shell);
  if (shell !== previousShellById[threadId]) {
    nextState = {
      ...nextState,
      threadShellById: withThreadEntry(
        previousShellById,
        threadId,
        shell,
        batchBase?.threadShellById,
      ),
    };
  }

  const previousSessionById = nextState.threadSessionById ?? EMPTY_THREAD_SESSION_BY_ID;
  const previousSession = previousSessionById[threadId];
  const session = resolveSessionEntry(previousSession, nextThread.session);
  if (session !== previousSession) {
    const threadSessionById = withThreadEntry(
      previousSessionById,
      threadId,
      session ?? null,
      batchBase?.threadSessionById,
    );
    if (session === undefined) delete threadSessionById[threadId];
    nextState = { ...nextState, threadSessionById };
  }

  const previousTurnStateById = nextState.threadTurnStateById ?? EMPTY_THREAD_TURN_STATE_BY_ID;
  const turnState = resolveTurnStateEntry(previousTurnStateById[threadId], nextThread.turnState);
  if (turnState !== previousTurnStateById[threadId]) {
    nextState = {
      ...nextState,
      threadTurnStateById: withThreadEntry(
        previousTurnStateById,
        threadId,
        turnState,
        batchBase?.threadTurnStateById,
      ),
    };
  }

  return nextState;
}

/** Per-thread writes against emptied records failed every equality guard: O(n^2) copies, 418 ms at 2000 threads; one pass takes about 4 ms. */
function rebuildThreadShellRecords(
  state: AppState,
  snapshotThreads: readonly OrchestrationShellSnapshot["threads"][number][],
  snapshotSequence: number,
): {
  threadShellById: Record<ThreadId, ThreadShell>;
  threadSessionById: Record<ThreadId, ThreadSession | null>;
  threadTurnStateById: Record<ThreadId, ThreadTurnState>;
} {
  const previousShellById = state.threadShellById ?? EMPTY_THREAD_SHELL_BY_ID;
  const previousSessionById = state.threadSessionById ?? EMPTY_THREAD_SESSION_BY_ID;
  const previousTurnStateById = state.threadTurnStateById ?? EMPTY_THREAD_TURN_STATE_BY_ID;

  const threadShellById = {} as Record<ThreadId, ThreadShell>;
  const threadSessionById = {} as Record<ThreadId, ThreadSession | null>;
  const threadTurnStateById = {} as Record<ThreadId, ThreadTurnState>;

  for (const thread of snapshotThreads) {
    const previousThread = getThreadFromState(state, thread.id);
    const next = normalizeThreadShellSnapshot(
      thread,
      previousThread,
      thread.claudeCacheReview != null ||
        previousThread?.claudeCacheReviewSequence !== undefined ||
        thread.snoozedUntil != null ||
        thread.snoozeReminderAt != null ||
        previousThread?.snoozeSequence !== undefined
        ? snapshotSequence
        : undefined,
      { restoringSession: true },
    );
    const threadId = next.shell.id;

    threadShellById[threadId] = resolveShellEntry(previousShellById[threadId], next.shell);

    const session = resolveSessionEntry(previousSessionById[threadId], next.session);
    if (session !== undefined) {
      threadSessionById[threadId] = session;
    }

    threadTurnStateById[threadId] = resolveTurnStateEntry(
      previousTurnStateById[threadId],
      next.turnState,
    );
  }

  return {
    threadShellById: recordsShallowEqual(previousShellById, threadShellById)
      ? previousShellById
      : threadShellById,
    threadSessionById: recordsShallowEqual(previousSessionById, threadSessionById)
      ? previousSessionById
      : threadSessionById,
    threadTurnStateById: recordsShallowEqual(previousTurnStateById, threadTurnStateById)
      ? previousTurnStateById
      : threadTurnStateById,
  };
}

function withThreadEntry<T>(
  record: Record<ThreadId, T> | undefined,
  id: ThreadId,
  value: T,
  batchBase?: Record<ThreadId, T>,
): Record<ThreadId, T> {
  if (!batchBase || !record || record === batchBase || id === "__proto__") {
    return { ...record, [id]: value };
  }
  record[id] = value;
  return record;
}

function writeThreadDetailSyncState(
  state: AppState,
  threadId: ThreadId,
  syncState: ThreadDetailSyncState,
  batchBase?: AppState,
): AppState {
  if (state.threadDetailSyncById?.[threadId] === syncState) {
    return state;
  }
  return {
    ...state,
    threadDetailSyncById: withThreadEntry(
      state.threadDetailSyncById,
      threadId,
      syncState,
      batchBase?.threadDetailSyncById,
    ),
  };
}

function clearThreadDetailSyncState(state: AppState, threadId: ThreadId): AppState {
  // Single choke point for detail wipes: wiped detail must never leave a resume cursor that would gap-replay on top of missing history.
  clearThreadDetailResumeCursor(threadId);
  if (
    !Object.hasOwn(state.threadDetailSyncById ?? {}, threadId) &&
    !Object.hasOwn(state.threadDetailRevisionSequenceById ?? {}, threadId)
  ) {
    return state;
  }
  const { [threadId]: _removed, ...threadDetailSyncById } = state.threadDetailSyncById ?? {};
  const { [threadId]: _revision, ...threadDetailRevisionSequenceById } =
    state.threadDetailRevisionSequenceById ?? {};
  return { ...state, threadDetailSyncById, threadDetailRevisionSequenceById };
}

export function markThreadDetailSyncFailedInClientState(
  state: AppState,
  threadId: ThreadId,
): AppState {
  // A synced thread downgrades too: keeping synced would let the client treat frozen cached detail as live; cached entries keep rendering.
  return writeThreadDetailSyncState(state, threadId, "failed");
}

export function clearThreadDetailSyncFailureInClientState(
  state: AppState,
  threadId: ThreadId,
): AppState {
  if (state.threadDetailSyncById?.[threadId] !== "failed") {
    return state;
  }
  return clearThreadDetailSyncState(state, threadId);
}

function writeThreadState(
  state: AppState,
  nextThread: Thread,
  previousThread?: Thread,
  batchBase?: AppState,
): AppState {
  const nextShell = toThreadShell(nextThread);
  const nextTurnState = toThreadTurnState(nextThread);
  const previousShell = state.threadShellById?.[nextThread.id];
  const previousTurnState = state.threadTurnStateById?.[nextThread.id];

  let nextState = batchBase ? state : ensureThreadRegistered(state, nextThread.id);

  if (!threadShellsEqual(previousShell, nextShell)) {
    nextState = {
      ...nextState,
      threadShellById: withThreadEntry(
        nextState.threadShellById,
        nextThread.id,
        nextShell,
        batchBase?.threadShellById,
      ),
    };
  }

  if (!threadSessionsEqual(previousThread?.session ?? null, nextThread.session)) {
    nextState = {
      ...nextState,
      threadSessionById: withThreadEntry(
        nextState.threadSessionById,
        nextThread.id,
        nextThread.session,
        batchBase?.threadSessionById,
      ),
    };
  }

  if (!threadTurnStatesEqual(previousTurnState, nextTurnState)) {
    nextState = {
      ...nextState,
      threadTurnStateById: withThreadEntry(
        nextState.threadTurnStateById,
        nextThread.id,
        nextTurnState,
        batchBase?.threadTurnStateById,
      ),
    };
  }

  if (previousThread?.messages !== nextThread.messages) {
    const previousIds = nextState.messageIdsByThreadId?.[nextThread.id];
    const previousById = nextState.messageByThreadId?.[nextThread.id];
    const slice = buildNormalizedSlice(
      nextThread.messages,
      messageId,
      previousThread?.messages,
      previousIds,
      previousById,
    );
    if (slice.ids !== previousIds) {
      nextState = {
        ...nextState,
        messageIdsByThreadId: withThreadEntry(
          nextState.messageIdsByThreadId,
          nextThread.id,
          slice.ids,
          batchBase?.messageIdsByThreadId,
        ),
      };
    }
    if (slice.byId !== previousById) {
      nextState = {
        ...nextState,
        messageByThreadId: withThreadEntry(
          nextState.messageByThreadId,
          nextThread.id,
          slice.byId,
          batchBase?.messageByThreadId,
        ),
      };
    }
  }

  if (previousThread?.activities !== nextThread.activities) {
    const previousIds = nextState.activityIdsByThreadId?.[nextThread.id];
    const previousById = nextState.activityByThreadId?.[nextThread.id];
    const activities = capThreadActivities(
      dedupeActivitiesByIdAfterAppend(
        nextThread.activities,
        previousThread?.activities,
        previousById,
      ),
    );
    const slice = buildNormalizedSlice(
      activities,
      activityId,
      previousThread?.activities,
      previousIds,
      previousById,
    );
    if (slice.ids !== previousIds) {
      nextState = {
        ...nextState,
        activityIdsByThreadId: withThreadEntry(
          nextState.activityIdsByThreadId,
          nextThread.id,
          slice.ids,
          batchBase?.activityIdsByThreadId,
        ),
      };
    }
    if (slice.byId !== previousById) {
      nextState = {
        ...nextState,
        activityByThreadId: withThreadEntry(
          nextState.activityByThreadId,
          nextThread.id,
          slice.byId,
          batchBase?.activityByThreadId,
        ),
      };
    }
  }

  if (previousThread?.proposedPlans !== nextThread.proposedPlans) {
    const previousIds = nextState.proposedPlanIdsByThreadId?.[nextThread.id];
    const previousById = nextState.proposedPlanByThreadId?.[nextThread.id];
    const slice = buildNormalizedSlice(
      nextThread.proposedPlans,
      proposedPlanId,
      previousThread?.proposedPlans,
      previousIds,
      previousById,
    );
    if (slice.ids !== previousIds) {
      nextState = {
        ...nextState,
        proposedPlanIdsByThreadId: withThreadEntry(
          nextState.proposedPlanIdsByThreadId,
          nextThread.id,
          slice.ids,
          batchBase?.proposedPlanIdsByThreadId,
        ),
      };
    }
    if (slice.byId !== previousById) {
      nextState = {
        ...nextState,
        proposedPlanByThreadId: withThreadEntry(
          nextState.proposedPlanByThreadId,
          nextThread.id,
          slice.byId,
          batchBase?.proposedPlanByThreadId,
        ),
      };
    }
  }

  if (previousThread?.turnDiffSummaries !== nextThread.turnDiffSummaries) {
    const previousIds = nextState.turnDiffIdsByThreadId?.[nextThread.id];
    const previousById = nextState.turnDiffSummaryByThreadId?.[nextThread.id];
    const slice = buildNormalizedSlice(
      nextThread.turnDiffSummaries,
      turnDiffId,
      previousThread?.turnDiffSummaries,
      previousIds,
      previousById,
    );
    if (slice.ids !== previousIds) {
      nextState = {
        ...nextState,
        turnDiffIdsByThreadId: withThreadEntry(
          nextState.turnDiffIdsByThreadId,
          nextThread.id,
          slice.ids,
          batchBase?.turnDiffIdsByThreadId,
        ),
      };
    }
    if (slice.byId !== previousById) {
      nextState = {
        ...nextState,
        turnDiffSummaryByThreadId: withThreadEntry(
          nextState.turnDiffSummaryByThreadId,
          nextThread.id,
          slice.byId,
          batchBase?.turnDiffSummaryByThreadId,
        ),
      };
    }
  }

  return nextState;
}

function removeThreadState(state: AppState, threadId: ThreadId): AppState {
  const { [threadId]: _removedShell, ...threadShellById } =
    state.threadShellById ?? EMPTY_THREAD_SHELL_BY_ID;
  const { [threadId]: _removedSession, ...threadSessionById } =
    state.threadSessionById ?? EMPTY_THREAD_SESSION_BY_ID;
  const { [threadId]: _removedTurnState, ...threadTurnStateById } =
    state.threadTurnStateById ?? EMPTY_THREAD_TURN_STATE_BY_ID;
  const { [threadId]: _removedMessageIds, ...messageIdsByThreadId } =
    state.messageIdsByThreadId ?? EMPTY_MESSAGE_IDS_BY_THREAD;
  const { [threadId]: _removedMessages, ...messageByThreadId } =
    state.messageByThreadId ?? EMPTY_MESSAGE_BY_THREAD;
  const { [threadId]: _removedActivityIds, ...activityIdsByThreadId } =
    state.activityIdsByThreadId ?? EMPTY_ACTIVITY_IDS_BY_THREAD;
  const { [threadId]: _removedActivities, ...activityByThreadId } =
    state.activityByThreadId ?? EMPTY_ACTIVITY_BY_THREAD;
  const { [threadId]: _removedPlanIds, ...proposedPlanIdsByThreadId } =
    state.proposedPlanIdsByThreadId ?? EMPTY_PROPOSED_PLAN_IDS_BY_THREAD;
  const { [threadId]: _removedPlans, ...proposedPlanByThreadId } =
    state.proposedPlanByThreadId ?? EMPTY_PROPOSED_PLAN_BY_THREAD;
  const { [threadId]: _removedDiffIds, ...turnDiffIdsByThreadId } =
    state.turnDiffIdsByThreadId ?? EMPTY_TURN_DIFF_IDS_BY_THREAD;
  const { [threadId]: _removedDiffs, ...turnDiffSummaryByThreadId } =
    state.turnDiffSummaryByThreadId ?? EMPTY_TURN_DIFF_BY_THREAD;
  const { [threadId]: _removedSummary, ...sidebarThreadSummaryById } =
    state.sidebarThreadSummaryById;
  const nextThreadIds = (state.threadIds ?? EMPTY_THREAD_IDS).filter((id) => id !== threadId);

  if (
    nextThreadIds === state.threadIds &&
    sidebarThreadSummaryById === state.sidebarThreadSummaryById
  ) {
    return clearThreadDetailSyncState(state, threadId);
  }

  return clearThreadDetailSyncState(
    {
      ...state,
      threadIds: nextThreadIds,
      threadShellById,
      threadSessionById,
      threadTurnStateById,
      messageIdsByThreadId,
      messageByThreadId,
      activityIdsByThreadId,
      activityByThreadId,
      proposedPlanIdsByThreadId,
      proposedPlanByThreadId,
      turnDiffIdsByThreadId,
      turnDiffSummaryByThreadId,
      sidebarThreadSummaryById,
    },
    threadId,
  );
}

export function evictThreadDetailFromClientState(state: AppState, threadId: ThreadId): AppState {
  const detailRecords = [
    state.messageIdsByThreadId,
    state.messageByThreadId,
    state.activityIdsByThreadId,
    state.activityByThreadId,
    state.proposedPlanIdsByThreadId,
    state.proposedPlanByThreadId,
    state.turnDiffIdsByThreadId,
    state.turnDiffSummaryByThreadId,
  ];
  const hasNormalizedDetail = detailRecords.some(
    (record) => record !== undefined && Object.hasOwn(record, threadId),
  );
  if (!hasNormalizedDetail) {
    return clearThreadDetailSyncState(state, threadId);
  }

  const { [threadId]: _removedMessageIds, ...messageIdsByThreadId } =
    state.messageIdsByThreadId ?? EMPTY_MESSAGE_IDS_BY_THREAD;
  const { [threadId]: _removedMessages, ...messageByThreadId } =
    state.messageByThreadId ?? EMPTY_MESSAGE_BY_THREAD;
  const { [threadId]: _removedActivityIds, ...activityIdsByThreadId } =
    state.activityIdsByThreadId ?? EMPTY_ACTIVITY_IDS_BY_THREAD;
  const { [threadId]: _removedActivities, ...activityByThreadId } =
    state.activityByThreadId ?? EMPTY_ACTIVITY_BY_THREAD;
  const { [threadId]: _removedPlanIds, ...proposedPlanIdsByThreadId } =
    state.proposedPlanIdsByThreadId ?? EMPTY_PROPOSED_PLAN_IDS_BY_THREAD;
  const { [threadId]: _removedPlans, ...proposedPlanByThreadId } =
    state.proposedPlanByThreadId ?? EMPTY_PROPOSED_PLAN_BY_THREAD;
  const { [threadId]: _removedDiffIds, ...turnDiffIdsByThreadId } =
    state.turnDiffIdsByThreadId ?? EMPTY_TURN_DIFF_IDS_BY_THREAD;
  const { [threadId]: _removedDiffs, ...turnDiffSummaryByThreadId } =
    state.turnDiffSummaryByThreadId ?? EMPTY_TURN_DIFF_BY_THREAD;

  // Summary fields derived from the wiped detail (background work, live tail)
  // would otherwise keep their last value until an unrelated shell event lands.
  return commitThreadProjection(
    clearThreadDetailSyncState(
      {
        ...state,
        messageIdsByThreadId,
        messageByThreadId,
        activityIdsByThreadId,
        activityByThreadId,
        proposedPlanIdsByThreadId,
        proposedPlanByThreadId,
        turnDiffIdsByThreadId,
        turnDiffSummaryByThreadId,
      },
      threadId,
    ),
    threadId,
  );
}

/** Optimistic deletes only have a lower bound: the delete cannot predate the newest integrated snapshot, so shellSnapshotSequence + 1 is safe. */
function nextTombstoneSequence<TId extends string>(
  tombstones: Record<TId, number> | undefined,
  id: TId,
  state: AppState,
  deletedAtSequence: number | undefined,
): number {
  const candidate = deletedAtSequence ?? (state.shellSnapshotSequence ?? 0) + 1;
  const existing = tombstones?.[id];
  return existing === undefined ? candidate : Math.max(existing, candidate);
}

/** A tombstone must survive until a snapshot at or after the deletion proves the row gone; older snapshots can still carry it. */
function retireDeletionTombstones<TId extends string>(
  tombstones: Record<TId, number> | undefined,
  snapshotSequence: number,
  presentIds: ReadonlySet<string>,
): Record<TId, number> | undefined {
  if (tombstones === undefined) {
    return tombstones;
  }
  let retiredAny = false;
  const retained = {} as Record<TId, number>;
  for (const [id, deletedAtSequence] of Object.entries(tombstones) as [TId, number][]) {
    if (snapshotSequence >= deletedAtSequence && !presentIds.has(id)) {
      retiredAny = true;
      continue;
    }
    retained[id] = deletedAtSequence;
  }
  return retiredAny ? retained : tombstones;
}

/** A snapshot older than the newest integrated one can resurrect rows whose tombstone was already retired; reject the whole payload. */
function isStaleSnapshot(state: AppState, snapshotSequence: number): boolean {
  return snapshotSequence < (state.shellSnapshotSequence ?? 0);
}

function retireConfirmedDeletionTombstones(
  state: AppState,
  snapshotSequence: number,
  presentThreadIds: ReadonlySet<string>,
  presentProjectIds: ReadonlySet<string>,
): AppState {
  if (snapshotSequence < (state.shellSnapshotSequence ?? 0)) {
    return state;
  }
  const deletedThreadIdsById = retireDeletionTombstones(
    state.deletedThreadIdsById,
    snapshotSequence,
    presentThreadIds,
  );
  const deletedProjectIdsById = retireDeletionTombstones(
    state.deletedProjectIdsById,
    snapshotSequence,
    presentProjectIds,
  );
  if (
    deletedThreadIdsById === state.deletedThreadIdsById &&
    deletedProjectIdsById === state.deletedProjectIdsById
  ) {
    return state;
  }
  return {
    ...state,
    ...(deletedThreadIdsById !== undefined ? { deletedThreadIdsById } : {}),
    ...(deletedProjectIdsById !== undefined ? { deletedProjectIdsById } : {}),
  };
}

export function removeDeletedThreadFromClientState(
  state: AppState,
  threadId: ThreadId,
  deletedAtSequence?: number,
): AppState {
  const sequence = nextTombstoneSequence(
    state.deletedThreadIdsById,
    threadId,
    state,
    deletedAtSequence,
  );
  const deletedThreadIdsById =
    state.deletedThreadIdsById?.[threadId] === sequence
      ? state.deletedThreadIdsById
      : {
          ...state.deletedThreadIdsById,
          [threadId]: sequence,
        };
  const nextState = removeThreadState(state, threadId);
  return nextState.deletedThreadIdsById === deletedThreadIdsById
    ? nextState
    : {
        ...nextState,
        deletedThreadIdsById,
      };
}

function removeProjectState(state: AppState, projectId: Project["id"]): AppState {
  const threadIds = new Set<ThreadId>();
  for (const shell of Object.values(state.threadShellById ?? EMPTY_THREAD_SHELL_BY_ID)) {
    if (shell.projectId === projectId) {
      threadIds.add(shell.id);
    }
  }

  const removedProject = state.projects.find((project) => project.id === projectId);
  if (removedProject) {
    forgetProjectState(removedProject.cwd);
  }

  const nextProjects = state.projects.some((project) => project.id === projectId)
    ? state.projects.filter((project) => project.id !== projectId)
    : state.projects;
  const nextState = [...threadIds].reduce((currentState, threadId) => {
    return removeThreadState(currentState, threadId);
  }, state);

  if (nextProjects === state.projects && nextState === state) {
    return state;
  }

  return nextProjects === nextState.projects
    ? nextState
    : {
        ...nextState,
        projects: nextProjects,
      };
}

export function removeDeletedProjectFromClientState(
  state: AppState,
  projectId: Project["id"],
  deletedAtSequence?: number,
): AppState {
  const sequence = nextTombstoneSequence(
    state.deletedProjectIdsById,
    projectId,
    state,
    deletedAtSequence,
  );
  const deletedProjectIdsById =
    state.deletedProjectIdsById?.[projectId] === sequence
      ? state.deletedProjectIdsById
      : {
          ...state.deletedProjectIdsById,
          [projectId]: sequence,
        };
  const nextState = removeProjectState(state, projectId);
  return nextState.deletedProjectIdsById === deletedProjectIdsById
    ? nextState
    : {
        ...nextState,
        deletedProjectIdsById,
      };
}

function commitThreadProjection(
  state: AppState,
  threadId: ThreadId,
  options?: {
    updateSidebarSummary?: boolean;
    batchBase?: AppState;
  },
): AppState {
  const shouldUpdateSidebarSummary = options?.updateSidebarSummary ?? true;
  const previousSummary = state.sidebarThreadSummaryById[threadId];
  if (!shouldUpdateSidebarSummary && previousSummary !== undefined) {
    return state;
  }

  const nextThread = getThreadFromState(state, threadId);
  if (!nextThread) {
    return state;
  }

  const nextSummary = buildSidebarThreadSummary(nextThread, previousSummary);

  if (nextSummary === previousSummary) {
    return state;
  }

  return {
    ...state,
    sidebarThreadSummaryById: withThreadEntry(
      state.sidebarThreadSummaryById,
      threadId,
      nextSummary,
      options?.batchBase?.sidebarThreadSummaryById,
    ),
  };
}

function deriveThreadStateSignals(
  thread: Thread,
): Pick<
  Thread,
  | "latestUserMessageAt"
  | "latestHumanMessageAt"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
  | "hasActionableProposedPlan"
> {
  const metadata = deriveThreadSummaryMetadata({
    messages: thread.messages,
    activities: thread.activities,
    proposedPlans: thread.proposedPlans,
    latestTurn: thread.latestTurn,
  });
  const actionableInteractions = thread.pendingInteractions?.filter(
    (interaction) => interaction.status === "pending" || interaction.status === "retryable",
  );
  return {
    latestUserMessageAt: metadata.latestUserMessageAt,
    latestHumanMessageAt:
      thread.latestHumanMessageAt !== undefined
        ? thread.latestHumanMessageAt
        : metadata.latestHumanMessageAt,
    hasPendingApprovals:
      actionableInteractions?.some((interaction) => interaction.interactionKind === "approval") ??
      metadata.hasPendingApprovals,
    hasPendingUserInput:
      actionableInteractions?.some((interaction) => interaction.interactionKind === "userInput") ??
      metadata.hasPendingUserInput,
    hasActionableProposedPlan: metadata.hasActionableProposedPlan,
  };
}

function withDerivedThreadStateSignals(thread: Thread): Thread {
  const nextSignals = deriveThreadStateSignals(thread);
  if (
    thread.latestUserMessageAt === nextSignals.latestUserMessageAt &&
    thread.latestHumanMessageAt === nextSignals.latestHumanMessageAt &&
    thread.hasPendingApprovals === nextSignals.hasPendingApprovals &&
    thread.hasPendingUserInput === nextSignals.hasPendingUserInput &&
    thread.hasActionableProposedPlan === nextSignals.hasActionableProposedPlan
  ) {
    return thread;
  }
  return {
    ...thread,
    ...nextSignals,
  };
}

export function applyThreadUpdate(
  state: AppState,
  threadId: ThreadId,
  updater: (thread: Thread) => Thread,
  options?: {
    recomputeSummarySignals?: boolean;
    updateSidebarSummary?: boolean;
  },
): AppState {
  const currentThread = getThreadFromState(state, threadId);
  if (!currentThread) {
    return state;
  }
  const updatedThread =
    options?.recomputeSummarySignals === false
      ? updater(currentThread)
      : withDerivedThreadStateSignals(updater(currentThread));
  if (updatedThread === currentThread) {
    return state;
  }
  return commitThreadProjection(writeThreadState(state, updatedThread, currentThread), threadId, {
    updateSidebarSummary: options?.updateSidebarSummary ?? true,
  });
}

function rebuildSidebarSummaries(state: AppState, threadIds: ReadonlySet<ThreadId>) {
  const previous = state.sidebarThreadSummaryById;
  const summaries: Record<string, SidebarThreadSummary> = {};
  for (const id of threadIds) {
    const thread = getThreadFromState(state, id);
    if (thread) summaries[id] = buildSidebarThreadSummary(thread, previous[id]);
  }
  return recordsShallowEqual(previous, summaries) ? previous : summaries;
}

export function syncServerShellSnapshot(
  state: AppState,
  snapshot: OrchestrationShellSnapshot,
): AppState {
  if (isStaleSnapshot(state, snapshot.snapshotSequence)) {
    if (!state.awaitingNewServerSnapshot) return state;
    // A restored journal can predate cached detail and tombstones even for IDs still present.
    resetThreadDetailResumeCursors();
    state = { ...state, ...initialState, projects: state.projects };
  }
  rememberProjectState(state.projects);
  const deletedProjectIdsById = state.deletedProjectIdsById ?? {};
  const deletedThreadIdsById = state.deletedThreadIdsById ?? {};
  const snapshotThreads = snapshot.threads.filter(
    (thread) =>
      deletedProjectIdsById[thread.projectId] === undefined &&
      deletedThreadIdsById[thread.id] === undefined,
  );
  const snapshotProjects = snapshot.projects.filter(
    (project) => deletedProjectIdsById[project.id] === undefined,
  );
  resetStaleRememberedProjectState(
    new Set(snapshotProjects.map((project) => projectCwdKey(project.workspaceRoot))),
  );
  const spaces = mapSpaces(snapshot.spaces ?? [], state.spaces ?? []);
  const projects = mapProjects(snapshotProjects, state.projects);
  rememberProjectState(projects);
  const nextThreadIds = new Set(snapshotThreads.map((thread) => thread.id));
  retainThreadDetailResumeCursors(nextThreadIds);

  const normalizedState: AppState = {
    ...state,
    threadIds: reuseThreadIdRegistry(state.threadIds, nextThreadIds),
    ...rebuildThreadShellRecords(state, snapshotThreads, snapshot.snapshotSequence),
    messageIdsByThreadId: retainThreadScopedRecord(state.messageIdsByThreadId, nextThreadIds),
    messageByThreadId: retainThreadScopedRecord(state.messageByThreadId, nextThreadIds),
    activityIdsByThreadId: retainThreadScopedRecord(state.activityIdsByThreadId, nextThreadIds),
    activityByThreadId: retainThreadScopedRecord(state.activityByThreadId, nextThreadIds),
    proposedPlanIdsByThreadId: retainThreadScopedRecord(
      state.proposedPlanIdsByThreadId,
      nextThreadIds,
    ),
    proposedPlanByThreadId: retainThreadScopedRecord(state.proposedPlanByThreadId, nextThreadIds),
    turnDiffIdsByThreadId: retainThreadScopedRecord(state.turnDiffIdsByThreadId, nextThreadIds),
    turnDiffSummaryByThreadId: retainThreadScopedRecord(
      state.turnDiffSummaryByThreadId,
      nextThreadIds,
    ),
    threadDetailSyncById: retainThreadScopedRecord(state.threadDetailSyncById, nextThreadIds),
    threadDetailRevisionSequenceById: retainThreadScopedRecord(
      state.threadDetailRevisionSequenceById,
      nextThreadIds,
    ),
  };

  const sidebarThreadSummaryById = rebuildSidebarSummaries(normalizedState, nextThreadIds);

  return retireConfirmedDeletionTombstones(
    {
      ...normalizedState,
      awaitingNewServerSnapshot: false,
      shellSnapshotSequence: snapshot.snapshotSequence,
      spaces,
      projects,
      sidebarThreadSummaryById,
      threadsHydrated: true,
    },
    snapshot.snapshotSequence,
    new Set(snapshot.threads.map((thread) => thread.id)),
    new Set(snapshot.projects.map((project) => project.id)),
  );
}

function syncServerThreadDetailWithOptions(
  state: AppState,
  thread: ReadModelThread,
  options?: {
    updateSidebarSummary?: boolean;
    snapshotSequence?: number;
    replaceHistory?: boolean;
  },
): AppState {
  const previousThread = getThreadFromState(state, thread.id);
  const nextThreadDetail =
    options && !options.replaceHistory
      ? mergeReadModelThreadDetailWithLiveHotPath(thread, previousThread, options.snapshotSequence)
      : thread;
  return writeThreadDetailSyncState(
    commitThreadProjection(
      writeThreadState(
        state,
        normalizeThreadFromReadModel(nextThreadDetail, previousThread, options?.snapshotSequence, {
          restoringSession: !state.threadsHydrated,
        }),
        previousThread,
      ),
      thread.id,
      {
        updateSidebarSummary: false,
      },
    ),
    thread.id,
    "synced",
  );
}

export function syncServerThreadDetail(state: AppState, thread: ReadModelThread): AppState {
  if (
    state.deletedProjectIdsById?.[thread.projectId] !== undefined ||
    state.deletedThreadIdsById?.[thread.id] !== undefined
  ) {
    return removeThreadState(state, thread.id);
  }
  return syncServerThreadDetailWithOptions(state, thread);
}

export function syncServerThreadDetailHotPath(
  state: AppState,
  thread: ReadModelThread,
  snapshotSequence?: number,
  historyRevisionSequence?: number,
): AppState {
  if (
    state.deletedProjectIdsById?.[thread.projectId] !== undefined ||
    state.deletedThreadIdsById?.[thread.id] !== undefined
  ) {
    return removeThreadState(state, thread.id);
  }
  const previousRevision = state.threadDetailRevisionSequenceById?.[thread.id];
  const next = syncServerThreadDetailWithOptions(state, thread, {
    updateSidebarSummary: false,
    // Streaming text can be ahead of a normal projection, but a newly observed rollback must not revive messages the server removed.
    replaceHistory:
      previousRevision !== undefined &&
      historyRevisionSequence !== undefined &&
      historyRevisionSequence !== previousRevision,
    ...(snapshotSequence !== undefined ? { snapshotSequence } : {}),
  });
  if (historyRevisionSequence === undefined || historyRevisionSequence === previousRevision) {
    return next;
  }
  return {
    ...next,
    threadDetailRevisionSequenceById: {
      ...next.threadDetailRevisionSequenceById,
      [thread.id]: historyRevisionSequence,
    },
  };
}

export function applyShellEvents(
  state: AppState,
  events: readonly OrchestrationShellStreamEvent[],
): AppState {
  let next = state;
  for (const event of events) next = reduceShellEvent(next, event, state);
  return next;
}

export function applyShellEvent(state: AppState, event: OrchestrationShellStreamEvent): AppState {
  return reduceShellEvent(state, event, state);
}

function reduceShellEvent(
  state: AppState,
  event: OrchestrationShellStreamEvent,
  batchBase: AppState,
): AppState {
  switch (event.kind) {
    case "space-upserted":
      return upsertSpace(state, event.space);
    case "space-removed":
      return removeSpace(state, event.spaceId, event.updatedAt);
    case "space-order-updated":
      return applySpaceOrder(state, event.orderedSpaceIds);
    case "project-upserted":
      return upsertProject(state, event.project, "id-or-cwd");
    case "project-removed":
      return removeDeletedProjectFromClientState(state, event.projectId, event.sequence);
    case "thread-upserted": {
      if (
        state.deletedProjectIdsById?.[event.thread.projectId] !== undefined ||
        state.deletedThreadIdsById?.[event.thread.id] !== undefined
      ) {
        return removeThreadState(state, event.thread.id);
      }
      const nextState = writeThreadShellProjection(
        state,
        normalizeThreadShellSnapshot(
          event.thread,
          getThreadFromState(state, event.thread.id),
          event.sequence,
          { restoringSession: !state.threadsHydrated },
        ),
        batchBase,
      );
      return commitThreadProjection(nextState, event.thread.id, { batchBase });
    }
    case "thread-removed":
      return removeThreadState(state, event.threadId);
  }
}

export function syncServerReadModel(state: AppState, readModel: OrchestrationReadModel): AppState {
  if (isStaleSnapshot(state, readModel.snapshotSequence)) {
    return state;
  }
  rememberProjectState(state.projects);
  const deletedProjectIdsById = state.deletedProjectIdsById ?? {};
  const deletedThreadIdsById = state.deletedThreadIdsById ?? {};
  const livePresentThreadIds = new Set<string>(
    readModel.threads.filter((thread) => thread.deletedAt === null).map((thread) => thread.id),
  );
  const livePresentProjectIds = new Set<string>(
    readModel.projects.filter((project) => project.deletedAt === null).map((project) => project.id),
  );
  const spaces = mapSpaces(
    (readModel.spaces ?? []).filter((space) => space.deletedAt === null),
    state.spaces ?? [],
  );
  const liveProjects = readModel.projects.filter(
    (project) => project.deletedAt === null && deletedProjectIdsById[project.id] === undefined,
  );
  resetStaleRememberedProjectState(
    new Set(liveProjects.map((project) => projectCwdKey(project.workspaceRoot))),
  );
  const projects = mapProjects(liveProjects, state.projects);
  rememberProjectState(projects);
  const nextThreads = readModel.threads
    .filter(
      (thread) =>
        thread.deletedAt === null &&
        deletedProjectIdsById[thread.projectId] === undefined &&
        deletedThreadIdsById[thread.id] === undefined,
    )
    .map((thread) => {
      const existing = getThreadFromState(state, thread.id);
      return normalizeThreadFromReadModel(
        thread,
        existing,
        thread.claudeCacheReview != null ||
          existing?.claudeCacheReviewSequence !== undefined ||
          thread.snoozedUntil != null ||
          thread.snoozeReminderAt != null ||
          existing?.snoozeSequence !== undefined
          ? readModel.snapshotSequence
          : undefined,
        { restoringSession: true },
      );
    });
  const nextThreadIds = new Set(nextThreads.map((thread) => thread.id));
  // A full resync replaces every thread's detail, so no cursor may survive; the next subscribe takes a snapshot and re-establishes one.
  resetThreadDetailResumeCursors();
  let normalizedState: AppState = {
    ...state,
    threadIds: reuseThreadIdRegistry(state.threadIds, nextThreadIds),
    threadShellById: retainThreadScopedRecord(state.threadShellById, nextThreadIds),
    threadSessionById: retainThreadScopedRecord(state.threadSessionById, nextThreadIds),
    threadTurnStateById: retainThreadScopedRecord(state.threadTurnStateById, nextThreadIds),
    messageIdsByThreadId: retainThreadScopedRecord(state.messageIdsByThreadId, nextThreadIds),
    messageByThreadId: retainThreadScopedRecord(state.messageByThreadId, nextThreadIds),
    activityIdsByThreadId: retainThreadScopedRecord(state.activityIdsByThreadId, nextThreadIds),
    activityByThreadId: retainThreadScopedRecord(state.activityByThreadId, nextThreadIds),
    proposedPlanIdsByThreadId: retainThreadScopedRecord(
      state.proposedPlanIdsByThreadId,
      nextThreadIds,
    ),
    proposedPlanByThreadId: retainThreadScopedRecord(state.proposedPlanByThreadId, nextThreadIds),
    turnDiffIdsByThreadId: retainThreadScopedRecord(state.turnDiffIdsByThreadId, nextThreadIds),
    turnDiffSummaryByThreadId: retainThreadScopedRecord(
      state.turnDiffSummaryByThreadId,
      nextThreadIds,
    ),
    threadDetailSyncById: retainThreadScopedRecord(state.threadDetailSyncById, nextThreadIds),
    threadDetailRevisionSequenceById: retainThreadScopedRecord(
      state.threadDetailRevisionSequenceById,
      nextThreadIds,
    ),
  };
  const batchBase = normalizedState;
  for (const thread of nextThreads) {
    normalizedState = writeThreadDetailSyncState(
      writeThreadState(normalizedState, thread, getThreadFromState(state, thread.id), batchBase),
      thread.id,
      "synced",
      batchBase,
    );
  }
  const sidebarThreadSummaryById = rebuildSidebarSummaries(normalizedState, nextThreadIds);
  if (
    spaces === state.spaces &&
    projects === state.projects &&
    sidebarThreadSummaryById === state.sidebarThreadSummaryById &&
    normalizedState.threadIds === state.threadIds &&
    normalizedState.threadShellById === state.threadShellById &&
    normalizedState.threadSessionById === state.threadSessionById &&
    normalizedState.threadTurnStateById === state.threadTurnStateById &&
    normalizedState.messageIdsByThreadId === state.messageIdsByThreadId &&
    normalizedState.messageByThreadId === state.messageByThreadId &&
    normalizedState.activityIdsByThreadId === state.activityIdsByThreadId &&
    normalizedState.activityByThreadId === state.activityByThreadId &&
    normalizedState.proposedPlanIdsByThreadId === state.proposedPlanIdsByThreadId &&
    normalizedState.proposedPlanByThreadId === state.proposedPlanByThreadId &&
    normalizedState.turnDiffIdsByThreadId === state.turnDiffIdsByThreadId &&
    normalizedState.turnDiffSummaryByThreadId === state.turnDiffSummaryByThreadId &&
    normalizedState.threadDetailSyncById === state.threadDetailSyncById &&
    normalizedState.threadDetailRevisionSequenceById === state.threadDetailRevisionSequenceById &&
    state.threadsHydrated
  ) {
    // Record the snapshot's sequence even with nothing to merge, so later optimistic deletes derive an honest tombstone lower bound.
    const advanced =
      readModel.snapshotSequence > (state.shellSnapshotSequence ?? 0)
        ? { ...state, shellSnapshotSequence: readModel.snapshotSequence }
        : state;
    return retireConfirmedDeletionTombstones(
      advanced,
      readModel.snapshotSequence,
      livePresentThreadIds,
      livePresentProjectIds,
    );
  }
  return retireConfirmedDeletionTombstones(
    {
      ...normalizedState,
      shellSnapshotSequence: Math.max(state.shellSnapshotSequence ?? 0, readModel.snapshotSequence),
      spaces,
      projects,
      sidebarThreadSummaryById,
      threadsHydrated: true,
    },
    readModel.snapshotSequence,
    livePresentThreadIds,
    livePresentProjectIds,
  );
}
