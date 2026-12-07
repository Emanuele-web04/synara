// FILE: TaskListCard.tsx
// Purpose: Shows a provider checklist snapshot inline in the transcript as a small card
// listing every step, instead of a one-line "N of M tasks" row.
// Layer: Chat transcript UI
// Exports: TaskListCard

import type { TaskListTaskSnapshot } from "../../workLog";
import { cn } from "~/lib/utils";
import { MUTED_LABEL_TEXT_CLASS_NAME } from "~/surfaceStyles";
import { TaskProgressSteps } from "./TaskProgressSteps";

export function TaskListCard(props: { label: string; tasks: ReadonlyArray<TaskListTaskSnapshot> }) {
  const occurrences = new Map<string, number>();
  return (
    <div
      className="w-full max-w-md rounded-xl border border-[color:var(--color-border-light)] bg-[var(--color-background-elevated-primary)] px-3 py-2"
      data-task-list-card="true"
    >
      <p className={cn("text-ui-sm tabular-nums", MUTED_LABEL_TEXT_CLASS_NAME)}>{props.label}</p>
      <TaskProgressSteps
        className="mt-1"
        steps={props.tasks.map((task) => {
          const occurrence = (occurrences.get(task.task) ?? 0) + 1;
          occurrences.set(task.task, occurrence);
          return {
            id: `${task.task}:${occurrence}`,
            text: task.task,
            status: task.status,
          };
        })}
      />
    </div>
  );
}
