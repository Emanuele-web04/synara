import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import { Todo, TodoDueDate, TodoLabels } from "./todo";

describe("TodoDueDate", () => {
  it("accepts real calendar days only", () => {
    const isDueDate = Schema.is(TodoDueDate);
    expect(isDueDate("2026-09-27")).toBe(true);
    expect(isDueDate("2028-02-29")).toBe(true);
    expect(isDueDate("2026-02-29")).toBe(false);
    expect(isDueDate("2026-02-31")).toBe(false);
    expect(isDueDate("2026-13-01")).toBe(false);
    expect(isDueDate("2026-00-10")).toBe(false);
    expect(isDueDate("2026-9-27")).toBe(false);
  });
});

describe("Todo", () => {
  it("reads a to-do from a server without status and labels", () => {
    const at = "2026-12-14T09:00:00.000Z";
    const older = {
      id: "todo-older-server",
      title: "Plan the week",
      notes: "",
      priority: "none",
      projectId: null,
      dueDate: null,
      threadId: null,
      delegationBaseTurnId: null,
      linkedAt: null,
      completedAt: null,
      createdAt: at,
      updatedAt: at,
    };
    expect(Schema.decodeUnknownSync(Todo)(older)).toEqual({ ...older, status: "todo", labels: [] });
  });

  it("refuses blank, overlong and too many labels", () => {
    const isLabels = Schema.is(TodoLabels);
    expect(isLabels(["bug", "needs design"])).toBe(true);
    expect(isLabels(["  "])).toBe(false);
    expect(isLabels(["x".repeat(41)])).toBe(false);
    expect(isLabels(Array.from({ length: 11 }, (_, index) => `label ${index}`))).toBe(false);
  });
});
