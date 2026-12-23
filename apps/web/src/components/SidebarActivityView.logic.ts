export { resolveActivityDayStartMs } from "@synara/shared/inboxDay";

import type {
  OrchestrationThreadPullRequest,
  OrchestrationThreadPullRequestLink,
  ProjectId,
  ThreadId,
} from "@synara/contracts";
import {
  compareLinkedPullRequests,
  pullRequestLinkKey,
  visiblePullRequestLinks,
} from "@synara/shared/threadPullRequestLinks";
import type { SidebarThreadSummary } from "../types";
import {
  groupSidebarThreadFamilies,
  hasUnseenCompletion,
  hasUnseenSnoozeReturn,
  isThreadActivelyWorking,
  nestAgentCreatedThreadEntries,
  type ThreadStatusPill,
} from "./Sidebar.logic";

export function isThreadRunningForActivity(
  thread: Pick<SidebarThreadSummary, "hasLiveTailWork" | "session" | "latestTurn">,
): boolean {
  return isThreadActivelyWorking(thread) || thread.session?.status === "connecting";
}

export function isActivityThread(thread: SidebarThreadSummary, preparingWorktree = false): boolean {
  if (thread.archivedAt != null) return false;
  if (thread.parentThreadId) return false;
  return (
    preparingWorktree ||
    thread.snoozedUntil != null ||
    thread.snoozeReminderAt != null ||
    thread.latestTurn !== null ||
    isThreadRunningForActivity(thread)
  );
}

export function isThreadSettledForActivity(
  thread: Pick<SidebarThreadSummary, "id" | "settledAt" | "latestHumanMessageAt">,
  settledOverrideByThreadId?: ReadonlyMap<ThreadId, boolean>,
): boolean {
  const override = settledOverrideByThreadId?.get(thread.id);
  if (override !== undefined) return override;
  return (
    thread.settledAt != null &&
    parseTimestampMs(thread.latestHumanMessageAt) <= parseTimestampMs(thread.settledAt)
  );
}

function parseTimestampMs(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? 0 : parsed;
}

export type ActivityRecencyInput = Pick<
  SidebarThreadSummary,
  "createdAt" | "latestHumanMessageAt" | "snoozeReminderAt"
>;

export function resolveActivityRecencyIso(thread: ActivityRecencyInput): string {
  if (parseTimestampMs(thread.snoozeReminderAt) > parseTimestampMs(thread.latestHumanMessageAt)) {
    return thread.snoozeReminderAt!;
  }
  return thread.latestHumanMessageAt && parseTimestampMs(thread.latestHumanMessageAt) > 0
    ? thread.latestHumanMessageAt
    : thread.createdAt;
}

export function resolveActivityRecencyMs(thread: ActivityRecencyInput): number {
  return parseTimestampMs(resolveActivityRecencyIso(thread));
}

/** Last-resort tie-break so equal timestamps keep one fixed order instead of following the incoming list order and flickering. */
function compareThreadIds(
  left: Pick<SidebarThreadSummary, "id">,
  right: Pick<SidebarThreadSummary, "id">,
): number {
  return left.id.localeCompare(right.id);
}

export interface ActivityViewModel {
  pinned: SidebarThreadSummary[];
  drafts: SidebarThreadSummary[];
  active: SidebarThreadSummary[];
  settled: SidebarThreadSummary[];
  snoozed: SidebarThreadSummary[];
}

/** The open thread and working threads keep their place so typing a follow-up never makes a row jump. */
function isParkedActivityDraft(
  thread: Pick<SidebarThreadSummary, "id" | "hasLiveTailWork" | "session" | "latestTurn">,
  input: {
    draftThreadIdSet: ReadonlySet<ThreadId> | null;
    activeThreadId: ThreadId | null;
  },
): boolean {
  if (!input.draftThreadIdSet?.has(thread.id)) return false;
  if (thread.id === input.activeThreadId) return false;
  return !(
    isThreadRunningForActivity(thread) ||
    thread.session?.orchestrationStatus === "starting" ||
    thread.latestTurn?.state === "running"
  );
}

