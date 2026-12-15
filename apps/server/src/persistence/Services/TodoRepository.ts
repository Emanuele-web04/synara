import { Todo, TodoId } from "@synara/contracts";
import { Schema, ServiceMap } from "effect";
import type { Effect, Option } from "effect";

import type { TodoRepositoryError } from "../Errors.ts";

export const TodoByIdInput = Schema.Struct({
  id: TodoId,
});
export type TodoByIdInput = typeof TodoByIdInput.Type;

export const SaveTodoInput = Schema.Struct({
  todo: Todo,
  expectedUpdatedAt: Schema.String,
});
export type SaveTodoInput = typeof SaveTodoInput.Type;

export interface TodoRepositoryShape {
  readonly list: () => Effect.Effect<ReadonlyArray<Todo>, TodoRepositoryError>;
  readonly getById: (
    input: TodoByIdInput,
  ) => Effect.Effect<Option.Option<Todo>, TodoRepositoryError>;
  readonly insert: (todo: Todo) => Effect.Effect<Option.Option<Todo>, TodoRepositoryError>;
  readonly save: (input: SaveTodoInput) => Effect.Effect<Option.Option<Todo>, TodoRepositoryError>;
  readonly delete: (input: TodoByIdInput) => Effect.Effect<void, TodoRepositoryError>;
}

export class TodoRepository extends ServiceMap.Service<TodoRepository, TodoRepositoryShape>()(
  "synara/persistence/Services/TodoRepository",
) {}
