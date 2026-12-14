// FILE: MateService.ts (service)
// Purpose: SynMate's server API: mates (Hubs with a mate profile), the main SynMate, settings,
//          delegations between mates with provenance and settlement, cards, merge proof and the
//          global Stop. Built on ProjectAgentService (the Hub engine).
// Layer: Server domain service
// See: docs/mates.md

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

/** A mate chat calling a SynMate tool, resolved from its thread. */
export interface MateCaller {
  readonly mate: Mate;
  /** The caller's running turn, when it has one. */
  readonly turnId: string | null;
  /** The delegation this turn works on, when another mate asked for it. */
  readonly delegationId: string | null;
  /** Mate ids from the root requester to the caller (the caller last). */
  readonly chain: readonly ProjectId[];
  readonly depth: number;
  /** The turn traces back to a human message (directly, or through every delegation). */
  readonly humanRooted: boolean;
  /** Human messages that authorize work started from this turn. */
  readonly sourceMessages: readonly HubWorkSourceMessage[];
}

export interface MateServiceShape {
  // ── Client API (user principal) ──────────────────────────────────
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
  /** Stops every mate, or with `mateId` only that mate (its turn, tasks and the work handed to it). */
  readonly stopAll: (
    input?: MatesStopAllInput,
  ) => Effect.Effect<MatesStopAllResult, MateServiceError>;
  /** Adds or takes back the user's emoji on a message of a mate chat; returns its reactions. */
  readonly react: (input: MatesReactInput) => Effect.Effect<MateMessageReactions, MateServiceError>;
  /** Marks a mate's chat read now, or unread with `unread`; returns the updated mate. */
  readonly markRead: (input: MatesMarkReadInput) => Effect.Effect<Mate, MateServiceError>;
  /**
   * "Always allow for <mate>" on a pending command approval of a mate's chat or task thread: the
   * exact command comes from the provider's own request, never from the client. Returns the mate
   * with its rules. Does not answer the request; the client approves it as usual.
   */
  readonly addRule: (input: MatesAddRuleInput) => Effect.Effect<Mate, MateServiceError>;
  /** Removes a mate's rule (its requests ask again); returns the mate with the rules it has left. */
  readonly removeRule: (input: MatesRemoveRuleInput) => Effect.Effect<Mate, MateServiceError>;
  readonly streamEvents: () => Stream.Stream<MateStreamEvent, MateServiceError>;

