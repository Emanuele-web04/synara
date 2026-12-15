import { Schema } from "effect";

import {
  ApprovalRequestId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnId,
} from "./baseSchemas";
import { HubWorkItem } from "./hubWork";
import { ModelSelection } from "./orchestration";
import { PullRequestMergeMethod } from "./pullRequests";

export const MATES_MAIN_MATE_NAME = "SynMate";

export const MATE_DELEGATION_MAX_DEPTH = 3;
export const MATE_DELEGATIONS_PER_TURN = 4;
export const MATE_SELF_STEPS_PER_REQUEST = 2;
/** The ceiling bounds real resources: one provider session and usually one worktree per task. */
export const MATE_PARALLEL_TASKS_MIN = 1;
export const MATE_PARALLEL_TASKS_MAX = 12;
export const MATE_PARALLEL_TASKS_DEFAULT = 8;
/** Equals the ceiling so the shared Parallel tasks setting is the one knob for how many of a mate's tasks run at once. */
export const MATE_MAX_CONCURRENT_WORKERS = MATE_PARALLEL_TASKS_MAX;

export const MATE_NAME_MAX_LENGTH = 80;
export const MATE_ROLE_MAX_LENGTH = 120;
export const MATE_INSTRUCTIONS_MAX_LENGTH = 16_000;
export const MATE_BRIEF_MAX_LENGTH = 8_000;
export const MATE_SCOPE_PATHS_MAX = 32;
export const MATE_PINNED_SKILLS_MAX = 16;

export const MATE_MASCOT_SHAPES = [
  "synara",
  "circle",
  "square",
  "pill",
  "triangle",
  "hexagon",
  "gem",
  "clover",
  "star",
  "drop",
  "heart",
] as const;
export const MateMascotShape = Schema.Literals(MATE_MASCOT_SHAPES);
export type MateMascotShape = typeof MateMascotShape.Type;

export const MATE_MASCOT_COLORS = [
  "#1a80fa",
  "#ff6b0d",
  "#2fb36b",
  "#8b5cf6",
  "#e5484d",
  "#14a3a3",
  "#d9a400",
  "#8e8e93",
] as const;
export const MateMascotColor = TrimmedNonEmptyString.check(Schema.isPattern(/^#[0-9a-fA-F]{6}$/));
export type MateMascotColor = typeof MateMascotColor.Type;

export const MateMascot = Schema.Struct({
  shape: MateMascotShape,
  color: MateMascotColor,
});
export type MateMascot = typeof MateMascot.Type;

export const MateKind = Schema.Literals(["main", "mate"]);
export type MateKind = typeof MateKind.Type;

export const MateAutonomy = Schema.Literals(["auto", "ask"]);
export type MateAutonomy = typeof MateAutonomy.Type;

export const MatePathGlob = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
export type MatePathGlob = typeof MatePathGlob.Type;

export const MateScope = Schema.Struct({
  projects: Schema.Union([Schema.Literal("all"), Schema.Array(ProjectId)]),
  paths: Schema.Array(MatePathGlob).check(Schema.isMaxLength(MATE_SCOPE_PATHS_MAX)),
});
export type MateScope = typeof MateScope.Type;

export const MatePinnedSkill = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(160)),
  path: TrimmedNonEmptyString.check(Schema.isMaxLength(2_048)),
});
export type MatePinnedSkill = typeof MatePinnedSkill.Type;

const MateName = TrimmedNonEmptyString.check(Schema.isMaxLength(MATE_NAME_MAX_LENGTH));
const MateRole = Schema.String.check(Schema.isMaxLength(MATE_ROLE_MAX_LENGTH));
const MateInstructions = Schema.String.check(Schema.isMaxLength(MATE_INSTRUCTIONS_MAX_LENGTH));
const MatePinnedSkills = Schema.Array(MatePinnedSkill).check(
  Schema.isMaxLength(MATE_PINNED_SKILLS_MAX),
);

export const MateApprovalRuleKind = Schema.Literals(["command"]);
export type MateApprovalRuleKind = typeof MateApprovalRuleKind.Type;

export const MATE_RULE_COMMAND_MAX_LENGTH = 4_000;
export const MATE_RULES_MAX = 200;

/** Only these providers' command approvals carry the exact command, so a rule can match them; others always ask. */
export const MATE_RULE_PROVIDERS: ReadonlySet<string> = new Set(["codex", "claudeAgent"]);

