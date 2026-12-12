import {
  OrchestrationThreadPullRequestLink,
  OrchestrationThreadPullRequest,
  ParallelRunAttempt,
  PendingClaudeCacheReview,
  ThreadGoalAchievements,
  ThreadHandoff,
  ThreadPinnedMessages,
  ThreadSidechatContext,
  UsageLimitRecovery,
  UsageLimitRecoverySource,
} from "@synara/contracts";
import type * as SqlClient from "effect/unstable/sql/SqlClient";
import { legacyPullRequestLinks } from "@synara/shared/threadPullRequestLinks";
import { Option, Schema } from "effect";
import * as SchemaGetter from "effect/SchemaGetter";

const decodePullRequestLinks = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(OrchestrationThreadPullRequestLink)),
);

// A value this build cannot fully decode (hand-edited database, a link shape from a newer build)
// must neither fail the whole thread row, which would hide the thread from every snapshot, nor be
// partially decoded: a partial list would be written back on the thread's next update and erase
// the entries this build did not understand. It decodes as `null`, so readers fall back to the
// legacy `lastKnownPr` slot and whole-row upserts keep the stored JSON untouched.
const PullRequestLinksJsonColumn = Schema.NullOr(Schema.String).pipe(
  Schema.decodeTo(Schema.NullOr(Schema.Array(OrchestrationThreadPullRequestLink)), {
    decode: SchemaGetter.transform((value) =>
      value === null ? null : Option.getOrNull(decodePullRequestLinks(value)),
    ),
    encode: SchemaGetter.transform((links) => (links === null ? null : JSON.stringify(links))),
  }),
);

/**
 * Links for a stored thread row. Rows the backfill never reached (or whose column could not be
 * parsed) fall back to the legacy single `lastKnownPr` slot, so readers never lose that PR.
 */
export function resolveStoredPullRequestLinks(row: {
  readonly pullRequests?: ReadonlyArray<OrchestrationThreadPullRequestLink> | null | undefined;
  readonly lastKnownPr: OrchestrationThreadPullRequest | null;
  readonly updatedAt: string;
}): OrchestrationThreadPullRequestLink[] {
  return row.pullRequests != null
    ? [...row.pullRequests]
    : legacyPullRequestLinks(row.lastKnownPr, row.updatedAt);
}

export const projectionThreadJsonFields = {
  parallelRun: Schema.optional(Schema.NullOr(Schema.fromJsonString(ParallelRunAttempt))),
  usageLimitRecovery: Schema.optional(Schema.NullOr(Schema.fromJsonString(UsageLimitRecovery))),
  usageLimitRecoverySource: Schema.optional(
    Schema.NullOr(Schema.fromJsonString(UsageLimitRecoverySource)),
  ),
  handoff: Schema.NullOr(Schema.fromJsonString(ThreadHandoff)),
  claudeCacheReview: Schema.optional(
    Schema.NullOr(Schema.fromJsonString(PendingClaudeCacheReview)),
  ),
  lastKnownPr: Schema.NullOr(Schema.fromJsonString(OrchestrationThreadPullRequest)),
  pullRequests: Schema.optional(PullRequestLinksJsonColumn),
  sidechatContext: Schema.optional(Schema.NullOr(Schema.fromJsonString(ThreadSidechatContext))),
  pinnedMessages: Schema.NullOr(Schema.fromJsonString(ThreadPinnedMessages)),
  goalAchievements: Schema.optional(
    Schema.NullOr(Schema.fromJsonString(ThreadGoalAchievements)),
  ).pipe(Schema.withDecodingDefault(() => null)),
};

// Shell reads skip the three detail columns. Only snapshots add import provenance.
export function projectionThreadColumns(sql: SqlClient.SqlClient) {
  const shell = sql`
    thread_id AS "threadId",
    project_id AS "projectId",
    title,
    model_selection_json AS "modelSelection",
    runtime_mode AS "runtimeMode",
    interaction_mode AS "interactionMode",
    env_mode AS "envMode",
    branch,
    worktree_path AS "worktreePath",
    working_directory AS "workingDirectory",
    associated_worktree_path AS "associatedWorktreePath",
    associated_worktree_branch AS "associatedWorktreeBranch",
    associated_worktree_ref AS "associatedWorktreeRef",
    create_branch_flow_completed AS "createBranchFlowCompleted",
    is_pinned AS "isPinned",
    parent_thread_id AS "parentThreadId",
    creation_source AS "creationSource",
    source_thread_id AS "sourceThreadId",
    source_turn_id AS "sourceTurnId",
    gateway_operation_id AS "gatewayOperationId",
    gateway_operation_index AS "gatewayOperationIndex",
    subagent_agent_id AS "subagentAgentId",
    subagent_nickname AS "subagentNickname",
    subagent_role AS "subagentRole",
    fork_source_thread_id AS "forkSourceThreadId",
    fork_source_message_id AS "forkSourceMessageId",
    sidechat_source_thread_id AS "sidechatSourceThreadId",
    sidechat_context_json AS "sidechatContext",
    sidechat_last_activity_at AS "sidechatLastActivityAt",
    sidechat_expired_at AS "sidechatExpiredAt",
    last_known_pr_json AS "lastKnownPr",
    parallel_run_json AS "parallelRun",
    pull_requests_json AS "pullRequests",
    latest_turn_id AS "latestTurnId",
    handoff_json AS "handoff",
    claude_cache_review_json AS "claudeCacheReview",
    goal,
    goal_started_at AS "goalStartedAt",
    goal_paused_at AS "goalPausedAt",
    latest_user_message_at AS "latestUserMessageAt",
    latest_human_message_at AS "latestHumanMessageAt",
    pending_approval_count AS "pendingApprovalCount",
    pending_user_input_count AS "pendingUserInputCount",
    has_actionable_proposed_plan AS "hasActionableProposedPlan",
    created_at AS "createdAt",
    updated_at AS "updatedAt",
    archived_at AS "archivedAt",
    settled_at AS "settledAt",
    usage_limit_recovery_source_json AS "usageLimitRecoverySource",
    usage_limit_recovery_json AS "usageLimitRecovery",
    usage_limit_recovery_cancelled_at AS "usageLimitRecoveryCancelledAt",
    usage_limit_recovery_cancelled_turn_id AS "usageLimitRecoveryCancelledTurnId",
    usage_limit_recovery_last_reset_at AS "usageLimitRecoveryLastResetAt",
    snoozed_until AS "snoozedUntil",
    snooze_reminder_at AS "snoozeReminderAt",
    deleted_at AS "deletedAt"
  `;
  const full = sql`
    ${shell},
    pinned_messages_json AS "pinnedMessages",
    notes,
    goal_achievements_json AS "goalAchievements"
  `;
  return { shell, full };
}
