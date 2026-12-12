import { Schema } from "effect";

import { IsoDateTime, ThreadId, TrimmedNonEmptyString } from "./baseSchemas";
import { browserJsonBytes, browserJsonDepth } from "./browserAutomationJson";

/**
 * Code mode runs a JavaScript program from the REPL in a confined interpreter
 * (`psychoscript`): the program has no ambient file system, network, process or
 * timers, and reaches Synara only through the typed host functions the server
 * injects. A run that waits on a host function is persisted and resumes after a
 * reconnect or a server restart, with the same result.
 *
 * The wire shape below is deliberately a *projection* of the durable record: it
 * carries what a REPL renders (status, logs, the value, the host call it is
 * waiting on) and never the interpreter snapshot bytes.
 */

export const CODEMODE_PROGRAM_MAX_BYTES = 200_000;
export const CODEMODE_LOG_MAX_ENTRIES = 500;
export const CODEMODE_LOG_TEXT_MAX_LENGTH = 8_192;
export const CODEMODE_RESUME_MAX_BYTES = 32 * 1024 * 1024;

/**
 * The id a client mints for its run (`run_<uuid>` by default). Not branded: it
 * is a client-chosen label used to key the durable record and the snapshot, and
 * an idempotent start replays on it.
 */
export const CodeModeRunId = TrimmedNonEmptyString;
export type CodeModeRunId = typeof CodeModeRunId.Type;

/**
 * `waiting` is a live run suspended on a host function or an approval;
 * `interrupted` is a run the server stopped holding (a restart, or a shutdown
 * while it ran) whose snapshot is on disk and can be resumed.
 */