/** Always allow: a later request of exactly this command (trimmed) is approved once without asking; made only by the user on an approval card. */
export const MateApprovalRule = Schema.Struct({
  kind: MateApprovalRuleKind,
  command: TrimmedNonEmptyString.check(Schema.isMaxLength(MATE_RULE_COMMAND_MAX_LENGTH)),
  createdAt: IsoDateTime,
});
export type MateApprovalRule = typeof MateApprovalRule.Type;

export const MateStatus = Schema.Literals(["idle", "working", "waiting", "paused"]);
export type MateStatus = typeof MateStatus.Type;

export const Mate = Schema.Struct({
  id: ProjectId,
  kind: MateKind,
  name: MateName,
  role: MateRole,
  mascot: MateMascot,
  instructions: MateInstructions,
  scope: MateScope,
  modelSelection: ModelSelection,
  taskModelSelection: Schema.optional(ModelSelection),
  autonomy: MateAutonomy,
  pinnedSkills: MatePinnedSkills,
  pinned: Schema.Boolean,
  threadId: ThreadId,
  status: MateStatus,
  revision: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  readAt: Schema.optional(IsoDateTime),
  markedUnread: Schema.optional(Schema.Boolean),
  lastSpokeAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  rules: Schema.optional(Schema.Array(MateApprovalRule)),
});
export type Mate = typeof Mate.Type;

export const MateDraft = Schema.Struct({
  name: MateName,
  role: MateRole,
  mascot: Schema.optional(MateMascot),
  instructions: Schema.optional(MateInstructions),
  scope: MateScope,
});
export type MateDraft = typeof MateDraft.Type;

export const MateRecapMode = Schema.Literals(["request", "task"]);
export type MateRecapMode = typeof MateRecapMode.Type;

export const MateSettings = Schema.Struct({
  recapMode: MateRecapMode,
  controlWithoutAsking: Schema.Boolean,
  mergeProofEnabled: Schema.Boolean,
  maxParallelTasks: PositiveInt.check(
    Schema.isGreaterThanOrEqualTo(MATE_PARALLEL_TASKS_MIN),
    Schema.isLessThanOrEqualTo(MATE_PARALLEL_TASKS_MAX),
  ),
});
export type MateSettings = typeof MateSettings.Type;

export const DEFAULT_MATE_SETTINGS: MateSettings = {
  recapMode: "request",
  controlWithoutAsking: true,
  mergeProofEnabled: false,
  maxParallelTasks: MATE_PARALLEL_TASKS_DEFAULT,
};

export const MateDelegationState = Schema.Literals([
  "awaiting-start",
  "sent",
  "working",
  "waiting",
  "completed",
  "failed",
  "cancelled",
]);
export type MateDelegationState = typeof MateDelegationState.Type;

export const MATE_DELEGATION_TERMINAL_STATES: ReadonlySet<MateDelegationState> = new Set([
  "completed",
  "failed",
  "cancelled",
]);

const MateResultSummary = Schema.NullOr(Schema.String.check(Schema.isMaxLength(4_000)));

export const MateDelegation = Schema.Struct({
  id: TrimmedNonEmptyString,
  requestId: TrimmedNonEmptyString,
  rootId: TrimmedNonEmptyString,
  depth: PositiveInt,
  fromMateId: ProjectId,
  fromThreadId: ThreadId,
  fromTurnId: Schema.optional(Schema.NullOr(TurnId)),
  toMateId: ProjectId,
  toThreadId: ThreadId,
  brief: TrimmedNonEmptyString.check(Schema.isMaxLength(MATE_BRIEF_MAX_LENGTH)),
  state: MateDelegationState,
  humanRooted: Schema.Boolean,
  resultSummary: MateResultSummary,
  taskIds: Schema.Array(TrimmedNonEmptyString),
  createdAt: IsoDateTime,
  startedAt: Schema.NullOr(IsoDateTime),
  settledAt: Schema.NullOr(IsoDateTime),
});
export type MateDelegation = typeof MateDelegation.Type;

export const MATE_CARD_ACTIVITY_KIND = "mates.card";
export const MATE_CARD_RESOLVED_ACTIVITY_KIND = "mates.card.resolved";
export const MATE_DELEGATION_ACTIVITY_KIND = "mates.delegation";
export const MATE_REPORT_ACTIVITY_KIND = "mates.report";
export const MATE_CONTROL_ACTIVITY_KIND = "mates.control";
export const MATE_RULE_ALLOWED_ACTIVITY_KIND = "mate-rule.allowed";

export const MATE_DELEGATION_MESSAGE_PREFIX = "mates:delegation:";
export const MATE_REPORT_MESSAGE_PREFIX = "mates:report:";

export const MateCardKind = Schema.Literals([
  "mate-suggestions",
  "mate-proposal",
  "delegation-start",
  "git-init",
  "ship-pr",
  "merge-pr",
]);
export type MateCardKind = typeof MateCardKind.Type;

