// FILE: mates.ts
// Purpose: Wire contracts for Mates (Beta): mates, the main SynMate, delegations between mates,
//          interactive cards in mate threads, merge proof, and the `mates.*` stream.
// Layer: Contracts (schemas only, no runtime orchestration)
// Notes: A mate is a Hub (project kind "group") plus a mate profile. `Mate.id` is that Hub's
//        project id and `Mate.threadId` its coordinator thread. See docs/plans/mates.md.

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

/** Orchestration caps (HoloBot defaults). Tunable later; enforced on the server. */
export const MATE_DELEGATION_MAX_DEPTH = 3;
export const MATE_DELEGATIONS_PER_TURN = 4;
/** Steps a mate may start on its own (from a wake or report turn, not a user message) for one
 * user request: HoloBot's roll-up cap. A user message resets nothing; it is its own request. */
export const MATE_SELF_STEPS_PER_REQUEST = 2;
/** Settings → Mates → Parallel tasks: tasks that run at once across every mate. Mates exist to
 * delegate, so the default fills a typical plan in one wave; the ceiling bounds real resources
 * (one provider session and usually one worktree per task). */
export const MATE_PARALLEL_TASKS_MIN = 1;
export const MATE_PARALLEL_TASKS_MAX = 12;
export const MATE_PARALLEL_TASKS_DEFAULT = 8;
/** A mate's own Hub cap. It equals the ceiling so the shared Parallel tasks setting is the
 * one knob that decides how many of a mate's tasks run at once. */
export const MATE_MAX_CONCURRENT_WORKERS = MATE_PARALLEL_TASKS_MAX;

export const MATE_NAME_MAX_LENGTH = 80;
export const MATE_ROLE_MAX_LENGTH = 120;
export const MATE_INSTRUCTIONS_MAX_LENGTH = 16_000;
export const MATE_BRIEF_MAX_LENGTH = 8_000;
export const MATE_SCOPE_PATHS_MAX = 32;
export const MATE_PINNED_SKILLS_MAX = 16;

// ── Mate record ───────────────────────────────────────────────────────

/** Mascot shapes ported from HoloBot; "synara" is reserved for the main SynMate. */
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

/** Mascot palette ported from HoloBot (`packages/ui/src/mascots.ts`). */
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

/** `auto`: delegated work starts on its own. `ask`: a Start / Not now card waits for the user. */
export const MateAutonomy = Schema.Literals(["auto", "ask"]);
export type MateAutonomy = typeof MateAutonomy.Type;

/** A repository-relative glob such as `apps/web/**`. Guidance and warnings only, never a sandbox. */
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

// Field schemas shared by the mate record, its draft, and the create/update inputs.
const MateName = TrimmedNonEmptyString.check(Schema.isMaxLength(MATE_NAME_MAX_LENGTH));
const MateRole = Schema.String.check(Schema.isMaxLength(MATE_ROLE_MAX_LENGTH));
const MateInstructions = Schema.String.check(Schema.isMaxLength(MATE_INSTRUCTIONS_MAX_LENGTH));
const MatePinnedSkills = Schema.Array(MatePinnedSkill).check(
  Schema.isMaxLength(MATE_PINNED_SKILLS_MAX),
);

// ── Approval rules ───────────────────────────────────────────────────

/**
 * A rule answers one kind of provider approval: command execution, and nothing else (never file
 * writes, network, MCP or tool calls).
 */
export const MateApprovalRuleKind = Schema.Literals(["command"]);
export type MateApprovalRuleKind = typeof MateApprovalRuleKind.Type;

/** Longer commands are never offered as a rule. */
export const MATE_RULE_COMMAND_MAX_LENGTH = 4_000;
/** How many rules one mate may hold. */
export const MATE_RULES_MAX = 200;

/**
 * The providers whose command approvals carry the exact command, so a rule can match them.
 * Every other provider's approvals always ask.
 */
export const MATE_RULE_PROVIDERS: ReadonlySet<string> = new Set(["codex", "claudeAgent"]);

/**
 * "Always allow for <mate>": a later request of exactly `command` (trimmed, nothing else) in the
 * mate's chat or its task threads is approved once without asking. Made only by the user on an
 * approval card; removed from the mate's sheet.
 */
export const MateApprovalRule = Schema.Struct({
  kind: MateApprovalRuleKind,
  command: TrimmedNonEmptyString.check(Schema.isMaxLength(MATE_RULE_COMMAND_MAX_LENGTH)),
  createdAt: IsoDateTime,
});
export type MateApprovalRule = typeof MateApprovalRule.Type;

