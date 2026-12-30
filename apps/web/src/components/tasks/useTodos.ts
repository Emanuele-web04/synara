import type {
  Todo,
  TodoCreateInput,
  TodoId,
  TodoListResult,
  TodoUpdateInput,
} from "@synara/contracts";
import { useTranslation } from "~/i18n";
import { applyTodoPatch, isClosedTodoStatus } from "@synara/shared/todo";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";

import { useComposerDraftStore } from "../../composerDraftStore";
import { ensureNativeApi } from "../../nativeApi";
import { useStore } from "../../store";
import { isTasksRefusal, noteTasksRefusal } from "../../tasksSurface";
import { isRequestOutcomeUnknown } from "~/lib/requestOutcome";
import { toastManager } from "../ui/toast";
import {
  applyTodoEvent,
  deriveTaskStatus,
  EMPTY_TODO_LIST,
  isTaskNeedingAttention,
  markTodoDeleted,
  type TaskRowModel,
  todoQueryKey,
  UNSAVED_TODO_UPDATED_AT,
  unmarkTodoDeleted,
  upsertTodo,
} from "./tasks.logic";

// Updates and deletes wait for a pending create so the server sees them in order; a retried insert after a delete would revive the to-do.
const pendingCreateById = new Map<TodoId, { settled: Promise<void>; settle: () => void }>();
const afterPendingCreate = (id: TodoId) => pendingCreateById.get(id)?.settled;
const beginPendingCreate = (id: TodoId) => {
  const entry = { settled: Promise.resolve(), settle: () => {} };
  entry.settled = new Promise<void>((resolve) => {
    entry.settle = resolve;
  });
  pendingCreateById.set(id, entry);
};
const endPendingCreate = (id: TodoId) => {
  pendingCreateById.get(id)?.settle();
  pendingCreateById.delete(id);
};
const failedCreateIds = new Set<TodoId>();
interface PendingDelete {
  uncertain: boolean;
}
const pendingDeletesById = new Map<TodoId, PendingDelete>();
// A create's or earlier edit's reply holds the whole stored row, so later in-flight edits are laid back over it.
interface PendingUpdate {
  input: TodoUpdateInput;
  appliedAt: string;
}
const pendingUpdatesById = new Map<TodoId, PendingUpdate[]>();
const beginPendingUpdate = (input: TodoUpdateInput): PendingUpdate => {
  const pending = { input, appliedAt: new Date().toISOString() };
  pendingUpdatesById.set(input.id, [...(pendingUpdatesById.get(input.id) ?? []), pending]);
  return pending;
};
const applyPendingUpdate = (todo: Todo, pending: PendingUpdate): Todo => ({
  ...applyTodoPatch(todo, pending.input, pending.appliedAt),
  updatedAt: todo.updatedAt,
});
const endPendingUpdate = (input: TodoUpdateInput) => {
  const rest = (pendingUpdatesById.get(input.id) ?? []).filter(
    (pending) => pending.input !== input,
  );
  if (rest.length > 0) pendingUpdatesById.set(input.id, rest);
  else pendingUpdatesById.delete(input.id);
};
const withLaterPendingUpdates = (todo: Todo, settled: TodoUpdateInput): Todo => {
  const pending = pendingUpdatesById.get(todo.id) ?? [];
  return pending
    .slice(pending.findIndex((entry) => entry.input === settled) + 1)
    .reduce(applyPendingUpdate, todo);
};

function applyTodoEventHoldingEdits(
  prev: TodoListResult | undefined,
  event: Parameters<typeof applyTodoEvent>[1],
): TodoListResult {
  if (event.type === "todo-deleted") pendingDeletesById.delete(event.todoId);
  const next = applyTodoEvent(prev, event);
  if (pendingUpdatesById.size === 0) return next;
  return {
    todos: next.todos.map((todo) =>
      (pendingUpdatesById.get(todo.id) ?? []).reduce(applyPendingUpdate, todo),
    ),
  };
}