export const CodeModeRunStatus = Schema.Literals([
  "running",
  "waiting",
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);
export type CodeModeRunStatus = typeof CodeModeRunStatus.Type;

export const CodeModeLogLevel = Schema.Literals(["debug", "log", "info", "warn", "error"]);
export type CodeModeLogLevel = typeof CodeModeLogLevel.Type;

export const CodeModeLogEntry = Schema.Struct({
  seq: Schema.Int,
  level: CodeModeLogLevel,
  /** Already formatted for display; the raw value travels in `value` when printable. */
  text: Schema.String.check(Schema.isMaxLength(CODEMODE_LOG_TEXT_MAX_LENGTH)),
  value: Schema.optional(Schema.Json),
  at: IsoDateTime,
});
export type CodeModeLogEntry = typeof CodeModeLogEntry.Type;

/** How a value crosses to the client. The client renders by kind, not by guess. */
export const CodeModeValueKind = Schema.Literals([
  "null",
  "boolean",
  "number",
  "string",
  "array",
  "object",
]);
export type CodeModeValueKind = typeof CodeModeValueKind.Type;

export const CodeModeValue = Schema.Struct({
  kind: CodeModeValueKind,
  json: Schema.Json,
  /** Display text for primitives; empty for containers the client expands. */
  preview: Schema.String,
});
export type CodeModeValue = typeof CodeModeValue.Type;

export const CodeModeProgramError = Schema.Struct({
  kind: TrimmedNonEmptyString,
  message: TrimmedNonEmptyString,
  line: Schema.optional(Schema.Int),
  column: Schema.optional(Schema.Int),
  suggestions: Schema.optional(Schema.Array(Schema.String)),
});
export type CodeModeProgramError = typeof CodeModeProgramError.Type;

/**
 * One capability a program may call. The name is the qualified host path the
 * program writes (`files.read`, `terminal.run`), so the REPL can show a contract
 * and an approval card can name the exact function.
 */
export const CodeModeHostFunctionName = Schema.Literals([
  "files.read",
  "files.write",
  "files.list",
  "git.status",
  "git.diff",
  "terminal.run",
  "threads.list",
  "threads.get",
  "threads.create",
]);
export type CodeModeHostFunctionName = typeof CodeModeHostFunctionName.Type;

/** Read-only functions need no consent; mutating ones share the approval card path. */
export const CodeModeHostFunctionPolicy = Schema.Literals(["read-only", "mutating"]);
export type CodeModeHostFunctionPolicy = typeof CodeModeHostFunctionPolicy.Type;

export const CodeModeHostCallStatus = Schema.Literals(["pending", "running", "finished", "failed"]);
export type CodeModeHostCallStatus = typeof CodeModeHostCallStatus.Type;

/**
 * The host call a waiting run is suspended on. `key` is the interpreter's stable
 * call key, so a resume re-enters the same call rather than replaying the run.
 */
export const CodeModePendingHostCall = Schema.Struct({
  key: TrimmedNonEmptyString,
  name: CodeModeHostFunctionName,
  args: Schema.Json,
  startedAt: IsoDateTime,
});
export type CodeModePendingHostCall = typeof CodeModePendingHostCall.Type;

export const CodeModeApprovalDecision = Schema.Literals(["accept", "decline"]);
export type CodeModeApprovalDecision = typeof CodeModeApprovalDecision.Type;

/**
 * A consent request for one host call. Decisions are remembered per run and host
 * function (a task-scoped grant, the same shape as a Computer task approval), and
 * persisted so a resume never re-asks a question the user already answered.
 */
export const CodeModeApprovalRequest = Schema.Struct({
  requestId: TrimmedNonEmptyString,
  runId: CodeModeRunId,
  key: TrimmedNonEmptyString,
  name: CodeModeHostFunctionName,
  args: Schema.Json,
  summary: TrimmedNonEmptyString,
  status: Schema.Literals(["pending", "accepted", "declined", "expired"]),
  requestedAt: IsoDateTime,
  resolvedAt: Schema.optional(IsoDateTime),
});
export type CodeModeApprovalRequest = typeof CodeModeApprovalRequest.Type;

/** A run as the REPL sees it. Never includes snapshot bytes. */
export const CodeModeRun = Schema.Struct({
  id: CodeModeRunId,
  /**
   * The thread whose client raised the run, when it was started from one. An
   * approval for a run with a thread is accepted only from a decision naming
   * that same thread, exactly as a Computer approval is bound to its thread.
   */
  threadId: Schema.NullOr(ThreadId),
  title: Schema.NullOr(Schema.String),
  code: Schema.String,
  status: CodeModeRunStatus,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  finishedAt: Schema.NullOr(IsoDateTime),
  /** `completed` carries a value; `failed` carries an error. */
  value: Schema.NullOr(CodeModeValue),
  error: Schema.NullOr(CodeModeProgramError),
  logs: Schema.Array(CodeModeLogEntry),
  pendingHostCall: Schema.NullOr(CodeModePendingHostCall),
  approvals: Schema.Array(CodeModeApprovalRequest),
  /** True once a snapshot exists on disk, i.e. `resume` can continue this run. */
  resumable: Schema.Boolean,
  /** Detached commands can outlive their interpreter. Cancellation only requests a stop. */
  terminalStatus: Schema.optional(
    Schema.Literals(["running", "cancelling", "stopped", "unconfirmed"]),
  ),
  /** Which host function, if any, the last failure or cancel interrupted. */
  interruptedHostCall: Schema.NullOr(TrimmedNonEmptyString),
});
export type CodeModeRun = typeof CodeModeRun.Type;

export const CodeModeListInput = Schema.Struct({
  limit: Schema.optional(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))).pipe(
    Schema.withDecodingDefault(() => 20),
  ),
});
export type CodeModeListInput = typeof CodeModeListInput.Type;

export const CodeModeListResult = Schema.Struct({
  runs: Schema.Array(CodeModeRun),
});
export type CodeModeListResult = typeof CodeModeListResult.Type;

