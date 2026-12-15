// FILE: todo.ts
// Purpose: Patch semantics for Tasks-view to-dos, shared by the server (authoritative
//          write) and the web client (optimistic update) so both apply edits identically,
//          and the rules that keep status, completion and label names consistent.
// Exports: applyTodoPatch, todoStatus, isClosedTodoStatus, resolveTodoLabels

import type { Todo, TodoStatus, TodoUpdateInput } from "@synara/contracts";

export function isClosedTodoStatus(status: TodoStatus): boolean {
  return status === "done" || status === "canceled";
}

/**
 * The to-do's status. `completedAt` decides whether it is closed, so a to-do finished by a
 * server from before statuses reads as done.
 */
export function todoStatus(todo: Pick<Todo, "status" | "completedAt">): TodoStatus {
  if ((todo.completedAt !== null) === isClosedTodoStatus(todo.status)) return todo.status;
  return todo.completedAt !== null ? "done" : "todo";
}

function patchedStatus(todo: Todo, patch: TodoUpdateInput): TodoStatus {
  if (patch.status !== undefined) return patch.status;
  const current = todoStatus(todo);
  if (patch.completed === true) return "done";
  const threadId = patch.threadId === undefined ? todo.threadId : patch.threadId;
  if (patch.completed === false && isClosedTodoStatus(current)) {
    return threadId === null ? "todo" : "in_progress";
  }
  if (threadId === todo.threadId) return current;
  // Handing a to-do to an agent starts it; taking it back (or a failed start) undoes that.
  if (threadId !== null)
    return current === "backlog" || current === "todo" ? "in_progress" : current;
  return current === "in_progress" ? "todo" : current;
}

/**
 * Applies a partial update. Closing stamps completedAt once (closing again keeps the
 * original instant) and reopening clears it; `updatedAt` is the caller's.
 */
export function applyTodoPatch(todo: Todo, patch: TodoUpdateInput, updatedAt: string): Todo {
  const status = patchedStatus(todo, patch);
  return {
    ...todo,
    ...(patch.title !== undefined ? { title: patch.title } : {}),
    ...(patch.notes !== undefined ? { notes: patch.notes } : {}),
    ...(patch.labels !== undefined ? { labels: patch.labels } : {}),
    ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
    ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
    ...(patch.dueDate !== undefined ? { dueDate: patch.dueDate } : {}),
    ...(patch.threadId !== undefined ? { threadId: patch.threadId } : {}),
    ...(patch.threadId !== undefined && patch.threadId !== todo.threadId
      ? { linkedAt: patch.threadId === null ? null : updatedAt }
      : {}),
    // A new link without its own base turn has none: the old one described another chat.
    ...(patch.delegationBaseTurnId !== undefined
      ? { delegationBaseTurnId: patch.delegationBaseTurnId }
      : patch.threadId !== undefined && patch.threadId !== todo.threadId
        ? { delegationBaseTurnId: null }
        : {}),
    status,
    completedAt: isClosedTodoStatus(status) ? (todo.completedAt ?? updatedAt) : null,
    updatedAt,
  };
}

/**
 * Label names as stored: each once whatever its case, spelled like a label already in use
 * ("bug" joins "Bug" instead of starting a second label).
 */
export function resolveTodoLabels(
  labels: readonly string[],
  todos: readonly Pick<Todo, "labels">[],
): string[] {
  const inUse = new Map<string, string>();
  for (const label of todos.flatMap((todo) => todo.labels)) {
    const key = label.toLowerCase();
    if (!inUse.has(key)) inUse.set(key, label);
  }
  return [
    ...new Map(
      labels.map((label) => [label.toLowerCase(), inUse.get(label.toLowerCase()) ?? label]),
    ).values(),
  ];
}
