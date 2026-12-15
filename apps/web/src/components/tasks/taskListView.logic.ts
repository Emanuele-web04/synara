// FILE: taskListView.logic.ts
// Purpose: Pure derivation for the Tasks list view (Beta). One definition per field (status,
//          agent, priority, project, label, due day) says which values a to-do has and how they
//          are named and ordered; filters, groups, groups within groups and the toolbar's menus
//          all read it, so any of them combine. Also the keyboard cursor's next row and what
//          the bulk bar's edits do.
// Layer: UI logic (no React, no stores) so the list math stays unit-testable.
// Exports: TASK_FIELDS, TaskField, taskFieldKeys, taskFieldOptions, TaskListFilters,
//          filterTaskRows, toggleTaskFilter, groupTaskRows, taskGroupEntries, taskDueBucket,
//          moveTaskCursor, bulkCompletion, withTaskLabel, newTaskDefaultsForFilters

import {
  ProjectId,
  TODO_LABELS_MAX_COUNT,
  type TodoCreateInput,
  type TodoPriority,
  type TodoStatus,
} from "@synara/contracts";
import { isClosedTodoStatus, todoStatus } from "@synara/shared/todo";

import { t } from "~/i18n";
import {
  compareOpenRows,
  dueDayDiff,
  type TaskRowModel,
  type TaskStatusKind,
  TODO_PRIORITY_OPTIONS,
  TODO_STATUS_OPTIONS,
  toLocalDueDate,
} from "./tasks.logic";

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

// ── Fields: one definition for filters, groups and menus ─────────────

export const TASK_FIELDS = [
  { value: "status", labelKey: "chat:detail_status" },
  { value: "agent", labelKey: "chat:traitsPicker_agent" },
  { value: "priority", labelKey: "workspace:priority" },
  { value: "project", labelKey: "chat:detail_project" },
  { value: "label", labelKey: "common:task_label" },
  { value: "due", labelKey: "common:dueDay" },
] as const;
export type TaskField = (typeof TASK_FIELDS)[number]["value"];

/** What a value draws before its name. */
export type TaskFieldIcon =
  | { readonly type: "status"; readonly status: TodoStatus }
  | { readonly type: "agent"; readonly kind: TaskStatusKind }
  | { readonly type: "priority"; readonly priority: TodoPriority }
  | { readonly type: "label"; readonly name: string }
  | null;

export interface TaskFieldOption {
  readonly key: string;
  readonly label: string;
  readonly icon: TaskFieldIcon;
}

interface TaskFieldContext {
  readonly now: Date;
  readonly projectNameById: ReadonlyMap<string, string>;
  readonly translate?: typeof t;
}

/** The key of "no project", "no label" and "no agent"; no id or label name is empty. */
const NO_VALUE = "";

const AGENT_KEY: Record<Exclude<TaskStatusKind, "done">, string> = {
  needs: "needs",
  stopped: "needs",
  review: "review",
  running: "running",
  starting: "running",
  todo: NO_VALUE,
};
const AGENT_OPTIONS = [
  { key: "needs", labelKey: "workspace:needsYou", kind: "needs" },
  { key: "review", labelKey: "common:task_readyForYou", kind: "review" },
  { key: "running", labelKey: "workspace:status_working", kind: "running" },
  { key: NO_VALUE, labelKey: "common:task_noAgent", kind: null },
] as const;

/** The values a to-do has in a field: one, except for labels. */
export function taskFieldKeys(
  { todo, status }: TaskRowModel,
  field: TaskField,
  context: TaskFieldContext,
): readonly string[] {
  switch (field) {
    case "status":
      return [todoStatus(todo)];
    case "agent":
      // A finished to-do's agent is in no state; only one that never had an agent has none.
      if (status.kind === "done") return todo.threadId === null ? [NO_VALUE] : [];
      return [AGENT_KEY[status.kind]];
    case "priority":
      return [todo.priority];
    case "project":
      // A project that no longer exists counts as none.
      return [
        todo.projectId !== null && context.projectNameById.has(todo.projectId)
          ? todo.projectId
          : NO_VALUE,
      ];
    case "label":
      return todo.labels.length > 0 ? todo.labels : [NO_VALUE];
    case "due":
      return [taskDueBucket(todo.dueDate, context.now)];
  }
}

