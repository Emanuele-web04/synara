// FILE: Sidebar.logic.ts
// Purpose: Shared sidebar sorting and status helpers used by the thread list UI.
// Exports: Sidebar row state derivation, add-project error helpers, sort utilities, and visibility helpers.

import {
  MAX_PINNED_PROJECTS,
  type ProjectAgentSummary,
  type ProjectId,
  type SpaceId,
  type ThreadId,
} from "@synara/contracts";
import { isGroupThreadRoute, isMateTaskThread } from "./SidebarGroupsSurface.logic";
import { isSidechatThread } from "@synara/shared/sidechatThread";
import { t } from "~/i18n";
import {
  collectArchivedWithThread,
  collectSubagentDescendants,
  collectThreadFamilyDescendants,
  isAgentCreatedChildThread,
} from "@synara/shared/threadHierarchy";
import { resolveThreadEnvironmentMode } from "@synara/shared/threadEnvironment";
import { isWorkspaceRootWithin, workspaceRootsEqual } from "@synara/shared/threadWorkspace";
import type { SidebarProjectSortOrder, SidebarThreadSortOrder } from "../appSettings";
import { resolveRestorableThreadRoute, type LastThreadRoute } from "../chatRouteRestore";
import type { ChatMessage, Project, SidebarThreadSummary, Thread } from "../types";
import { cn } from "../lib/utils";
import type { GitHubReviewRequestBadgeCount } from "../lib/githubInboxQueryOptions";
import {
  derivePinnedIds,
  getPinnedItems,
  isLatestPinMutation,
  orderPinnedItemsFirst,
} from "../pinning.logic";
import {
  SIDEBAR_ROW_ACTIVE_CLASS_NAME,
  SIDEBAR_ROW_HOVER_CLASS_NAME,
  SIDEBAR_ROW_IDLE_TEXT_CLASS_NAME,
  SIDEBAR_ROW_SNOOZE_REMINDER_CLASS_NAME,
  SIDEBAR_THREAD_ROW_BASE_CLASS_NAME,
} from "../sidebarRowStyles";
import { isDuplicateProjectCreateError } from "../lib/projectCreateRecovery";
import { isThreadReachableFromSpace } from "../lib/spaceNavigation";
import type { ServerWorkspacePaths } from "../lib/serverWorkspacePaths";
import {
  canSessionAnswerPendingRequests,
  hasLiveLatestTurn,
  findLatestProposedPlan,
  hasActionableProposedPlan,
  isLatestTurnSettled,
} from "../session-logic";
import { formatWorktreePathForDisplay } from "../worktreeCleanup";

export {
  extractDuplicateProjectCreateProjectId,
  isDuplicateProjectCreateError,
} from "../lib/projectCreateRecovery";

export const THREAD_SELECTION_SAFE_SELECTOR = "[data-thread-item], [data-thread-selection-safe]";
export const SIDEBAR_THREAD_PREWARM_LIMIT = 10;
export const DEBUG_FEATURE_FLAGS_MENU_STORAGE_KEY = "synara:show-debug-feature-flags-menu";
export type SidebarNewThreadEnvMode = "local" | "worktree";
export type SidebarView = "threads" | "groups";

// Values persisted before the Groups rename still say "studio"; fold them into the
// Groups view instead of dropping the user on an unknown surface.
export function normalizeSidebarView(value: unknown): SidebarView {
  return value === "groups" || value === "studio" ? "groups" : "threads";
}

export type SidebarActionBadge = {
  readonly text: string;
  readonly accessibleLabel: string;
};

export function isProjectsSidebarSurface(input: {
  readonly isOnSettings: boolean;
  readonly isOnGroups: boolean;
}): boolean {
  return !input.isOnSettings && !input.isOnGroups;
}

/** Keep partial review counts visible without presenting them as exact. */
export function resolvePullRequestReviewBadge(
  result: GitHubReviewRequestBadgeCount | undefined,
  translate: typeof t = t,
): SidebarActionBadge | null {
  if (!result) return null;
  if (result.incomplete) {
    return result.count > 0
      ? {
          text: `${result.count}+`,
          accessibleLabel: translate("workspace:reviewBadgeAtLeast", { count: result.count }),
        }
      : null;
  }
  return result.count > 0
    ? {
        text: String(result.count),
        accessibleLabel: translate("workspace:reviewBadge", { count: result.count }),
      }
    : null;
}

/** Sidebar badge = number of configured automations, matching the Automations "All" tab. */
export function resolveAutomationCountBadge(
  count: number | undefined,
  translate: typeof t = t,
): SidebarActionBadge | null {
  if (count === undefined) return null;
  return count > 0
    ? {
        text: String(count),
        accessibleLabel: translate("workspace:automationBadge", { count }),
      }
    : null;
}

/** Stable repository-resolution input for PR caches. Sidebar-only presentation changes such as
 * expand/collapse and ordering do not invalidate; project roots/names do. */
export function pullRequestRepositoryConfigFingerprint(
  projects: ReadonlyArray<Pick<Project, "id" | "kind" | "cwd" | "name" | "remoteName">>,
): string {
  return JSON.stringify(
    projects
      .filter((project) => project.kind === "project")
      .map((project) => [project.id, project.cwd, project.name, project.remoteName] as const)
      .toSorted((left, right) => left[0].localeCompare(right[0])),
  );
}

/**
 * Shared project roots can serve several threads, so their live Git status is environment state,
 * not thread ownership. Only a materialized worktree is thread-scoped: coding agents may checkout
 * or create a new branch there without going through Synara's branch picker, so its checked-out
 * branch is authoritative even when the persisted branch metadata is stale.
 */
export function shouldUseLivePullRequestForSidebarThread(input: {
  readonly threadBranch: string | null;
  readonly liveBranch: string | null;
  readonly hasDedicatedWorktree: boolean;
}): boolean {
  if (input.liveBranch === null) {
    return false;
  }
  return input.hasDedicatedWorktree;
}

export function resolveSidebarThreadPullRequest<
  T extends { readonly headBranch: string; readonly state: "open" | "closed" | "merged" },
>(input: {
  readonly threadBranch: string | null;
  readonly liveBranch: string | null;
  readonly hasLiveStatus: boolean;
  readonly hasDedicatedWorktree: boolean;
  readonly livePullRequest: T | null;
  readonly persistedPullRequest: T | null;
}): T | null {
  // A shared local checkout can move because another thread is working in the same project root.
  // Its live PR must never overwrite the durable PR explicitly associated with this thread.
  if (!input.hasDedicatedWorktree) {
    return input.persistedPullRequest;
  }

  // A settled (merged/closed) PR is the thread's outcome, not a claim about the current
  // checkout, so it stays visible after the checkout moves on — e.g. switching back to
  // main after merging must flip the badge to "merged", not drop it and let stale
  // metadata elsewhere keep it "open".
  const settledPersistedPullRequest =
    input.persistedPullRequest !== null && input.persistedPullRequest.state !== "open"
      ? input.persistedPullRequest
      : null;
  const persistedValidationBranch =
    input.hasLiveStatus && input.hasDedicatedWorktree ? input.liveBranch : input.threadBranch;
  const persistedPullRequest =
    input.persistedPullRequest !== null &&
    (persistedValidationBranch === null ||
      input.persistedPullRequest.headBranch === persistedValidationBranch)
      ? input.persistedPullRequest
      : settledPersistedPullRequest;
  if (!input.hasLiveStatus) {
    return persistedPullRequest;
  }
  if (input.liveBranch === null && input.hasDedicatedWorktree) {
    return settledPersistedPullRequest;
  }
  if (!shouldUseLivePullRequestForSidebarThread(input)) {
    return persistedPullRequest;
  }
  if (input.livePullRequest !== null) {
    return input.livePullRequest;
  }
  return persistedPullRequest !== null && persistedPullRequest.headBranch === input.liveBranch
    ? persistedPullRequest
    : settledPersistedPullRequest;
}

type SidebarProject = {
  id: string;
  name: string;
  createdAt?: string | undefined;
  updatedAt?: string | undefined;
};
export type SidebarThreadSortInput = {
  createdAt: string;
  updatedAt?: string | undefined;
  latestUserMessageAt?: string | null | undefined;
  snoozeReminderAt?: string | null | undefined;
  messages?: ReadonlyArray<Pick<ChatMessage, "role" | "createdAt">> | undefined;
  // Present on real thread summaries; lets finished-but-unseen threads float to
  // the top of the sort (see sortThreadsForSidebar). Optional so minimal test
  // fixtures and legacy shapes keep plain timestamp ordering.
  latestTurn?: Thread["latestTurn"] | undefined;
  lastVisitedAt?: Thread["lastVisitedAt"] | undefined;
  hasLiveTailWork?: boolean | undefined;
  session?: Thread["session"] | undefined;
};

