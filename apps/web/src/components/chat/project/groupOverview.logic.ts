import type { AutomationDefinition, ProjectId, ProjectTask, ThreadId } from "@synara/contracts";

import type { AppState } from "../../../storeState";
import type { ThreadPullRequest } from "../../../hooks/useThreadPullRequests";
import type { SidebarThreadSummary } from "../../../types";
import {
  groupThreadNeedsAttention as sharedGroupThreadNeedsAttention,
  resolveGroupThreadState,
  type GroupThreadSectionId,
  type GroupThreadStateThread,
} from "@synara/shared/groupThreadState";

export type { GroupThreadSectionId };

export interface GroupThreadSectionSpec {
  readonly id: GroupThreadSectionId;
  readonly label: string;
  readonly dotClass: string;
  readonly pulse: boolean;
  readonly defaultOpen: boolean;
}

export const GROUP_THREAD_SECTIONS: readonly GroupThreadSectionSpec[] = [
  {
    id: "waiting",
    label: "Waiting on you",
    dotClass: "bg-amber-500 dark:bg-amber-300/90",
    pulse: false,
    defaultOpen: true,
  },
  {
    id: "working",
    label: "Working",
    dotClass: "bg-sky-500 dark:bg-sky-300/80",
    pulse: true,
    defaultOpen: true,
  },
  {
    id: "review",
    label: "Ready for review",
    dotClass: "bg-emerald-500 dark:bg-emerald-300/90",
    pulse: false,
    defaultOpen: true,
  },
  {
    id: "idle",
    label: "Idle",
    dotClass: "bg-muted-foreground/50",
    pulse: false,
    defaultOpen: true,
  },
  {
    id: "resolved",
    label: "Resolved",
    dotClass: "bg-muted-foreground/40",
    pulse: false,
    defaultOpen: false,
  },
];

export const groupThreadNeedsAttention: (thread: GroupThreadStateThread) => boolean =
  sharedGroupThreadNeedsAttention;
export { resolveGroupThreadState };

export function collectGroupThreadSummaries(input: {
  readonly threads: readonly SidebarThreadSummary[];
  readonly groupProjectId: ProjectId;
  readonly memberThreadIds: ReadonlySet<ThreadId>;
  readonly coordinatorThreadId: ThreadId | null;
}): SidebarThreadSummary[] {
  return input.threads.filter(
    (thread) =>
      thread.id !== input.coordinatorThreadId &&
      (thread.projectId === input.groupProjectId || input.memberThreadIds.has(thread.id)),
  );
}

export interface GroupThreadRow {
  readonly thread: SidebarThreadSummary;
  readonly task: ProjectTask | null;
  readonly state: GroupThreadSectionId;
  readonly pullRequest: ThreadPullRequest;
  readonly projectName: string | null;
  readonly taskLine: string | null;
}

export function firstLineOf(text: string | null | undefined): string | null {
  const line = text?.split("\n").find((entry) => entry.trim().length > 0) ?? null;
  return line === null ? null : line.trim();
}

export function buildGroupThreadRows(input: {
  readonly threads: readonly SidebarThreadSummary[];
  readonly taskByThreadId: ReadonlyMap<ThreadId, ProjectTask>;
  readonly indexArchivedThreadIds: ReadonlySet<ThreadId>;
  readonly pullRequests: ReadonlyMap<ThreadId, ThreadPullRequest>;
  readonly projectNameById: ReadonlyMap<ProjectId, string>;
  readonly groupProjectId: ProjectId;
  readonly groupProjectName: string;
  readonly needsYouThreadIds?: ReadonlySet<ThreadId>;
}): GroupThreadRow[] {
  const rows: GroupThreadRow[] = [];
  for (const thread of input.threads) {
    const task = input.taskByThreadId.get(thread.id) ?? null;
    const pullRequest = input.pullRequests.get(thread.id) ?? null;
    const state = resolveGroupThreadState({
      thread: {
        ...thread,
        needsYou: input.needsYouThreadIds?.has(thread.id) === true,
      },
      task,
      indexArchived: input.indexArchivedThreadIds.has(thread.id),
      pullRequest,
    });
    const projectName =
      thread.projectId !== input.groupProjectId
        ? (input.projectNameById.get(thread.projectId) ?? null)
        : null;
    rows.push({
      thread,
      task,
      state,
      pullRequest,
      projectName:
        projectName === input.groupProjectName || thread.projectId === input.groupProjectId
          ? null
          : projectName,
      taskLine: task === null ? null : firstLineOf(task.description),
    });
  }
  return rows;
}

export function partitionGroupThreadRows(
  rows: readonly GroupThreadRow[],
): ReadonlyMap<GroupThreadSectionId, GroupThreadRow[]> {
  const sections = new Map<GroupThreadSectionId, GroupThreadRow[]>();
  for (const spec of GROUP_THREAD_SECTIONS) {
    sections.set(spec.id, []);
  }
  for (const row of rows) {
    sections.get(row.state)?.push(row);
  }
  for (const sectionRows of sections.values()) {
    sectionRows.sort((left, right) =>
      (right.thread.updatedAt ?? "").localeCompare(left.thread.updatedAt ?? ""),
    );
  }
  return sections;
}

