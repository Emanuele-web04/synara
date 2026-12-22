import type { ThreadId } from "@synara/contracts";
import { ServiceMap } from "effect";
import type { Effect, Scope } from "effect";

export type HubBaselinePreparation =
  | { readonly status: "completed" | "not-applicable" }
  | { readonly status: "failed"; readonly detail: string };

export interface HubOutputReactorShape {
  readonly captureBaselineBeforeTurn: (threadId: ThreadId) => Effect.Effect<HubBaselinePreparation>;

  readonly cancelPendingTurnBaseline: (threadId: ThreadId) => Effect.Effect<void>;

  readonly start: Effect.Effect<void, never, Scope.Scope>;

  readonly drain: Effect.Effect<void>;
}

export class HubOutputReactor extends ServiceMap.Service<HubOutputReactor, HubOutputReactorShape>()(
  "synara/orchestration/Services/HubOutputReactor",
) {}
