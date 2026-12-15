import { Schema } from "effect";

import { SynaraCreateThreadSpec } from "./agentGateway";
import {
  IsoDateTime,
  CommandId,
  MessageId,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnId,
} from "./baseSchemas";
import { ChatAttachment, RuntimeMode } from "./orchestration";

export const NEW_HUB_MAX_CONCURRENT_WORKERS = 3;

/** Server-fixed logical task key: normalized once and frozen at first persist. */
export const HUB_TASK_KEY_MAX_LENGTH = 128;
export const HUB_TASK_KEY_PATTERN = /^[a-z0-9][a-z0-9._:-]*$/;
const HubWorkTaskKey = TrimmedNonEmptyString.check(Schema.isMaxLength(HUB_TASK_KEY_MAX_LENGTH));

export const HubWorkState = Schema.Literals([
  "queued",
  "starting",
  "working",
  "waiting",
  "idle",
  "completed",
  "failed",
  "cancelled",
]);
export type HubWorkState = typeof HubWorkState.Type;

export const HubWorkProgressStep = Schema.Struct({
  id: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(1_000)),
  status: Schema.Literals(["pending", "inProgress", "completed"]),
});
export type HubWorkProgressStep = typeof HubWorkProgressStep.Type;

export const HubWorkProgress = Schema.Struct({
  revision: NonNegativeInt,
  steps: Schema.Array(HubWorkProgressStep).check(Schema.isMaxLength(32)),
  summary: Schema.optional(Schema.String.check(Schema.isMaxLength(2_000))),
});
export type HubWorkProgress = typeof HubWorkProgress.Type;

export const HubWorkItem = Schema.Struct({
  id: TrimmedNonEmptyString,
  sourceThreadId: ThreadId,
  sourceMessageId: Schema.NullOr(MessageId),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(240)),
  workerThreadId: Schema.NullOr(ThreadId),
  state: HubWorkState,
  queueReason: Schema.NullOr(Schema.String),
  resultSummary: Schema.NullOr(Schema.String.check(Schema.isMaxLength(4_000))),
  progress: Schema.NullOr(HubWorkProgress),
  revision: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  /** Server-fixed logical key of this task inside its Hub request. Absent only on
   * records persisted before keyed routing. */
  taskKey: Schema.optional(HubWorkTaskKey),
  /** Short routing reason recorded when the task was decided. */
  routingReason: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  /** The coordinator turn that started this task. Absent when that turn is unknown and from
   * hosts that predate it. */
  delegationTurnId: Schema.optional(TurnId),
});
export type HubWorkItem = typeof HubWorkItem.Type;

export const HubWorkSourceMessage = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  turnId: Schema.NullOr(TurnId),
  text: Schema.String,
  attachments: Schema.Array(ChatAttachment),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type HubWorkSourceMessage = typeof HubWorkSourceMessage.Type;

export const HubWorkRecord = Schema.Struct({
  ...HubWorkItem.fields,
  projectId: ProjectId,
  targetProjectId: ProjectId,
  requestId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  scopeKey: TrimmedNonEmptyString,
  fingerprint: TrimmedNonEmptyString,
  taskIndex: NonNegativeInt,
  /** Server-fixed logical key inside this scope. Absent only on records persisted
   * before keyed routing, where {@link hubWorkLogicalTaskKey} falls back to the
   * task's frozen position. */
  taskKey: Schema.optional(HubWorkTaskKey),
  /** Digest of the frozen per-task decision (its original messages and plan).
   * Absent only on records persisted before keyed routing. */
  taskFingerprint: Schema.optional(TrimmedNonEmptyString),
  /** Short reason the coordinator recorded when routing this task. */
  routingReason: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
  creationSpec: Schema.Struct({
    ...SynaraCreateThreadSpec.fields,
    // Snapshot the coordinator mode at submission, including Auto, without
    // exposing additional explicit modes on the MCP creation input.
    inheritedRuntimeMode: Schema.optional(RuntimeMode),
  }),
  sourceMessages: Schema.Array(HubWorkSourceMessage),
  slotHeld: Schema.Boolean,
  admittedAt: Schema.NullOr(IsoDateTime),
  admissionCommandId: Schema.NullOr(Schema.String),
  admissionMessageId: Schema.NullOr(MessageId),
  admissionPreviousState: Schema.NullOr(HubWorkState),
  admissionPreviousSlotHeld: Schema.Boolean,
  /** Follow-ups admitted against the same already-held worker slot. */
  overlappingFollowups: Schema.optional(
    Schema.Array(
      Schema.Struct({ commandId: CommandId, messageId: MessageId, admittedAt: IsoDateTime }),
    ),
  ),
  /** SynMate: when the user stopped this task (Stop, or Stop all, which also settles a task that
   * had already ended but was not recapped yet). Its mate never recaps the run that was going
   * then; a run its worker starts afterwards is reported as usual. Absent when never stopped. */
  recapSettledAt: Schema.optional(IsoDateTime),
  revision: NonNegativeInt,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type HubWorkRecord = typeof HubWorkRecord.Type;

export function hubWorkItem(record: HubWorkRecord): HubWorkItem {
  return {
    id: record.id,
    sourceThreadId: record.sourceThreadId,
    sourceMessageId: record.sourceMessageId,
    title: record.title,
    workerThreadId: record.workerThreadId,
    state: record.state,
    queueReason: record.queueReason,
    resultSummary: record.resultSummary,
    progress: record.progress,
    revision: record.revision,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
    ...(record.taskKey !== undefined ? { taskKey: record.taskKey } : {}),
    ...(record.routingReason !== undefined ? { routingReason: record.routingReason } : {}),
    ...(record.delegationTurnId !== undefined ? { delegationTurnId: record.delegationTurnId } : {}),
  };
}

/** Logical key of a persisted task inside its Hub request scope. */
export function hubWorkLogicalTaskKey(record: {
  readonly taskKey?: string | undefined;
  readonly taskIndex: number;
}): string {
  return record.taskKey ?? hubWorkPositionalTaskKey(record.taskIndex);
}

/** Positional key for tasks the coordinator left unkeyed; frozen like any key. */
export function hubWorkPositionalTaskKey(position: number): string {
  return `task:${position}`;
}