export function buildActivityViewModel(input: {
  threads: readonly SidebarThreadSummary[];
  pinnedThreadIdSet: ReadonlySet<ThreadId>;
  draftThreadIdSet?: ReadonlySet<ThreadId>;
  preparingThreadIdSet?: ReadonlySet<ThreadId>;
  activeThreadId?: ThreadId | null;
  settledOverrideByThreadId?: ReadonlyMap<ThreadId, boolean>;
  projectFilterIds?: ReadonlySet<ProjectId> | null;
}): ActivityViewModel {
  const projectFilterIds = input.projectFilterIds ?? null;
  const draftOptions = {
    draftThreadIdSet: input.draftThreadIdSet ?? null,
    activeThreadId: input.activeThreadId ?? null,
  };
  const isDraft = (thread: SidebarThreadSummary) =>
    !input.preparingThreadIdSet?.has(thread.id) && isParkedActivityDraft(thread, draftOptions);
  const pinned: SidebarThreadSummary[] = [];
  const drafts: SidebarThreadSummary[] = [];
  const active: SidebarThreadSummary[] = [];
  const settled: SidebarThreadSummary[] = [];
  const snoozed: SidebarThreadSummary[] = [];

  for (const thread of input.threads) {
    if (!isActivityThread(thread, input.preparingThreadIdSet?.has(thread.id))) continue;
    if (projectFilterIds !== null && !projectFilterIds.has(thread.projectId)) continue;
    // The server clears snooze on expiry; client clocks must not surface a thread before that durable update, and pins cannot bypass snooze.
    if (thread.snoozedUntil != null) {
      snoozed.push(thread);
      continue;
    }
    if (input.pinnedThreadIdSet.has(thread.id)) {
      pinned.push(thread);
      continue;
    }
    if (isDraft(thread)) {
      drafts.push(thread);
      continue;
    }
    if (isThreadSettledForActivity(thread, input.settledOverrideByThreadId)) {
      settled.push(thread);
    } else {
      active.push(thread);
    }
  }

  const compareRecency = (left: SidebarThreadSummary, right: SidebarThreadSummary) =>
    resolveActivityRecencyMs(right) - resolveActivityRecencyMs(left) ||
    compareThreadIds(left, right);
  pinned.sort(
    (left, right) => Number(isDraft(right)) - Number(isDraft(left)) || compareRecency(left, right),
  );
  drafts.sort(compareRecency);
  active.sort(compareRecency);
  settled.sort((left, right) => {
    // Optimistically settled threads have no settledAt yet, so their latest activity stands in.
    const leftSettledMs = parseTimestampMs(left.settledAt) || resolveActivityRecencyMs(left);
    const rightSettledMs = parseTimestampMs(right.settledAt) || resolveActivityRecencyMs(right);
    return rightSettledMs - leftSettledMs || compareThreadIds(left, right);
  });

  snoozed.sort(
    (left, right) =>
      parseTimestampMs(left.snoozedUntil) - parseTimestampMs(right.snoozedUntil) ||
      compareThreadIds(left, right),
  );
  return { pinned, drafts, active, settled, snoozed };
}

export interface ActivityRows {
  readonly threads: readonly SidebarThreadSummary[];
  readonly childrenByRootId: ActivityChildFamilies["childrenByRootId"];
  readonly preparingThreadIdSet: ReadonlySet<ThreadId>;
  readonly settledOverrideByThreadId: ReadonlyMap<ThreadId, boolean>;
  readonly resolveOwnTier: ActivityPriorityTierResolver;
  readonly resolveChildTier: ActivityPriorityTierResolver;
  /** The more urgent of a thread's own tier and its children's. */
  readonly resolveRowTier: ActivityPriorityTierResolver;
}

