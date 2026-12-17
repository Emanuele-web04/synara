import type { CompletionRepository } from "../completionRepository.ts";
import { ServiceMap } from "effect";
import type { Effect } from "effect";

export type AgentGatewayOperationStatus =
  | "reserved"
  | "dispatching"
  | "completed"
  | "failed"
  | "compensating";

export const AGENT_GATEWAY_OPERATION_TRANSITIONS = {
  reserved: ["dispatching", "compensating", "failed"],
  dispatching: ["completed", "compensating", "failed"],
  compensating: ["failed"],
  completed: [],
  failed: [],
} as const satisfies Record<
  AgentGatewayOperationStatus,
  ReadonlyArray<AgentGatewayOperationStatus>
>;

export function canTransitionAgentGatewayOperation(
  from: AgentGatewayOperationStatus,
  to: AgentGatewayOperationStatus,
): boolean {
  return (
    AGENT_GATEWAY_OPERATION_TRANSITIONS[from] as ReadonlyArray<AgentGatewayOperationStatus>
  ).includes(to);
}

export function isTerminalAgentGatewayOperationStatus(
  status: AgentGatewayOperationStatus,
): boolean {
  return AGENT_GATEWAY_OPERATION_TRANSITIONS[status].length === 0;
}

export interface AgentGatewayOperationRecord {
  readonly operationId: string;
  readonly callerThreadId: string;
  readonly callerTurnId: string;
  readonly operationKind: "create_threads";
  readonly requestId: string;
  readonly fingerprint: string;
  readonly requestedCount: number;
  readonly planJson: string;
  readonly status: AgentGatewayOperationStatus;
  readonly resultJson: string | null;
  readonly errorJson: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type ReserveAgentGatewayOperationResult =
  | { readonly kind: "reserved"; readonly operation: AgentGatewayOperationRecord }
  | { readonly kind: "replay"; readonly operation: AgentGatewayOperationRecord }
  | { readonly kind: "idempotency_conflict"; readonly operation: AgentGatewayOperationRecord }
  | { readonly kind: "creation_plan_locked"; readonly operation: AgentGatewayOperationRecord }
  | { readonly kind: "turn_creation_limit"; readonly usedCount: number; readonly limit: number };

export interface ReserveAgentGatewayOperationInput {
  readonly operationId: string;
  readonly callerThreadId: string;
  readonly callerTurnId: string;
  readonly operationKind: "create_threads";
  readonly requestId: string;
  readonly fingerprint: string;
  readonly requestedCount: number;
  readonly allowAdditionalPlans?: boolean;
  readonly resumeContextJson?: string;
  readonly planJson: string;
  readonly now: string;
}

export interface AgentGatewayOperationRepositoryShape {
  readonly completions: CompletionRepository;
  readonly reserve: (
    input: ReserveAgentGatewayOperationInput,
  ) => Effect.Effect<ReserveAgentGatewayOperationResult, Error>;
  readonly markDispatching: (input: {
    readonly operationId: string;
    readonly now: string;
  }) => Effect.Effect<boolean, Error>;
  readonly recordWorktreeCreated: (input: {
    readonly operationId: string;
    readonly index: number;
    readonly workspaceRoot: string;
    readonly path: string;
    readonly branch: string | null;
    readonly token: string;
    readonly gitDir: string;
    readonly head: string;
    readonly stateHash?: string;
    readonly now: string;
  }) => Effect.Effect<boolean, Error>;
  readonly markCompensating: (input: {
    readonly operationId: string;
    readonly now: string;
  }) => Effect.Effect<void, Error>;
  readonly recordCompensationFailure: (input: {
    readonly operationId: string;
    readonly errorJson: string;
    readonly now: string;
  }) => Effect.Effect<void, Error>;
  readonly complete: (
    input: { readonly operationId: string; readonly resultJson: string; readonly now: string },
    beforeCommit?: Effect.Effect<void, Error>,
  ) => Effect.Effect<void, Error>;
  readonly fail: (input: {
    readonly operationId: string;
    readonly errorJson: string;
    readonly now: string;
  }) => Effect.Effect<void, Error>;
  readonly getById: (
    operationId: string,
  ) => Effect.Effect<AgentGatewayOperationRecord | null, Error>;
  readonly getByScope: (input: {
    readonly callerThreadId: string;
    readonly callerTurnId: string;
    readonly operationKind: "create_threads";
    readonly requestId?: string;
  }) => Effect.Effect<AgentGatewayOperationRecord | null, Error>;
  readonly listNonTerminal: () => Effect.Effect<ReadonlyArray<AgentGatewayOperationRecord>, Error>;
}

export class AgentGatewayOperationRepository extends ServiceMap.Service<
  AgentGatewayOperationRepository,
  AgentGatewayOperationRepositoryShape
>()("synara/agentGateway/Services/AgentGatewayOperationRepository") {}