function nonEmptyDisplayValue(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

function differentDisplayValue(
  value: string | null | undefined,
  existing: string | null,
): string | null {
  const normalized = nonEmptyDisplayValue(value);
  if (!normalized) {
    return null;
  }
  return existing !== null && normalized === existing ? null : normalized;
}

/**
 * Display label for the container a thread lives in: real projects show their
 * user-facing name, while project-less containers (home chats, studio) read as
 * the app itself. Single rule shared by the Activity rows, pinned-row
 * suffixes, and thread hover cards, so a chat's auto-generated slug folder
 * never leaks into the UI as a fake "project name".
 */
export function resolveThreadProjectLabel(
  project: Pick<Project, "kind" | "name" | "folderName"> | null | undefined,
): string {
  if (!project || project.kind !== "project") {
    return "Synara";
  }
  return nonEmptyDisplayValue(project.name) ?? project.folderName;
}

/**
 * Primary label for a project row in the Threads sidebar.
 *
 * Always prefer the configured display name (`project.name`, which already
 * reflects `localName` when set). Do not render the underlying folder name as a
 * competing sibling: a previous shrink-0 muted suffix could crowd the display
 * name out of a narrow row and leave only a greyed-out folder label visible,
 * while the hover card correctly showed the configured name (#1000). Folder
 * identity stays in the project hover card path row.
 */
export function resolveSidebarProjectRowLabel(
  project: Pick<Project, "name" | "folderName">,
): string {
  return nonEmptyDisplayValue(project.name) ?? project.folderName;
}

/**
 * Accessible name for a sidebar thread row. The row renders a `role="button"`
 * div whose only other label comes from the truncated title span — an explicit
 * name keeps the control identifiable to assistive tech and automation even
 * when the visible text is clipped or carries status glyphs.
 */
export function resolveThreadRowAriaLabel(thread: Pick<SidebarThreadSummary, "title">): string {
  const title = nonEmptyDisplayValue(thread.title);
  return title === null ? "Open thread" : `Open ${title}`;
}

export type SidebarThreadHoverMetadata = {
  projectName: string;
  projectCwd: string | null;
  sourceProjectName: string | null;
  branch: string | null;
  worktreeName: string | null;
};

/** Prefer the branch captured from the active workspace. The associated worktree branch is a
 * durable handoff/recovery identity and can legitimately lag after an agent checks out a branch. */
export function resolveThreadDisplayBranch(
  thread: Pick<
    SidebarThreadSummary,
    "envMode" | "branch" | "worktreePath" | "associatedWorktreeBranch"
  >,
): string | null {
  const currentBranch = nonEmptyDisplayValue(thread.branch);
  if (currentBranch !== null) return currentBranch;

  const isActiveWorktree =
    resolveThreadEnvironmentMode({
      envMode: thread.envMode,
      worktreePath: thread.worktreePath,
    }) === "worktree";
  return isActiveWorktree ? null : nonEmptyDisplayValue(thread.associatedWorktreeBranch);
}

export function resolveThreadHoverCardMetadata(input: {
  thread: Pick<
    SidebarThreadSummary,
    "envMode" | "branch" | "worktreePath" | "associatedWorktreePath" | "associatedWorktreeBranch"
  >;
  project: Pick<Project, "kind" | "name" | "folderName" | "cwd"> | null;
}): SidebarThreadHoverMetadata {
  const projectName = resolveThreadProjectLabel(input.project);
  const activeWorktreePath = nonEmptyDisplayValue(input.thread.worktreePath);
  const isWorktree =
    resolveThreadEnvironmentMode({
      envMode: input.thread.envMode,
      worktreePath: activeWorktreePath,
    }) === "worktree";
  const associatedWorktreePath = nonEmptyDisplayValue(input.thread.associatedWorktreePath);
  const worktreePath = isWorktree ? (associatedWorktreePath ?? activeWorktreePath) : null;

  return {
    projectName,
    projectCwd: input.project?.cwd ?? null,
    sourceProjectName: isWorktree
      ? differentDisplayValue(input.project?.folderName, projectName)
      : null,
    branch: resolveThreadDisplayBranch(input.thread),
    worktreeName: worktreePath ? formatWorktreePathForDisplay(worktreePath) : null,
  };
}

export function isLoopbackHostname(hostname: string): boolean {
  const normalizedHostname = hostname.trim().toLowerCase().replace(/\.$/, "");

  return (
    normalizedHostname === "localhost" ||
    normalizedHostname === "127.0.0.1" ||
    normalizedHostname === "::1" ||
    normalizedHostname === "[::1]"
  );
}

export function shouldShowDebugFeatureFlagsMenu(input: {
  readonly isDev: boolean;
  readonly hostname: string;
  readonly storageValue: string | null;
}): boolean {
  return input.isDev && isLoopbackHostname(input.hostname) && input.storageValue === "true";
}

export type SidebarProjectEntry = {
  kind: "thread";
  rowId: ThreadId;
  thread: SidebarThreadSummary;
  /** Nesting level (0 = top level); only set when agent-created threads are nested. */
  depth?: number;
  childCount?: number;
  childrenCollapsed?: boolean;
  /** Last child under its parent: the parent's stem hooks into this row and ends. Only set at depth > 0. */
  isLastChild?: boolean;
  /** Per ancestor level above the parent's: whether that ancestor's stem runs past this row. Only set at depth > 0. */
  guideContinues?: readonly boolean[];
};

const isAgentCreatedChild = isAgentCreatedChildThread;

/** Splits nested entries into runs of a top-level row plus its visible descendants. */
export function groupSidebarThreadFamilies(
  entries: readonly SidebarProjectEntry[],
): SidebarProjectEntry[][] {
  const families: SidebarProjectEntry[][] = [];
  for (const entry of entries) {
    const family = families.at(-1);
    const isDescendantOfCurrentFamily = (entry.depth ?? 0) > 0;
    if (family && isDescendantOfCurrentFamily) {
      family.push(entry);
    } else {
      families.push([entry]);
    }
  }
  return families;
}

/** Direct agent-created children per creator thread, for hover cards and folded clusters. */
export function groupAgentCreatedChildren(
  threads: readonly SidebarThreadSummary[],
): Map<ThreadId, SidebarThreadSummary[]> {
  const children = new Map<ThreadId, SidebarThreadSummary[]>();
  for (const thread of threads) {
    if (!isAgentCreatedChild(thread) || !thread.sourceThreadId) {
      continue;
    }
    const siblings = children.get(thread.sourceThreadId);
    if (siblings) {
      siblings.push(thread);
    } else {
      children.set(thread.sourceThreadId, [thread]);
    }
  }
  return children;
}

/** Every agent-created descendant of a thread, nearest first; stops at cycles. */
export function collectAgentCreatedDescendants(
  threadId: ThreadId,
  childrenByParent: ReadonlyMap<ThreadId, readonly SidebarThreadSummary[]> | null,
): SidebarThreadSummary[] {
  const descendants: SidebarThreadSummary[] = [];
  if (!childrenByParent) {
    return descendants;
  }
  const seen = new Set<ThreadId>([threadId]);
  const queue = [...(childrenByParent.get(threadId) ?? [])];
  for (let index = 0; index < queue.length; index += 1) {
    const thread = queue[index]!;
    if (seen.has(thread.id)) {
      continue;
    }
    seen.add(thread.id);
    descendants.push(thread);
    queue.push(...(childrenByParent.get(thread.id) ?? []));
  }
  return descendants;
}

/**
 * Reorders threads depth-first so agent-created threads (synara_mcp) sit under the thread that
 * created them in the same project. A thread whose creator is absent or in another project,
 * or that is in `detachedIds` (such as a pinned thread), stays top-level with its children.
 */
export function nestAgentCreatedThreadEntries(
  threads: readonly SidebarThreadSummary[],
  collapsedParentIds: ReadonlySet<ThreadId>,
  detachedIds: ReadonlySet<ThreadId> = new Set(),
): SidebarProjectEntry[] {
  const projectByThreadId = new Map(threads.map((thread) => [thread.id, thread.projectId]));
  const childrenByParent = new Map<ThreadId, SidebarThreadSummary[]>();
  const roots: SidebarThreadSummary[] = [];
  for (const thread of threads) {
    const parentId = thread.sourceThreadId;
    if (
      isAgentCreatedChild(thread) &&
      parentId &&
      projectByThreadId.get(parentId) === thread.projectId &&
      !detachedIds.has(thread.id)
    ) {
      const siblings = childrenByParent.get(parentId);
      if (siblings) {
        siblings.push(thread);
      } else {
        childrenByParent.set(parentId, [thread]);
      }
    } else {
      roots.push(thread);
    }
  }

  const entries: SidebarProjectEntry[] = [];
  const visited = new Set<ThreadId>();
  // Hidden subtrees count as visited so the cycle fallback below doesn't resurrect them.
  const markHidden = (thread: SidebarThreadSummary) => {
    if (visited.has(thread.id)) {
      return;
    }
    visited.add(thread.id);
    for (const child of childrenByParent.get(thread.id) ?? []) {
      markHidden(child);
    }
  };
  const visit = (
    thread: SidebarThreadSummary,
    depth: number,
    guideContinues: readonly boolean[],
    isLastChild: boolean,
  ) => {
    if (visited.has(thread.id)) {
      return;
    }
    visited.add(thread.id);
    const children = childrenByParent.get(thread.id) ?? [];
    const collapsed = children.length > 0 && collapsedParentIds.has(thread.id);
    const entry: SidebarProjectEntry = { kind: "thread", rowId: thread.id, thread, depth };
    if (children.length > 0) {
      entry.childCount = children.length;
      entry.childrenCollapsed = collapsed;
    }
    if (depth > 0) {
      entry.isLastChild = isLastChild;
      entry.guideContinues = guideContinues;
    }
    entries.push(entry);
    if (collapsed) {
      for (const child of children) {
        markHidden(child);
      }
      return;
    }
    const visible = children.filter((child) => !visited.has(child.id));
    // This row's own stem keeps running below it unless it was the last sibling.
    const childGuides = depth > 0 ? [...guideContinues, !isLastChild] : guideContinues;
    visible.forEach((child, index) => {
      visit(child, depth + 1, childGuides, index === visible.length - 1);
    });
  };
  for (const root of roots) {
    visit(root, 0, [], false);
  }
  // Cycles (A↔B) have no root; surface any unvisited thread at the top level.
  for (const thread of threads) {
    visit(thread, 0, [], false);
  }
  return entries;
}

/** Creator chain of an agent-created thread, nearest first; stops at cycles. */
export function agentCreatedAncestorIds(
  threadId: ThreadId,
  threads: readonly SidebarThreadSummary[],
): ThreadId[] {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const ancestors: ThreadId[] = [];
  const visitedAncestorIds = new Set<ThreadId>();
  let current = byId.get(threadId);
  while (current && isAgentCreatedChild(current) && current.sourceThreadId) {
    const parentId = current.sourceThreadId;
    if (parentId === threadId || visitedAncestorIds.has(parentId)) {
      break;
    }
    visitedAncestorIds.add(parentId);
    ancestors.push(parentId);
    current = byId.get(parentId);
  }
  return ancestors;
}

/**
 * Agent-created descendants the sidebar nests under a thread, nearest first: in their
 * creator's project and not in `detachedIds` (pinned rows sit in Pinned instead).
 */
export function collectNestedChildThreads(
  threadId: ThreadId,
  threads: readonly SidebarThreadSummary[],
  detachedIds: ReadonlySet<ThreadId> = new Set(),
): SidebarThreadSummary[] {
  return collectThreadFamilyDescendants(
    threads.filter((thread) => thread.archivedAt == null),
    threadId,
    (child, creator) => child.projectId === creator.projectId && !detachedIds.has(child.id),
  ).filter(isAgentCreatedChild);
}

/** Nested child threads a user archive of `threadId` takes along, by the server's own rule. */
export function collectChildThreadsArchivedWith(
  threadId: ThreadId,
  threads: readonly SidebarThreadSummary[],
): SidebarThreadSummary[] {
  return collectArchivedWithThread(threads, threadId, true).filter(isAgentCreatedChild);
}

/**
 * Orders thread ids so each agent-created child comes before the threads that created it.
 * A creator's archive takes its idle children along, so a batch that archives the creator
 * first would then fail on children that are already archived.
 */
export function orderAgentCreatedChildrenFirst(
  threadIds: readonly ThreadId[],
  threads: readonly SidebarThreadSummary[],
): ThreadId[] {
  const depthById = new Map(
    threadIds.map((threadId) => [threadId, agentCreatedAncestorIds(threadId, threads).length]),
  );
  return threadIds.toSorted(
    (left, right) => (depthById.get(right) ?? 0) - (depthById.get(left) ?? 0),
  );
}

export type SidebarThreadHoverAnchorScope = "pinned" | "chat" | "project" | "activity";

export function createSidebarThreadHoverAnchorId(input: {
  scope: SidebarThreadHoverAnchorScope;
  threadId: ThreadId;
}): string {
  return `${input.scope}:${input.threadId}`;
}

export type SidebarDerivedProjectData = {
  allProjectThreadCount: number;
  projectThreads: SidebarThreadSummary[];
  orderedProjectThreadIds: ThreadId[];
  visibleEntries: SidebarProjectEntry[];
  /** Extra "Show more" pages currently applied, clamped to the real row count. */
  threadListExtraPages: number;
  canShowMoreThreads: boolean;
  canShowLessThreads: boolean;
  activeEntryId: ThreadId | null;
  projectStatus: ReturnType<typeof resolveProjectStatusIndicator>;
};

export interface ThreadStatusPill {
  label:
    | "Working"
    | "Connecting"
    | "Preparing worktree"
    | "Completed"
    | "Pending Approval"
    | "Awaiting Input"
    | "Plan Ready"
    | "In Background"
    | "Reminder";
  colorClass: string;
  dotClass: string;
  pulse: boolean;
  dismissible?: boolean;
  dismissalKey?: string;
  /** Outstanding background tasks behind an "In Background" status. */
  backgroundTaskCount?: number;
}

/**
 * Which status — if any — a sidebar row shows in its trailing glyph slot.
 * Single owner of the visibility rule so the classic thread rows, the collapsed
 * project rows and the Activity rows can never disagree about when a spinner or
 * an unread-completion dot is on screen; only the surface-specific suppressions
 * are passed in.
 *
 * - `slotOccupied`: another affordance owns the slot right now (e.g. the thread
 *   jump shortcut label), so the status stays hidden until it clears.
 * - `isActive`: the row's thread is open, so a completion the user is already
 *   looking at is not advertised as unread.
 *
 * Every other status still asks something of the user (or is live work), so it
 * survives even on a dimmed/settled row.
 */
export function resolveThreadStatusTrailingIndicator(input: {
  status: ThreadStatusPill | null;
  slotOccupied?: boolean;
  isActive?: boolean;
}): ThreadStatusPill | null {
  const { status } = input;
  if (status === null || input.slotOccupied === true) {
    return null;
  }
  if ((status.label === "Completed" || status.label === "Reminder") && input.isActive === true) {
    return null;
  }
  return status;
}

export const THREAD_STATUS_LABEL_KEYS: Record<ThreadStatusPill["label"], string> = {
  "Pending Approval": "workspace:pendingApproval",
  "Awaiting Input": "workspace:awaitingInput",
  "Plan Ready": "chat:planReady",
  "In Background": "workspace:inBackground",
  Reminder: "workspace:reminder",
  Working: "workspace:status_working",
  Connecting: "chat:composer_connecting",
  "Preparing worktree": "workspace:composer_preparingWorktree",
  Completed: "workspace:triageOutcome_completed",
};

const THREAD_STATUS_PRIORITY: Record<ThreadStatusPill["label"], number> = {
  "Pending Approval": 5,
  "Awaiting Input": 4,
  Working: 3,
  Connecting: 3,
  "Preparing worktree": 3,
  "Plan Ready": 2,
  "In Background": 2,
  Reminder: 2,
  Completed: 1,
};

type ThreadStatusInput = Pick<
  Thread,
  "interactionMode" | "latestTurn" | "lastVisitedAt" | "session" | "updatedAt"
> & {
  proposedPlans?: Thread["proposedPlans"] | undefined;
  hasActionableProposedPlan?: boolean | undefined;
  hasLiveTailWork?: boolean | undefined;
  pendingBackgroundWorkCount?: number | undefined;
  dismissedStatusKey?: string | undefined;
  snoozedUntil?: string | null | undefined;
  snoozeReminderAt?: string | null | undefined;
};

function createThreadStatusDismissalKey(
  label: Extract<ThreadStatusPill["label"], "Pending Approval" | "Awaiting Input" | "Plan Ready">,
  thread: ThreadStatusInput,
): string {
  return [
    label,
    thread.updatedAt ?? "",
    thread.latestTurn?.turnId ?? "",
    thread.latestTurn?.completedAt ?? "",
    thread.session?.updatedAt ?? "",
  ].join(":");
}

function createCompletedDismissalKey(thread: ThreadStatusInput): string | null {
  if (!thread.latestTurn?.completedAt) {
    return null;
  }

  return ["Completed", thread.latestTurn.turnId, thread.latestTurn.completedAt].join(":");
}

export function hasUnseenCompletion(thread: Pick<Thread, "latestTurn" | "lastVisitedAt">): boolean {
  if (!thread.latestTurn?.completedAt) return false;
  const completedAt = Date.parse(thread.latestTurn.completedAt);
  if (Number.isNaN(completedAt)) return false;
  if (!thread.lastVisitedAt) return true;

  const lastVisitedAt = Date.parse(thread.lastVisitedAt);
  if (Number.isNaN(lastVisitedAt)) return true;
  return completedAt > lastVisitedAt;
}

/** A chat that came back from snooze stays unread until it is opened after the reminder. */
export function hasUnseenSnoozeReturn(thread: {
  snoozedUntil?: string | null | undefined;
  snoozeReminderAt?: string | null | undefined;
  lastVisitedAt?: string | undefined;
}): boolean {
  if (thread.snoozedUntil != null || thread.snoozeReminderAt == null) return false;
  const reminderAt = Date.parse(thread.snoozeReminderAt);
  if (Number.isNaN(reminderAt)) return false;
  if (!thread.lastVisitedAt) return true;
  const lastVisitedAt = Date.parse(thread.lastVisitedAt);
  return Number.isNaN(lastVisitedAt) || reminderAt > lastVisitedAt;
}

export function shouldClearThreadSelectionOnMouseDown(target: HTMLElement | null): boolean {
  if (target === null) return true;
  return !target.closest(THREAD_SELECTION_SAFE_SELECTOR);
}

export function resolveSidebarNewThreadEnvMode(input: {
  requestedEnvMode?: SidebarNewThreadEnvMode;
  defaultEnvMode: SidebarNewThreadEnvMode;
}): SidebarNewThreadEnvMode {
  return input.requestedEnvMode ?? input.defaultEnvMode;
}

export type SettingsBackTarget =
  | {
      kind: "thread";
      threadId: string;
      splitViewId?: string | undefined;
    }
  | {
      kind: "home";
    };

export function resolveSettingsBackTarget(input: {
  lastThreadRoute: LastThreadRoute | null;
  availableThreadIds: ReadonlySet<string>;
  latestThreadId: string | null;
  availableSplitViewIds?: ReadonlySet<string>;
}): SettingsBackTarget {
  const restorableRoute = resolveRestorableThreadRoute({
    lastThreadRoute: input.lastThreadRoute,
    availableThreadIds: input.availableThreadIds,
    ...(input.availableSplitViewIds ? { availableSplitViewIds: input.availableSplitViewIds } : {}),
  });

  if (restorableRoute) {
    return {
      kind: "thread",
      threadId: restorableRoute.threadId,
      splitViewId: restorableRoute.splitViewId,
    };
  }

  if (input.latestThreadId) {
    return {
      kind: "thread",
      threadId: input.latestThreadId,
    };
  }

  return { kind: "home" };
}

// Drops remembered "show more" paging for projects that are currently collapsed.
export function pruneProjectThreadListPagingForCollapsedProjects<
  T extends Pick<Project, "cwd" | "expanded">,
>(input: {
  threadListExtraPagesByProjectCwd: ReadonlyMap<string, number>;
  projects: readonly T[];
  normalizeProjectCwd: (cwd: string) => string;
}): ReadonlyMap<string, number> {
  const { normalizeProjectCwd, projects, threadListExtraPagesByProjectCwd } = input;
  const collapsedProjectCwds = new Set(
    projects
      .filter((project) => !project.expanded)
      .map((project) => normalizeProjectCwd(project.cwd))
      .filter((cwd) => cwd.length > 0),
  );

  if (collapsedProjectCwds.size === 0) {
    return threadListExtraPagesByProjectCwd;
  }

  let changed = false;
  const nextThreadListExtraPagesByProjectCwd = new Map<string, number>();
  for (const [cwd, extraPages] of threadListExtraPagesByProjectCwd) {
    if (collapsedProjectCwds.has(cwd)) {
      changed = true;
      continue;
    }
    nextThreadListExtraPagesByProjectCwd.set(cwd, extraPages);
  }

  return changed ? nextThreadListExtraPagesByProjectCwd : threadListExtraPagesByProjectCwd;
}

export function resolveThreadRowClassName(input: {
  isActive: boolean;
  isSelected: boolean;
  isSnoozeReminder?: boolean;
}): string {
  // The in-flow trailing cluster keeps metadata and shortcut hints clear of the title.
  const baseClassName = SIDEBAR_THREAD_ROW_BASE_CLASS_NAME;

  if (input.isSelected && input.isActive) {
    return cn(baseClassName, SIDEBAR_ROW_ACTIVE_CLASS_NAME);
  }

  if (input.isSelected) {
    return cn(baseClassName, SIDEBAR_ROW_ACTIVE_CLASS_NAME);
  }

  if (input.isActive) {
    return cn(baseClassName, SIDEBAR_ROW_ACTIVE_CLASS_NAME);
  }

  return cn(
    baseClassName,
    SIDEBAR_ROW_IDLE_TEXT_CLASS_NAME,
    SIDEBAR_ROW_HOVER_CLASS_NAME,
    input.isSnoozeReminder === true && SIDEBAR_ROW_SNOOZE_REMINDER_CLASS_NAME,
  );
}

// Single definition of "this thread is actively doing work" shared by the
// Working status pill and the sidebar sort, so a thread's position and its
// pill never disagree.
export function isThreadActivelyWorking(thread: {
  hasLiveTailWork?: boolean | undefined;
  session?: Thread["session"] | undefined;
  latestTurn?: Thread["latestTurn"] | undefined;
}): boolean {
  if (thread.hasLiveTailWork === true) {
    return true;
  }
  const session = thread.session ?? null;
  return (
    session?.status === "running" &&
    (thread.latestTurn == null || hasLiveLatestTurn(thread.latestTurn, session))
  );
}

export function resolveThreadStatusPill(input: {
  thread: ThreadStatusInput;
  hasPendingApprovals: boolean;
  hasPendingUserInput: boolean;
  isPreparingWorktree?: boolean;
}): ThreadStatusPill | null {
  const { thread } = input;
  // A dead session can't receive approval/input answers anymore — drop the
  // actionable pills instead of advertising a request nobody can fulfill.
  // Mirrored by the kanban board's deriveKanbanColumn.
  const canAnswerPendingRequests = canSessionAnswerPendingRequests(thread.session);
  const hasPendingApprovals = input.hasPendingApprovals && canAnswerPendingRequests;
  const hasPendingUserInput = input.hasPendingUserInput && canAnswerPendingRequests;

  if (hasPendingApprovals) {
    const dismissalKey = createThreadStatusDismissalKey("Pending Approval", thread);
    if (thread.dismissedStatusKey === dismissalKey) {
      return null;
    }
    return {
      label: "Pending Approval",
      colorClass: "text-amber-600 dark:text-amber-300/90",
      dotClass: "bg-amber-500 dark:bg-amber-300/90",
      pulse: false,
      dismissible: true,
      dismissalKey,
    };
  }

  if (hasPendingUserInput) {
    const dismissalKey = createThreadStatusDismissalKey("Awaiting Input", thread);
    if (thread.dismissedStatusKey === dismissalKey) {
      return null;
    }
    return {
      label: "Awaiting Input",
      colorClass: "text-indigo-600 dark:text-indigo-300/90",
      dotClass: "bg-indigo-500 dark:bg-indigo-300/90",
      pulse: false,
      dismissible: true,
      dismissalKey,
    };
  }

  if (isThreadActivelyWorking(thread)) {
    return {
      label: "Working",
      colorClass: "text-sky-600 dark:text-sky-300/80",
      dotClass: "bg-sky-500 dark:bg-sky-300/80",
      pulse: true,
      dismissible: false,
    };
  }

  if (thread.session?.status === "connecting") {
    return {
      label: "Connecting",
      colorClass: "text-sky-600 dark:text-sky-300/80",
      dotClass: "bg-sky-500 dark:bg-sky-300/80",
      pulse: true,
      dismissible: false,
    };
  }

  if (input.isPreparingWorktree) {
    return {
      label: "Preparing worktree",
      colorClass: "text-sky-600 dark:text-sky-300/80",
      dotClass: "bg-sky-500 dark:bg-sky-300/80",
      pulse: true,
      dismissible: false,
    };
  }

  if (!isThreadActivelyWorking(thread) && (thread.pendingBackgroundWorkCount ?? 0) > 0) {
    return {
      label: "In Background",
      colorClass: "text-sky-600 dark:text-sky-300/80",
      dotClass: "bg-sky-500 dark:bg-sky-300/80",
      pulse: false,
      dismissible: false,
      backgroundTaskCount: thread.pendingBackgroundWorkCount ?? 0,
    };
  }

  const hasPlanReadyPrompt =
    !hasPendingUserInput &&
    !thread.hasLiveTailWork &&
    thread.interactionMode === "plan" &&
    isLatestTurnSettled(thread.latestTurn, thread.session) &&
    (thread.hasActionableProposedPlan ??
      hasActionableProposedPlan(
        findLatestProposedPlan(thread.proposedPlans ?? [], thread.latestTurn?.turnId ?? null),
      ));
  if (hasPlanReadyPrompt) {
    const dismissalKey = createThreadStatusDismissalKey("Plan Ready", thread);
    if (thread.dismissedStatusKey === dismissalKey) {
      return null;
    }
    return {
      label: "Plan Ready",
      colorClass: "text-violet-600 dark:text-violet-300/90",
      dotClass: "bg-violet-500 dark:bg-violet-300/90",
      pulse: false,
      dismissible: true,
      dismissalKey,
    };
  }

  if (hasUnseenSnoozeReturn(thread)) {
    const dismissalKey = ["Reminder", thread.snoozeReminderAt].join(":");
    if (thread.dismissedStatusKey !== dismissalKey) {
      return {
        label: "Reminder",
        colorClass: "text-info",
        dotClass: "bg-info",
        pulse: false,
        dismissible: true,
        dismissalKey,
      };
    }
  }

  if (!thread.hasLiveTailWork && hasUnseenCompletion(thread)) {
    const dismissalKey = createCompletedDismissalKey(thread);
    if (dismissalKey && thread.dismissedStatusKey === dismissalKey) {
      return null;
    }
    return {
      label: "Completed",
      colorClass: "text-emerald-600 dark:text-emerald-300/90",
      dotClass: "bg-emerald-500 dark:bg-emerald-300/90",
      pulse: false,
      dismissible: true,
      ...(dismissalKey ? { dismissalKey } : {}),
    };
  }

  return null;
}

export function resolveProjectStatusIndicator(
  statuses: ReadonlyArray<ThreadStatusPill | null>,
): ThreadStatusPill | null {
  let highestPriorityStatus: ThreadStatusPill | null = null;

  for (const status of statuses) {
    if (status === null) continue;
    if (
      highestPriorityStatus === null ||
      THREAD_STATUS_PRIORITY[status.label] > THREAD_STATUS_PRIORITY[highestPriorityStatus.label]
    ) {
      highestPriorityStatus = status;
    }
  }

  return highestPriorityStatus;
}

export function findWorkspaceRootMatch<T>(
  items: readonly T[],
  targetWorkspaceRoot: string,
  getWorkspaceRoot: (item: T) => string,
): T | undefined {
  return items.find((item) => workspaceRootsEqual(getWorkspaceRoot(item), targetWorkspaceRoot));
}

// Finds the item whose workspace root most specifically contains `targetPath`
// (equal to it, or its closest ancestor). Used to attribute a dev server's cwd
// to a project even when it runs from a monorepo subdirectory; the deepest root
// wins so a nested project beats its parent.
export function findDeepestWorkspaceRootMatch<T>(
  items: readonly T[],
  targetPath: string,
  getWorkspaceRoot: (item: T) => string,
): T | undefined {
  let best: T | undefined;
  let bestRootLength = -1;
  for (const item of items) {
    const root = getWorkspaceRoot(item);
    if (!isWorkspaceRootWithin(targetPath, root)) {
      continue;
    }
    if (root.length > bestRootLength) {
      best = item;
      bestRootLength = root.length;
    }
  }
  return best;
}

export async function runExclusiveProjectAddition<T>(
  lock: { current: boolean },
  operation: () => Promise<T>,
): Promise<T> {
  if (lock.current) {
    throw new Error("Another project is already being added.");
  }

  lock.current = true;
  try {
    return await operation();
  } finally {
    lock.current = false;
  }
}

export { runProjectProvisionWithCancellationRecovery } from "../lib/githubProjectProvisioning";

// Rechecks an existing local project against the server before the add flow decides to reuse it.
export async function recoverExistingAddProjectTarget(input: {
  readonly existingProjectId: ProjectId | null | undefined;
  readonly workspaceRoot: string;
  readonly recoverByProjectId: (projectId: ProjectId) => Promise<boolean>;
  readonly recoverByWorkspaceRoot: (workspaceRoot: string) => Promise<boolean>;
}): Promise<"recovered" | "create"> {
  if (!input.existingProjectId) {
    return "create";
  }

  if (await input.recoverByProjectId(input.existingProjectId)) {
    return "recovered";
  }

  if (await input.recoverByWorkspaceRoot(input.workspaceRoot)) {
    return "recovered";
  }

  return "create";
}

// Translates low-level add-project failures into a short explanation without
// hiding the original error text that developers may need for diagnosis.
export function describeAddProjectError(message: string): string | null {
  if (isDuplicateProjectCreateError(message)) {
    return "This usually means the folder is already linked to an existing project. On Windows, the same folder can arrive with a different path format, so it looks new even when it is not.";
  }

  if (
    message.startsWith("Failed to create project directory: /") ||
    message.startsWith("Project directory does not exist: /")
  ) {
    return "This is an absolute path from the filesystem root. If the folder is in your home directory, use ~/Developer/... or the full /Users/<name>/Developer/... path.";
  }

  return null;
}

// One "Show more" click reveals one extra page of rows; "Show less" hides one page again.
// The requested page count is clamped to what the list can actually use, so stale persisted
// values (or shrinking thread lists) self-heal instead of requiring dead "Show less" clicks.
export type SidebarThreadListPaging = {
  /** Requested pages clamped to what `totalCount` can actually consume. */
  effectiveExtraPages: number;
  /** Row cap to render: `baseLimit + effectiveExtraPages * pageSize`. */
  previewLimit: number;
  canShowMore: boolean;
  canShowLess: boolean;
};

export function resolveSidebarThreadListPaging(input: {
  totalCount: number;
  baseLimit: number;
  pageSize: number;
  requestedExtraPages: number;
}): SidebarThreadListPaging {
  const { baseLimit, pageSize, totalCount } = input;
  const hiddenBeyondBase = Math.max(0, totalCount - baseLimit);
  const maxExtraPages = pageSize > 0 ? Math.ceil(hiddenBeyondBase / pageSize) : 0;
  const requestedExtraPages = Number.isFinite(input.requestedExtraPages)
    ? Math.floor(input.requestedExtraPages)
    : 0;
  const effectiveExtraPages = Math.min(Math.max(0, requestedExtraPages), maxExtraPages);
  const previewLimit = baseLimit + effectiveExtraPages * pageSize;

  return {
    effectiveExtraPages,
    previewLimit,
    canShowMore: totalCount > previewLimit,
    canShowLess: effectiveExtraPages > 0,
  };
}

export function getVisibleSidebarEntriesForPreview<
  T extends {
    rowId: string;
    depth?: number;
  },
>(input: {
  entries: readonly T[];
  activeEntryId: string | undefined;
  previewLimit: number;
}): {
  hasHiddenEntries: boolean;
  visibleEntries: T[];
} {
  const { activeEntryId, entries, previewLimit } = input;
  const hasHiddenEntries = entries.length > previewLimit;

  if (!hasHiddenEntries) {
    return {
      hasHiddenEntries,
      visibleEntries: [...entries],
    };
  }

  const previewEntries = entries.slice(0, previewLimit);
  const visibleEntryIds = new Set(previewEntries.map((entry) => entry.rowId));

  if (!activeEntryId || visibleEntryIds.has(activeEntryId)) {
    return {
      hasHiddenEntries: true,
      visibleEntries: previewEntries,
    };
  }

  const activeIndex = entries.findIndex((entry) => entry.rowId === activeEntryId);
  if (activeIndex < 0) {
    return {
      hasHiddenEntries: true,
      visibleEntries: previewEntries,
    };
  }

  // Keep the open row and its creator chain visible past the preview cap.
  visibleEntryIds.add(activeEntryId);
  let depth = entries[activeIndex]?.depth ?? 0;
  for (let index = activeIndex - 1; index >= previewLimit && depth > 0; index -= 1) {
    const entry = entries[index]!;
    const candidateDepth = entry.depth ?? 0;
    if (candidateDepth < depth) {
      visibleEntryIds.add(entry.rowId);
      depth = candidateDepth;
    }
  }

  return {
    hasHiddenEntries: true,
    visibleEntries: entries.filter((entry) => visibleEntryIds.has(entry.rowId)),
  };
}

export function getPinnedThreadsForSidebar<T extends Pick<Thread, "id">>(
  threads: readonly T[],
  pinnedThreadIds: readonly T["id"][],
): T[] {
  return getPinnedItems(threads, pinnedThreadIds);
}

// Resolve the visible pinned ids from server state, local legacy pins, and pending user clicks.
export function derivePinnedThreadIdsForSidebar<T extends Pick<Thread, "id" | "isPinned">>(input: {
  readonly threads: readonly T[];
  readonly persistedPinnedThreadIds: readonly T["id"][];
  readonly optimisticPinnedStateByThreadId: ReadonlyMap<T["id"], boolean>;
}): T["id"][] {
  return derivePinnedIds({
    items: input.threads,
    persistedPinnedIds: input.persistedPinnedThreadIds,
    optimisticPinnedStateById: input.optimisticPinnedStateByThreadId,
  });
}

// Only the newest pin mutation may roll back optimistic state after rapid clicks.
export function isLatestPinnedThreadMutation<T>(input: {
  readonly threadId: T;
  readonly requestVersion: number;
  readonly latestMutationVersionByThreadId: ReadonlyMap<T, number>;
}): boolean {
  return isLatestPinMutation({
    id: input.threadId,
    requestVersion: input.requestVersion,
    latestMutationVersionById: input.latestMutationVersionByThreadId,
  });
}

export function isLatestPinnedProjectMutation<T>(input: {
  readonly projectId: T;
  readonly requestVersion: number;
  readonly latestMutationVersionByProjectId: ReadonlyMap<T, number>;
}): boolean {
  return isLatestPinMutation({
    id: input.projectId,
    requestVersion: input.requestVersion,
    latestMutationVersionById: input.latestMutationVersionByProjectId,
  });
}

export function derivePinnedProjectIdsForSidebar<
  T extends Pick<Project, "id" | "isPinned">,
>(input: {
  readonly projects: readonly T[];
  readonly persistedPinnedProjectIds: readonly T["id"][];
  readonly optimisticPinnedStateByProjectId: ReadonlyMap<T["id"], boolean>;
}): T["id"][] {
  return derivePinnedIds({
    items: input.projects,
    persistedPinnedIds: input.persistedPinnedProjectIds,
    optimisticPinnedStateById: input.optimisticPinnedStateByProjectId,
    maxCount: MAX_PINNED_PROJECTS,
  });
}

export function orderPinnedProjectsForSidebar<T extends Pick<Project, "id">>(
  projects: readonly T[],
  pinnedProjectIds: readonly T["id"][],
): T[] {
  return orderPinnedItemsFirst(projects, pinnedProjectIds);
}

// Hide globally pinned rows from the per-project lists so the sidebar doesn't duplicate chats.
export function getUnpinnedThreadsForSidebar<T extends Pick<Thread, "id">>(
  threads: readonly T[],
  pinnedThreadIds: readonly T["id"][],
): T[] {
  if (pinnedThreadIds.length === 0) {
    return [...threads];
  }

  const hiddenThreadIds = new Set(pinnedThreadIds);
  return threads.filter((thread) => !hiddenThreadIds.has(thread.id));
}

// Only prune persisted pins after the thread snapshot has hydrated.
export function shouldPrunePinnedThreads(input: { threadsHydrated: boolean }): boolean {
  return input.threadsHydrated;
}

export type ProjectEmptyState = "loading" | "empty" | null;

// Keep the initial shell bootstrap visually distinct from a genuinely empty project list.
export function resolveProjectEmptyState(input: {
  readonly projectCount: number;
  readonly shouldShowProjectPathEntry: boolean;
  readonly threadsHydrated: boolean;
}): ProjectEmptyState {
  if (input.projectCount > 0 || input.shouldShowProjectPathEntry) {
    return null;
  }

  return input.threadsHydrated ? "empty" : "loading";
}

// Resolve the next sidebar-visible thread for keyboard cycling with wraparound.
export function getNextVisibleSidebarThreadId<T extends string>(input: {
  visibleThreadIds: readonly T[];
  activeThreadId: T | undefined;
  direction: "forward" | "backward";
}): T | null {
  const { activeThreadId, direction, visibleThreadIds } = input;
  if (visibleThreadIds.length === 0) {
    return null;
  }

  if (!activeThreadId) {
    return direction === "forward"
      ? (visibleThreadIds[0] ?? null)
      : (visibleThreadIds.at(-1) ?? null);
  }

  const activeIndex = visibleThreadIds.findIndex((threadId) => threadId === activeThreadId);
  if (activeIndex === -1) {
    return direction === "forward"
      ? (visibleThreadIds[0] ?? null)
      : (visibleThreadIds.at(-1) ?? null);
  }

  const nextIndex =
    direction === "forward"
      ? (activeIndex + 1) % visibleThreadIds.length
      : (activeIndex - 1 + visibleThreadIds.length) % visibleThreadIds.length;

  return visibleThreadIds[nextIndex] ?? null;
}

export function getSidebarThreadIdsToPrewarm(input: {
  visibleThreadIds: readonly Thread["id"][];
  activeThreadId?: Thread["id"] | null;
  limit?: number;
  neighborRadius?: number;
}): Thread["id"][] {
  const limit = Math.max(0, input.limit ?? SIDEBAR_THREAD_PREWARM_LIMIT);
  if (limit === 0) {
    return [];
  }
  const prewarmedThreadIds = new Set<Thread["id"]>();
  const neighborRadius = Math.max(0, input.neighborRadius ?? 2);
  const activeIndex =
    input.activeThreadId === undefined || input.activeThreadId === null
      ? -1
      : input.visibleThreadIds.indexOf(input.activeThreadId);

  if (activeIndex >= 0) {
    const start = Math.max(0, activeIndex - neighborRadius);
    const end = Math.min(input.visibleThreadIds.length - 1, activeIndex + neighborRadius);
    for (let index = start; index <= end; index += 1) {
      if (prewarmedThreadIds.size >= limit) {
        break;
      }
      const threadId = input.visibleThreadIds[index];
      if (threadId) {
        prewarmedThreadIds.add(threadId);
      }
    }
  }

  for (const threadId of input.visibleThreadIds) {
    if (prewarmedThreadIds.size >= limit) {
      break;
    }
    prewarmedThreadIds.add(threadId);
  }

  return [...prewarmedThreadIds];
}

function toSortableTimestamp(iso: string | undefined): number | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function getLatestUserMessageTimestamp(thread: SidebarThreadSortInput): number {
  const latestUserMessageAt = toSortableTimestamp(thread.latestUserMessageAt ?? undefined);
  if (latestUserMessageAt !== null) {
    return latestUserMessageAt;
  }

  let latestUserMessageTimestamp: number | null = null;

  for (const message of thread.messages ?? []) {
    if (message.role !== "user") continue;
    const messageTimestamp = toSortableTimestamp(message.createdAt);
    if (messageTimestamp === null) continue;
    latestUserMessageTimestamp =
      latestUserMessageTimestamp === null
        ? messageTimestamp
        : Math.max(latestUserMessageTimestamp, messageTimestamp);
  }

  if (latestUserMessageTimestamp !== null) {
    return latestUserMessageTimestamp;
  }

  return toSortableTimestamp(thread.updatedAt ?? thread.createdAt) ?? Number.NEGATIVE_INFINITY;
}

function getThreadSortTimestamp(
  thread: SidebarThreadSortInput,
  sortOrder: SidebarThreadSortOrder | Exclude<SidebarProjectSortOrder, "manual">,
): number {
  const reminderAt =
    toSortableTimestamp(thread.snoozeReminderAt ?? undefined) ?? Number.NEGATIVE_INFINITY;
  if (sortOrder === "created_at") {
    return Math.max(reminderAt, toSortableTimestamp(thread.createdAt) ?? Number.NEGATIVE_INFINITY);
  }
  return Math.max(reminderAt, getLatestUserMessageTimestamp(thread));
}

// A finished chat the user hasn't opened yet floats above the plain timestamp
// order so it gets seen. Opening it (or dismissing its Completed pill, which
// marks it visited) updates lastVisitedAt and the thread falls back into place.
// A thread with live tail work isn't finished, so it stays in plain order.
function isUnseenFinishedThread(thread: SidebarThreadSortInput): boolean {
  if (thread.hasLiveTailWork === true) {
    return false;
  }
  return (
    hasUnseenSnoozeReturn(thread) ||
    hasUnseenCompletion({
      latestTurn: thread.latestTurn ?? null,
      lastVisitedAt: thread.lastVisitedAt,
    })
  );
}

// Attention groups for the sidebar order: threads doing live work first so you
// can watch what's going on, then finished-but-unseen ones so they get noticed,
// then everything else by timestamp. Mirrors THREAD_STATUS_PRIORITY, where
// Working/Connecting outrank Completed.
function threadSortAttentionRank(thread: SidebarThreadSortInput): number {
  if (isThreadActivelyWorking(thread) || thread.session?.status === "connecting") {
    return 2;
  }
  if (isUnseenFinishedThread(thread)) {
    return 1;
  }
  return 0;
}

// Everything that decides a thread's sidebar position, captured as plain
// numbers so the order can be held while the pointer is over the sidebar.
export type SidebarThreadSortKey = {
  readonly attentionRank: number;
  readonly timestamp: number;
};

export type SidebarThreadSortOptions = {
  // Float working and unread chats above the timestamp order. Defaults to on;
  // "created_at" ignores it and stays a plain creation-time list.
  readonly attentionFirst?: boolean | undefined;
  // Keys captured earlier (see useHeldSidebarThreadSortKeys). A thread listed
  // here keeps its captured position; others sort by their live key.
  readonly heldKeys?: ReadonlyMap<string, SidebarThreadSortKey> | undefined;
};

export function getSidebarThreadSortKey(
  thread: SidebarThreadSortInput,
  sortOrder: SidebarThreadSortOrder,
  attentionFirst: boolean,
): SidebarThreadSortKey {
  return {
    attentionRank:
      attentionFirst && sortOrder !== "created_at" ? threadSortAttentionRank(thread) : 0,
    timestamp: getThreadSortTimestamp(thread, sortOrder),
  };
}

export function sortThreadsForSidebar<T extends { id: Thread["id"] } & SidebarThreadSortInput>(
  threads: readonly T[],
  sortOrder: SidebarThreadSortOrder,
  options?: SidebarThreadSortOptions,
): T[] {
  const attentionFirst = options?.attentionFirst ?? true;
  const heldKeys = options?.heldKeys;
  return threads
    .map((thread) => ({
      thread,
      key: heldKeys?.get(thread.id) ?? getSidebarThreadSortKey(thread, sortOrder, attentionFirst),
    }))
    .toSorted((left, right) => {
      const byAttentionRank = right.key.attentionRank - left.key.attentionRank;
      if (byAttentionRank !== 0) return byAttentionRank;
      const rightTimestamp = right.key.timestamp;
      const leftTimestamp = left.key.timestamp;
      const byTimestamp =
        rightTimestamp === leftTimestamp ? 0 : rightTimestamp > leftTimestamp ? 1 : -1;
      if (byTimestamp !== 0) return byTimestamp;
      return right.thread.id.localeCompare(left.thread.id);
    })
    .map((entry) => entry.thread);
}

export function getFallbackThreadIdAfterDelete<
  T extends { id: Thread["id"]; projectId: Thread["projectId"] } & SidebarThreadSortInput,
>(input: {
  threads: readonly T[];
  deletedThreadId: T["id"];
  sortOrder: SidebarThreadSortOrder;
  attentionFirst?: boolean;
  deletedThreadIds?: ReadonlySet<T["id"]>;
}): T["id"] | null {
  const { attentionFirst, deletedThreadId, deletedThreadIds, sortOrder, threads } = input;
  const deletedThread = threads.find((thread) => thread.id === deletedThreadId);
  if (!deletedThread) {
    return null;
  }

  return (
    sortThreadsForSidebar(
      threads.filter(
        (thread) =>
          thread.projectId === deletedThread.projectId &&
          thread.id !== deletedThreadId &&
          !deletedThreadIds?.has(thread.id),
      ),
      sortOrder,
      { attentionFirst },
    )[0]?.id ?? null
  );
}

/**
 * Where focus goes after snoozing the open chat: the most recently visited
 * eligible chat, then the most recent human activity. Snoozed and archived
 * chats are skipped; null means the caller should open a new chat.
 */
export function getFallbackThreadIdAfterSnooze<
  T extends {
    id: ThreadId;
    createdAt: string;
    archivedAt?: string | null | undefined;
    snoozedUntil?: string | null | undefined;
    lastVisitedAt?: string | undefined;
    latestHumanMessageAt?: string | null | undefined;
  },
>(input: { threads: readonly T[]; snoozedThreadId: ThreadId }): ThreadId | null {
  let best: { id: ThreadId; visitedAt: number; activityAt: number } | null = null;
  for (const thread of input.threads) {
    if (thread.id === input.snoozedThreadId) continue;
    if (thread.archivedAt != null || thread.snoozedUntil != null) continue;
    const visitedAt = toSortableTimestamp(thread.lastVisitedAt) ?? Number.NEGATIVE_INFINITY;
    const activityAt =
      toSortableTimestamp(thread.latestHumanMessageAt ?? undefined) ??
      toSortableTimestamp(thread.createdAt) ??
      Number.NEGATIVE_INFINITY;
    if (
      best === null ||
      visitedAt > best.visitedAt ||
      (visitedAt === best.visitedAt && activityAt > best.activityAt)
    ) {
      best = { id: thread.id, visitedAt, activityAt };
    }
  }
  return best?.id ?? null;
}

export function getProjectSortTimestamp(
  project: SidebarProject,
  projectThreads: readonly SidebarThreadSortInput[],
  sortOrder: Exclude<SidebarProjectSortOrder, "manual">,
): number {
  if (projectThreads.length > 0) {
    return projectThreads.reduce(
      (latest, thread) => Math.max(latest, getThreadSortTimestamp(thread, sortOrder)),
      Number.NEGATIVE_INFINITY,
    );
  }

  if (sortOrder === "created_at") {
    return toSortableTimestamp(project.createdAt) ?? Number.NEGATIVE_INFINITY;
  }
  return toSortableTimestamp(project.updatedAt ?? project.createdAt) ?? Number.NEGATIVE_INFINITY;
}

export function sortProjectsForSidebar<
  TProject extends SidebarProject,
  TThread extends { projectId: Thread["projectId"] } & SidebarThreadSortInput,
>(
  projects: readonly TProject[],
  threads: readonly TThread[],
  sortOrder: SidebarProjectSortOrder,
): TProject[] {
  if (sortOrder === "manual") {
    return [...projects];
  }

  const threadsByProjectId = new Map<string, TThread[]>();
  for (const thread of threads) {
    const existing = threadsByProjectId.get(thread.projectId) ?? [];
    existing.push(thread);
    threadsByProjectId.set(thread.projectId, existing);
  }

  // Resolve each project's recency once; the comparator otherwise rescanned
  // that project's threads on every comparison (O(P log P × threads)).
  const timestampByProjectId = new Map(
    projects.map(
      (project) =>
        [
          project.id,
          getProjectSortTimestamp(project, threadsByProjectId.get(project.id) ?? [], sortOrder),
        ] as const,
    ),
  );
  return [...projects].toSorted((left, right) => {
    const rightTimestamp = timestampByProjectId.get(right.id) ?? Number.NEGATIVE_INFINITY;
    const leftTimestamp = timestampByProjectId.get(left.id) ?? Number.NEGATIVE_INFINITY;
    const byTimestamp =
      rightTimestamp === leftTimestamp ? 0 : rightTimestamp > leftTimestamp ? 1 : -1;
    if (byTimestamp !== 0) return byTimestamp;
    return left.name.localeCompare(right.name) || left.id.localeCompare(right.id);
  });
}

export function isHiddenProjectAgentCoordinatorThread(
  threadId: string,
  coordinatorThreadIds: ReadonlySet<string>,
): boolean {
  return coordinatorThreadIds.has(threadId);
}

export function excludeHiddenProjectAgentCoordinatorThreads<T extends { readonly id: string }>(
  threads: readonly T[],
  coordinatorThreadIds: ReadonlySet<string>,
): readonly T[] {
  if (coordinatorThreadIds.size === 0) {
    // The input array is already the answer — copying it gave every caller a new
    // reference each render, churning downstream memo deps in dev.
    return threads;
  }
  return threads.filter(
    (thread) => !isHiddenProjectAgentCoordinatorThread(thread.id, coordinatorThreadIds),
  );
}

// Groups thread summaries once so project-specific sidebar derivations can reuse the same slices.
export function groupSidebarThreadsByProjectId(
  threads: readonly SidebarThreadSummary[],
): ReadonlyMap<ProjectId, SidebarThreadSummary[]> {
  const byProjectId = new Map<ProjectId, SidebarThreadSummary[]>();
  for (const thread of threads) {
    const existing = byProjectId.get(thread.projectId);
    if (existing) {
      existing.push(thread);
    } else {
      byProjectId.set(thread.projectId, [thread]);
    }
  }
  return byProjectId;
}

/**
 * Splits threads into Hub threads and the ones the Chats lists show. A mate's task running in an
 * ordinary project (`mateProjectIds`: the mates' Hubs, null while unknown) is listed there, as
 * the mates' Hubs are not in Hubs; `mateTaskThreadIds` names those, for lists that leave them out.
 */
export function partitionSidebarThreadsByProjectIds<
  T extends Pick<SidebarThreadSummary, "id" | "projectId">,
>(
  threads: readonly T[],
  groupProjectIds: ReadonlySet<ProjectId>,
  summariesByProjectId: ReadonlyMap<
    ProjectId,
    Pick<ProjectAgentSummary, "memberThreadIds">
  > = new Map(),
  mateProjectIds: ReadonlySet<ProjectId> | null = null,
): {
  readonly groupThreads: T[];
  readonly nonGroupThreads: T[];
  readonly mateTaskThreadIds: ReadonlySet<ThreadId>;
} {
  const groupThreads: T[] = [];
  const nonGroupThreads: T[] = [];
  const mateTaskThreadIds = new Set<ThreadId>();
  // Keep all indexed members out of Chats and Inbox until a snapshot confirms a Mate task.
  const knownMateIds = mateProjectIds ?? new Set<ProjectId>();
  for (const thread of threads) {
    const membership = {
      threadId: thread.id,
      projectId: thread.projectId,
      groupProjectIds,
      summariesByProjectId,
      mateProjectIds: knownMateIds,
    };
    if (isGroupThreadRoute(membership)) {
      groupThreads.push(thread);
      continue;
    }
    nonGroupThreads.push(thread);
    if (isMateTaskThread(membership)) mateTaskThreadIds.add(thread.id);
  }
  return { groupThreads, nonGroupThreads, mateTaskThreadIds };
}

/**
 * Whether a thread is, or may still turn out to be, a Hub member. Workers carry their
 * linked repo's projectId, so only a hub's member list or a coordinator's provenance tells
 * them from ordinary chats, and those lists arrive with the summaries list, not with the
 * stream rows that precede it. Until then every chat in a workspace with Hubs is a candidate.
 */
export function mayBelongToGroup(input: {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly creationSource: SidebarThreadSummary["creationSource"];
  readonly sourceThreadId: SidebarThreadSummary["sourceThreadId"];
  readonly groupProjectIds: ReadonlySet<ProjectId>;
  readonly summariesByProjectId: ReadonlyMap<
    ProjectId,
    Pick<ProjectAgentSummary, "memberThreadIds">
  >;
  readonly coordinatorThreadIds: ReadonlySet<string>;
  readonly membersLoaded: boolean;
}): boolean {
  return (
    (input.groupProjectIds.size > 0 && !input.membersLoaded) ||
    // A coordinator's worker shows up before its index row, and a closed Hub never sends
    // that row here. Its provenance already names the Hub, the rule the server uses too.
    (input.creationSource === "synara_mcp" &&
      !!input.sourceThreadId &&
      input.coordinatorThreadIds.has(input.sourceThreadId)) ||
    isGroupThreadRoute({
      threadId: input.threadId,
      projectId: input.projectId,
      groupProjectIds: input.groupProjectIds,
      summariesByProjectId: input.summariesByProjectId,
    })
  );
}

/**
 * Snoozed chats are listed in the Chats surface's Snoozed section, and Hubs has none, so a
 * Hub thread cannot be snoozed. That includes its workers, and any chat that may still be
 * one: a snoozed worker would leave every list.
 */
export function canSnoozeSidebarThread(input: {
  readonly thread: Pick<
    SidebarThreadSummary,
    | "id"
    | "projectId"
    | "creationSource"
    | "sourceThreadId"
    | "parentThreadId"
    | "sidechatSourceThreadId"
    | "sidechatContext"
  >;
  readonly groupProjectIds: ReadonlySet<ProjectId>;
  readonly summariesByProjectId: ReadonlyMap<
    ProjectId,
    Pick<ProjectAgentSummary, "memberThreadIds">
  >;
  readonly coordinatorThreadIds: ReadonlySet<string>;
  readonly membersLoaded: boolean;
}): boolean {
  const { thread } = input;
  return (
    !thread.parentThreadId &&
    !mayBelongToGroup({
      threadId: thread.id,
      projectId: thread.projectId,
      creationSource: thread.creationSource,
      sourceThreadId: thread.sourceThreadId,
      groupProjectIds: input.groupProjectIds,
      summariesByProjectId: input.summariesByProjectId,
      coordinatorThreadIds: input.coordinatorThreadIds,
      membersLoaded: input.membersLoaded,
    }) &&
    !input.coordinatorThreadIds.has(thread.id) &&
    !isSidechatThread(thread)
  );
}

/** Classic thread sections share the active Space; container chats remain global. */
export function filterSidebarThreadsBySpace<
  T extends Pick<SidebarThreadSummary, "projectId">,
>(input: {
  readonly threads: readonly T[];
  readonly projectById: ReadonlyMap<ProjectId, Project>;
  readonly spaceId: SpaceId | null;
  readonly paths: ServerWorkspacePaths;
}): T[] {
  return input.threads.filter((thread) => {
    const project = input.projectById.get(thread.projectId);
    // Preserve the sidebar's existing rows while their projects hydrate.
    return (
      project === undefined ||
      isThreadReachableFromSpace({ project, spaceId: input.spaceId, paths: input.paths })
    );
  });
}

/** Newest-first order that keeps rows with no usable timestamp last. */
function compareTimestampsDescending(left: number | null, right: number | null): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  return right - left;
}