const NO_SETTLED_OVERRIDES: ReadonlyMap<ThreadId, boolean> = new Map();
const NO_CHILDREN: ActivityChildFamilies["childrenByRootId"] = new Map();

export function resolveActivityRows(input: {
  threads: readonly SidebarThreadSummary[];
  pinnedThreadIdSet: ReadonlySet<ThreadId>;
  nestChildThreads: boolean;
  resolveStatus: (thread: SidebarThreadSummary) => Pick<ThreadStatusPill, "label"> | null;
  settledOverrideByThreadId?: ReadonlyMap<ThreadId, boolean>;
}): ActivityRows {
  const { threads, resolveStatus } = input;
  const preparingThreadIdSet = new Set(
    threads
      .filter((thread) => resolveStatus(thread)?.label === "Preparing worktree")
      .map((thread) => thread.id),
  );
  const families = input.nestChildThreads
    ? groupActivityChildFamilies(
        threads.filter((thread) => isActivityThread(thread, preparingThreadIdSet.has(thread.id))),
        input.pinnedThreadIdSet,
      )
    : null;
  const childrenByRootId = families?.childrenByRootId ?? NO_CHILDREN;
  const resolveOwnTier = (thread: SidebarThreadSummary) =>
    resolveActivityPriorityTier(resolveStatus(thread));
  const childTierByRootId = new Map<ThreadId, ActivityPriorityTier | null>();
  for (const [rootId, children] of childrenByRootId) {
    childTierByRootId.set(rootId, resolveChildThreadsTier(children, resolveOwnTier));
  }
  const resolveChildTier = (thread: SidebarThreadSummary) =>
    childTierByRootId.get(thread.id) ?? null;
  const ownOverrides = input.settledOverrideByThreadId ?? NO_SETTLED_OVERRIDES;
  const reopened = [...childTierByRootId].filter(([, tier]) => tier !== null);
  return {
    threads: families?.roots ?? threads,
    childrenByRootId,
    preparingThreadIdSet,
    settledOverrideByThreadId:
      reopened.length === 0
        ? ownOverrides
        : new Map([...ownOverrides, ...reopened.map(([rootId]) => [rootId, false] as const)]),
    resolveOwnTier,
    resolveChildTier,
    resolveRowTier: (thread) =>
      mostUrgentActivityPriorityTier(resolveOwnTier(thread), resolveChildTier(thread)),
  };
}

export type ActivityDateBucket = "today" | "yesterday" | "earlier";

export function resolveActivityDateBucket(
  thread: ActivityRecencyInput,
  nowMs: number,
): ActivityDateBucket {
  const startOfToday = new Date(nowMs);
  startOfToday.setHours(0, 0, 0, 0);
  const startOfYesterday = new Date(startOfToday);
  startOfYesterday.setDate(startOfYesterday.getDate() - 1);
  const recencyMs = resolveActivityRecencyMs(thread);
  if (recencyMs >= startOfToday.getTime()) return "today";
  if (recencyMs >= startOfYesterday.getTime()) return "yesterday";
  return "earlier";
}

export function splitActivityThreadsByDateBucket(
  threads: readonly SidebarThreadSummary[],
  nowMs: number,
): Record<ActivityDateBucket, SidebarThreadSummary[]> {
  const buckets: Record<ActivityDateBucket, SidebarThreadSummary[]> = {
    today: [],
    yesterday: [],
    earlier: [],
  };
  for (const thread of threads) {
    buckets[resolveActivityDateBucket(thread, nowMs)].push(thread);
  }
  return buckets;
}

export type ActivityGroupMode = "time" | "project";

export type ActivityProjectGroup =
  | {
      key: string;
      kind: "project";
      projectId: ProjectId;
      threads: SidebarThreadSummary[];
    }
  | {
      key: "chats";
      kind: "chats";
      projectIds: ProjectId[];
      threads: SidebarThreadSummary[];
    };