export function useTodoList(enabled = true) {
  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: todoQueryKey,
    queryFn: async ({ signal }) => {
      const uncertainDeletes = [...pendingDeletesById].filter(([, entry]) => entry.uncertain);
      try {
        const { todos } = await ensureNativeApi().todo.list();
        if (!signal.aborted && uncertainDeletes.length > 0) {
          const presentIds = new Set(todos.map((todo) => todo.id));
          for (const [id, entry] of uncertainDeletes) {
            if (pendingDeletesById.get(id) !== entry) continue;
            pendingDeletesById.delete(id);
            if (presentIds.has(id)) unmarkTodoDeleted(id);
            else markTodoDeleted(id, true);
          }
        }
        return applyTodoEventHoldingEdits(queryClient.getQueryData<TodoListResult>(todoQueryKey), {
          type: "snapshot",
          todos,
        });
      } catch (error) {
        noteTasksRefusal(error);
        throw error;
      }
    },
    retry: (failureCount, error) => !isTasksRefusal(error) && failureCount < 3,
    enabled,
  });
  return {
    todos: (query.data ?? EMPTY_TODO_LIST).todos,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
  };
}

export function useTodoEventSubscription(enabled = true) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    const api = ensureNativeApi();
    return api.todo.onEvent((event) => {
      queryClient.setQueryData<TodoListResult>(todoQueryKey, (prev) =>
        applyTodoEventHoldingEdits(prev, event),
      );
      // A socket reconnect need not change navigator.onLine, and its snapshot can predate the uncertain delete, so refetch.
      if (
        event.type === "snapshot" &&
        [...pendingDeletesById.values()].some((entry) => entry.uncertain)
      ) {
        void queryClient.invalidateQueries({ queryKey: todoQueryKey }, { cancelRefetch: false });
      }
    });
  }, [enabled, queryClient]);
}

function showMutationError(title: string) {
  return (error: Error) => {
    if (noteTasksRefusal(error)) return;
    toastManager.add({ type: "error", title, description: error.message });
  };
}