const byLabel = (left: TaskFieldOption, right: TaskFieldOption) =>
  left.label.localeCompare(right.label);

/** Every label some to-do carries, by name. */
export function taskLabelNames(todos: readonly Pick<TaskRowModel["todo"], "labels">[]): string[] {
  return [...new Set(todos.flatMap((todo) => todo.labels))].toSorted((left, right) =>
    left.localeCompare(right),
  );
}

/** The field's values in the order groups and menus show them; projects and labels as in use. */
export function taskFieldOptions(
  rows: readonly TaskRowModel[],
  field: TaskField,
  context: TaskFieldContext,
): TaskFieldOption[] {
  const translate = context.translate ?? t;
  switch (field) {
    case "status":
      return TODO_STATUS_OPTIONS.map(({ value, labelKey }) => ({
        key: value,
        label: translate(labelKey),
        icon: { type: "status", status: value },
      }));
    case "agent":
      return AGENT_OPTIONS.map(({ key, labelKey, kind }) => ({
        key,
        label: translate(labelKey),
        icon: kind === null ? null : { type: "agent", kind },
      }));
    case "priority":
      return TODO_PRIORITY_OPTIONS.map(({ value, labelKey }) => ({
        key: value,
        label: translate(labelKey),
        icon: { type: "priority", priority: value },
      }));
    case "due":
      return TASK_DUE_BUCKET_OPTIONS.map(({ value, labelKey }) => ({
        key: value,
        label: translate(labelKey),
        icon: null,
      }));
    case "project": {
      const inUse = new Set(rows.flatMap((row) => taskFieldKeys(row, "project", context)));
      return [
        ...[...context.projectNameById]
          .filter(([id]) => inUse.has(id))
          .map(([key, label]) => ({ key, label, icon: null }))
          .toSorted(byLabel),
        { key: NO_VALUE, label: translate("workspace:kanban_noProject"), icon: null },
      ];
    }
    case "label":
      return [
        ...taskLabelNames(rows.map((row) => row.todo)).map((name) => ({
          key: name,
          label: name,
          icon: { type: "label", name } as const,
        })),
        { key: NO_VALUE, label: translate("common:task_noLabel"), icon: null },
      ];
  }
}

// ── Filters ──────────────────────────────────────────────────────────

/** Keeps to-dos with any of the values, or with none of them when `exclude` is on. */
export interface TaskFilter {
  readonly values: readonly string[];
  readonly exclude: boolean;
}
/** One filter per field; a to-do has to pass them all. */
export type TaskListFilters = Partial<Readonly<Record<TaskField, TaskFilter>>>;

export const NO_TASK_FILTERS: TaskListFilters = {};

export function hasTaskFilters(filters: TaskListFilters): boolean {
  return Object.keys(filters).length > 0;
}

export function withoutTaskFilter(filters: TaskListFilters, field: TaskField): TaskListFilters {
  const { [field]: _removed, ...rest } = filters;
  return rest;
}

/** Adds or takes back one value; a filter without values is gone. */
export function toggleTaskFilter(
  filters: TaskListFilters,
  field: TaskField,
  value: string,
): TaskListFilters {
  const current = filters[field] ?? { values: [], exclude: false };
  const values = current.values.includes(value)
    ? current.values.filter((candidate) => candidate !== value)
    : [...current.values, value];
  return values.length === 0
    ? withoutTaskFilter(filters, field)
    : { ...filters, [field]: { ...current, values } };
}

export function filterTaskRows(
  rows: readonly TaskRowModel[],
  filters: TaskListFilters,
  context: TaskFieldContext,
): TaskRowModel[] {
  const active = TASK_FIELDS.flatMap(({ value: field }) => {
    const filter = filters[field];
    return filter ? [{ field, filter }] : [];
  });
  return rows.filter((row) =>
    active.every(({ field, filter }) => {
      const keys = taskFieldKeys(row, field, context);
      return filter.values.some((value) => keys.includes(value)) !== filter.exclude;
    }),
  );
}

export type NewTaskDefaults = Partial<
  Pick<TodoCreateInput, "status" | "labels" | "projectId" | "priority" | "dueDate">
>;

