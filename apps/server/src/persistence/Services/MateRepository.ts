// FILE: MateRepository.ts (service)
// Purpose: Storage contract for SynMate: mate profiles (one per mate Hub), delegations between mates,
//          the Mates settings row (migration 147), the user's reactions and read marks in
//          mate chats (migration 148), and each mate's approval rules (migration 149).
// Layer: Persistence service

import type {
  MateApprovalRuleKind,
  MateAutonomy,
  MateDelegationState,
  MateKind,
  MateMascot,
  MatePinnedSkill,
  MateScope,
  MateSettings,
  HubWorkSourceMessage,
  ProjectId,
  ThreadId,
} from "@synara/contracts";
import { Effect, Schema, ServiceMap } from "effect";

export class MateRepositoryError extends Schema.TaggedErrorClass<MateRepositoryError>()(
  "MateRepositoryError",
  {
    message: Schema.String,
    code: Schema.Literals(["storage", "conflict", "not-found"]),
    cause: Schema.optional(Schema.Defect),
  },
) {}

export interface MateProfileRecord {
  readonly projectId: ProjectId;
  readonly kind: MateKind;
  readonly role: string;
  readonly mascot: MateMascot;
  readonly scope: MateScope;
  readonly autonomy: MateAutonomy;
  readonly pinnedSkills: readonly MatePinnedSkill[];
  readonly pinned: boolean;
  /** Bumped on every profile edit; a mate's revision is its Hub config's plus this. */
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MateDelegationRecord {
  readonly id: string;
  readonly requestId: string;
  readonly rootId: string;
  readonly depth: number;
  /** Mate ids from the root requester to the target; a mate already here cannot be asked again. */
  readonly chain: readonly ProjectId[];
  readonly fromMateId: ProjectId;
  readonly fromThreadId: ThreadId;
  readonly fromTurnId: string | null;
  readonly toMateId: ProjectId;
  readonly toThreadId: ThreadId;
  /** The user-role message written into the target mate's thread. */
  readonly messageId: string;
  readonly brief: string;
  /** The original human messages that authorize the chain (server-resolved provenance). */
  readonly sourceMessages: readonly HubWorkSourceMessage[];
  readonly humanRooted: boolean;
  readonly state: MateDelegationState;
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

/** One reaction row: the user's `emoji` on `messageId` of the mate chat `threadId`. */
export interface MateReactionRecord {
  readonly threadId: ThreadId;
  readonly messageId: string;
  readonly emoji: string;
  readonly createdAt: string;
}

/** When the user last read a mate's chat, and whether they marked it unread since. */
export interface MateReadMarkRecord {
  readonly projectId: ProjectId;
  readonly readAt: string;
  readonly markedUnread: boolean;
}

/** The last user message of a mate's chat that a memory review covered. */
export interface MateMemoryCaptureCursorRecord {
  readonly projectId: ProjectId;
  readonly messageId: string;
  readonly messageCreatedAt: string;
  readonly reviewedAt: string;
}

/** One approval rule: `projectId`'s requests of exactly `command` are approved once. */
export interface MateApprovalRuleRecord {
  readonly projectId: ProjectId;
  readonly kind: MateApprovalRuleKind;
  /** Trimmed; matched by exact string equality, never as a prefix or pattern. */
  readonly command: string;
  readonly createdAt: string;
}

export interface MateRepositoryShape {
  readonly getProfile: (
    projectId: ProjectId,
  ) => Effect.Effect<MateProfileRecord | null, MateRepositoryError>;
  readonly getMainProfile: () => Effect.Effect<MateProfileRecord | null, MateRepositoryError>;
  readonly listProfiles: () => Effect.Effect<readonly MateProfileRecord[], MateRepositoryError>;
  readonly upsertProfile: (profile: MateProfileRecord) => Effect.Effect<void, MateRepositoryError>;
  readonly deleteProfile: (projectId: ProjectId) => Effect.Effect<void, MateRepositoryError>;

  /** Inserts once; a second insert of the same id returns the stored row with `inserted: false`. */
  readonly insertDelegation: (
    record: MateDelegationRecord,
  ) => Effect.Effect<
    { readonly record: MateDelegationRecord; readonly inserted: boolean },
    MateRepositoryError
  >;
  readonly saveDelegation: (
    record: MateDelegationRecord,
  ) => Effect.Effect<void, MateRepositoryError>;
  /** Persists the members of a report together so retries reuse the same message id. */
  readonly stageDelegationReport: (input: {
    readonly delegationIds: readonly string[];
    readonly messageId: string;
  }) => Effect.Effect<void, MateRepositoryError>;
  /** Acknowledges every member of an accepted report in one write. */
  readonly acknowledgeDelegationReport: (input: {
    readonly messageId: string;
    readonly reportedAt: string;
  }) => Effect.Effect<void, MateRepositoryError>;
  readonly getDelegation: (
    id: string,
  ) => Effect.Effect<MateDelegationRecord | null, MateRepositoryError>;
  readonly getDelegationByMessage: (
    messageId: string,
  ) => Effect.Effect<MateDelegationRecord | null, MateRepositoryError>;
  /** Open delegations plus the most recent settled ones (newest first), at most `limit`. */
  readonly listRecentDelegations: (
    limit: number,
  ) => Effect.Effect<readonly MateDelegationRecord[], MateRepositoryError>;
  /** Delegations that are not settled, or settled with a report still owed. */
  readonly listActiveDelegations: () => Effect.Effect<
    readonly MateDelegationRecord[],
    MateRepositoryError
  >;
  readonly listDelegationsByRequesterTurn: (input: {
    readonly fromThreadId: ThreadId;
    readonly fromTurnId: string | null;
  }) => Effect.Effect<readonly MateDelegationRecord[], MateRepositoryError>;
  /** Delegations a mate thread handed out since `since`, oldest first. */
  readonly listDelegationsFromThread: (input: {
    readonly fromThreadId: ThreadId;
    readonly since: string;
  }) => Effect.Effect<readonly MateDelegationRecord[], MateRepositoryError>;
  readonly listDelegationsByReportMessage: (
    messageId: string,
  ) => Effect.Effect<readonly MateDelegationRecord[], MateRepositoryError>;
  readonly listDelegationsByRequest: (
    requestId: string,
  ) => Effect.Effect<readonly MateDelegationRecord[], MateRepositoryError>;

  /** Every reaction, oldest first within a message. */
  readonly listReactions: () => Effect.Effect<readonly MateReactionRecord[], MateRepositoryError>;
  /** One message's emoji, oldest first. */
  readonly getMessageReactions: (input: {
    readonly threadId: ThreadId;
    readonly messageId: string;
  }) => Effect.Effect<readonly string[], MateRepositoryError>;
  /** Adds once; adding an emoji the message already has keeps its first time. */
  readonly addReaction: (record: MateReactionRecord) => Effect.Effect<void, MateRepositoryError>;
  readonly removeReaction: (input: {
    readonly threadId: ThreadId;
    readonly messageId: string;
    readonly emoji: string;
  }) => Effect.Effect<void, MateRepositoryError>;
  readonly deleteReactionsForThread: (
    threadId: ThreadId,
  ) => Effect.Effect<void, MateRepositoryError>;

  readonly getReadMark: (
    projectId: ProjectId,
  ) => Effect.Effect<MateReadMarkRecord | null, MateRepositoryError>;
  readonly putReadMark: (record: MateReadMarkRecord) => Effect.Effect<void, MateRepositoryError>;
  readonly deleteReadMark: (projectId: ProjectId) => Effect.Effect<void, MateRepositoryError>;

  /** Where a mate's memory capture stopped reading its chat; null before the first review. */
  readonly getMemoryCaptureCursor: (
    projectId: ProjectId,
  ) => Effect.Effect<MateMemoryCaptureCursorRecord | null, MateRepositoryError>;
  readonly putMemoryCaptureCursor: (
    record: MateMemoryCaptureCursorRecord,
  ) => Effect.Effect<void, MateRepositoryError>;
  readonly deleteMemoryCaptureCursor: (
    projectId: ProjectId,
  ) => Effect.Effect<void, MateRepositoryError>;

  /** A mate's rules, oldest first. */
  readonly listRules: (
    projectId: ProjectId,
  ) => Effect.Effect<readonly MateApprovalRuleRecord[], MateRepositoryError>;
  /** Whether `projectId` has a rule of `kind` for exactly `command`. */
  readonly hasRule: (input: {
    readonly projectId: ProjectId;
    readonly kind: MateApprovalRuleKind;
    readonly command: string;
  }) => Effect.Effect<boolean, MateRepositoryError>;
  /** Adds once; adding a rule the mate already has keeps its first time. */
  readonly addRule: (record: MateApprovalRuleRecord) => Effect.Effect<void, MateRepositoryError>;
  readonly removeRule: (input: {
    readonly projectId: ProjectId;
    readonly kind: MateApprovalRuleKind;
    readonly command: string;
  }) => Effect.Effect<void, MateRepositoryError>;
  readonly deleteRulesForMate: (projectId: ProjectId) => Effect.Effect<void, MateRepositoryError>;

  readonly getSettings: () => Effect.Effect<MateSettings, MateRepositoryError>;
  readonly putSettings: (settings: MateSettings) => Effect.Effect<void, MateRepositoryError>;
}

export class MateRepository extends ServiceMap.Service<MateRepository, MateRepositoryShape>()(
  "synara/persistence/Services/MateRepository",
) {}
