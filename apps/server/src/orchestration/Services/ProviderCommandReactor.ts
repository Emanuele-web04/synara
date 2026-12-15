import { ServiceMap } from "effect";
import type { Effect, Option, Scope } from "effect";

import type { OrchestrationRegenerateThreadTitleResult, ThreadId } from "@synara/contracts";
import type { ProjectionRepositoryError } from "../../persistence/Errors.ts";
import type {
  ProviderBlockingDeliveryEvidence,
  ProviderDeliveryReconciliationOutcome,
} from "../../persistence/Services/OrchestrationEventDeliveries.ts";

export interface ProviderDeliveryReconciliationResult {
  readonly eventSequence: number;
  readonly threadId: ThreadId;
  readonly outcome: ProviderDeliveryReconciliationOutcome;
  readonly state: "retry" | "succeeded" | "dead" | "uncertain";
  readonly reconciledAt: string;
}

export interface ProviderCommandReactorShape {
  readonly start: Effect.Effect<void, never, Scope.Scope>;

  readonly drain: Effect.Effect<void>;

  readonly withRestartOrphanedThread: <A, E, R>(
    threadId: ThreadId,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<Option.Option<A>, E | ProjectionRepositoryError, R>;

  readonly listBlockingDeliveries: (input: {
    readonly threadId?: string | undefined;
    readonly limit: number;
  }) => Effect.Effect<ReadonlyArray<ProviderBlockingDeliveryEvidence>, unknown>;

  readonly reconcileDelivery: (input: {
    readonly eventSequence: number;
    readonly threadId: ThreadId;
    readonly expectedState: "dead" | "uncertain";
    readonly outcome: ProviderDeliveryReconciliationOutcome;
    readonly reconciledBy: string;
    readonly note?: string | undefined;
  }) => Effect.Effect<ProviderDeliveryReconciliationResult | null, unknown>;

  readonly regenerateThreadTitle: (input: {
    readonly threadId: ThreadId;
  }) => Effect.Effect<OrchestrationRegenerateThreadTitleResult, unknown>;
}

export class ProviderCommandReactor extends ServiceMap.Service<
  ProviderCommandReactor,
  ProviderCommandReactorShape
>()("synara/orchestration/Services/ProviderCommandReactor") {}
