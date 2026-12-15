// FILE: taskListView.logic.ts
// Purpose: Pure derivation for the Tasks list view (Beta): which to-dos the filter chips keep,
//          how they group (by state, project, priority or due day), the keyboard cursor's
//          next row, and what a bulk "done" press does.
// Layer: UI logic (no React, no stores) so the list math stays unit-testable.
// Exports: TaskGroupBy, TaskDueBucket, TaskListFilters, filterTaskRows, groupTaskRows,
//          taskDueBucket, moveTaskCursor, bulkCompletion, newTaskDefaultsForFilters

import type { ProjectId, TodoCreateInput, TodoPriority } from "@synara/contracts";

import { t } from "~/i18n";
import {
  buildTaskSections,
  compareOpenRows,
  dueDayDiff,
  type TaskRowModel,
  type TaskStatusKind,
  TODO_PRIORITY_OPTIONS,
  toLocalDueDate,
} from "./tasks.logic";

export const TASK_GROUP_BY_OPTIONS = [
  { value: "state", labelKey: "chat:detail_status" },
  { value: "project", labelKey: "chat:detail_project" },
  { value: "priority", labelKey: "workspace:priority" },
  { value: "due", labelKey: "common:dueDay" },
] as const;
export type TaskGroupBy = (typeof TASK_GROUP_BY_OPTIONS)[number]["value"];

// ── Due buckets: one definition for the due filter and the due grouping ──

export const TASK_DUE_BUCKET_OPTIONS = [
  { value: "overdue", labelKey: "common:task_dueOverdue" },
  { value: "today", labelKey: "workspace:today" },
  { value: "week", labelKey: "common:task_dueNextSevenDays" },
  { value: "later", labelKey: "common:task_dueLater" },
  { value: "none", labelKey: "common:noDueDate" },
] as const;
export type TaskDueBucket = (typeof TASK_DUE_BUCKET_OPTIONS)[number]["value"];

export function taskDueBucket(dueDate: string | null, now: Date): TaskDueBucket {
  if (dueDate === null) return "none";
  const days = dueDayDiff(dueDate, now);
  if (days < 0) return "overdue";
  if (days === 0) return "today";
  return days < 7 ? "week" : "later";
}

// ── Filters ──────────────────────────────────────────────────────────

/** "none" keeps to-dos without a project; a project that no longer exists counts as none. */
export type TaskProjectFilter = ProjectId | "none";

export interface TaskListFilters {
  readonly project: TaskProjectFilter | null;
  readonly priority: TodoPriority | null;
  readonly due: TaskDueBucket | null;
}

export const NO_TASK_FILTERS: TaskListFilters = { project: null, priority: null, due: null };

export function hasTaskFilters(filters: TaskListFilters): boolean {
  return filters.project !== null || filters.priority !== null || filters.due !== null;
}

function projectKey(
  projectId: ProjectId | null,
  projectNameById: ReadonlyMap<string, string>,
): TaskProjectFilter {
  return projectId !== null && projectNameById.has(projectId) ? projectId : "none";
}

export function filterTaskRows(
  rows: readonly TaskRowModel[],
  filters: TaskListFilters,
  context: { now: Date; projectNameById: ReadonlyMap<string, string> },
): TaskRowModel[] {
  return rows.filter(
    ({ todo }) =>
      (filters.project === null ||
        projectKey(todo.projectId, context.projectNameById) === filters.project) &&
      (filters.priority === null || todo.priority === filters.priority) &&
      (filters.due === null || taskDueBucket(todo.dueDate, context.now) === filters.due),
  );
}

/** What a task added under these filters starts with, so it stays in view once added. */
export function newTaskDefaultsForFilters(
  filters: TaskListFilters,
  now: Date,
): Pick<TodoCreateInput, "projectId" | "priority" | "dueDate"> {
  return {
    projectId: filters.project === null || filters.project === "none" ? null : filters.project,
    priority: filters.priority ?? "none",
    dueDate: filters.due === "today" ? toLocalDueDate(now) : null,
  };
}