/**
 * The rows the sidebar's Archived section lists: archived threads, newest archive
 * first. Callers pass a list already narrowed to the visible, reachable threads
 * (top-level only — a subagent archives with its parent and would be stranded),
 * matching the inputs the Snoozed section receives.
 */
export function selectSidebarArchivedThreads<
  T extends Pick<SidebarThreadSummary, "id" | "archivedAt" | "updatedAt" | "createdAt">,
>(threads: readonly T[]): T[] {
  return threads
    .filter((thread) => (thread.archivedAt ?? null) !== null)
    .toSorted((left, right) => {
      const byArchivedAt = compareTimestampsDescending(
        toSortableTimestamp(left.archivedAt ?? undefined),
        toSortableTimestamp(right.archivedAt ?? undefined),
      );
      if (byArchivedAt !== 0) return byArchivedAt;
      const byRecency = compareTimestampsDescending(
        toSortableTimestamp(left.updatedAt ?? left.createdAt),
        toSortableTimestamp(right.updatedAt ?? right.createdAt),
      );
      return byRecency !== 0 ? byRecency : left.id.localeCompare(right.id);
    });
}

// A thread's projectId says where it runs; a group's member set says who it
// belongs to. Threads the coordinator dispatches into a linked repo carry the
// repo's projectId, so the projectId-keyed buckets alone would never surface
// them under the group. Union each group's member ids into its bucket.
export function mergeGroupMemberThreadsIntoProjectBuckets(input: {
  readonly sortedSidebarThreadsByProjectId: ReadonlyMap<ProjectId, SidebarThreadSummary[]>;
  readonly threads: readonly SidebarThreadSummary[];
  readonly memberThreadIdsByProjectId: ReadonlyMap<ProjectId, ReadonlySet<ThreadId>>;
  readonly includeSubagentDescendants?: boolean;
  readonly sortThreads: (
    threads: readonly SidebarThreadSummary[],
  ) => readonly SidebarThreadSummary[];
}): ReadonlyMap<ProjectId, SidebarThreadSummary[]> {
  if (input.memberThreadIdsByProjectId.size === 0) {
    return input.sortedSidebarThreadsByProjectId;
  }
  const threadById = new Map<ThreadId, SidebarThreadSummary>();
  for (const thread of input.threads) {
    threadById.set(thread.id, thread);
  }
  let merged: Map<ProjectId, SidebarThreadSummary[]> | null = null;
  for (const [projectId, memberIds] of input.memberThreadIdsByProjectId) {
    const bucket = input.sortedSidebarThreadsByProjectId.get(projectId) ?? [];
    const knownIds = new Set(bucket.map((thread) => thread.id));
    const extras: SidebarThreadSummary[] = [];
    // Status buckets include native descendants of members; visible row buckets do not.
    const scopedIds = new Set(memberIds);
    if (input.includeSubagentDescendants) {
      for (const memberId of memberIds) {
        for (const descendant of collectSubagentDescendants(input.threads, memberId)) {
          scopedIds.add(descendant.id);
        }
      }
    }
    for (const threadId of scopedIds) {
      if (knownIds.has(threadId)) continue;
      const thread = threadById.get(threadId);
      if (thread) extras.push(thread);
    }
    if (extras.length === 0) continue;
    merged ??= new Map(input.sortedSidebarThreadsByProjectId);
    merged.set(projectId, [...input.sortThreads([...bucket, ...extras])]);
  }
  return merged ?? input.sortedSidebarThreadsByProjectId;
}

