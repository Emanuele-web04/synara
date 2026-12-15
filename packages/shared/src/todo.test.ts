import { ThreadId, type Todo, TodoId, TurnId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import { applyTodoPatch, resolveTodoLabels, todoStatus } from "./todo";

const base: Todo = {
  id: TodoId.makeUnsafe("todo-patch"),
  title: "Summarize the notes",
  notes: "",
  status: "in_progress",
  labels: [],
  priority: "none",
  projectId: null,
  dueDate: null,
  threadId: ThreadId.makeUnsafe("thread-a"),
  delegationBaseTurnId: TurnId.makeUnsafe("turn-a"),
  linkedAt: "2026-09-27T10:00:00.000Z",
  completedAt: null,
  createdAt: "2026-09-27T10:00:00.000Z",
  updatedAt: "2026-09-27T10:00:00.000Z",
};
const later = "2026-09-27T11:00:00.000Z";

describe("applyTodoPatch", () => {
  it("drops the base turn when the link moves without one, and keeps it otherwise", () => {
    expect(
      applyTodoPatch(base, { id: base.id, title: "Renamed" }, later).delegationBaseTurnId,
    ).toBe(base.delegationBaseTurnId);
    expect(applyTodoPatch(base, { id: base.id, threadId: null }, later).delegationBaseTurnId).toBe(
      null,
    );
    const relinked = applyTodoPatch(
      base,
      {
        id: base.id,
        threadId: ThreadId.makeUnsafe("thread-b"),
        delegationBaseTurnId: TurnId.makeUnsafe("turn-b"),
      },
      later,
    );
    expect(relinked.delegationBaseTurnId).toBe("turn-b");
    expect(relinked.linkedAt).toBe(later);
    expect(applyTodoPatch(base, { id: base.id, notes: "x" }, later).linkedAt).toBe(base.linkedAt);
  });

  it("stamps completion once and clears it on reopen", () => {
    const done = applyTodoPatch(base, { id: base.id, completed: true }, later);
    expect(done.completedAt).toBe(later);
    expect(applyTodoPatch(done, { id: base.id, completed: true }, "x").completedAt).toBe(later);
    expect(applyTodoPatch(done, { id: base.id, completed: false }, later).completedAt).toBe(null);
  });

  it("keeps status and completion in step whichever one is edited", () => {
    const canceled = applyTodoPatch(base, { id: base.id, status: "canceled" }, later);
    expect(canceled).toMatchObject({ status: "canceled", completedAt: later });
    expect(applyTodoPatch(canceled, { id: base.id, status: "done" }, "x")).toMatchObject({
      status: "done",
      completedAt: later,
    });
    expect(applyTodoPatch(canceled, { id: base.id, status: "backlog" }, "x")).toMatchObject({
      status: "backlog",
      completedAt: null,
    });
    expect(applyTodoPatch(base, { id: base.id, completed: true }, later).status).toBe("done");
    expect(applyTodoPatch(canceled, { id: base.id, completed: false }, "x").status).toBe(
      "in_progress",
    );
    expect(
      applyTodoPatch(
        { ...canceled, threadId: null, linkedAt: null },
        { id: base.id, completed: false },
        "x",
      ).status,
    ).toBe("todo");
  });

  it("starts a to-do when it is handed to a chat, and undoes that when taken back", () => {
    const threadId = ThreadId.makeUnsafe("thread-b");
    const backlog: Todo = { ...base, status: "backlog", threadId: null };
    const inReview: Todo = { ...base, status: "in_review", threadId: null };
    const handedOff = applyTodoPatch(backlog, { id: base.id, threadId }, later);
    expect(handedOff.status).toBe("in_progress");
    expect(applyTodoPatch(handedOff, { id: base.id, threadId: null }, "x").status).toBe("todo");
    expect(applyTodoPatch(inReview, { id: base.id, threadId }, later).status).toBe("in_review");
    expect(applyTodoPatch(handedOff, { id: base.id, title: "Renamed" }, "x").status).toBe(
      "in_progress",
    );
  });
});

describe("todoStatus", () => {
  it("lets completedAt decide whether a to-do is closed", () => {
    expect(todoStatus({ status: "todo", completedAt: later })).toBe("done");
    expect(todoStatus({ status: "canceled", completedAt: later })).toBe("canceled");
    expect(todoStatus({ status: "done", completedAt: null })).toBe("todo");
    expect(todoStatus({ status: "in_review", completedAt: null })).toBe("in_review");
  });
});

describe("resolveTodoLabels", () => {
  it("keeps each label once, spelled like the one already in use", () => {
    expect(
      resolveTodoLabels(["bug", "Docs", "docs", "New"], [{ labels: ["Bug"] }, { labels: ["bug"] }]),
    ).toEqual(["Bug", "docs", "New"]);
  });
});
