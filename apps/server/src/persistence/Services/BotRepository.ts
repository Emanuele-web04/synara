// FILE: BotRepository.ts (service)
// Purpose: Storage contract for SynBot: bot profiles (one per bot Hub), delegations between bots,
//          the SynBot settings row (migration 147), the user's reactions and read marks in
//          bot chats (migration 148), and each bot's approval rules (migration 149).
// Layer: Persistence service

import type {
  BotApprovalRuleKind,
  BotAutonomy,
  BotDelegationState,
  BotKind,
  BotMascot,
  BotPinnedSkill,
  BotScope,
  BotSettings,
  HubWorkSourceMessage,
  ProjectId,
  ThreadId,
} from "@synara/contracts";
import { Effect, Schema, ServiceMap } from "effect";

export class BotRepositoryError extends Schema.TaggedErrorClass<BotRepositoryError>()(
  "BotRepositoryError",
  {
    message: Schema.String,
    code: Schema.Literals(["storage", "conflict", "not-found"]),
    cause: Schema.optional(Schema.Defect),
  },
) {}

export interface BotProfileRecord {
  readonly projectId: ProjectId;
  readonly kind: BotKind;
  readonly role: string;
  readonly mascot: BotMascot;
  readonly scope: BotScope;
  readonly autonomy: BotAutonomy;
  readonly pinnedSkills: readonly BotPinnedSkill[];
  readonly pinned: boolean;
  /** Bumped on every profile edit; a bot's revision is its Hub config's plus this. */
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BotDelegationRecord {
  readonly id: string;
  readonly requestId: string;
  readonly rootId: string;
  readonly depth: number;
  /** Bot ids from the root requester to the target; a bot already here cannot be asked again. */
  readonly chain: readonly ProjectId[];
  readonly fromBotId: ProjectId;
  readonly fromThreadId: ThreadId;
  readonly fromTurnId: string | null;
  readonly toBotId: ProjectId;
  readonly toThreadId: ThreadId;
  /** The user-role message written into the target bot's thread. */
  readonly messageId: string;
  readonly brief: string;
  /** The original human messages that authorize the chain (server-resolved provenance). */
  readonly sourceMessages: readonly HubWorkSourceMessage[];
  readonly humanRooted: boolean;
  readonly state: BotDelegationState;
  readonly resultSummary: string | null;
  readonly taskIds: readonly string[];
  /** When the report reached the requester; null while it is still owed. */
  readonly reportedAt: string | null;
  /** The report message that delivered it to the requester (provenance of the report turn). */
  readonly reportMessageId: string | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly settledAt: string | null;
  readonly updatedAt: string;
}

/** One reaction row: the user's `emoji` on `messageId` of the bot chat `threadId`. */
export interface BotReactionRecord {
  readonly threadId: ThreadId;
  readonly messageId: string;
  readonly emoji: string;
  readonly createdAt: string;
}

/** When the user last read a bot's chat, and whether they marked it unread since. */
export interface BotReadMarkRecord {
  readonly projectId: ProjectId;
  readonly readAt: string;
  readonly markedUnread: boolean;
}

/** One approval rule: `projectId`'s requests of exactly `command` are approved once. */
export interface BotApprovalRuleRecord {
  readonly projectId: ProjectId;
  readonly kind: BotApprovalRuleKind;
  /** Trimmed; matched by exact string equality, never as a prefix or pattern. */
  readonly command: string;
  readonly createdAt: string;
}

export interface BotRepositoryShape {
  readonly getProfile: (
    projectId: ProjectId,
  ) => Effect.Effect<BotProfileRecord | null, BotRepositoryError>;
  readonly getMainProfile: () => Effect.Effect<BotProfileRecord | null, BotRepositoryError>;
  readonly listProfiles: () => Effect.Effect<readonly BotProfileRecord[], BotRepositoryError>;
  readonly upsertProfile: (profile: BotProfileRecord) => Effect.Effect<void, BotRepositoryError>;
  readonly deleteProfile: (projectId: ProjectId) => Effect.Effect<void, BotRepositoryError>;