export function groupActivityThreadsByProject(
  threads: readonly SidebarThreadSummary[],
  isRealProject: (projectId: ProjectId) => boolean,
): ActivityProjectGroup[] {
  const groupByKey = new Map<string, ActivityProjectGroup>();
  for (const thread of threads) {
    const key = isRealProject(thread.projectId) ? `project:${thread.projectId}` : "chats";
    const group = groupByKey.get(key);
    if (group) {
      group.threads.push(thread);
      if (group.kind === "chats" && !group.projectIds.includes(thread.projectId)) {
        group.projectIds.push(thread.projectId);
      }
      continue;
    }
    groupByKey.set(
      key,
      isRealProject(thread.projectId)
        ? {
            key,
            kind: "project",
            projectId: thread.projectId,
            threads: [thread],
          }
        : {
            key: "chats",
            kind: "chats",
            projectIds: [thread.projectId],
            threads: [thread],
          },
    );
  }
  // Precomputed so the comparator stays O(1) per call instead of rescanning every thread on each comparison.
  const recencyByKey = new Map<string, number>();
  for (const group of groupByKey.values()) {
    let recencyMs = 0;
    for (const thread of group.threads) {
      recencyMs = Math.max(recencyMs, resolveActivityRecencyMs(thread));
    }
    recencyByKey.set(group.key, recencyMs);
  }

  return Array.from(groupByKey.values()).toSorted((left, right) => {
    return (
      recencyByKey.get(right.key)! - recencyByKey.get(left.key)! ||
      left.key.localeCompare(right.key)
    );
  });
}

export type ActivityScopeOption =
  | { kind: "project"; projectId: ProjectId; threadCount: number }
  | { kind: "chats"; projectIds: ProjectId[]; threadCount: number };

export function collectActivityScopeOptions(
  threads: readonly SidebarThreadSummary[],
  isRealProject: (projectId: ProjectId) => boolean,
  preparingThreadIdSet?: ReadonlySet<ThreadId>,
): ActivityScopeOption[] {
  const countByProjectId = new Map<ProjectId, number>();
  for (const thread of threads) {
    if (!isActivityThread(thread, preparingThreadIdSet?.has(thread.id))) continue;
    countByProjectId.set(thread.projectId, (countByProjectId.get(thread.projectId) ?? 0) + 1);
  }

  const options: ActivityScopeOption[] = [];
  const chatProjectIds: ProjectId[] = [];
  let chatThreadCount = 0;
  for (const [projectId, threadCount] of countByProjectId) {
    if (isRealProject(projectId)) {
      options.push({ kind: "project", projectId, threadCount });
    } else {
      chatProjectIds.push(projectId);
      chatThreadCount += threadCount;
    }
  }
  if (chatProjectIds.length > 0) {
    options.push({ kind: "chats", projectIds: chatProjectIds, threadCount: chatThreadCount });
  }
  return options.toSorted((left, right) => right.threadCount - left.threadCount);
}

export type ActivityScopeSelection = ProjectId | "chats" | null;

/** A selection whose option left the menu falls back to all projects instead of filtering the feed down to nothing. */
export function resolveActivityScope(
  scopeSelection: ActivityScopeSelection,
  scopeOptions: readonly ActivityScopeOption[],
): { scope: ActivityScopeSelection; projectFilterIds: Set<ProjectId> | null } {
  if (scopeSelection === null) return { scope: null, projectFilterIds: null };
  if (scopeSelection === "chats") {
    const chats = scopeOptions.find((option) => option.kind === "chats");
    if (!chats) return { scope: null, projectFilterIds: null };
    return { scope: "chats", projectFilterIds: new Set(chats.projectIds) };
  }
  const isOffered = scopeOptions.some(
    (option) => option.kind === "project" && option.projectId === scopeSelection,
  );
  if (!isOffered) return { scope: null, projectFilterIds: null };
  return { scope: scopeSelection, projectFilterIds: new Set([scopeSelection]) };
}

