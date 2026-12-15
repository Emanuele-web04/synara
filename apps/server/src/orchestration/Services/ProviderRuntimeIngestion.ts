import { ServiceMap } from "effect";
import type { Effect, Scope } from "effect";

export interface ProviderRuntimeIngestionShape {
  readonly start: Effect.Effect<void, never, Scope.Scope>;

  readonly reconcileSettledOpenTurns: Effect.Effect<void>;

  readonly drain: Effect.Effect<void>;
}

export class ProviderRuntimeIngestionService extends ServiceMap.Service<
  ProviderRuntimeIngestionService,
  ProviderRuntimeIngestionShape
>()("synara/orchestration/Services/ProviderRuntimeIngestion/ProviderRuntimeIngestionService") {}