/**
 * The thread scope a code-mode event subscription may see. `null` is the
 * unthreaded REPL scope; omitting `threadId` subscribes to that scope only,
 * never to approval events belonging to a conversation.
 */
export const CodeModeSubscribeInput = Schema.Struct({
  threadId: Schema.optional(Schema.NullOr(ThreadId)),
});
export type CodeModeSubscribeInput = typeof CodeModeSubscribeInput.Type;

export const CodeModeStartInput = Schema.Struct({
  /** Client-minted id, so a retried start cannot create a second run. */
  clientRunId: Schema.optional(CodeModeRunId),
  code: Schema.String.check(Schema.isMaxLength(CODEMODE_PROGRAM_MAX_BYTES)),
  title: Schema.optional(Schema.NullOr(Schema.String)),
  /** Worktree or project root the program's file and terminal calls are confined to. */
  workingDirectory: Schema.optional(Schema.NullOr(Schema.String)),
  /** The thread raising the run; its approvals must come back naming the same thread. */
  threadId: Schema.optional(Schema.NullOr(ThreadId)),
});
export type CodeModeStartInput = typeof CodeModeStartInput.Type;

export const CodeModeRunInput = Schema.Struct({
  runId: CodeModeRunId,
});
export type CodeModeRunInput = typeof CodeModeRunInput.Type;

export const CodeModeApproveInput = Schema.Struct({
  runId: CodeModeRunId,
  requestId: TrimmedNonEmptyString,
  decision: CodeModeApprovalDecision,
  /** Must match the run's thread when it has one; a different conversation is refused. */
  threadId: Schema.optional(Schema.NullOr(ThreadId)),
});
export type CodeModeApproveInput = typeof CodeModeApproveInput.Type;

export const CodeModeHostFunctionInfo = Schema.Struct({
  name: CodeModeHostFunctionName,
  policy: CodeModeHostFunctionPolicy,
  signature: Schema.String,
  description: Schema.String,
});
export type CodeModeHostFunctionInfo = typeof CodeModeHostFunctionInfo.Type;

export const CodeModeCatalogResult = Schema.Struct({
  hostFunctions: Schema.Array(CodeModeHostFunctionInfo),
  programMaxBytes: Schema.Int,
  logMaxEntries: Schema.Int,
});
export type CodeModeCatalogResult = typeof CodeModeCatalogResult.Type;

/**
 * Streaming events for the REPL. Every event carries `runId`; the client keeps
 * one run's view and replaces it from `run-changed` snapshots, so a dropped
 * frame is repaired by the next snapshot rather than leaving a torn log.
 */
export const CodeModeStreamEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("log"),
    runId: CodeModeRunId,
    entry: CodeModeLogEntry,
  }),
  Schema.Struct({
    type: Schema.Literal("host-call"),
    runId: CodeModeRunId,
    call: Schema.Struct({
      key: TrimmedNonEmptyString,
      name: CodeModeHostFunctionName,
      status: CodeModeHostCallStatus,
      args: Schema.Json,
      at: IsoDateTime,
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("approval"),
    runId: CodeModeRunId,
    request: CodeModeApprovalRequest,
  }),
  Schema.Struct({
    type: Schema.Literal("run-changed"),
    run: CodeModeRun,
  }),
]);
export type CodeModeStreamEvent = typeof CodeModeStreamEvent.Type;

/** Depth/byte bound for values a program returns or logs, so one frame stays bounded. */
export const CodeModeBoundedJson = Schema.Json.check(
  Schema.makeFilter(
    (value: Schema.Json) => browserJsonDepth(value) <= 24 && browserJsonBytes(value) <= 262_144,
  ),
);
export type CodeModeBoundedJson = typeof CodeModeBoundedJson.Type;

export const CodeModeRunThreadLink = Schema.Struct({
  runId: CodeModeRunId,
  threadId: Schema.NullOr(ThreadId),
});
export type CodeModeRunThreadLink = typeof CodeModeRunThreadLink.Type;