/** What a task added under these filters starts with, so it stays in view once added. */
export function newTaskDefaultsForFilters(filters: TaskListFilters, now: Date): NewTaskDefaults {
  const wanted = (field: TaskField) => {
    const filter = filters[field];
    return filter && !filter.exclude ? filter.values : [];
  };
  const status = (wanted("status") as readonly TodoStatus[]).find(
    (value) => !isClosedTodoStatus(value),
  );
  const [priority] = wanted("priority") as readonly TodoPriority[];
  const projectId = wanted("project")[0] || null;
  const label = wanted("label")[0] || null;
  return {
    // Only when asked for: Stable and older servers don't take them.
    ...(status ? { status } : {}),
    ...(label ? { labels: [label] } : {}),
    projectId: projectId === null ? null : ProjectId.makeUnsafe(projectId),
    priority: priority ?? "none",
    dueDate: wanted("due").includes("today") ? toLocalDueDate(now) : null,
  };
}

// ── Grouping ─────────────────────────────────────────────────────────

export interface TaskGrouping {
  readonly groupBy: TaskField | "none";
  /** Splits each group again; ignored without a first grouping or when it repeats it. */
  readonly thenBy: TaskField | "none";
}

export interface TaskGroup extends TaskFieldOption {
  readonly rows: readonly TaskRowModel[];
  readonly subgroups: readonly TaskGroup[] | null;
}

function groupRowsBy(
  rows: readonly TaskRowModel[],
  field: TaskField,
  context: TaskFieldContext,
  thenBy: TaskField | null = null,
  keyPrefix = "",
): TaskGroup[] {
  const rowsByKey = new Map<string, TaskRowModel[]>();
  for (const row of rows) {
    // A to-do with several labels is in each label's group.
    for (const key of taskFieldKeys(row, field, context)) {
      const group = rowsByKey.get(key);
      if (group) group.push(row);
      else rowsByKey.set(key, [row]);
    }
  }
  return taskFieldOptions(rows, field, context).flatMap((option) => {
    const groupRows = rowsByKey.get(option.key);
    if (!groupRows) return [];
    const key = `${keyPrefix}${field}:${option.key}`;
    return [
      {
        ...option,
        key,
        rows: groupRows,
        subgroups: thenBy ? groupRowsBy(groupRows, thenBy, context, null, `${key}/`) : null,
      },
    ];
  });
}

/**
 * Open to-dos in groups, empty ones dropped, and the closed ones (done, then canceled, newest
 * first), which every grouping shows apart at the end.
 */
export function groupTaskRows(
  rows: readonly TaskRowModel[],
  { groupBy, thenBy }: TaskGrouping,
  context: TaskFieldContext,
): { open: TaskGroup[]; closed: TaskGroup[] } {
  const open = rows.filter((row) => row.todo.completedAt === null).toSorted(compareOpenRows);
  const closed = rows
    .filter((row) => row.todo.completedAt !== null)
    .toSorted((left, right) =>
      (right.todo.completedAt ?? "").localeCompare(left.todo.completedAt ?? ""),
    );
  return {
    open:
      groupBy !== "none"
        ? groupRowsBy(
            open,
            groupBy,
            context,
            thenBy === "none" || thenBy === groupBy ? null : thenBy,
          )
        : open.length > 0
          ? [{ key: "all", label: "", icon: null, rows: open, subgroups: null }]
          : [],
    closed: groupRowsBy(closed, "status", context),
  };
}

/** A row as the list shows it; the same to-do has one entry per group it is in. */
export interface TaskRowEntry {
  readonly key: string;
  readonly row: TaskRowModel;
}

/** The groups' rows top to bottom, as the keyboard walks them. */
export function taskGroupEntries(groups: readonly TaskGroup[]): TaskRowEntry[] {
  return groups.flatMap((group) =>
    group.subgroups
      ? taskGroupEntries(group.subgroups)
      : group.rows.map((row) => ({ key: taskRowKey(group, row), row })),
  );
}

export function taskRowKey(group: TaskGroup, row: TaskRowModel): string {
  return `${group.key}#${row.todo.id}`;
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

/**
 * The to-do's labels with one added or taken off; null when that changes nothing, or when it
 * already has as many as a to-do can hold.
 */
export function withTaskLabel(
  labels: readonly string[],
  label: string,
  on: boolean,
): string[] | null {
  if (labels.includes(label) === on) return null;
  if (!on) return labels.filter((candidate) => candidate !== label);
  return labels.length < TODO_LABELS_MAX_COUNT ? [...labels, label] : null;
}
