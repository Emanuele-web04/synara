import { ProjectId, type Todo, TodoId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import type { TaskRowModel, TaskStatusKind } from "./tasks.logic";
import {
  bulkCompletion,
  filterTaskRows,
  groupTaskRows,
  moveTaskCursor,
  newTaskDefaultsForFilters,
  NO_TASK_FILTERS,
  taskDueBucket,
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
      priority: "none",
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
  const rows = [
    row("synara-high-today", { projectId: synara, priority: "high", dueDate: "2026-10-03" }),
    row("synara-low", { projectId: synara, priority: "low" }),
    row("hunt-high", { projectId: hunt, priority: "high" }),
    row("deleted-project", { projectId: gone }),
    row("loose"),
  ];

  it("keeps everything without filters and combines filters with and", () => {
    expect(ids(filterTaskRows(rows, NO_TASK_FILTERS, context))).toEqual(ids(rows));
    expect(
      ids(filterTaskRows(rows, { project: synara, priority: "high", due: null }, context)),
    ).toEqual(["synara-high-today"]);
    expect(ids(filterTaskRows(rows, { ...NO_TASK_FILTERS, due: "today" }, context))).toEqual([
      "synara-high-today",
    ]);
  });

  it("counts a deleted project as no project", () => {
    expect(ids(filterTaskRows(rows, { ...NO_TASK_FILTERS, project: "none" }, context))).toEqual([
      "deleted-project",
      "loose",
    ]);
  });
});

describe("groupTaskRows", () => {
  const rows = [
    row("hunt-low", { projectId: hunt, priority: "low", dueDate: "2026-10-20" }),
    row("synara-urgent", { projectId: synara, priority: "urgent", dueDate: "2026-10-01" }),
    row("loose-today", { dueDate: "2026-10-03" }),
    row("running", { projectId: synara }, "running"),
    row("finished", { projectId: synara, completedAt: "2026-10-02T09:00:00.000Z" }),
  ];
  const shape = (groupBy: Parameters<typeof groupTaskRows>[1]) => {
    const { groups, completed } = groupTaskRows(rows, groupBy, context);
    return {
      groups: groups.map((group) => [group.label, ids(group.rows)]),
      completed: ids(completed),
    };
  };

  it("groups open rows by state, project, priority or due day; done rows stay apart", () => {
    expect(shape("state")).toEqual({
      groups: [
        ["chat:runStatus_running", ["running"]],
        ["common:toDo", ["synara-urgent", "hunt-low", "loose-today"]],
      ],
      completed: ["finished"],
    });
    expect(shape("project").groups).toEqual([
      ["ai-hunt", ["hunt-low"]],
      ["synara", ["synara-urgent", "running"]],
      ["workspace:kanban_noProject", ["loose-today"]],
    ]);
    expect(shape("priority").groups).toEqual([
      ["common:task_priority_urgent", ["synara-urgent"]],
      ["common:task_priority_low", ["hunt-low"]],
      ["common:task_priority_none", ["loose-today", "running"]],
    ]);
    expect(shape("due").groups).toEqual([
      ["common:task_dueOverdue", ["synara-urgent"]],
      ["workspace:today", ["loose-today"]],
      ["desktop:later", ["hunt-low"]],
      ["common:noDueDate", ["running"]],
    ]);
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

  it("gives a new task the filtered project, priority and today's date", () => {
    expect(
      newTaskDefaultsForFilters({ project: synara, priority: "high", due: "today" }, now),
    ).toEqual({ projectId: synara, priority: "high", dueDate: "2026-10-03" });
    expect(
      newTaskDefaultsForFilters({ project: "none", priority: null, due: "week" }, now),
    ).toEqual({ projectId: null, priority: "none", dueDate: null });
  });
});