/** Derived: waiting (needs the user) wins over working, which wins over idle. */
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
  /** The mate chat's engine. */
  modelSelection: ModelSelection,
  /** The engine its tasks start on; absent means the chat's. */
  taskModelSelection: Schema.optional(ModelSelection),
  autonomy: MateAutonomy,
  pinnedSkills: MatePinnedSkills,
  pinned: Schema.Boolean,
  threadId: ThreadId,
  status: MateStatus,
  /** Hub config revision; pass it back as `expectedRevision` to detect concurrent edits. */
  revision: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  /** When the user last read this mate's chat; absent when never read (or an older host). */
  readAt: Schema.optional(IsoDateTime),
  /** The user marked the chat unread after reading it. */
  markedUnread: Schema.optional(Schema.Boolean),
  /**
   * When the mate last said something in its chat: its newest finished reply that is not a
   * silent check-in (`SILENT`). Null when it has said nothing yet; absent from hosts that
   * predate it.
   */
  lastSpokeAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  /** Its approval rules, oldest first; absent from hosts that predate them. */
  rules: Schema.optional(Schema.Array(MateApprovalRule)),
});
export type Mate = typeof Mate.Type;

/** A mate proposal or template: everything but identity and runtime state. */
export const MateDraft = Schema.Struct({
  name: MateName,
  role: MateRole,
  mascot: Schema.optional(MateMascot),
  instructions: Schema.optional(MateInstructions),
  scope: MateScope,
});
export type MateDraft = typeof MateDraft.Type;

// ── Settings ─────────────────────────────────────────────────────────

/** `request`: one recap per request (default). `task`: one line per finished task. */
export const MateRecapMode = Schema.Literals(["request", "task"]);
export type MateRecapMode = typeof MateRecapMode.Type;

export const MateSettings = Schema.Struct({
  recapMode: MateRecapMode,
  /** Mates may write to and stop any chat without asking when the user started the turn. */
  controlWithoutAsking: Schema.Boolean,
  /** Shows the merge proof card and its Merge button. Off by default: merging is sensitive. */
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

// ── Delegations ──────────────────────────────────────────────────────

/**
 * `awaiting-start`: the target mate asks before starting (autonomy "ask").
 * `sent` → `working` → `completed` | `failed` | `cancelled`. `waiting` means a task of the
 * delegation is waiting on the user.
 */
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
  /** Groups the delegations a single requester turn handed out (one recap per request). */
  requestId: TrimmedNonEmptyString,
  /** The first delegation of the chain; equals `id` at depth 1. */
  rootId: TrimmedNonEmptyString,
  depth: PositiveInt,
  fromMateId: ProjectId,
  fromThreadId: ThreadId,
  /** The requester's turn that handed this out; null when unknown, absent from older hosts. */
  fromTurnId: Schema.optional(Schema.NullOr(TurnId)),
  toMateId: ProjectId,
  toThreadId: ThreadId,
  brief: TrimmedNonEmptyString.check(Schema.isMaxLength(MATE_BRIEF_MAX_LENGTH)),
  state: MateDelegationState,
  /** True when the chain started from a human message (it may drive other chats). */
  humanRooted: Schema.Boolean,
  resultSummary: MateResultSummary,
  /** Worker tasks the target mate started for this delegation. */
  taskIds: Schema.Array(TrimmedNonEmptyString),
  createdAt: IsoDateTime,
  startedAt: Schema.NullOr(IsoDateTime),
  settledAt: Schema.NullOr(IsoDateTime),
});
export type MateDelegation = typeof MateDelegation.Type;

// ── Cards (thread activities in mate threads) ─────────────────────────

/** Activity kinds mates append to their threads; clients render them as cards. */
export const MATE_CARD_ACTIVITY_KIND = "mates.card";
export const MATE_CARD_RESOLVED_ACTIVITY_KIND = "mates.card.resolved";
export const MATE_DELEGATION_ACTIVITY_KIND = "mates.delegation";
export const MATE_REPORT_ACTIVITY_KIND = "mates.report";
export const MATE_CONTROL_ACTIVITY_KIND = "mates.control";
/** A command a mate's rule approved without asking (a plain line in the thread). */
export const MATE_RULE_ALLOWED_ACTIVITY_KIND = "mate-rule.allowed";

/** Message id prefixes of server-written messages in mate threads. */
export const MATE_DELEGATION_MESSAGE_PREFIX = "mates:delegation:";
export const MATE_REPORT_MESSAGE_PREFIX = "mates:report:";

