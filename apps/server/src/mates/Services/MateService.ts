import type {
  ApprovalRequestId,
  Mate,
  MateDelegation,
  MateDraft,
  MateMergeProof,
  MateMessageReactions,
  MateSettings,
  MateStreamEvent,
  MatesAddRuleInput,
  MatesApplyLocalInput,
  MatesApplyLocalResult,
  MatesCancelDelegationInput,
  MatesCardActionInput,
  MatesCardActionResult,
  MatesCreateInput,
  MatesEnsureMainInput,
  MatesMergeInput,
  MatesMergeProofInput,
  MatesMarkReadInput,
  MatesMergeResult,
  MatesReactInput,
  MatesRemoveInput,
  MatesRemoveRuleInput,
  MatesSnapshot,
  MatesStopAllInput,
  MatesStopAllResult,
  MatesSuggestInput,
  MatesSuggestResult,
  MatesUpdateBranchInput,
  MatesUpdateInput,
  MatesUpdateSettingsInput,
  HubWorkSourceMessage,
  ProjectId,
  ThreadId,
  TurnId,
} from "@synara/contracts";
import { Effect, Schema, ServiceMap, Stream } from "effect";

export class MateServiceError extends Schema.TaggedErrorClass<MateServiceError>()(
  "MateServiceError",
  {
    message: Schema.String,
    code: Schema.Literals([
      "forbidden",
      "invalid",
      "not-found",
      "conflict",
      "limit",
      "subscription-required",
      "sign-in-required",
      "billing-pending",
      "billing-unavailable",
      "unavailable",
      "storage",
    ]),
    cause: Schema.optional(Schema.Defect),
  },
) {}

export interface MateCaller {
  readonly mate: Mate;
  readonly turnId: string | null;
  readonly delegationId: string | null;
  readonly chain: readonly ProjectId[];
  readonly depth: number;
  readonly humanRooted: boolean;
  readonly sourceMessages: readonly HubWorkSourceMessage[];
}

export interface MateServiceShape {
  readonly snapshot: () => Effect.Effect<MatesSnapshot, MateServiceError>;
  readonly ensureMain: (input: MatesEnsureMainInput) => Effect.Effect<Mate, MateServiceError>;
  readonly create: (input: MatesCreateInput) => Effect.Effect<Mate, MateServiceError>;
  readonly update: (input: MatesUpdateInput) => Effect.Effect<Mate, MateServiceError>;
  readonly remove: (input: MatesRemoveInput) => Effect.Effect<void, MateServiceError>;
  readonly updateSettings: (
    input: MatesUpdateSettingsInput,
  ) => Effect.Effect<MateSettings, MateServiceError>;
  readonly cardAction: (
    input: MatesCardActionInput,
  ) => Effect.Effect<MatesCardActionResult, MateServiceError>;
  readonly suggest: (
    input: MatesSuggestInput,
  ) => Effect.Effect<MatesSuggestResult, MateServiceError>;
  readonly cancelDelegation: (
    input: MatesCancelDelegationInput,
  ) => Effect.Effect<MateDelegation, MateServiceError>;
  readonly mergeProof: (
    input: MatesMergeProofInput,
  ) => Effect.Effect<MateMergeProof, MateServiceError>;
  readonly merge: (input: MatesMergeInput) => Effect.Effect<MatesMergeResult, MateServiceError>;
  readonly updateBranch: (
    input: MatesUpdateBranchInput,
  ) => Effect.Effect<MateMergeProof, MateServiceError>;
  readonly applyLocal: (
    input: MatesApplyLocalInput,
  ) => Effect.Effect<MatesApplyLocalResult, MateServiceError>;
  readonly stopAll: (
    input?: MatesStopAllInput,
  ) => Effect.Effect<MatesStopAllResult, MateServiceError>;
  readonly react: (input: MatesReactInput) => Effect.Effect<MateMessageReactions, MateServiceError>;
  readonly markRead: (input: MatesMarkReadInput) => Effect.Effect<Mate, MateServiceError>;
  readonly addRule: (input: MatesAddRuleInput) => Effect.Effect<Mate, MateServiceError>;
  readonly removeRule: (input: MatesRemoveRuleInput) => Effect.Effect<Mate, MateServiceError>;
  readonly streamEvents: () => Stream.Stream<MateStreamEvent, MateServiceError>;

