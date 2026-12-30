import type { TodoDueDate, TodoId } from "@synara/contracts";
import { useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import { TaskCard } from "./TaskCard";
import type { NewTaskDefaults } from "./taskListView.logic";
import { newTodoId, type TaskRowModel } from "./tasks.logic";
import { useTaskProjects } from "./useTaskProjects";
import type { useTodoMutations } from "./useTodos";

type TodoMutations = ReturnType<typeof useTodoMutations>;

export function useTaskSelection(
  rows: readonly TaskRowModel[],
  { createTodo, deleteTodo }: Pick<TodoMutations, "createTodo" | "deleteTodo">,
) {
  const [selectedTodoId, setSelectedTodoId] = useState<TodoId | null>(null);
  const [notesFocusTodoId, setNotesFocusTodoId] = useState<TodoId | null>(null);
  const select = (id: TodoId | null, options?: { focusNotes: boolean }) => {
    setSelectedTodoId(id);
    setNotesFocusTodoId(options?.focusNotes ? id : null);
  };
  const closeIfSelected = (id: TodoId) => {
    setSelectedTodoId((current) => (current === id ? null : current));
    setNotesFocusTodoId((current) => (current === id ? null : current));
  };
  const selectedRow = rows.find((row) => row.todo.id === selectedTodoId) ?? null;

  return {
    selectedTodoId,
    selectedRow,
    autoFocusNotes: selectedRow !== null && notesFocusTodoId === selectedRow.todo.id,
    select,
    addTask: (
      title: string,
      { open, onError }: { open: boolean; onError: () => void },
      /** What the new to-do starts with, e.g. the list's filters or today's date. */
      defaults: NewTaskDefaults = {},
    ) => {
      const id = newTodoId();
      createTodo(
        { id, title, ...defaults },
        {
          onError: () => {
            onError();
            closeIfSelected(id);
          },
        },
      );
      if (open) select(id, { focusNotes: true });
    },
    removeTask: (id: TodoId) => {
      closeIfSelected(id);
      deleteTodo(id);
    },
  };
}

export type TaskSelection = ReturnType<typeof useTaskSelection>;

export function TaskCardSurface({
  selection,
  now,
  mutations,
  statusAndLabels = false,
  className,
  children,
}: {
  selection: TaskSelection;
  now: Date;
  mutations: Pick<TodoMutations, "updateTodo" | "updateTodoAsync">;
  /** The open card also edits status and labels (the list view, Beta, is on). */
  statusAndLabels?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const { projectNameById, projectCwdById, projectOptions } = useTaskProjects();
  const { selectedRow } = selection;
  return (
    <div
      className={cn("relative min-h-0 flex-1", className)}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        const target = event.target;
        if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return;
        selection.select(null);
      }}
    >
      <div
        className={cn(
          "h-full overflow-y-auto transition-[padding] duration-200",
          selectedRow && "xl:pr-[24rem]",
        )}
      >
        {children}
      </div>
      {selectedRow ? (
        <TaskCard
          row={selectedRow}
          projectNameById={projectNameById}
          projectCwdById={projectCwdById}
          projectOptions={projectOptions}
          now={now}
          onUpdate={(input) => mutations.updateTodo(input)}
          onUpdateAsync={mutations.updateTodoAsync}
          onClose={() => selection.select(null)}
          autoFocusNotes={selection.autoFocusNotes}
          statusAndLabels={statusAndLabels}
          className="absolute top-4 right-4 max-h-[calc(100%-2rem)] w-[min(22rem,calc(100%-2rem))]"
        />
      ) : null}
    </div>
  );
}