export type ActivityPriorityTier = "waiting" | "unread" | "working";

const ACTIVITY_PRIORITY_TIER_BY_STATUS: Record<ThreadStatusPill["label"], ActivityPriorityTier> = {
  "Pending Approval": "waiting",
  "Awaiting Input": "waiting",
  "Plan Ready": "waiting",
  Completed: "unread",
  Reminder: "unread",
  Working: "working",
  Connecting: "working",
  "Preparing worktree": "working",
  "In Background": "working",
};

const ACTIVITY_PRIORITY_TIER_RANK: Record<ActivityPriorityTier, number> = {
  waiting: 0,
  unread: 1,
  working: 2,
};

export function resolveActivityPriorityTier(
  status: Pick<ThreadStatusPill, "label"> | null,
): ActivityPriorityTier | null {
  return status === null ? null : ACTIVITY_PRIORITY_TIER_BY_STATUS[status.label];
}

type ActivityPriorityTierResolver = (thread: SidebarThreadSummary) => ActivityPriorityTier | null;

export function mostUrgentActivityPriorityTier(
  left: ActivityPriorityTier | null,
  right: ActivityPriorityTier | null,
): ActivityPriorityTier | null {
  if (left === null) return right;
  if (right === null) return left;
  return ACTIVITY_PRIORITY_TIER_RANK[right] < ACTIVITY_PRIORITY_TIER_RANK[left] ? right : left;
}

export function resolveChildThreadsTier(
  children: readonly SidebarThreadSummary[],
  resolveTier: ActivityPriorityTierResolver,
): ActivityPriorityTier | null {
  let tier: ActivityPriorityTier | null = null;
  for (const child of children) {
    tier = mostUrgentActivityPriorityTier(tier, resolveTier(child));
    if (tier === "waiting") break;
  }
  return tier;
}

export type ChildThreadsTone = "waiting" | "active" | "quiet";

export function resolveChildThreadsTone(tier: ActivityPriorityTier | null): ChildThreadsTone {
  if (tier === "waiting") return "waiting";
  return tier === null ? "quiet" : "active";
}

export function resolveActivityRowPullRequests(
  rowPullRequest: OrchestrationThreadPullRequest | null,
  links: ReadonlyArray<OrchestrationThreadPullRequestLink> | null | undefined,
): OrchestrationThreadPullRequest[] {
  if (rowPullRequest === null) return [];
  const rowKey = pullRequestLinkKey(rowPullRequest.url);
  const others = visiblePullRequestLinks(links)
    .filter((link) => pullRequestLinkKey(link.pullRequest.url) !== rowKey)
    .toSorted(compareLinkedPullRequests)
    .map((link) => link.pullRequest);
  return [rowPullRequest, ...others];
}

export function resolveActivityRowEmphasis(status: Pick<ThreadStatusPill, "label"> | null): {
  titleEmphasized: boolean;
  replySeen: boolean;
} {
  const tier = resolveActivityPriorityTier(status);
  return { titleEmphasized: tier === "waiting" || tier === "unread", replySeen: tier === null };
}

export interface ActivityChildFamilies {
  roots: SidebarThreadSummary[];
  childrenByRootId: ReadonlyMap<ThreadId, readonly SidebarThreadSummary[]>;
}

const NO_THREAD_IDS: ReadonlySet<ThreadId> = new Set();

