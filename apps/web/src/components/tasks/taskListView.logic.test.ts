import { ProjectId, type Todo, TodoId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import { t } from "~/i18n";
import type { TaskRowModel, TaskStatusKind } from "./tasks.logic";
import {
  bulkCompletion,
  filterTaskRows,
  groupTaskRows,
  moveTaskCursor,
  newTaskDefaultsForFilters,
  NO_TASK_FILTERS,
  TASK_FIELDS,
  taskDueBucket,
  type TaskField,
  taskFieldKeys,
  taskFieldOptions,
  type TaskGroup,
  taskGroupEntries,
  type TaskListFilters,
  toggleTaskFilter,
  withTaskLabel,
} from "./taskListView.logic";

// Saturday 2026-10-03, local noon.
const now = new Date(2026, 9, 3, 12);
const synara = ProjectId.makeUnsafe("project-synara");
const hunt = ProjectId.makeUnsafe("project-hunt");
const gone = ProjectId.makeUnsafe("project-deleted");
const projectNameById = new Map<string, string>([
  [synara, "synara"],
  [hunt, "ai-hunt"],
]);
const context = { now, projectNameById, translate: (key: string) => key };

function row(
  id: string,
  overrides: Partial<Todo> = {},
  kind: TaskStatusKind = overrides.completedAt ? "done" : "todo",
): TaskRowModel {
  return {
    todo: {
      id: TodoId.makeUnsafe(id),
      title: id,
      notes: "",
      status: "todo",
      priority: "none",
      labels: [],
      projectId: null,
      dueDate: null,
      threadId: null,
      delegationBaseTurnId: null,
      linkedAt: null,
      completedAt: null,
      createdAt: "2026-09-27T10:00:00.000Z",
      updatedAt: "2026-09-27T10:00:00.000Z",
      ...overrides,
    },
    thread: null,
    status: { kind, label: kind, detail: null, workStartedAt: null, chatMissing: false },
  };
}

const ids = (rows: readonly TaskRowModel[]) => rows.map((r) => r.todo.id as string);
const only = (...values: string[]) => ({ values, exclude: false });
const not = (...values: string[]) => ({ values, exclude: true });

const rows = [
  row("crash", {
    projectId: synara,
    status: "in_progress",
    priority: "urgent",
    labels: ["bug", "web"],
    dueDate: "2026-10-01",
  }),
  row("flaky", { projectId: synara, status: "in_review", labels: ["bug"] }, "running"),
  row("copy", { projectId: hunt, priority: "low", labels: ["web"], dueDate: "2026-10-20" }),
  row("idea", { status: "backlog", dueDate: "2026-10-03" }),
  row("orphan", { projectId: gone }),
  row("shipped", {
    projectId: synara,
    status: "done",
    labels: ["bug"],
    completedAt: "2026-10-02T09:00:00.000Z",
  }),
  row("dropped", { status: "canceled", completedAt: "2026-10-01T09:00:00.000Z" }),
];

describe("taskDueBucket", () => {
  it("sorts due days into overdue, today, the next seven days, later and none", () => {
    expect(
      [null, "2026-10-02", "2026-10-03", "2026-10-04", "2026-10-09", "2026-10-10"].map((due) =>
        taskDueBucket(due, now),
      ),
    ).toEqual(["none", "overdue", "today", "week", "week", "later"]);
  });
});

describe("filterTaskRows", () => {
  const shown = (filters: TaskListFilters) => ids(filterTaskRows(rows, filters, context));

  it("takes any of a field's values and needs every field to match", () => {
    expect(shown(NO_TASK_FILTERS)).toEqual(ids(rows));
    expect(shown({ status: only("backlog", "in_review") })).toEqual(["flaky", "idea"]);
    expect(shown({ label: only("bug", "web") })).toEqual(["crash", "flaky", "copy", "shipped"]);
    expect(shown({ label: only("bug"), project: only(synara), priority: only("urgent") })).toEqual([
      "crash",
    ]);
    expect(shown({ due: only("overdue", "today") })).toEqual(["crash", "idea"]);
    expect(shown({ agent: only("running") })).toEqual(["flaky"]);
  });

  it("hides the values instead when the filter excludes them", () => {
    expect(shown({ label: not("bug") })).toEqual(["copy", "idea", "orphan", "dropped"]);
    expect(shown({ status: not("done", "canceled"), label: not("web") })).toEqual([
      "flaky",
      "idea",
      "orphan",
    ]);
  });

  it("finds to-dos without a project or label; a deleted project counts as none", () => {
    expect(shown({ project: only("") })).toEqual(["idea", "orphan", "dropped"]);
    expect(shown({ label: only("", "web") })).toEqual([
      "crash",
      "copy",
      "idea",
      "orphan",
      "dropped",
    ]);
  });
});

describe("toggleTaskFilter", () => {
  it("adds and takes back values, keeps the exclude switch, and drops an empty filter", () => {
    const bug = toggleTaskFilter(NO_TASK_FILTERS, "label", "bug");
    expect(bug).toEqual({ label: only("bug") });
    expect(toggleTaskFilter({ label: not("bug") }, "label", "web")).toEqual({
      label: not("bug", "web"),
    });
    expect(toggleTaskFilter(bug, "label", "bug")).toEqual(NO_TASK_FILTERS);
  });
});

describe("groupTaskRows", () => {
  type Shape = [string, string[] | Shape[]];
  const shape = (groups: readonly TaskGroup[]): Shape[] =>
    groups.map((group) => [
      group.label,
      group.subgroups ? shape(group.subgroups) : ids(group.rows),
    ]);
  const grouped = (groupBy: TaskField | "none", thenBy: TaskField | "none" = "none") =>
    groupTaskRows(rows, { groupBy, thenBy }, context);

  it("groups by status in working order and keeps done and canceled apart", () => {
    const { open, closed } = grouped("status");
    expect(shape(open)).toEqual([
      ["common:task_status_inReview", ["flaky"]],
      ["common:inProgress", ["crash"]],
      ["common:toDo", ["copy", "orphan"]],
      ["common:task_status_backlog", ["idea"]],
    ]);
    expect(closed.map((group) => ids(group.rows))).toEqual([["shipped"], ["dropped"]]);
  });

  it("lists a to-do under each of its labels, and the ones without a label last", () => {
    expect(shape(grouped("label").open)).toEqual([
      ["bug", ["crash", "flaky"]],
      ["web", ["crash", "copy"]],
      ["common:task_noLabel", ["idea", "orphan"]],
    ]);
  });

  it("splits groups by a second field", () => {
    expect(shape(grouped("project", "label").open)).toEqual([
      ["ai-hunt", [["web", ["copy"]]]],
      [
        "synara",
        [
          ["bug", ["crash", "flaky"]],
          ["web", ["crash"]],
        ],
      ],
      ["workspace:kanban_noProject", [["common:task_noLabel", ["idea", "orphan"]]]],
    ]);
  });

  it("is one plain list when grouped by nothing, or by the same field twice one level", () => {
    expect(shape(grouped("none", "label").open)).toEqual([
      ["", ["crash", "copy", "idea", "flaky", "orphan"]],
    ]);
    expect(grouped("priority", "priority")).toEqual(grouped("priority"));
  });

  it("shows every open to-do, with unique row keys, in all combinations", () => {
    const fields = [...TASK_FIELDS.map((field) => field.value), "none" as const];
    const open = ids(rows.filter((r) => r.todo.completedAt === null)).toSorted();
    for (const groupBy of fields) {
      for (const thenBy of fields) {
        const entries = taskGroupEntries(grouped(groupBy, thenBy).open);
        expect([...new Set(ids(entries.map((entry) => entry.row)))].toSorted()).toEqual(open);
        expect(new Set(entries.map((entry) => entry.key)).size).toBe(entries.length);
      }
    }
  });
});

describe("taskFieldOptions", () => {
  it("offers every value a to-do has, and only projects and labels in use", () => {
    for (const { value: field } of TASK_FIELDS) {
      const offered = taskFieldOptions(rows, field, context).map((option) => option.key);
      for (const r of rows)
        expect(offered).toEqual(expect.arrayContaining([...taskFieldKeys(r, field, context)]));
    }
    expect(taskFieldOptions([rows[2]!], "project", context).map((option) => option.label)).toEqual([
      "ai-hunt",
      "workspace:kanban_noProject",
    ]);
    expect(taskFieldOptions([rows[2]!], "label", context).map((option) => option.key)).toEqual([
      "web",
      "",
    ]);
  });
});

describe("names", () => {
  it("has English for every field and fixed value, never a raw key", () => {
    const english = { now, projectNameById };
    for (const { value: field, labelKey } of TASK_FIELDS) {
      const names = [
        t(labelKey),
        ...taskFieldOptions([], field, english).map((option) => option.label),
      ];
      for (const name of names) expect(name).not.toMatch(/^\w+:\w/);
    }
  });
});

describe("moveTaskCursor", () => {
  it("starts at an end, moves one row, and stops at the edges", () => {
    expect(moveTaskCursor(["a", "b", "c"], null, 1)).toBe("a");
    expect(moveTaskCursor(["a", "b", "c"], null, -1)).toBe("c");
    expect(moveTaskCursor(["a", "b", "c"], "a", 1)).toBe("b");
    expect(moveTaskCursor(["a", "b", "c"], "c", 1)).toBe("c");
    expect(moveTaskCursor(["a", "b", "c"], "a", -1)).toBe("a");
    expect(moveTaskCursor(["a", "b"], "gone", 1)).toBe("a");
    expect(moveTaskCursor([], "a", 1)).toBeNull();
  });
});

describe("bulk edits", () => {
  it("finishes a mixed selection and reopens an all-done one", () => {
    const open = row("open");
    const done = row("done", { completedAt: "2026-10-02T09:00:00.000Z" });
    expect(bulkCompletion([open, done])).toBe(true);
    expect(bulkCompletion([done])).toBe(false);
  });

  it("adds and removes one label, skipping to-dos it changes nothing on or that are full", () => {
    expect(withTaskLabel(["bug"], "web", true)).toEqual(["bug", "web"]);
    expect(withTaskLabel(["bug", "web"], "bug", false)).toEqual(["web"]);
    expect(withTaskLabel(["bug"], "bug", true)).toBeNull();
    expect(withTaskLabel(["bug"], "web", false)).toBeNull();
    const full = Array.from({ length: 10 }, (_, index) => `label-${index}`);
    expect(withTaskLabel(full, "one more", true)).toBeNull();
  });
});

describe("newTaskDefaultsForFilters", () => {
  const defaults = (filters: TaskListFilters) => newTaskDefaultsForFilters(filters, now);

  it("starts a new task with what the filters ask for", () => {
    expect(
      defaults({
        status: only("done", "backlog"),
        label: only("bug", "web"),
        project: only(synara),
        priority: only("high"),
        due: only("today"),
      }),
    ).toEqual({
      status: "backlog",
      labels: ["bug"],
      projectId: synara,
      priority: "high",
      dueDate: "2026-10-03",
    });
  });

  it("sends no status or labels unless a filter asks for them", () => {
    const plain = { projectId: null, priority: "none", dueDate: null };
    expect(defaults(NO_TASK_FILTERS)).toEqual(plain);
    expect(
      defaults({ status: not("backlog"), label: not("bug"), project: only(""), due: only("week") }),
    ).toEqual(plain);
  });
});