// ── Grouping ─────────────────────────────────────────────────────────

/** What a group header draws before its name. */
export type TaskGroupIcon =
  | { readonly type: "status"; readonly kind: TaskStatusKind }
  | { readonly type: "priority"; readonly priority: TodoPriority }
  | null;

export interface TaskGroup {
  readonly key: string;
  readonly label: string;
  readonly icon: TaskGroupIcon;
  readonly rows: TaskRowModel[];
}

const STATE_GROUP_ICON = { needs: "needs", running: "running", todo: "todo" } as const;

function groupByKey(
  rows: readonly TaskRowModel[],
  keyOf: (row: TaskRowModel) => string,
  order: readonly { key: string; label: string; icon: TaskGroupIcon }[],
): TaskGroup[] {
  const rowsByKey = new Map<string, TaskRowModel[]>();
  for (const row of rows) {
    const key = keyOf(row);
    rowsByKey.set(key, [...(rowsByKey.get(key) ?? []), row]);
  }
  return order.flatMap(({ key, label, icon }) => {
    const groupRows = rowsByKey.get(key);
    return groupRows ? [{ key, label, icon, rows: groupRows.toSorted(compareOpenRows) }] : [];
  });
}

/**
 * Open to-dos in groups (empty ones dropped), and the finished ones, newest first, which
 * every grouping shows apart at the end.
 */
export function groupTaskRows(
  rows: readonly TaskRowModel[],
  groupBy: TaskGroupBy,
  context: { now: Date; projectNameById: ReadonlyMap<string, string>; translate?: typeof t },
): { groups: TaskGroup[]; completed: TaskRowModel[] } {
  const translate = context.translate ?? t;
  const { sections, completed } = buildTaskSections(rows, translate);
  if (groupBy === "state") {
    return {
      groups: sections.map((section) => ({
        key: section.key,
        label: section.label,
        icon: { type: "status", kind: STATE_GROUP_ICON[section.key] },
        rows: section.rows,
      })),
      completed,
    };
  }
  const open = sections.flatMap((section) => section.rows);
  if (groupBy === "priority") {
    return {
      groups: groupByKey(
        open,
        (row) => row.todo.priority,
        TODO_PRIORITY_OPTIONS.map((option) => ({
          key: option.value,
          label: translate(option.labelKey),
          icon: { type: "priority", priority: option.value },
        })),
      ),
      completed,
    };
  }
  if (groupBy === "due") {
    return {
      groups: groupByKey(
        open,
        (row) => taskDueBucket(row.todo.dueDate, context.now),
        TASK_DUE_BUCKET_OPTIONS.map((option) => ({
          key: option.value,
          label: translate(option.labelKey),
          icon: null,
        })),
      ),
      completed,
    };
  }
  const projects = [...context.projectNameById]
    .toSorted(([, left], [, right]) => left.localeCompare(right))
    .map(([key, label]) => ({ key, label, icon: null }));
  return {
    groups: groupByKey(open, (row) => projectKey(row.todo.projectId, context.projectNameById), [
      ...projects,
      { key: "none", label: translate("workspace:kanban_noProject"), icon: null },
    ]),
    completed,
  };
}

// ── Keyboard and bulk edits ──────────────────────────────────────────

/** The row j/k lands on: the first (or last) when none is active or the active one left view. */
export function moveTaskCursor<Id>(
  ids: readonly Id[],
  activeId: Id | null,
  step: 1 | -1,
): Id | null {
  if (ids.length === 0) return null;
  const index = activeId === null ? -1 : ids.indexOf(activeId);
  if (index === -1) return step === 1 ? ids[0]! : ids.at(-1)!;
  return ids[Math.min(ids.length - 1, Math.max(0, index + step))]!;
}

/** "Done" on a mixed selection finishes the open ones; on finished ones only, reopens them. */
export function bulkCompletion(rows: readonly TaskRowModel[]): boolean {
  return rows.some((row) => row.todo.completedAt === null);
}