export const MateCardKind = Schema.Literals([
  "mate-suggestions",
  "mate-proposal",
  "delegation-start",
  "git-init",
  /** "Push <branch> and open a pull request?" once a mate's task finishes with commits. */
  "ship-pr",
  /** "Merge PR #N into <base>?" once a finished task's pull request is open. */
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

/** The pull request a `merge-pr` card asks about, as it stood when the card was posted. */
export const MateCardPullRequest = Schema.Struct({
  /** The task's thread, which the pull request is linked to. */
  threadId: ThreadId,
  number: PositiveInt,
  url: TrimmedNonEmptyString,
  baseBranch: TrimmedNonEmptyString,
  headBranch: TrimmedNonEmptyString,
  /** The head the question is about: Yes refuses once the pull request moved past it. */
  headSha: Schema.optional(TrimmedNonEmptyString),
});
export type MateCardPullRequest = typeof MateCardPullRequest.Type;

/** The finished task a `ship-pr` card asks about: nothing is pushed until the user says Yes. */
export const MateCardTask = Schema.Struct({
  /** The task's Hub work id. */
  id: TrimmedNonEmptyString,
  /** The task's thread, which the pull request will be linked to. */
  threadId: ThreadId,
  branch: TrimmedNonEmptyString,
  /** The project the branch belongs to, so the question names where it pushes. */
  projectName: Schema.optional(TrimmedNonEmptyString),
});
export type MateCardTask = typeof MateCardTask.Type;

/** What an answer did beyond being recorded: a `merge-pr` card's merge, or why it did not. */
export const MateCardOutcome = Schema.Struct({
  kind: Schema.Literals(["merged", "enqueued", "refused"]),
  message: Schema.optional(Schema.String.check(Schema.isMaxLength(400))),
});
export type MateCardOutcome = typeof MateCardOutcome.Type;

/** Payload of a `mates.card` activity. */
export const MateCard = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: MateCardKind,
  mateId: ProjectId,
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(MATE_CARD_TITLE_MAX_LENGTH)),
  body: Schema.optional(Schema.String.check(Schema.isMaxLength(MATE_CARD_BODY_MAX_LENGTH))),
  options: Schema.Array(MateCardOption).check(Schema.isMaxLength(8)),
  /** Mate drafts for suggestion and proposal cards, indexed by option id `create:<n>`. */
  drafts: Schema.optional(Schema.Array(MateDraft)),
  delegationId: Schema.optional(TrimmedNonEmptyString),
  projectPath: Schema.optional(TrimmedNonEmptyString),
  pullRequest: Schema.optional(MateCardPullRequest),
  task: Schema.optional(MateCardTask),
  createdAt: IsoDateTime,
});
export type MateCard = typeof MateCard.Type;

/** Payload of a `mates.card.resolved` activity. */
export const MateCardResolution = Schema.Struct({
  cardId: TrimmedNonEmptyString,
  optionId: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  outcome: Schema.optional(MateCardOutcome),
  resolvedAt: IsoDateTime,
});
export type MateCardResolution = typeof MateCardResolution.Type;

/**
 * Payload of a `mates.delegation` activity. Appended to the requester's thread ("→ Frontend is
 * on it") and to the target mate's thread ("Message from SynMate"); live state comes from the
 * `mates.*` stream by `delegationId`.
 */
export const MateDelegationNotice = Schema.Struct({
  delegationId: TrimmedNonEmptyString,
  fromMateId: ProjectId,
  toMateId: ProjectId,
  brief: TrimmedNonEmptyString.check(Schema.isMaxLength(MATE_BRIEF_MAX_LENGTH)),
  createdAt: IsoDateTime,
});
export type MateDelegationNotice = typeof MateDelegationNotice.Type;

/**
 * Payload of a `mates.report` activity in the requester's thread. The report itself is the
 * user-role message `messageId` (prefix `mates:report:`) that wakes the requester; clients hide
 * that message and draw this card instead.
 */
/** A delegation as it stood when its report was sent; kept so old cards outlive the snapshot. */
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

/** Payload of a `mates.control` activity: a mate wrote to or stopped this chat. */
export const MateControlNotice = Schema.Struct({
  mateId: ProjectId,
  mateName: TrimmedNonEmptyString,
  action: Schema.Literals(["message", "interrupt"]),
  createdAt: IsoDateTime,
});
export type MateControlNotice = typeof MateControlNotice.Type;

/** Payload of a `mate-rule.allowed` activity: the command `mateId`'s rule approved. */
export const MateRuleAllowedNotice = Schema.Struct({
  mateId: ProjectId,
  mateName: TrimmedNonEmptyString,
  command: MateApprovalRule.fields.command,
  requestId: ApprovalRequestId,
  createdAt: IsoDateTime,
});
export type MateRuleAllowedNotice = typeof MateRuleAllowedNotice.Type;