  /** Inserts once; a second insert of the same id returns the stored row with `inserted: false`. */
  readonly insertDelegation: (
    record: BotDelegationRecord,
  ) => Effect.Effect<
    { readonly record: BotDelegationRecord; readonly inserted: boolean },
    BotRepositoryError
  >;
  readonly saveDelegation: (record: BotDelegationRecord) => Effect.Effect<void, BotRepositoryError>;
  readonly getDelegation: (
    id: string,
  ) => Effect.Effect<BotDelegationRecord | null, BotRepositoryError>;
  readonly getDelegationByMessage: (
    messageId: string,
  ) => Effect.Effect<BotDelegationRecord | null, BotRepositoryError>;
  /** Open delegations plus the most recent settled ones (newest first), at most `limit`. */
  readonly listRecentDelegations: (
    limit: number,
  ) => Effect.Effect<readonly BotDelegationRecord[], BotRepositoryError>;
  /** Delegations that are not settled, or settled with a report still owed. */
  readonly listActiveDelegations: () => Effect.Effect<
    readonly BotDelegationRecord[],
    BotRepositoryError
  >;
  readonly listDelegationsByRequesterTurn: (input: {
    readonly fromThreadId: ThreadId;
    readonly fromTurnId: string | null;
  }) => Effect.Effect<readonly BotDelegationRecord[], BotRepositoryError>;
  /** Delegations a bot thread handed out since `since`, oldest first. */
  readonly listDelegationsFromThread: (input: {
    readonly fromThreadId: ThreadId;
    readonly since: string;
  }) => Effect.Effect<readonly BotDelegationRecord[], BotRepositoryError>;
  readonly listDelegationsByReportMessage: (
    messageId: string,
  ) => Effect.Effect<readonly BotDelegationRecord[], BotRepositoryError>;
  readonly listDelegationsByRequest: (
    requestId: string,
  ) => Effect.Effect<readonly BotDelegationRecord[], BotRepositoryError>;

  /** Every reaction, oldest first within a message. */
  readonly listReactions: () => Effect.Effect<readonly BotReactionRecord[], BotRepositoryError>;
  /** One message's emoji, oldest first. */
  readonly getMessageReactions: (input: {
    readonly threadId: ThreadId;
    readonly messageId: string;
  }) => Effect.Effect<readonly string[], BotRepositoryError>;
  /** Adds once; adding an emoji the message already has keeps its first time. */
  readonly addReaction: (record: BotReactionRecord) => Effect.Effect<void, BotRepositoryError>;
  readonly removeReaction: (input: {
    readonly threadId: ThreadId;
    readonly messageId: string;
    readonly emoji: string;
  }) => Effect.Effect<void, BotRepositoryError>;
  readonly deleteReactionsForThread: (
    threadId: ThreadId,
  ) => Effect.Effect<void, BotRepositoryError>;

  readonly getReadMark: (
    projectId: ProjectId,
  ) => Effect.Effect<BotReadMarkRecord | null, BotRepositoryError>;
  readonly putReadMark: (record: BotReadMarkRecord) => Effect.Effect<void, BotRepositoryError>;
  readonly deleteReadMark: (projectId: ProjectId) => Effect.Effect<void, BotRepositoryError>;

  /** A bot's rules, oldest first. */
  readonly listRules: (
    projectId: ProjectId,
  ) => Effect.Effect<readonly BotApprovalRuleRecord[], BotRepositoryError>;
  /** Whether `projectId` has a rule of `kind` for exactly `command`. */
  readonly hasRule: (input: {
    readonly projectId: ProjectId;
    readonly kind: BotApprovalRuleKind;
    readonly command: string;
  }) => Effect.Effect<boolean, BotRepositoryError>;
  /** Adds once; adding a rule the bot already has keeps its first time. */
  readonly addRule: (record: BotApprovalRuleRecord) => Effect.Effect<void, BotRepositoryError>;
  readonly removeRule: (input: {
    readonly projectId: ProjectId;
    readonly kind: BotApprovalRuleKind;
    readonly command: string;
  }) => Effect.Effect<void, BotRepositoryError>;
  readonly deleteRulesForBot: (projectId: ProjectId) => Effect.Effect<void, BotRepositoryError>;

  readonly getSettings: () => Effect.Effect<BotSettings, BotRepositoryError>;
  readonly putSettings: (settings: BotSettings) => Effect.Effect<void, BotRepositoryError>;
}

export class BotRepository extends ServiceMap.Service<BotRepository, BotRepositoryShape>()(
  "synara/persistence/Services/BotRepository",
) {}
