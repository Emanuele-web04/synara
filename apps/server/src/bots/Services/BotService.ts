// FILE: BotService.ts (service)
// Purpose: SynBot's server API: bots (Hubs with a bot profile), the main SynBot, settings,
//          delegations between bots with provenance and settlement, cards, merge proof and the
//          global Stop. Built on ProjectAgentService (the Hub engine).
// Layer: Server domain service
// See: docs/plans/synbot.md

import type {
  ApprovalRequestId,
  Bot,
  BotDelegation,
  BotDraft,
  BotMergeProof,
  BotMessageReactions,
  BotSettings,
  BotStreamEvent,
  BotsAddRuleInput,
  BotsApplyLocalInput,
  BotsApplyLocalResult,
  BotsCancelDelegationInput,
  BotsCardActionInput,
  BotsCardActionResult,
  BotsCreateInput,
  BotsEnsureMainInput,
  BotsMergeInput,
  BotsMergeProofInput,
  BotsMarkReadInput,
  BotsMergeResult,
  BotsReactInput,
  BotsRemoveInput,
  BotsRemoveRuleInput,
  BotsSnapshot,
  BotsStopAllInput,
  BotsStopAllResult,
  BotsSuggestInput,
  BotsSuggestResult,
  BotsUpdateBranchInput,
  BotsUpdateInput,
  BotsUpdateSettingsInput,
  HubWorkSourceMessage,
  ProjectId,
  ThreadId,
  TurnId,
} from "@synara/contracts";
import { Effect, Schema, ServiceMap, Stream } from "effect";

export class BotServiceError extends Schema.TaggedErrorClass<BotServiceError>()("BotServiceError", {
  message: Schema.String,
  code: Schema.Literals([
    "forbidden",
    "invalid",
    "not-found",
    "conflict",
    "limit",
    "subscription-required",
    "unavailable",
    "storage",
  ]),
  cause: Schema.optional(Schema.Defect),
}) {}

/** A bot chat calling a SynBot tool, resolved from its thread. */
export interface BotCaller {
  readonly bot: Bot;
  /** The caller's running turn, when it has one. */
  readonly turnId: string | null;
  /** The delegation this turn works on, when another bot asked for it. */
  readonly delegationId: string | null;
  /** Bot ids from the root requester to the caller (the caller last). */
  readonly chain: readonly ProjectId[];
  readonly depth: number;
  /** The turn traces back to a human message (directly, or through every delegation). */
  readonly humanRooted: boolean;
  /** Human messages that authorize work started from this turn. */
  readonly sourceMessages: readonly HubWorkSourceMessage[];
}

export interface BotServiceShape {
  // ── Client API (user principal) ──────────────────────────────────
  readonly snapshot: () => Effect.Effect<BotsSnapshot, BotServiceError>;
  readonly ensureMain: (input: BotsEnsureMainInput) => Effect.Effect<Bot, BotServiceError>;
  readonly create: (input: BotsCreateInput) => Effect.Effect<Bot, BotServiceError>;
  readonly update: (input: BotsUpdateInput) => Effect.Effect<Bot, BotServiceError>;
  readonly remove: (input: BotsRemoveInput) => Effect.Effect<void, BotServiceError>;
  readonly updateSettings: (
    input: BotsUpdateSettingsInput,
  ) => Effect.Effect<BotSettings, BotServiceError>;
  readonly cardAction: (
    input: BotsCardActionInput,
  ) => Effect.Effect<BotsCardActionResult, BotServiceError>;
  readonly suggest: (input: BotsSuggestInput) => Effect.Effect<BotsSuggestResult, BotServiceError>;
  readonly cancelDelegation: (
    input: BotsCancelDelegationInput,
  ) => Effect.Effect<BotDelegation, BotServiceError>;
  readonly mergeProof: (
    input: BotsMergeProofInput,
  ) => Effect.Effect<BotMergeProof, BotServiceError>;
  readonly merge: (input: BotsMergeInput) => Effect.Effect<BotsMergeResult, BotServiceError>;
  readonly updateBranch: (
    input: BotsUpdateBranchInput,
  ) => Effect.Effect<BotMergeProof, BotServiceError>;
  readonly applyLocal: (
    input: BotsApplyLocalInput,
  ) => Effect.Effect<BotsApplyLocalResult, BotServiceError>;
  /** Stops every bot, or with `botId` only that bot (its turn, tasks and the work handed to it). */
  readonly stopAll: (input?: BotsStopAllInput) => Effect.Effect<BotsStopAllResult, BotServiceError>;
  /** Adds or takes back the user's emoji on a message of a bot chat; returns its reactions. */
  readonly react: (input: BotsReactInput) => Effect.Effect<BotMessageReactions, BotServiceError>;
  /** Marks a bot's chat read now, or unread with `unread`; returns the updated bot. */
  readonly markRead: (input: BotsMarkReadInput) => Effect.Effect<Bot, BotServiceError>;
  /**
   * "Always allow for <bot>" on a pending command approval of a bot's chat or task thread: the
   * exact command comes from the provider's own request, never from the client. Returns the bot
   * with its rules. Does not answer the request; the client approves it as usual.
   */
  readonly addRule: (input: BotsAddRuleInput) => Effect.Effect<Bot, BotServiceError>;
  /** Removes a bot's rule (its requests ask again); returns the bot with the rules it has left. */
  readonly removeRule: (input: BotsRemoveRuleInput) => Effect.Effect<Bot, BotServiceError>;
  readonly streamEvents: () => Stream.Stream<BotStreamEvent, BotServiceError>;