export interface GroupPullRequestRow {
  readonly thread: SidebarThreadSummary;
  readonly pullRequest: NonNullable<ThreadPullRequest>;
  readonly projectName: string | null;
}

export function collectGroupPullRequestRows(input: {
  readonly threads: readonly SidebarThreadSummary[];
  readonly pullRequests: ReadonlyMap<ThreadId, ThreadPullRequest>;
  readonly projectNameById: ReadonlyMap<ProjectId, string>;
  readonly groupProjectId: ProjectId;
  readonly groupProjectName: string;
}): GroupPullRequestRow[] {
  const rows: GroupPullRequestRow[] = [];
  for (const thread of input.threads) {
    const pullRequest = input.pullRequests.get(thread.id) ?? null;
    if (pullRequest === null) continue;
    const projectName =
      thread.projectId !== input.groupProjectId
        ? (input.projectNameById.get(thread.projectId) ?? null)
        : null;
    rows.push({
      thread,
      pullRequest,
      projectName:
        projectName === input.groupProjectName || thread.projectId === input.groupProjectId
          ? null
          : projectName,
    });
  }
  rows.sort((left, right) => {
    const leftOpen = left.pullRequest.state === "open" ? 0 : 1;
    const rightOpen = right.pullRequest.state === "open" ? 0 : 1;
    if (leftOpen !== rightOpen) return leftOpen - rightOpen;
    return (right.thread.updatedAt ?? "").localeCompare(left.thread.updatedAt ?? "");
  });
  return rows;
}

export function collectGroupAutomations(input: {
  readonly definitions: readonly AutomationDefinition[];
  readonly groupProjectId: ProjectId;
  readonly memberThreadIds: ReadonlySet<ThreadId>;
}): AutomationDefinition[] {
  return input.definitions.filter(
    (definition) =>
      definition.archivedAt === null &&
      (definition.projectId === input.groupProjectId ||
        (definition.targetThreadId !== null &&
          input.memberThreadIds.has(definition.targetThreadId)) ||
        (definition.sourceThreadId !== null &&
          input.memberThreadIds.has(definition.sourceThreadId))),
  );
}

export interface GroupNeedsAttentionGroup {
  readonly projectId: ProjectId;
  readonly coordinatorThreadId?: ThreadId | null;
  readonly memberThreadIds?: ReadonlySet<ThreadId>;
  readonly needsYouThreadIds?: ReadonlySet<ThreadId>;
}

function memberNeedsAttention(summary: SidebarThreadSummary, group: GroupNeedsAttentionGroup) {
  return (
    summary.id !== group.coordinatorThreadId &&
    (summary.projectId === group.projectId || group.memberThreadIds?.has(summary.id) === true) &&
    groupThreadNeedsAttention({
      ...summary,
      needsYou: group.needsYouThreadIds?.has(summary.id) === true,
    })
  );
}

export function createGroupAttentionCountSelector(group: GroupNeedsAttentionGroup | undefined) {
  let previous: AppState["sidebarThreadSummaryById"] | undefined;
  let count = 0;
  return (state: AppState) => {
    if (!group) return 0;
    if (previous === state.sidebarThreadSummaryById) return count;
    previous = state.sidebarThreadSummaryById;
    count = 0;
    for (const summary of Object.values(previous)) {
      if (summary && memberNeedsAttention(summary, group)) count++;
    }
    return count;
  };
}

const EMPTY_ATTENTION_SET: ReadonlySet<ProjectId> = new Set();

export function createGroupNeedsAttentionSelector(input: {
  readonly groups: ReadonlyMap<ProjectId, GroupNeedsAttentionGroup>;
}): (state: AppState) => ReadonlySet<ProjectId> {
  let previousSummaryById: AppState["sidebarThreadSummaryById"] | undefined;
  let previousResult: ReadonlySet<ProjectId> = EMPTY_ATTENTION_SET;
  return (state) => {
    const summaryById = state.sidebarThreadSummaryById;
    if (summaryById === previousSummaryById) {
      return previousResult;
    }
    previousSummaryById = summaryById;
    if (input.groups.size === 0) {
      previousResult = EMPTY_ATTENTION_SET;
      return previousResult;
    }
    const next = new Set<ProjectId>();
    for (const summary of Object.values(summaryById)) {
      if (summary === undefined) continue;
      for (const group of input.groups.values()) {
        if (!next.has(group.projectId) && memberNeedsAttention(summary, group)) {
          next.add(group.projectId);
        }
      }
    }
    let changed = next.size !== previousResult.size;
    if (!changed) {
      for (const projectId of next) {
        if (!previousResult.has(projectId)) {
          changed = true;
          break;
        }
      }
    }
    previousResult = changed ? next : previousResult;
    return previousResult;
  };
}