export const MateCardOption = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  tone: Schema.Literals(["primary", "normal", "danger", "dismiss"]),
});
export type MateCardOption = typeof MateCardOption.Type;

export const MATE_CARD_TITLE_MAX_LENGTH = 400;
export const MATE_CARD_BODY_MAX_LENGTH = 4_000;

export const MateCardPullRequest = Schema.Struct({
  threadId: ThreadId,
  number: PositiveInt,
  url: TrimmedNonEmptyString,
  baseBranch: TrimmedNonEmptyString,
  headBranch: TrimmedNonEmptyString,
  headSha: Schema.optional(TrimmedNonEmptyString),
});
export type MateCardPullRequest = typeof MateCardPullRequest.Type;

export const MateCardTask = Schema.Struct({
  id: TrimmedNonEmptyString,
  threadId: ThreadId,
  branch: TrimmedNonEmptyString,
  projectName: Schema.optional(TrimmedNonEmptyString),
});
export type MateCardTask = typeof MateCardTask.Type;

export const MateCardOutcome = Schema.Struct({
  kind: Schema.Literals(["merged", "enqueued", "refused"]),
  message: Schema.optional(Schema.String.check(Schema.isMaxLength(400))),
});
export type MateCardOutcome = typeof MateCardOutcome.Type;

export const MateCard = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: MateCardKind,
  mateId: ProjectId,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(MATE_CARD_TITLE_MAX_LENGTH)),
  body: Schema.optional(Schema.String.check(Schema.isMaxLength(MATE_CARD_BODY_MAX_LENGTH))),
  options: Schema.Array(MateCardOption).check(Schema.isMaxLength(8)),
  drafts: Schema.optional(Schema.Array(MateDraft)),
  delegationId: Schema.optional(TrimmedNonEmptyString),
  projectPath: Schema.optional(TrimmedNonEmptyString),
  pullRequest: Schema.optional(MateCardPullRequest),
  task: Schema.optional(MateCardTask),
  createdAt: IsoDateTime,
});
export type MateCard = typeof MateCard.Type;

export const MateCardResolution = Schema.Struct({
  cardId: TrimmedNonEmptyString,
  optionId: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  outcome: Schema.optional(MateCardOutcome),
  resolvedAt: IsoDateTime,
});
export type MateCardResolution = typeof MateCardResolution.Type;

export const MateDelegationNotice = Schema.Struct({
  delegationId: TrimmedNonEmptyString,
  fromMateId: ProjectId,
  toMateId: ProjectId,
  brief: TrimmedNonEmptyString.check(Schema.isMaxLength(MATE_BRIEF_MAX_LENGTH)),
  createdAt: IsoDateTime,
});
export type MateDelegationNotice = typeof MateDelegationNotice.Type;

/** The report is the user-role message messageId (prefix mates:report:) that wakes the requester; clients hide it and draw this card. */
export const MateReportEntry = Schema.Struct({
  delegationId: TrimmedNonEmptyString,
  toMateId: ProjectId,
  state: MateDelegationState,
  resultSummary: MateResultSummary,
});
export type MateReportEntry = typeof MateReportEntry.Type;

export const MateReportNotice = Schema.Struct({
  messageId: TrimmedNonEmptyString,
  delegationIds: Schema.Array(TrimmedNonEmptyString),
  entries: Schema.optional(Schema.Array(MateReportEntry)),
  createdAt: IsoDateTime,
});
export type MateReportNotice = typeof MateReportNotice.Type;

export const MateControlNotice = Schema.Struct({
  mateId: ProjectId,
  mateName: TrimmedNonEmptyString,
  action: Schema.Literals(["message", "interrupt"]),
  createdAt: IsoDateTime,
});
export type MateControlNotice = typeof MateControlNotice.Type;

export const MateRuleAllowedNotice = Schema.Struct({
  mateId: ProjectId,
  mateName: TrimmedNonEmptyString,
  command: MateApprovalRule.fields.command,
  requestId: ApprovalRequestId,
  createdAt: IsoDateTime,
});
export type MateRuleAllowedNotice = typeof MateRuleAllowedNotice.Type;

export const MateMergeRedFlag = Schema.Struct({
  kind: Schema.Literals([
    "test-removed",
    "test-skipped",
    "assertion-removed",
    "failure-ignored",
    "ci-step-removed",
    "outside-scope",
  ]),
  file: TrimmedNonEmptyString,
  detail: Schema.String.check(Schema.isMaxLength(400)),
});
export type MateMergeRedFlag = typeof MateMergeRedFlag.Type;