  // ── Gateway API (bot chats) ──────────────────────────────────────
  /** The bot whose chat is `threadId`, with its turn's delegation context; null otherwise. */
  readonly resolveCaller: (input: {
    readonly threadId: ThreadId;
    readonly turnId: string | null;
  }) => Effect.Effect<BotCaller | null, BotServiceError>;
  /** The `<synbot_bot>` section prefixed to a bot chat's turn; empty for any other thread. */
  readonly formatContextForTurn: (input: {
    readonly threadId: ThreadId;
    readonly messageId: string;
  }) => Effect.Effect<string, never>;
  readonly roster: () => Effect.Effect<readonly Bot[], BotServiceError>;
  readonly delegate: (input: {
    readonly caller: BotCaller;
    readonly targetBotId: ProjectId;
    readonly brief: string;
    readonly requestId: string;
  }) => Effect.Effect<BotDelegation, BotServiceError>;
  readonly listDelegationsFor: (
    caller: BotCaller,
  ) => Effect.Effect<readonly BotDelegation[], BotServiceError>;
  readonly propose: (input: {
    readonly caller: BotCaller;
    readonly draft: BotDraft;
    readonly reason?: string;
  }) => Effect.Effect<{ readonly cardId: string }, BotServiceError>;
  readonly suggestForCaller: (input: {
    readonly caller: BotCaller;
    readonly projectId: ProjectId;
  }) => Effect.Effect<
    { readonly cardId: string; readonly drafts: readonly BotDraft[] },
    BotServiceError
  >;
  readonly addProject: (input: {
    readonly caller: BotCaller;
    readonly path: string;
  }) => Effect.Effect<
    | { readonly status: "added" | "exists"; readonly projectId: ProjectId }
    | { readonly status: "needs-git"; readonly cardId: string },
    BotServiceError
  >;
  /**
   * Whether `callerThreadId` may write to or stop `targetThreadId` without the usual privilege
   * and ownership checks: the caller is a bot, the user allows it in Settings, and the caller's
   * running turn traces back to a human message. Returns the bot to label the action with.
   */
  readonly fullControlFor: (input: {
    readonly callerThreadId: ThreadId;
    readonly targetThreadId: ThreadId;
  }) => Effect.Effect<
    { readonly botId: ProjectId; readonly botName: string } | null,
    BotServiceError
  >;
  /**
   * Labels `targetThreadId` with "From <bot>" when a bot chat wrote to or stopped a chat that is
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
  ) => Effect.Effect<readonly HubWorkSourceMessage[] | null, BotServiceError>;
  /** Whether `projectId` is a bot's Hub (used to apply bot task defaults). */
  readonly isBotProject: (projectId: ProjectId) => Effect.Effect<boolean, never>;

  // ── Reactor API ──────────────────────────────────────────────────
  readonly evaluateDelegations: (reason: {
    readonly threadId?: ThreadId;
  }) => Effect.Effect<void, never>;
  readonly onProjectCreated: (projectId: ProjectId) => Effect.Effect<void, never>;
  /** Republishes the bot whose chat is `threadId` when its derived status changed. */
  readonly refreshThread: (threadId: ThreadId) => Effect.Effect<void, never>;
  /**
   * A provider opened an approval request (its `request.opened` runtime event). A command
   * request of a bot's chat or task thread is remembered with its exact command, and answered
   * by the bot's matching rule once the request is in the thread.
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
    readonly threadId: ThreadId;
    readonly requestId: string;
  }) => Effect.Effect<void, never>;
}

export class BotService extends ServiceMap.Service<BotService, BotServiceShape>()(
  "synara/bots/Services/BotService",
) {}