export function groupActivityChildFamilies(
  threads: readonly SidebarThreadSummary[],
  detachedIds: ReadonlySet<ThreadId> = NO_THREAD_IDS,
): ActivityChildFamilies {
  const snoozedIds = new Set(
    threads.filter((thread) => thread.snoozedUntil != null).map((thread) => thread.id),
  );
  const familyDetachedIds = new Set([...detachedIds, ...snoozedIds]);
  for (const thread of threads) {
    if (thread.sourceThreadId && snoozedIds.has(thread.sourceThreadId)) {
      familyDetachedIds.add(thread.id);
    }
  }
  const families = groupSidebarThreadFamilies(
    nestAgentCreatedThreadEntries(threads, NO_THREAD_IDS, familyDetachedIds),
  );
  const roots: SidebarThreadSummary[] = [];
  const childrenByRootId = new Map<ThreadId, readonly SidebarThreadSummary[]>();
  for (const [root, ...descendants] of families) {
    if (!root) continue;
    roots.push(root.thread);
    if (descendants.length > 0) {
      childrenByRootId.set(
        root.rowId,
        descendants.map((entry) => entry.thread),
      );
    }
  }
  return { roots, childrenByRootId };
}

export function splitActivityFamilyChildren(
  children: readonly SidebarThreadSummary[],
  input: {
    resolveTier: ActivityPriorityTierResolver;
    activeThreadId: ThreadId | null;
    showQuiet: boolean;
  },
): { visible: SidebarThreadSummary[]; quietCount: number } {
  if (input.showQuiet) return { visible: [...children], quietCount: 0 };
  const visible: SidebarThreadSummary[] = [];
  let quietCount = 0;
  for (const child of children) {
    if (input.resolveTier(child) !== null || child.id === input.activeThreadId) {
      visible.push(child);
    } else {
      quietCount += 1;
    }
  }
  return { visible, quietCount };
}

export function expandActivityFamilyThreadIds(
  threadIds: readonly ThreadId[],
  visibleChildIdsByRootId: ReadonlyMap<ThreadId, readonly ThreadId[]>,
): ThreadId[] {
  if (visibleChildIdsByRootId.size === 0) return [...threadIds];
  return threadIds.flatMap((id) => [id, ...(visibleChildIdsByRootId.get(id) ?? [])]);
}

function compareActivityPriority(
  left: SidebarThreadSummary,
  right: SidebarThreadSummary,
  tierById: ReadonlyMap<ThreadId, ActivityPriorityTier>,
): number {
  return (
    ACTIVITY_PRIORITY_TIER_RANK[tierById.get(left.id)!] -
      ACTIVITY_PRIORITY_TIER_RANK[tierById.get(right.id)!] ||
    resolveActivityRecencyMs(right) - resolveActivityRecencyMs(left) ||
    compareThreadIds(left, right)
  );
}

export interface ActivityPriorityState {
  readonly threadIds: readonly ThreadId[];
  readonly sortedAtMs: number;
}

export function collectActivityPriorityCandidates(
  model: Pick<ActivityViewModel, "pinned" | "drafts" | "active">,
  settledOverrideByThreadId: ReadonlyMap<ThreadId, boolean>,
): SidebarThreadSummary[] {
  return [
    ...model.pinned.filter(
      (thread) => !isThreadSettledForActivity(thread, settledOverrideByThreadId),
    ),
    ...model.drafts,
    ...model.active,
  ];
}

