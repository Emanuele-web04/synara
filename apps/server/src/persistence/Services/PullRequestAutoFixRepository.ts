import { PullRequestAutoFixState, ThreadId, TrimmedNonEmptyString } from "@synara/contracts";
import { Schema, ServiceMap } from "effect";
import type { Effect } from "effect";

import type { PersistenceDecodeError, PersistenceSqlError } from "../Errors.ts";

export type PullRequestAutoFixRepositoryError = PersistenceSqlError | PersistenceDecodeError;

export const PullRequestAutoFixThreadInput = Schema.Struct({ threadId: ThreadId });
export type PullRequestAutoFixThreadInput = typeof PullRequestAutoFixThreadInput.Type;

export const PullRequestAutoFixKey = Schema.Struct({
  threadId: ThreadId,
  pullRequestUrl: TrimmedNonEmptyString,
});
export type PullRequestAutoFixKey = typeof PullRequestAutoFixKey.Type;

export interface PullRequestAutoFixRepositoryShape {
  readonly listByThread: (
    input: PullRequestAutoFixThreadInput,
  ) => Effect.Effect<ReadonlyArray<PullRequestAutoFixState>, PullRequestAutoFixRepositoryError>;

  readonly listActive: () => Effect.Effect<
    ReadonlyArray<PullRequestAutoFixState>,
    PullRequestAutoFixRepositoryError
  >;

  readonly upsert: (
    state: PullRequestAutoFixState,
  ) => Effect.Effect<void, PullRequestAutoFixRepositoryError>;

  readonly delete: (
    key: PullRequestAutoFixKey,
  ) => Effect.Effect<void, PullRequestAutoFixRepositoryError>;
}

export class PullRequestAutoFixRepository extends ServiceMap.Service<
  PullRequestAutoFixRepository,
  PullRequestAutoFixRepositoryShape
>()("synara/persistence/Services/PullRequestAutoFixRepository/PullRequestAutoFixRepository") {}