export const MateMergeProof = Schema.Struct({
  threadId: ThreadId,
  prNumber: PositiveInt,
  prUrl: TrimmedNonEmptyString,
  headSha: TrimmedNonEmptyString,
  baseBranch: TrimmedNonEmptyString,
  state: Schema.Literals(["open", "closed", "merged"]),
  checks: Schema.Literals(["passing", "pending", "failing", "none"]),
  failingChecks: Schema.Array(TrimmedNonEmptyString),
  behind: Schema.Boolean,
  conflicts: Schema.Boolean,
  redFlags: Schema.Array(MateMergeRedFlag),
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
  changedFiles: NonNegativeInt,
  ready: Schema.Boolean,
  checkedAt: IsoDateTime,
});
export type MateMergeProof = typeof MateMergeProof.Type;

export const MATE_MESSAGE_REACTIONS_MAX = 8;
export const MateReactionEmoji = TrimmedNonEmptyString.check(Schema.isMaxLength(32));
export type MateReactionEmoji = typeof MateReactionEmoji.Type;

export const MateMessageReactions = Schema.Struct({
  threadId: ThreadId,
  messageId: TrimmedNonEmptyString,
  emoji: Schema.Array(MateReactionEmoji).check(Schema.isMaxLength(MATE_MESSAGE_REACTIONS_MAX)),
});
export type MateMessageReactions = typeof MateMessageReactions.Type;

export const MatesSnapshot = Schema.Struct({
  mates: Schema.Array(Mate),
  settings: MateSettings,
  parallelTasksMaximum: Schema.optional(PositiveInt),
  delegations: Schema.Array(MateDelegation),
  tasks: Schema.Array(
    Schema.Struct({
      mateId: ProjectId,
      task: HubWorkItem,
    }),
  ),
  reactions: Schema.optional(Schema.Array(MateMessageReactions)),
});
export type MatesSnapshot = typeof MatesSnapshot.Type;

export const MatesListInput = Schema.Struct({});
export type MatesListInput = typeof MatesListInput.Type;

export const MatesEnsureMainInput = Schema.Struct({
  modelSelection: Schema.optional(ModelSelection),
});
export type MatesEnsureMainInput = typeof MatesEnsureMainInput.Type;

export const MatesCreateInput = Schema.Struct({
  requestId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  name: MateName,
  role: MateRole,
  mascot: MateMascot,
  instructions: Schema.optional(MateInstructions),
  scope: MateScope,
  modelSelection: ModelSelection,
  taskModelSelection: Schema.optional(ModelSelection),
  autonomy: Schema.optional(MateAutonomy),
  pinnedSkills: Schema.optional(MatePinnedSkills),
  pinned: Schema.optional(Schema.Boolean),
});
export type MatesCreateInput = typeof MatesCreateInput.Type;

export const MatesUpdateInput = Schema.Struct({
  id: ProjectId,
  expectedRevision: Schema.optional(NonNegativeInt),
  name: Schema.optional(MateName),
  role: Schema.optional(MateRole),
  mascot: Schema.optional(MateMascot),
  instructions: Schema.optional(MateInstructions),
  scope: Schema.optional(MateScope),
  modelSelection: Schema.optional(ModelSelection),
  taskModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  autonomy: Schema.optional(MateAutonomy),
  pinnedSkills: Schema.optional(MatePinnedSkills),
  pinned: Schema.optional(Schema.Boolean),
});
export type MatesUpdateInput = typeof MatesUpdateInput.Type;

export const MatesRemoveInput = Schema.Struct({ id: ProjectId });
export type MatesRemoveInput = typeof MatesRemoveInput.Type;

export const MatesUpdateSettingsInput = Schema.Struct({
  recapMode: Schema.optional(MateRecapMode),
  controlWithoutAsking: Schema.optional(Schema.Boolean),
  mergeProofEnabled: Schema.optional(Schema.Boolean),
  maxParallelTasks: Schema.optional(MateSettings.fields.maxParallelTasks),
});
export type MatesUpdateSettingsInput = typeof MatesUpdateSettingsInput.Type;

export const MatesCardActionInput = Schema.Struct({
  threadId: ThreadId,
  cardId: TrimmedNonEmptyString,
  optionId: TrimmedNonEmptyString,
});
export type MatesCardActionInput = typeof MatesCardActionInput.Type;

export const MatesCardActionResult = Schema.Struct({
  cardId: TrimmedNonEmptyString,
  optionId: TrimmedNonEmptyString,
  createdMateIds: Schema.Array(ProjectId),
  outcome: Schema.optional(MateCardOutcome),
});
export type MatesCardActionResult = typeof MatesCardActionResult.Type;