  // ── Gateway API (mate chats) ──────────────────────────────────────
  /** The mate whose chat is `threadId`, with its turn's delegation context; null otherwise. */
  readonly resolveCaller: (input: {
    readonly threadId: ThreadId;
    readonly turnId: string | null;
  }) => Effect.Effect<MateCaller | null, MateServiceError>;
  /** The `<mates_mate>` section prefixed to a mate chat's turn; empty for any other thread. */
  readonly formatContextForTurn: (input: {
    readonly threadId: ThreadId;
    readonly messageId: string;
  }) => Effect.Effect<string, never>;
  /** Request the existing PR approval in the task owner's chat. Never pushes or merges. */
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
  /** Inspect the registered checkout of one linked project using local metadata only. */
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
  /**
   * Hands work to another mate: the brief goes to the target's chat as a message and starts its
   * turn, and the target starts the work itself (a target that asks before starting shows the
   * user Start / Not now first). `projectId` and `baseRef` name where to work in the brief.
   * Without `targetMateId` the owner of `projectId` (and `paths`) gets the work.
   */
  readonly delegate: (input: {
    readonly caller: MateCaller;
    readonly targetMateId: ProjectId | null;
    readonly brief: string;
    readonly requestId: string;
    readonly projectId?: ProjectId;
    readonly baseRef?: string;
    /** Repository paths the work touches, used only to pick the owner without a mateId. */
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
      /** A mate with the draft's name already exists, so accepting would add a second one. */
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
  /**
   * Whether `callerThreadId` may write to or stop `targetThreadId` without the usual privilege
   * and ownership checks: the caller is a mate, the user allows it in Settings, and the caller's
   * running turn traces back to a human message. Returns the mate to label the action with.
   */
  readonly fullControlFor: (input: {
    readonly callerThreadId: ThreadId;
    readonly targetThreadId: ThreadId;
  }) => Effect.Effect<
    { readonly mateId: ProjectId; readonly mateName: string } | null,
    MateServiceError
  >;
  /**
   * Labels `targetThreadId` with "From <mate>" when a mate chat wrote to or stopped a chat that is
   * not its own task, so the user sees who acted there.
   */
  readonly noteControl: (input: {
    readonly callerThreadId: ThreadId;
    readonly targetThreadId: ThreadId;
    readonly action: "message" | "interrupt";
  }) => Effect.Effect<void, never>;
  /** The human sources behind a delegation message (provenance for Hub work), else null. */
  readonly delegatedSources: (
    messageId: string,
  ) => Effect.Effect<readonly HubWorkSourceMessage[] | null, MateServiceError>;
  /**
   * SynMate's hint after starting tasks of its own: the mates that own those projects, for
   * possible independent work; null when none does or the caller is not SynMate.
   */
  readonly ownerNote: (input: {
    readonly callerThreadId: ThreadId;
    readonly projectIds: readonly ProjectId[];
  }) => Effect.Effect<string | null, never>;
  /** Whether `projectId` is a mate's Hub (used to apply mate task defaults). */
  readonly isMateProject: (projectId: ProjectId) => Effect.Effect<boolean, never>;
  /**
   * Why a turn of a mate's chat may not start another step for the user's request, or null when
   * it may: a wake or report turn starts at most `MATE_SELF_STEPS_PER_REQUEST` steps per request
   * on the mate's own; a user's or a delegation's turn is never capped.
   */
  readonly selfStartRefusal: (input: {
    readonly callerThreadId: ThreadId;
    readonly callerTurnId: string | null;
    readonly sourceMessageIds: readonly string[];
  }) => Effect.Effect<string | null, never>;

  // ── Reactor API ──────────────────────────────────────────────────
  /** Whether this host has at least one mate profile and active Mates access for periodic sweeps. */
  readonly hasActiveProfiles: () => Effect.Effect<boolean, never>;
  readonly evaluateDelegations: (reason: {
    readonly threadId?: ThreadId;
  }) => Effect.Effect<void, never>;
  /**
   * Asks "Push <branch> and open a pull request?" in the owning mate's chat for each finished
   * task (once per task); Yes pushes and opens it, then the chat asks "Merge PR #N into <base>?".
   */
  readonly shipFinishedTasks: () => Effect.Effect<void, never>;
  /** Starts the recap turn a mate owes for its own tasks that ended while it stayed silent. */
  readonly evaluateOwnTasks: () => Effect.Effect<void, never>;
  /**
   * Reviews each mate chat that is due (quiet for 2 minutes with 3 new user messages, or 6) and
   * saves what the user stated to the mate's memory, through the Settings text model. One review
   * per mate at a time; each message is reviewed once.
   */
  readonly captureMemory: () => Effect.Effect<void, never>;
  readonly onProjectCreated: (projectId: ProjectId) => Effect.Effect<void, never>;
  /** Republishes the mate whose chat is `threadId` when its derived status changed. */
  readonly refreshThread: (threadId: ThreadId) => Effect.Effect<void, never>;
  /**
   * A provider opened an approval request (its `request.opened` runtime event). A command
   * request of a mate's chat or task thread is remembered with its exact command, and answered
   * by the mate's matching rule once the request is in the thread.
   */
  readonly noteApprovalOpened: (input: {
    readonly threadId: ThreadId;
    readonly requestId: string;
    readonly provider: string;
    readonly requestType: string;
    readonly args: unknown;
  }) => Effect.Effect<void, never>;
  /** A command approval request reached the thread (its `approval.requested` activity). */
  readonly noteApprovalRequested: (input: {
    readonly threadId: ThreadId;
    readonly requestId: ApprovalRequestId;
    readonly turnId: TurnId | null;
    readonly lifecycleGeneration?: string;
  }) => Effect.Effect<void, never>;
  /** An approval request was answered or went away; it is forgotten. */
  readonly noteApprovalResolved: (input: {
    readonly declinedTurnId?: TurnId;
    readonly threadId: ThreadId;
    readonly requestId: string;
  }) => Effect.Effect<void, never>;
}

export class MateService extends ServiceMap.Service<MateService, MateServiceShape>()(
  "synara/mates/Services/MateService",
) {}
