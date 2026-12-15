// FILE: useInboxTasks.ts
// Purpose: Today's to-dos for both Inbox views, where the connected server offers Tasks: every
//          to-do joined with its chat, the ones that count today (selectInboxTasks), the
//          mutations, and which one's task card is open.
// Layer: Inbox hooks
// Exports: useInboxTasks, InboxTasksState

import { useMemo } from "react";

import { useNowMs } from "~/hooks/useNowMs";
import { useTasksSurfaceEnabled } from "~/tasksSurface";
import { useTaskSelection, type TaskSelection } from "../tasks/TaskCardSurface";
import { useTaskRows, useTodoList, useTodoMutations } from "../tasks/useTodos";
import { selectInboxTasks, type InboxTasks, type InboxTimeRange } from "./inbox.logic";

export interface InboxTasksState {
  readonly tasksAvailable: boolean;
  readonly now: Date;
  readonly todoMutations: ReturnType<typeof useTodoMutations>;
  readonly inboxTasks: InboxTasks;
  readonly taskSelection: TaskSelection;
}

export function useInboxTasks(enabled: boolean, day: InboxTimeRange): InboxTasksState {
  const tasksAvailable = useTasksSurfaceEnabled() && enabled;
  const { todos } = useTodoList(tasksAvailable);
  const todoMutations = useTodoMutations();
  // Ticks faster than the page: a just-linked chat settles from Starting to missing.
  const taskNowMs = useNowMs(tasksAvailable, 15_000);
  const now = useMemo(() => new Date(taskNowMs), [taskNowMs]);
  const taskRows = useTaskRows(todos, now);
  const { fromMs, toMs } = day;
  const inboxTasks = useMemo(
    () => selectInboxTasks(taskRows, { fromMs, toMs }, taskNowMs),
    [fromMs, toMs, taskNowMs, taskRows],
  );
  // Any to-do, not only today's: one whose due day was just moved keeps its card open.
  const taskSelection = useTaskSelection(taskRows, todoMutations);
  return { tasksAvailable, now, todoMutations, inboxTasks, taskSelection };
}