export function resolveActivityPriority(input: {
  candidates: readonly SidebarThreadSummary[];
  resolveTier: ActivityPriorityTierResolver;
  previous: ActivityPriorityState | null;
  nowMs: number;
}): { threads: SidebarThreadSummary[]; state: ActivityPriorityState } {
  const candidateById = new Map(input.candidates.map((thread) => [thread.id, thread]));
  const tierById = new Map<ThreadId, ActivityPriorityTier>();
  for (const thread of input.candidates) {
    const tier = input.resolveTier(thread);
    if (tier !== null) tierById.set(thread.id, tier);
  }
  const byPriority = (left: SidebarThreadSummary, right: SidebarThreadSummary) =>
    compareActivityPriority(left, right, tierById);

  const previous = input.previous;
  if (previous === null) {
    const threads = input.candidates
      .filter((thread) => tierById.has(thread.id))
      .toSorted(byPriority);
    return {
      threads,
      state: { threadIds: threads.map((thread) => thread.id), sortedAtMs: input.nowMs },
    };
  }

  const listedIds = new Set(previous.threadIds);
  const createdSinceSort: SidebarThreadSummary[] = [];
  const joinedSinceSort: SidebarThreadSummary[] = [];
  for (const thread of input.candidates) {
    if (listedIds.has(thread.id) || !tierById.has(thread.id)) continue;
    if (parseTimestampMs(thread.createdAt) > previous.sortedAtMs) createdSinceSort.push(thread);
    else joinedSinceSort.push(thread);
  }
  const created = createdSinceSort.toSorted(
    (left, right) =>
      parseTimestampMs(right.createdAt) - parseTimestampMs(left.createdAt) ||
      compareThreadIds(left, right),
  );
  const joined = joinedSinceSort.toSorted(byPriority);
  const threads = [...created];
  for (const threadId of previous.threadIds) {
    const thread = candidateById.get(threadId);
    if (thread) threads.push(thread);
  }
  threads.push(...joined);
  // A row briefly not a candidate (Done then undone, a reconnect) keeps its slot so it returns where it was.
  return {
    threads,
    state: {
      threadIds: [
        ...created.map((thread) => thread.id),
        ...previous.threadIds,
        ...joined.map((thread) => thread.id),
      ],
      sortedAtMs: previous.sortedAtMs,
    },
  };
}

export function excludeActivityPriorityThreads(
  model: Pick<ActivityViewModel, "pinned" | "drafts" | "active">,
  priority: readonly SidebarThreadSummary[],
): Pick<ActivityViewModel, "pinned" | "drafts" | "active"> {
  if (priority.length === 0) {
    return { pinned: model.pinned, drafts: model.drafts, active: model.active };
  }
  const priorityIds = new Set(priority.map((thread) => thread.id));
  const notInPriority = (thread: SidebarThreadSummary) => !priorityIds.has(thread.id);
  return {
    pinned: model.pinned.filter(notInPriority),
    drafts: model.drafts.filter(notInPriority),
    active: model.active.filter(notInPriority),
  };
}

export function activityPriorityStatesEqual(
  left: ActivityPriorityState | null,
  right: ActivityPriorityState | null,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return (
    left.sortedAtMs === right.sortedAtMs &&
    left.threadIds.length === right.threadIds.length &&
    left.threadIds.every((threadId, index) => threadId === right.threadIds[index])
  );
}

function collectThreadsNeedingAttention(
  threads: readonly SidebarThreadSummary[],
  activeThreadId: ThreadId | null,
  resolveTier: ActivityPriorityTierResolver,
): { threads: SidebarThreadSummary[]; tierById: Map<ThreadId, ActivityPriorityTier> } {
  const tierById = new Map<ThreadId, ActivityPriorityTier>();
  const needing: SidebarThreadSummary[] = [];
  for (const thread of threads) {
    if (thread.id === activeThreadId || thread.snoozedUntil != null) continue;
    if (!isActivityThread(thread)) continue;
    const tier = resolveTier(thread);
    if (tier !== "waiting" && tier !== "unread") continue;
    tierById.set(thread.id, tier);
    needing.push(thread);
  }
  return { threads: needing, tierById };
}

export function hasActivityNeedingAttention(
  threads: readonly SidebarThreadSummary[],
  activeThreadId: ThreadId | null,
  resolveTier: ActivityPriorityTierResolver,
): boolean {
  return collectThreadsNeedingAttention(threads, activeThreadId, resolveTier).threads.length > 0;
}

export function findNextThreadNeedingAttention(
  threads: readonly SidebarThreadSummary[],
  activeThreadId: ThreadId | null,
  resolveTier: ActivityPriorityTierResolver,
): ThreadId | null {
  const needing = collectThreadsNeedingAttention(threads, null, resolveTier);
  const ordered = needing.threads.toSorted((left, right) =>
    compareActivityPriority(left, right, needing.tierById),
  );
  if (ordered.length === 0) return null;
  const currentIndex = ordered.findIndex((thread) => thread.id === activeThreadId);
  const next = ordered[(currentIndex + 1) % ordered.length];
  return next && next.id !== activeThreadId ? next.id : null;
}

