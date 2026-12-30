import { Schema } from "effect";

import {
  IsoDateTime,
  ProjectId,
  ThreadId,
  TodoId,
  TrimmedNonEmptyString,
  TurnId,
} from "./baseSchemas";

export const TASKS_UNAVAILABLE_ERROR_CODE = "TASKS_UNAVAILABLE";

export const TODO_TITLE_MAX_LENGTH = 500;
export const TODO_NOTES_MAX_LENGTH = 10_000;

export const TodoPriority = Schema.Literals(["none", "low", "medium", "high", "urgent"]);
export type TodoPriority = typeof TodoPriority.Type;

/**
 * Where the user says the to-do stands. `done` and `canceled` are the closed ones: a to-do has
 * one of them exactly while `completedAt` is set. What a linked agent is doing is separate, and
 * the client derives it from the chat.
 */
export const TodoStatus = Schema.Literals([
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "done",
  "canceled",
]);
export type TodoStatus = typeof TodoStatus.Type;

export const TODO_LABEL_MAX_LENGTH = 40;
export const TODO_LABELS_MAX_COUNT = 10;
/** Label names. A label exists while some to-do carries it; there is no separate label list. */
export const TodoLabels = Schema.Array(
  TrimmedNonEmptyString.check(Schema.isMaxLength(TODO_LABEL_MAX_LENGTH)),
).check(Schema.isMaxLength(TODO_LABELS_MAX_COUNT));
export type TodoLabels = typeof TodoLabels.Type;

const TodoIsoDateTime = IsoDateTime.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/),
);

function isCalendarDay(value: string): boolean {
  const [year, month, day] = value.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

export const TodoDueDate = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/),
  Schema.makeFilter(isCalendarDay),
);
export type TodoDueDate = typeof TodoDueDate.Type;

const TodoTitle = TrimmedNonEmptyString.check(Schema.isMaxLength(TODO_TITLE_MAX_LENGTH));
const TodoNotes = Schema.String.check(Schema.isMaxLength(TODO_NOTES_MAX_LENGTH));

export const Todo = Schema.Struct({
  id: TodoId,
  title: TodoTitle,
  notes: TodoNotes,
  // Defaults for a server from before status and labels.
  status: TodoStatus.pipe(Schema.withDecodingDefault(() => "todo" as const)),
  labels: TodoLabels.pipe(Schema.withDecodingDefault(() => [])),
  priority: TodoPriority,
  projectId: Schema.NullOr(ProjectId),
  dueDate: Schema.NullOr(TodoDueDate),
  threadId: Schema.NullOr(ThreadId),
  delegationBaseTurnId: Schema.NullOr(TurnId),
  linkedAt: Schema.NullOr(TodoIsoDateTime),
  completedAt: Schema.NullOr(TodoIsoDateTime),
  createdAt: TodoIsoDateTime,
  updatedAt: TodoIsoDateTime,
});
export type Todo = typeof Todo.Type;

/** The client picks the id so an optimistic row and a retried create stay one to-do. */
export const TodoCreateInput = Schema.Struct({
  id: TodoId,
  title: TodoTitle,
  notes: Schema.optional(TodoNotes).pipe(Schema.withDecodingDefault(() => "")),
  status: Schema.optional(TodoStatus),
  labels: Schema.optional(TodoLabels),
  priority: Schema.optional(TodoPriority).pipe(Schema.withDecodingDefault(() => "none" as const)),
  projectId: Schema.optional(Schema.NullOr(ProjectId)).pipe(Schema.withDecodingDefault(() => null)),
  dueDate: Schema.optional(Schema.NullOr(TodoDueDate)).pipe(Schema.withDecodingDefault(() => null)),
});
export type TodoCreateInput = typeof TodoCreateInput.Type;

export const TodoUpdateInput = Schema.Struct({
  id: TodoId,
  title: Schema.optional(TodoTitle),
  notes: Schema.optional(TodoNotes),
  /** Wins over `completed` when both are sent. */
  status: Schema.optional(TodoStatus),
  /** Replaces the whole set. */
  labels: Schema.optional(TodoLabels),
  priority: Schema.optional(TodoPriority),
  projectId: Schema.optional(Schema.NullOr(ProjectId)),
  dueDate: Schema.optional(Schema.NullOr(TodoDueDate)),
  threadId: Schema.optional(Schema.NullOr(ThreadId)),
  delegationBaseTurnId: Schema.optional(Schema.NullOr(TurnId)),
  completed: Schema.optional(Schema.Boolean),
  /**
   * Applies the patch only while the to-do is still linked to this chat (null: to none),
   * so two windows delegating the same to-do can't both claim it.
   */
  expectedThreadId: Schema.optional(Schema.NullOr(ThreadId)),
});
export type TodoUpdateInput = typeof TodoUpdateInput.Type;

export const TodoDeleteInput = Schema.Struct({
  id: TodoId,
});
export type TodoDeleteInput = typeof TodoDeleteInput.Type;

export const TodoListResult = Schema.Struct({
  todos: Schema.Array(Todo),
});
export type TodoListResult = typeof TodoListResult.Type;

export const TodoStreamEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("snapshot"),
    todos: Schema.Array(Todo),
  }),
  Schema.Struct({
    type: Schema.Literal("todo-upserted"),
    todo: Todo,
  }),
  Schema.Struct({
    type: Schema.Literal("todo-deleted"),
    todoId: TodoId,
  }),
]);
export type TodoStreamEvent = typeof TodoStreamEvent.Type;
