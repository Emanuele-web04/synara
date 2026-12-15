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
  readonly revision: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MateDelegationRecord {
  readonly id: string;
  readonly requestId: string;
  readonly rootId: string;
  readonly depth: number;
  readonly chain: readonly ProjectId[];
  readonly fromMateId: ProjectId;
  readonly fromThreadId: ThreadId;
  readonly fromTurnId: string | null;
  readonly toMateId: ProjectId;
  readonly toThreadId: ThreadId;
  readonly messageId: string;
  readonly brief: string;
  readonly sourceMessages: readonly HubWorkSourceMessage[];
  readonly humanRooted: boolean;
  readonly state: MateDelegationState;
  readonly resultSummary: string | null;
  readonly taskIds: readonly string[];
  readonly reportedAt: string | null;
  readonly reportMessageId: string | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly settledAt: string | null;
  readonly updatedAt: string;
}

export interface MateReactionRecord {
  readonly threadId: ThreadId;
  readonly messageId: string;
  readonly emoji: string;
  readonly createdAt: string;
}

export interface MateReadMarkRecord {
  readonly projectId: ProjectId;
  readonly readAt: string;
  readonly markedUnread: boolean;
}

export interface MateMemoryCaptureCursorRecord {
  readonly projectId: ProjectId;
  readonly messageId: string;
  readonly messageCreatedAt: string;
  readonly reviewedAt: string;
}

export interface MateApprovalRuleRecord {
  readonly projectId: ProjectId;
  readonly kind: MateApprovalRuleKind;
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

  readonly insertDelegation: (
    record: MateDelegationRecord,
  ) => Effect.Effect<
    { readonly record: MateDelegationRecord; readonly inserted: boolean },
    MateRepositoryError
  >;
  readonly saveDelegation: (
    record: MateDelegationRecord,
  ) => Effect.Effect<void, MateRepositoryError>;
  readonly stageDelegationReport: (input: {
    readonly delegationIds: readonly string[];
    readonly messageId: string;
  }) => Effect.Effect<void, MateRepositoryError>;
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
  readonly listRecentDelegations: (
    limit: number,
  ) => Effect.Effect<readonly MateDelegationRecord[], MateRepositoryError>;
  readonly listActiveDelegations: () => Effect.Effect<
    readonly MateDelegationRecord[],
    MateRepositoryError
  >;
  readonly listDelegationsByRequesterTurn: (input: {
    readonly fromThreadId: ThreadId;
    readonly fromTurnId: string | null;
  }) => Effect.Effect<readonly MateDelegationRecord[], MateRepositoryError>;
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

  readonly listReactions: () => Effect.Effect<readonly MateReactionRecord[], MateRepositoryError>;
  readonly getMessageReactions: (input: {
    readonly threadId: ThreadId;
    readonly messageId: string;
  }) => Effect.Effect<readonly string[], MateRepositoryError>;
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

  readonly getMemoryCaptureCursor: (
    projectId: ProjectId,
  ) => Effect.Effect<MateMemoryCaptureCursorRecord | null, MateRepositoryError>;
  readonly putMemoryCaptureCursor: (
    record: MateMemoryCaptureCursorRecord,
  ) => Effect.Effect<void, MateRepositoryError>;
  readonly deleteMemoryCaptureCursor: (
    projectId: ProjectId,
  ) => Effect.Effect<void, MateRepositoryError>;

  readonly listRules: (
    projectId: ProjectId,
  ) => Effect.Effect<readonly MateApprovalRuleRecord[], MateRepositoryError>;
  readonly hasRule: (input: {
    readonly projectId: ProjectId;
    readonly kind: MateApprovalRuleKind;
    readonly command: string;
  }) => Effect.Effect<boolean, MateRepositoryError>;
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