  readonly resolveCaller: (input: {
    readonly threadId: ThreadId;
    readonly turnId: string | null;
  }) => Effect.Effect<MateCaller | null, MateServiceError>;
  readonly formatContextForTurn: (input: {
    readonly threadId: ThreadId;
    readonly messageId: string;
  }) => Effect.Effect<string, never>;
  readonly requestTaskPr: (input: {
    readonly assertActive: () => Effect.Effect<void, unknown>;
    readonly caller: MateCaller;
    readonly threadId: ThreadId;
  }) => Effect.Effect<
    | { readonly status: "linked"; readonly url: string; readonly state: string }
    | { readonly status: "awaiting-approval"; readonly mateName: string; readonly branch: string },
    MateServiceError
  >;
  readonly roster: () => Effect.Effect<readonly Mate[], MateServiceError>;
  readonly workspaceForCaller: (input: {
    readonly caller: MateCaller;
    readonly projectId: ProjectId;
  }) => Effect.Effect<
    {
      readonly projectId: ProjectId;
      readonly workspaceRoot: string;
      readonly isRepo: boolean;
      readonly branch: string | null;
      readonly dirty: boolean;
      readonly upstream: string | null;
      readonly hasRemote: boolean;
      readonly activeWorkerCount: number;
    },
    MateServiceError
  >;
  readonly delegate: (input: {
    readonly caller: MateCaller;
    readonly targetMateId: ProjectId | null;
    readonly brief: string;
    readonly requestId: string;
    readonly projectId?: ProjectId;
    readonly baseRef?: string;
    readonly paths?: readonly string[];
  }) => Effect.Effect<MateDelegation, MateServiceError>;
  readonly listDelegationsFor: (
    caller: MateCaller,
  ) => Effect.Effect<readonly MateDelegation[], MateServiceError>;
  readonly propose: (input: {
    readonly caller: MateCaller;
    readonly draft: MateDraft;
    readonly reason?: string;
  }) => Effect.Effect<
    {
      readonly cardId: string;
      readonly existingMate?: { readonly id: ProjectId; readonly name: string };
    },
    MateServiceError
  >;
  readonly suggestForCaller: (input: {
    readonly caller: MateCaller;
    readonly projectId: ProjectId;
  }) => Effect.Effect<
    { readonly cardId: string; readonly drafts: readonly MateDraft[] },
    MateServiceError
  >;
  readonly addProject: (input: {
    readonly caller: MateCaller;
    readonly path: string;
  }) => Effect.Effect<
    | { readonly status: "added" | "exists"; readonly projectId: ProjectId }
    | { readonly status: "needs-git"; readonly cardId: string },
    MateServiceError
  >;
  readonly fullControlFor: (input: {
    readonly callerThreadId: ThreadId;
    readonly targetThreadId: ThreadId;
  }) => Effect.Effect<
    { readonly mateId: ProjectId; readonly mateName: string } | null,
    MateServiceError
  >;
  readonly noteControl: (input: {
    readonly callerThreadId: ThreadId;
    readonly targetThreadId: ThreadId;
    readonly action: "message" | "interrupt";
  }) => Effect.Effect<void, never>;
  readonly delegatedSources: (
    messageId: string,
  ) => Effect.Effect<readonly HubWorkSourceMessage[] | null, MateServiceError>;
  readonly ownerNote: (input: {
    readonly callerThreadId: ThreadId;
    readonly projectIds: readonly ProjectId[];
  }) => Effect.Effect<string | null, never>;
  readonly isMateProject: (projectId: ProjectId) => Effect.Effect<boolean, never>;
  readonly selfStartRefusal: (input: {
    readonly callerThreadId: ThreadId;
    readonly callerTurnId: string | null;
    readonly sourceMessageIds: readonly string[];
  }) => Effect.Effect<string | null, never>;

  readonly hasActiveProfiles: () => Effect.Effect<boolean, never>;
  readonly evaluateDelegations: (reason: {
    readonly threadId?: ThreadId;
  }) => Effect.Effect<void, never>;
  readonly shipFinishedTasks: () => Effect.Effect<void, never>;
  readonly evaluateOwnTasks: () => Effect.Effect<void, never>;
  readonly captureMemory: () => Effect.Effect<void, never>;
  readonly onProjectCreated: (projectId: ProjectId) => Effect.Effect<void, never>;
  readonly refreshThread: (threadId: ThreadId) => Effect.Effect<void, never>;
  readonly noteApprovalOpened: (input: {
    readonly threadId: ThreadId;
    readonly requestId: string;
    readonly provider: string;
    readonly requestType: string;
    readonly args: unknown;
  }) => Effect.Effect<void, never>;
  readonly noteApprovalRequested: (input: {
    readonly threadId: ThreadId;
    readonly requestId: ApprovalRequestId;
    readonly turnId: TurnId | null;
    readonly lifecycleGeneration?: string;
  }) => Effect.Effect<void, never>;
  readonly noteApprovalResolved: (input: {
    readonly declinedTurnId?: TurnId;
    readonly threadId: ThreadId;
    readonly requestId: string;
  }) => Effect.Effect<void, never>;
}

export class MateService extends ServiceMap.Service<MateService, MateServiceShape>()(
  "synara/mates/Services/MateService",
) {}