export function resolveActivitySectionRows<T extends Pick<SidebarThreadSummary, "id">>(
  rows: readonly T[],
  options: { open: boolean; previewLimit: number; activeThreadId: ThreadId | null },
): { visible: T[]; revealed: T[] } {
  const activeIndex =
    options.activeThreadId === null
      ? -1
      : rows.findIndex((thread) => thread.id === options.activeThreadId);
  if (!options.open) {
    const activeRow = rows[activeIndex];
    return { visible: [], revealed: activeRow ? [activeRow] : [] };
  }
  const visible = rows.slice(0, options.previewLimit);
  const activeRow = rows[activeIndex];
  if (activeRow && activeIndex >= options.previewLimit) visible.push(activeRow);
  return { visible, revealed: [] };
}

/** The sidebar uses this same list for jump shortcuts, navigation, prewarming and PR refreshes so hidden classic-project state cannot leak in. */
export function collectVisibleActivityThreadIds(input: {
  groupMode: ActivityGroupMode;
  pinnedOpen: boolean;
  pinned: readonly SidebarThreadSummary[];
  priority: readonly SidebarThreadSummary[];
  drafts: readonly SidebarThreadSummary[];
  today: readonly SidebarThreadSummary[];
  yesterday: readonly SidebarThreadSummary[];
  earlierOpen: boolean;
  earlier: readonly SidebarThreadSummary[];
  projectGroups: readonly (readonly SidebarThreadSummary[])[];
  settledOpen: boolean;
  settled: readonly SidebarThreadSummary[];
  revealed?: {
    pinned: readonly SidebarThreadSummary[];
    earlier: readonly SidebarThreadSummary[];
    settled: readonly SidebarThreadSummary[];
  };
}): ThreadId[] {
  const visible: SidebarThreadSummary[] = [];
  if (input.pinnedOpen) visible.push(...input.pinned);
  if (input.revealed) visible.push(...input.revealed.pinned);
  if (input.groupMode === "project") {
    for (const group of input.projectGroups) visible.push(...group);
  } else {
    visible.push(...input.priority, ...input.drafts, ...input.today, ...input.yesterday);
    if (input.earlierOpen) visible.push(...input.earlier);
    if (input.revealed) visible.push(...input.revealed.earlier);
  }
  if (input.settledOpen) visible.push(...input.settled);
  if (input.revealed) visible.push(...input.revealed.settled);
  return [...new Set(visible.map((thread) => thread.id))];
}

export function collectUnreadActivityThreads(
  threads: readonly SidebarThreadSummary[],
): SidebarThreadSummary[] {
  return threads.filter(
    (thread) =>
      thread.snoozedUntil == null &&
      isActivityThread(thread) &&
      (hasUnseenCompletion(thread) || hasUnseenSnoozeReturn(thread)),
  );
}

/** Uses the server's reminder time rather than this device's clock, like opening the chat does. */
export function resolveActivityThreadReadAt(thread: SidebarThreadSummary): string | undefined {
  const completedAt = thread.latestTurn?.completedAt ?? undefined;
  const reminderAt = thread.snoozeReminderAt ?? undefined;
  if (reminderAt === undefined || !hasUnseenSnoozeReturn(thread)) return completedAt;
  return completedAt !== undefined && Date.parse(completedAt) > Date.parse(reminderAt)
    ? completedAt
    : reminderAt;
}

export function markActivityThreadsRead(
  threads: readonly SidebarThreadSummary[],
  onMarkThreadRead: (threadId: ThreadId, readAt: string | undefined) => void,
): void {
  for (const thread of threads) {
    onMarkThreadRead(thread.id, resolveActivityThreadReadAt(thread));
  }
}