export function useTodoMutations() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const setList = (update: (todos: readonly Todo[]) => Todo[]) =>
    queryClient.setQueryData<TodoListResult>(todoQueryKey, (prev) => ({
      todos: update((prev ?? EMPTY_TODO_LIST).todos),
    }));
  const readTodo = (id: TodoId) =>
    queryClient.getQueryData<TodoListResult>(todoQueryKey)?.todos.find((todo) => todo.id === id);
  // An in-flight list fetch would land after the optimistic write and replace it.
  const cancelListFetch = () => queryClient.cancelQueries({ queryKey: todoQueryKey });
  const reconcileList = () => {
    void queryClient.invalidateQueries({ queryKey: todoQueryKey });
  };

  const createMutation = useMutation({
    retry: (failureCount, error) => isRequestOutcomeUnknown(error) && failureCount < 3,
    retryDelay: (attempt) => 1_000 * 2 ** attempt,
    mutationFn: (input: TodoCreateInput) => ensureNativeApi().todo.create(input),
    onMutate: async (input) => {
      beginPendingCreate(input.id);
      await cancelListFetch();
      const now = new Date().toISOString();
      const status = input.status ?? "todo";
      const optimistic: Todo = {
        id: input.id,
        title: input.title,
        notes: input.notes ?? "",
        status,
        labels: input.labels ?? [],
        priority: input.priority ?? "none",
        projectId: input.projectId ?? null,
        dueDate: input.dueDate ?? null,
        threadId: null,
        delegationBaseTurnId: null,
        linkedAt: null,
        completedAt: isClosedTodoStatus(status) ? now : null,
        createdAt: now,
        updatedAt: UNSAVED_TODO_UPDATED_AT,
      };
      setList((todos) => upsertTodo(todos, optimistic));
    },
    onSuccess: (todo) => {
      if (pendingUpdatesById.has(todo.id)) return;
      setList((todos) => upsertTodo(todos, todo));
    },
    onError: (error, input) => {
      failedCreateIds.add(input.id);
      setList((todos) => todos.filter((todo) => todo.id !== input.id));
      showMutationError(t("common:task_couldNotAdd"))(error);
    },
    onSettled: (_todo, _error, input) => {
      endPendingCreate(input.id);
      reconcileList();
    },
  });

  const updateMutation = useMutation({
    mutationFn: async (input: TodoUpdateInput) => {
      await afterPendingCreate(input.id);
      return ensureNativeApi().todo.update(input);
    },
    onMutate: async (input) => {
      const pending = beginPendingUpdate(input);
      await cancelListFetch();
      const previous = readTodo(input.id);
      if (previous) {
        const optimistic = applyPendingUpdate(previous, pending);
        setList((todos) => todos.map((todo) => (todo.id === input.id ? optimistic : todo)));
      }
      return { previous };
    },
    onSuccess: (todo, input) =>
      setList((todos) => upsertTodo(todos, withLaterPendingUpdates(todo, input))),
    onError: (error, input, context) => {
      if (isRequestOutcomeUnknown(error)) return;
      const previous = context?.previous;
      if (previous) {
        const restored = withLaterPendingUpdates(previous, input);
        setList((todos) =>
          todos.map((todo) =>
            todo.id === input.id && todo.updatedAt === previous.updatedAt ? restored : todo,
          ),
        );
      }
      showMutationError(t("common:task_couldNotUpdate"))(error);
    },
    onSettled: (_todo, _error, input) => {
      endPendingUpdate(input);
      reconcileList();
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: TodoId) => {
      await afterPendingCreate(id);
      return ensureNativeApi().todo.delete({ id });
    },
    onMutate: async (id) => {
      await cancelListFetch();
      const previous = readTodo(id);
      // Marked now, so an update reply that lands before the delete can't re-add it.
      const deletion: PendingDelete = { uncertain: false };
      pendingDeletesById.set(id, deletion);
      markTodoDeleted(id);
      setList((todos) => todos.filter((todo) => todo.id !== id));
      return { previous, deletion };
    },
    onSuccess: (_result, id) => {
      pendingDeletesById.delete(id);
      markTodoDeleted(id, true);
      setList((todos) => todos.filter((todo) => todo.id !== id));
    },
    onError: (error, id, context) => {
      if (!context || pendingDeletesById.get(id) !== context.deletion) return;
      if (isRequestOutcomeUnknown(error)) {
        context.deletion.uncertain = true;
        return;
      }
      pendingDeletesById.delete(id);
      unmarkTodoDeleted(id);
      const previous = context.previous;
      if (previous && !failedCreateIds.has(id)) {
        setList((todos) => upsertTodo(todos, previous));
      }
      showMutationError(t("common:task_couldNotDelete"))(error);
    },
    onSettled: reconcileList,
  });

  return {
    createTodo: createMutation.mutate,
    updateTodo: updateMutation.mutate,
    updateTodoAsync: updateMutation.mutateAsync,
    deleteTodo: deleteMutation.mutate,
  };
}

export function useTaskRows(todos: readonly Todo[], now?: Date): TaskRowModel[] {
  // The sidebar uses this hook with no to-dos; subscribe only to referenced summaries so chat activity does not rerender it.
  const linkedThreads = useStore(
    useShallow((state) =>
      todos.map((todo) =>
        todo.threadId ? (state.sidebarThreadSummaryById[todo.threadId] ?? null) : null,
      ),
    ),
  );
  const threadsHydrated = useStore((state) => state.threadsHydrated);
  const draftThreadsByThreadId = useComposerDraftStore((state) => state.draftThreadsByThreadId);
  return useMemo(
    () =>
      todos.map((todo, index) => {
        const thread = linkedThreads[index] ?? null;
        const hasDraftThread =
          todo.threadId !== null && draftThreadsByThreadId[todo.threadId] !== undefined;
        return {
          todo,
          thread,
          status: deriveTaskStatus({ todo, thread, hasDraftThread, threadsHydrated, now }),
        };
      }),
    [draftThreadsByThreadId, linkedThreads, now, threadsHydrated, todos],
  );
}

export function useTasksNeedingAttentionCount(enabled = true): number {
  const { todos } = useTodoList(enabled);
  const rows = useTaskRows(todos);
  return rows.filter((row) => isTaskNeedingAttention(row.status)).length;
}