// Hidden child routes keep their visible root selected without changing the open chat.
export function resolveSidebarRootThreadId(
  threadId: ThreadId | null,
  summaries: Readonly<Record<string, Pick<SidebarThreadSummary, "parentThreadId">>>,
): ThreadId | null {
  const visited = new Set<ThreadId>();
  let current = threadId;
  while (current !== null && summaries[current]?.parentThreadId) {
    if (visited.has(current)) return threadId;
    visited.add(current);
    current = summaries[current]!.parentThreadId!;
  }
  return current;
}

// Centralizes the expensive per-project row derivation so Sidebar.tsx can mostly orchestrate UI state.
export function deriveSidebarProjectData(input: {
  projects: readonly Pick<Project, "id" | "cwd" | "expanded">[];
  sortedSidebarThreadsByProjectId: ReadonlyMap<ProjectId, SidebarThreadSummary[]>;
  statusThreadsByProjectId?: ReadonlyMap<ProjectId, SidebarThreadSummary[]>;
  pinnedThreadIds: readonly ThreadId[];
  threadListExtraPagesByProjectCwd: ReadonlyMap<string, number>;
  normalizeProjectCwd: (cwd: string) => string;
  activeSidebarThreadId: ThreadId | undefined;
  previewLimit: number;
  previewPageSize: number;
  nestChildThreads?: boolean;
  collapsedChildParentIds?: ReadonlySet<ThreadId>;
  resolveThreadStatus?: (
    thread: SidebarThreadSummary,
  ) => ReturnType<typeof resolveThreadStatusPill>;
}): ReadonlyMap<ProjectId, SidebarDerivedProjectData> {
  const byProjectId = new Map<ProjectId, SidebarDerivedProjectData>();

  for (const project of input.projects) {
    const allProjectThreads = input.sortedSidebarThreadsByProjectId.get(project.id) ?? [];
    const projectThreads = getUnpinnedThreadsForSidebar(allProjectThreads, input.pinnedThreadIds);
    const statusThreads = input.statusThreadsByProjectId?.get(project.id);
    const projectStatus = resolveProjectStatusIndicator(
      (statusThreads
        ? [...allProjectThreads, ...statusThreads.filter((thread) => thread.parentThreadId)]
        : allProjectThreads
      ).map((thread) =>
        input.resolveThreadStatus
          ? input.resolveThreadStatus(thread)
          : resolveThreadStatusPill({
              thread,
              hasPendingApprovals: thread.hasPendingApprovals,
              hasPendingUserInput: thread.hasPendingUserInput,
            }),
      ),
    );
    const requestedExtraPages =
      input.threadListExtraPagesByProjectCwd.get(input.normalizeProjectCwd(project.cwd)) ?? 0;
    // Collapsed folders should not build or render their full tree; large projects can
    // contain hundreds of rows and folder toggles are on the sidebar hot path, so the nested
    // DFS below only runs while a project is open.
    let orderedProjectThreadIds = projectThreads.map((thread) => thread.id);
    let nestedEntries: SidebarProjectEntry[] | null = null;
    if (input.nestChildThreads && project.expanded) {
      // Pinned threads take their children to the Pinned section, so drop those families.
      const pinned = new Set(input.pinnedThreadIds);
      const projectEntries = groupSidebarThreadFamilies(
        nestAgentCreatedThreadEntries(
          allProjectThreads,
          input.collapsedChildParentIds ?? new Set(),
          pinned,
        ),
      )
        .filter(([root]) => root !== undefined && !pinned.has(root.rowId))
        .flat();
      // Shift-click range selection follows visual order, so use the nested DFS order.
      orderedProjectThreadIds = projectEntries.map((entry) => entry.rowId);
      nestedEntries = projectEntries;
    }

    if (!project.expanded) {
      const activeThread =
        input.activeSidebarThreadId === undefined
          ? null
          : (projectThreads.find((thread) => thread.id === input.activeSidebarThreadId) ?? null);
      const visibleEntries =
        activeThread === null
          ? []
          : [
              {
                kind: "thread" as const,
                rowId: activeThread.id,
                thread: activeThread,
              },
            ];

      byProjectId.set(project.id, {
        allProjectThreadCount: allProjectThreads.length,
        projectThreads,
        orderedProjectThreadIds,
        visibleEntries,
        // The thread list is hidden while the folder is closed, so paging affordances are moot.
        threadListExtraPages: 0,
        canShowMoreThreads: false,
        canShowLessThreads: false,
        activeEntryId: activeThread?.id ?? null,
        projectStatus,
      });
      continue;
    }

    const orderedEntries: SidebarProjectEntry[] =
      nestedEntries ??
      projectThreads.map((thread) => ({
        kind: "thread",
        rowId: thread.id,
        thread,
      }));

    const activeEntry =
      input.activeSidebarThreadId === undefined
        ? null
        : (orderedEntries.find((entry) => entry.rowId === input.activeSidebarThreadId) ?? null);
    const paging = resolveSidebarThreadListPaging({
      totalCount: orderedEntries.length,
      baseLimit: input.previewLimit,
      pageSize: input.previewPageSize,
      requestedExtraPages,
    });
    const { visibleEntries: renderedEntries } = getVisibleSidebarEntriesForPreview({
      entries: orderedEntries,
      activeEntryId: activeEntry?.rowId,
      previewLimit: paging.previewLimit,
    });

    byProjectId.set(project.id, {
      allProjectThreadCount: allProjectThreads.length,
      projectThreads,
      orderedProjectThreadIds,
      visibleEntries: renderedEntries,
      threadListExtraPages: paging.effectiveExtraPages,
      // The active-thread reveal can force rows beyond the page cap; only offer "Show more"
      // while rows are genuinely hidden.
      canShowMoreThreads: paging.canShowMore && renderedEntries.length < orderedEntries.length,
      canShowLessThreads: paging.canShowLess,
      activeEntryId: activeEntry?.rowId ?? null,
      projectStatus,
    });
  }

  return byProjectId;
}

// PR-state presentation (label/color/glyph) moved to
// ~/components/pullRequest/pullRequestStatePresentation so the sidebar badge, kanban chip,
// and the pull request feature surfaces all share one mapping.