export const MatesSuggestInput = Schema.Struct({ projectId: ProjectId });
export type MatesSuggestInput = typeof MatesSuggestInput.Type;

export const MatesSuggestResult = Schema.Struct({ drafts: Schema.Array(MateDraft) });
export type MatesSuggestResult = typeof MatesSuggestResult.Type;

export const MatesCancelDelegationInput = Schema.Struct({ delegationId: TrimmedNonEmptyString });
export type MatesCancelDelegationInput = typeof MatesCancelDelegationInput.Type;

export const MatesMergeProofInput = Schema.Struct({ threadId: ThreadId });
export type MatesMergeProofInput = typeof MatesMergeProofInput.Type;

export const MatesMergeInput = Schema.Struct({
  threadId: ThreadId,
  headSha: TrimmedNonEmptyString,
  method: Schema.optional(PullRequestMergeMethod),
});
export type MatesMergeInput = typeof MatesMergeInput.Type;

export const MatesMergeResult = Schema.Struct({
  outcome: Schema.Literals(["merged", "enqueued", "refused"]),
  message: Schema.optional(Schema.String),
  proof: MateMergeProof,
});
export type MatesMergeResult = typeof MatesMergeResult.Type;

export const MatesUpdateBranchInput = Schema.Struct({ threadId: ThreadId });
export type MatesUpdateBranchInput = typeof MatesUpdateBranchInput.Type;

/** A task with no pull request still needs a way into the checkout: merge its branch, refusing a dirty tree or conflicts. */
export const MatesApplyLocalInput = Schema.Struct({ threadId: ThreadId });
export type MatesApplyLocalInput = typeof MatesApplyLocalInput.Type;

export const MatesApplyLocalResult = Schema.Struct({
  outcome: Schema.Literals(["merged", "uptodate", "refused"]),
  message: Schema.optional(Schema.String),
  conflictingFiles: Schema.optional(Schema.Array(Schema.String)),
});
export type MatesApplyLocalResult = typeof MatesApplyLocalResult.Type;

export const MatesStopAllInput = Schema.Struct({
  mateId: Schema.optional(ProjectId),
  taskId: Schema.optional(TrimmedNonEmptyString),
});
export type MatesStopAllInput = typeof MatesStopAllInput.Type;

export const MatesStopAllResult = Schema.Struct({
  interruptedThreadIds: Schema.Array(ThreadId),
  cancelledTaskIds: Schema.Array(TrimmedNonEmptyString),
  cancelledDelegationIds: Schema.Array(TrimmedNonEmptyString),
});
export type MatesStopAllResult = typeof MatesStopAllResult.Type;

export const MatesReactInput = Schema.Struct({
  threadId: ThreadId,
  messageId: TrimmedNonEmptyString,
  emoji: MateReactionEmoji,
  on: Schema.Boolean,
});
export type MatesReactInput = typeof MatesReactInput.Type;

export const MatesMarkReadInput = Schema.Struct({
  mateId: ProjectId,
  unread: Schema.Boolean,
});
export type MatesMarkReadInput = typeof MatesMarkReadInput.Type;

/** The server reads the exact command from the request itself; the client never sends it. */
export const MatesAddRuleInput = Schema.Struct({
  threadId: ThreadId,
  requestId: ApprovalRequestId,
});
export type MatesAddRuleInput = typeof MatesAddRuleInput.Type;

export const MatesRemoveRuleInput = Schema.Struct({
  mateId: ProjectId,
  command: MateApprovalRule.fields.command,
});
export type MatesRemoveRuleInput = typeof MatesRemoveRuleInput.Type;

export const MatesSubscribeInput = Schema.Struct({});
export type MatesSubscribeInput = typeof MatesSubscribeInput.Type;

export const MateStreamEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("snapshot"), snapshot: MatesSnapshot }),
  Schema.Struct({ type: Schema.Literal("mate-upserted"), mate: Mate }),
  Schema.Struct({ type: Schema.Literal("mate-removed"), mateId: ProjectId }),
  Schema.Struct({ type: Schema.Literal("settings-updated"), settings: MateSettings }),
  Schema.Struct({ type: Schema.Literal("delegation-upserted"), delegation: MateDelegation }),
  Schema.Struct({
    type: Schema.Literal("task-upserted"),
    mateId: ProjectId,
    task: HubWorkItem,
  }),
  Schema.Struct({ type: Schema.Literal("reactions-updated"), reactions: MateMessageReactions }),
]);
export type MateStreamEvent = typeof MateStreamEvent.Type;