// ── Merge proof ──────────────────────────────────────────────────────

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
  /** Required checks on the current head: all green, some pending, or some failed. */
  checks: Schema.Literals(["passing", "pending", "failing", "none"]),
  failingChecks: Schema.Array(TrimmedNonEmptyString),
  /** The PR is behind its base and needs an update before the proof is fresh. */
  behind: Schema.Boolean,
  conflicts: Schema.Boolean,
  redFlags: Schema.Array(MateMergeRedFlag),
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
  changedFiles: NonNegativeInt,
  /** Merge is enabled only when this is true. */
  ready: Schema.Boolean,
  checkedAt: IsoDateTime,
});
export type MateMergeProof = typeof MateMergeProof.Type;

// ── Reactions ────────────────────────────────────────────────────────

/** How many different emoji the user may leave on one message. */
export const MATE_MESSAGE_REACTIONS_MAX = 8;
/** One emoji (a grapheme cluster, possibly with modifiers and joiners). */
export const MateReactionEmoji = TrimmedNonEmptyString.check(Schema.isMaxLength(32));
export type MateReactionEmoji = typeof MateReactionEmoji.Type;

/** The user's reactions on one message of a mate chat, oldest first. */
export const MateMessageReactions = Schema.Struct({
  threadId: ThreadId,
  messageId: TrimmedNonEmptyString,
  emoji: Schema.Array(MateReactionEmoji).check(Schema.isMaxLength(MATE_MESSAGE_REACTIONS_MAX)),
});
export type MateMessageReactions = typeof MateMessageReactions.Type;

// ── RPC inputs and results ───────────────────────────────────────────

export const MatesSnapshot = Schema.Struct({
  mates: Schema.Array(Mate),
  settings: MateSettings,
  /** Host ceiling for settings.maxParallelTasks; absent on older hosts. */
  parallelTasksMaximum: Schema.optional(PositiveInt),
  delegations: Schema.Array(MateDelegation),
  /** Non-terminal and recent tasks of every mate. */
  tasks: Schema.Array(
    Schema.Struct({
      mateId: ProjectId,
      task: HubWorkItem,
    }),
  ),
  /** The user's reactions in mate chats; absent from hosts that predate them. */
  reactions: Schema.optional(Schema.Array(MateMessageReactions)),
});
export type MatesSnapshot = typeof MatesSnapshot.Type;

export const MatesListInput = Schema.Struct({});
export type MatesListInput = typeof MatesListInput.Type;

export const MatesEnsureMainInput = Schema.Struct({
  /** Engine for SynMate's chat when it is created; ignored afterwards. */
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
  /** `null` clears it (tasks follow the chat's engine). */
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
  /** Mates created by this answer, when the card created any. */
  createdMateIds: Schema.Array(ProjectId),
  /** What the answer did, when it did more than record itself (a merge). */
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
  /** The head the user saw; a newer head refuses the merge and asks again. */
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

/**
 * Local apply: a task whose project has no pull request (no remote, local-only work) still
 * needs a way into the project checkout. The server merges the task's branch in the main
 * checkout, refusing a dirty tree or conflicts instead of improvising around them.
 */
export const MatesApplyLocalInput = Schema.Struct({ threadId: ThreadId });
export type MatesApplyLocalInput = typeof MatesApplyLocalInput.Type;

export const MatesApplyLocalResult = Schema.Struct({
  outcome: Schema.Literals(["merged", "uptodate", "refused"]),
  message: Schema.optional(Schema.String),
  conflictingFiles: Schema.optional(Schema.Array(Schema.String)),
});
export type MatesApplyLocalResult = typeof MatesApplyLocalResult.Type;

/** Stops every mate, or with `mateId` only that mate, or with `taskId` only that task. */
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

/** Adds (`on`) or takes back the user's `emoji` on a message of a mate chat. */
export const MatesReactInput = Schema.Struct({
  threadId: ThreadId,
  messageId: TrimmedNonEmptyString,
  emoji: MateReactionEmoji,
  on: Schema.Boolean,
});
export type MatesReactInput = typeof MatesReactInput.Type;

/** Marks a mate's chat read now; with `unread` the user marks it unread instead. */
export const MatesMarkReadInput = Schema.Struct({
  mateId: ProjectId,
  unread: Schema.Boolean,
});
export type MatesMarkReadInput = typeof MatesMarkReadInput.Type;

/**
 * "Always allow for <mate>" on the pending command approval `requestId` of `threadId` (the mate's
 * chat or one of its task threads). The server reads the exact command from the request itself;
 * the client never sends it.
 */
export const MatesAddRuleInput = Schema.Struct({
  threadId: ThreadId,
  requestId: ApprovalRequestId,
});
export type MatesAddRuleInput = typeof MatesAddRuleInput.Type;

/** Removes `mateId`'s rule for `command`: those requests ask again. */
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
