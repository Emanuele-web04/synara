/** Runtimes die with the server so replayed turns stay running forever; heal them after bootstrap, before accepting commands. */
import {
  CHECKPOINT_REVERT_FAILED_ACTIVITY_KIND,
  type OrchestrationCommand,
  type ModelSelection,
  type OrchestrationMessage,
  type OrchestrationPendingInteraction,
  type OrchestrationThreadActivity,
  type OrchestrationSession,
  type RuntimeMode,
  type ThreadId,
  type TurnId,
} from "@synara/contracts";
import { CommandId, EventId } from "@synara/contracts";
import {
  derivePendingThreadRequestIds,
  type PendingThreadRequestKind,
} from "@synara/shared/threadSummary";
import { Array as Arr, Effect, Option } from "effect";
import type { ProjectionPendingInteraction } from "../persistence/Services/ProjectionPendingInteractions.ts";
import { ProjectionPendingInteractionRepository } from "../persistence/Services/ProjectionPendingInteractions.ts";
import { ProviderSessionRuntimeRepository } from "../persistence/Services/ProviderSessionRuntime.ts";
import { threadHasCheckpointRevertInProgress, threadHasInFlightTurn } from "./commandInvariants.ts";
import {
  buildStalePendingRequestSettlementCommand,
  isUnsettledPendingInteraction,
  pendingInteractionRequestKind,
  type ThreadActivityAppendCommand,
} from "./stalePendingInteractions.ts";
import { OrchestrationEngineService } from "./Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "./Services/ProjectionSnapshotQuery.ts";
import { ProviderCommandReactor } from "./Services/ProviderCommandReactor.ts";
import { reportReliabilityIssue } from "../reliability";

const TASK_DISCOVERY_THREAD_BATCH_SIZE = 100;

type ThreadSessionSetCommand = Extract<
  OrchestrationCommand,
  { readonly type: "thread.session.set" }
>;
type AssistantMessageCompleteCommand = Extract<
  OrchestrationCommand,
  { readonly type: "thread.message.assistant.complete" }
>;
type RestartReconciliationCommand =
  | ThreadSessionSetCommand
  | ThreadActivityAppendCommand
  | AssistantMessageCompleteCommand;

export type ReconcilablePendingInteraction = Pick<
  ProjectionPendingInteraction,
  "threadId" | "interactionKind" | "requestId" | "status"
>;

export interface ReconcilableThread {
  readonly id: ThreadId;
  readonly runtimeMode: RuntimeMode;
  readonly modelSelection?: ModelSelection;
  readonly session: OrchestrationSession | null;
  readonly latestTurn: { readonly state: "running" | "interrupted" | "completed" | "error" } | null;
  readonly activities?: ReadonlyArray<
    Pick<OrchestrationThreadActivity, "createdAt" | "id" | "kind" | "payload" | "sequence"> &
      Partial<Pick<OrchestrationThreadActivity, "turnId" | "sequenceSource">>
  >;
  readonly messages?: ReadonlyArray<
    Pick<OrchestrationMessage, "id" | "role" | "streaming" | "turnId">
  >;
  readonly pendingInteractions?:
    | ReadonlyArray<
        Pick<
          OrchestrationPendingInteraction,
          "interactionKind" | "requestId" | "lifecycleGeneration" | "status" | "createdAt"
        >
      >
    | undefined;
}

function needsRestartReconciliation(thread: ReconcilableThread): boolean {
  return threadHasInFlightTurn(thread) || hasDanglingActiveTurn(thread);
}

/** A terminal session still naming an active turn keeps the composer blocked and Stop armed with nothing to stop. */
function hasDanglingActiveTurn(thread: ReconcilableThread): boolean {
  return thread.session?.activeTurnId != null && !threadHasInFlightTurn(thread);
}

/** Union timeline activities and durable rows, since a row can outlive its timeline evidence; timeline commands win on collision. */
function planStalePendingRequestCommands(input: {
  readonly thread: ReconcilableThread;
  readonly pendingInteractions: ReadonlyArray<ReconcilablePendingInteraction>;
  readonly now: string;
}): ReadonlyArray<ThreadActivityAppendCommand> {
  const commands: ThreadActivityAppendCommand[] = [];
  if (input.thread.pendingInteractions !== undefined) {
    for (const interaction of input.thread.pendingInteractions) {
      // A restart loses every live callback, so pending, responding, retryable and legacy uncertain rows are all unanswerable.
      if (!isUnsettledPendingInteraction(interaction)) {
        continue;
      }
      commands.push(
        buildStalePendingRequestCommand({
          threadId: input.thread.id,
          now: input.now,
          requestKind: interaction.interactionKind === "approval" ? "approval" : "user-input",
          requestId: interaction.requestId,
          ...(interaction.lifecycleGeneration !== null
            ? { lifecycleGeneration: interaction.lifecycleGeneration }
            : {}),
        }),
      );
    }
    return commands;
  }

  const pendingRequestIds = derivePendingThreadRequestIds({
    activities: input.thread.activities ?? [],
  });
  const plannedRequests = new Set<string>();
  const planRequest = (requestKind: PendingThreadRequestKind, requestId: string) => {
    const requestKey = `${requestKind}:${requestId}`;
    if (plannedRequests.has(requestKey)) {
      return;
    }
    plannedRequests.add(requestKey);
    commands.push(
      buildStalePendingRequestCommand({
        threadId: input.thread.id,
        now: input.now,
        requestKind,
        requestId,
      }),
    );
  };

  for (const requestId of pendingRequestIds.approvalRequestIds) {
    planRequest("approval", requestId);
  }

  for (const requestId of pendingRequestIds.userInputRequestIds) {
    planRequest("user-input", requestId);
  }

  for (const row of input.pendingInteractions) {
    if (row.threadId !== input.thread.id || !isUnsettledPendingInteraction(row)) {
      continue;
    }
    planRequest(pendingInteractionRequestKind(row.interactionKind), row.requestId);
  }

  return commands;
}

function planStaleCheckpointRevertCommand(input: {
  readonly thread: ReconcilableThread;
  readonly now: string;
}): ThreadActivityAppendCommand | null {
  if (!threadHasCheckpointRevertInProgress({ activities: input.thread.activities ?? [] })) {
    return null;
  }
  const commandKey = `restart-reconcile-checkpoint-revert:${input.thread.id}:${input.now}`;
  return {
    type: "thread.activity.append",
    commandId: CommandId.makeUnsafe(commandKey),
    threadId: input.thread.id,
    activity: {
      id: EventId.makeUnsafe(commandKey),
      tone: "error",
      kind: CHECKPOINT_REVERT_FAILED_ACTIVITY_KIND,
      summary: "Checkpoint revert failed",
      payload: { detail: "Checkpoint revert was interrupted by a server restart." },
      turnId: null,
      createdAt: input.now,
    },
    createdAt: input.now,
  };
}

/** Only live ingestion completes assistant messages, so an orphaned partial answer would stay streaming forever; persisted text is kept. */
function planStreamingMessageFinalizeCommands(input: {
  readonly thread: ReconcilableThread;
  readonly now: string;
}): ReadonlyArray<AssistantMessageCompleteCommand> {
  return (input.thread.messages ?? [])
    .filter((message) => message.role === "assistant" && message.streaming)
    .map((message) => ({
      type: "thread.message.assistant.complete",
      commandId: CommandId.makeUnsafe(
        `restart-reconcile-message:${input.thread.id}:${message.id}:${input.now}`,
      ),
      threadId: input.thread.id,
      messageId: message.id,
      ...(message.turnId !== null ? { turnId: message.turnId } : {}),
      createdAt: input.now,
    }));
}

export interface RestartOrphanedTask {
  readonly taskId: string;
  readonly toolUseId?: string;
  readonly workflowTaskId?: string;
  readonly turnId: TurnId | null;
}

interface OpenTask {
  startedAt: string;
  turnId: TurnId | null;
  toolUseId?: string;
  workflowTaskId?: string;
}

function taskPayloadRecord(payload: unknown): Record<string, unknown> | null {
  return payload && typeof payload === "object" && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : null;
}

function taskPayloadString(record: Record<string, unknown> | null, key: string) {
  const value = record?.[key];
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

function taskActivityLifecycleRank(kind: string): number {
  if (kind === "task.started") return 0;
  return kind === "task.completed" ? 2 : 1;
}

function compareReconcilableActivities(
  left: NonNullable<ReconcilableThread["activities"]>[number],
  right: NonNullable<ReconcilableThread["activities"]>[number],
): number {
  if (left.sequence !== undefined && right.sequence !== undefined) {
    if (left.sequence !== right.sequence) return left.sequence - right.sequence;
  } else if (left.sequence !== undefined) {
    return 1;
  } else if (right.sequence !== undefined) {
    return -1;
  }
  const createdAtComparison = left.createdAt.localeCompare(right.createdAt);
  if (createdAtComparison !== 0) return createdAtComparison;
  const rankComparison =
    taskActivityLifecycleRank(left.kind) - taskActivityLifecycleRank(right.kind);
  if (rankComparison !== 0) return rankComparison;
  return String(left.id).localeCompare(String(right.id));
}

function mergeActivitiesWithFullTaskHistory(
  detailActivities: NonNullable<ReconcilableThread["activities"]>,
  fullTaskActivities: NonNullable<ReconcilableThread["activities"]>,
): NonNullable<ReconcilableThread["activities"]> {
  if (fullTaskActivities.length === 0) {
    return detailActivities;
  }
  const seenIds = new Set(detailActivities.map((activity) => activity.id));
  const missing = fullTaskActivities.filter((activity) => !seenIds.has(activity.id));
  if (missing.length === 0) {
    return detailActivities;
  }
  return [...detailActivities, ...missing].toSorted(compareReconcilableActivities);
}

/** Runtimes live in-process, so tasks started before this process cannot still run; mirrors the client's open and close rules. */
export function findRestartOrphanedTasks(
  activities: NonNullable<ReconcilableThread["activities"]>,
  startedBefore: string,
): ReadonlyArray<RestartOrphanedTask> {
  const open = new Map<string, OpenTask>();
  const openIfUnknown = (taskId: string, activity: (typeof activities)[number]) => {
    if (!open.has(taskId)) {
      open.set(taskId, { startedAt: activity.createdAt, turnId: activity.turnId ?? null });
    }
  };
  for (const activity of activities) {
    const payload = taskPayloadRecord(activity.payload);
    if (activity.kind === "runtime.warning") {
      if (payload?.nativeEventType !== "background_tasks_changed") continue;
      const tasks = taskPayloadRecord(payload.data)?.tasks;
      if (!Array.isArray(tasks)) continue;
      for (const task of tasks) {
        const taskId = taskPayloadString(taskPayloadRecord(task), "task_id");
        if (taskId) openIfUnknown(taskId, activity);
      }
      continue;
    }
    const taskId = taskPayloadString(payload, "taskId");
    if (!taskId) continue;
    switch (activity.kind) {
      case "task.started": {
        const toolUseId = taskPayloadString(payload, "toolUseId");
        const workflowTaskId = taskPayloadString(payload, "workflowTaskId");
        open.set(taskId, {
          startedAt: activity.createdAt,
          turnId: activity.turnId ?? null,
          ...(toolUseId ? { toolUseId } : {}),
          ...(workflowTaskId ? { workflowTaskId } : {}),
        });
        break;
      }
      case "task.completed":
        open.delete(taskId);
        break;
      case "task.updated": {
        const status = taskPayloadString(payload, "status");
        if (
          status === "completed" ||
          status === "failed" ||
          status === "killed" ||
          status === "paused"
        ) {
          open.delete(taskId);
        } else if (payload?.isBackgrounded === true) {
          openIfUnknown(taskId, activity);
        }
        break;
      }
    }
  }
  const orphaned: RestartOrphanedTask[] = [];
  for (const [taskId, task] of open) {
    if (task.startedAt >= startedBefore) continue;
    const { startedAt: _startedAt, ...retired } = task;
    orphaned.push({ taskId, ...retired });
  }
  return orphaned;
}

function planOrphanedTaskCommands(input: {
  readonly thread: ReconcilableThread;
  readonly startedBefore: string;
  readonly now: string;
}): ReadonlyArray<ThreadActivityAppendCommand> {
  const activities = input.thread.activities ?? [];
  // An orchestration counter can be lower than the start's provider sequence and reopen the task; continue the provider sequence.
  let lastProviderSequence: number | undefined;
  for (const activity of activities) {
    if (activity.sequence === undefined || activity.sequenceSource === "orchestration") continue;
    lastProviderSequence = Math.max(lastProviderSequence ?? 0, activity.sequence);
  }
  return findRestartOrphanedTasks(activities, input.startedBefore).map((task, index) => {
    const commandKey = `restart-reconcile-task:${input.thread.id}:${task.taskId}:${input.now}`;
    return {
      type: "thread.activity.append",
      commandId: CommandId.makeUnsafe(commandKey),
      threadId: input.thread.id,
      activity: {
        id: EventId.makeUnsafe(commandKey),
        tone: "info",
        kind: "task.completed",
        summary: "Task stopped",
        payload: {
          taskId: task.taskId,
          status: "stopped",
          ...((input.thread.session?.providerName ?? input.thread.modelSelection?.provider) ===
          "devin"
            ? { awaitingProviderConfirmation: true }
            : {}),
          ...(task.toolUseId ? { toolUseId: task.toolUseId } : {}),
          ...(task.workflowTaskId ? { workflowTaskId: task.workflowTaskId } : {}),
        },
        turnId: task.turnId,
        ...(lastProviderSequence !== undefined
          ? { sequence: lastProviderSequence + 1 + index }
          : {}),
        createdAt: input.now,
      },
      createdAt: input.now,
    };
  });
}

function buildStalePendingRequestCommand(input: {
  readonly threadId: ThreadId;
  readonly now: string;
  readonly requestKind: PendingThreadRequestKind;
  readonly requestId: string;
  readonly lifecycleGeneration?: string;
}): ThreadActivityAppendCommand {
  const commandKey = [
    "restart-reconcile",
    input.threadId,
    input.requestKind,
    input.requestId,
    input.now,
  ].join(":");
  return buildStalePendingRequestSettlementCommand({
    threadId: input.threadId,
    commandId: CommandId.makeUnsafe(commandKey),
    requestKind: input.requestKind,
    requestId: input.requestId,
    ...(input.lifecycleGeneration !== undefined
      ? { lifecycleGeneration: input.lifecycleGeneration }
      : {}),
    now: input.now,
  });
}

export function planRestartTurnReconciliation(input: {
  readonly threads: ReadonlyArray<ReconcilableThread>;
  readonly pendingInteractions?: ReadonlyArray<ReconcilablePendingInteraction>;
  readonly now: string;
  readonly retireTasksStartedBefore?: string;
}): ReadonlyArray<RestartReconciliationCommand> {
  const pendingInteractions = input.pendingInteractions ?? [];
  const pendingByThread = new Map<string, ReconcilablePendingInteraction[]>();
  for (const row of pendingInteractions) {
    const rows = pendingByThread.get(row.threadId) ?? [];
    rows.push(row);
    pendingByThread.set(row.threadId, rows);
  }
  const commands: RestartReconciliationCommand[] = [];
  for (const thread of input.threads) {
    const hasInFlightTurn = threadHasInFlightTurn(thread);
    commands.push(
      ...planStalePendingRequestCommands({
        thread,
        pendingInteractions: pendingByThread.get(thread.id) ?? [],
        now: input.now,
      }),
    );
    const staleCheckpointRevertCommand = planStaleCheckpointRevertCommand({
      thread,
      now: input.now,
    });
    if (staleCheckpointRevertCommand !== null) {
      commands.push(staleCheckpointRevertCommand);
    }
    if (input.retireTasksStartedBefore !== undefined) {
      commands.push(
        ...planOrphanedTaskCommands({
          thread,
          startedBefore: input.retireTasksStartedBefore,
          now: input.now,
        }),
      );
    }
    if (!hasInFlightTurn && !hasDanglingActiveTurn(thread)) {
      continue;
    }
    commands.push(...planStreamingMessageFinalizeCommands({ thread, now: input.now }));
    if (!hasInFlightTurn) {
      commands.push({
        type: "thread.session.set",
        commandId: CommandId.makeUnsafe(`restart-reconcile-active-turn:${thread.id}:${input.now}`),
        threadId: thread.id,
        session: {
          threadId: thread.id,
          status: thread.session?.status ?? "interrupted",
          providerName: thread.session?.providerName ?? null,
          runtimeMode: thread.session?.runtimeMode ?? thread.runtimeMode,
          activeTurnId: null,
          lastError: thread.session?.lastError ?? null,
          updatedAt: input.now,
        },
        createdAt: input.now,
      });
      continue;
    }
    commands.push({
      type: "thread.session.set",
      commandId: CommandId.makeUnsafe(`restart-reconcile:${thread.id}:${input.now}`),
      threadId: thread.id,
      session: {
        threadId: thread.id,
        status: "interrupted",
        providerName: thread.session?.providerName ?? null,
        runtimeMode: thread.session?.runtimeMode ?? thread.runtimeMode,
        activeTurnId: null,
        lastError: null,
        updatedAt: input.now,
      },
      createdAt: input.now,
    });
  }
  return commands;
}

/** Failures are contained so startup never blocks; reuse the engine's model since getCommandReadModel costs about 150ms on this path. */
export const reconcileRestartStuckTurns: Effect.Effect<
  void,
  never,
  | OrchestrationEngineService
  | ProjectionSnapshotQuery
  | ProjectionPendingInteractionRepository
  | ProviderSessionRuntimeRepository
  | ProviderCommandReactor
> = Effect.gen(function* () {
  let failureReported = false;
  const noteFailure = Effect.sync(() => {
    if (failureReported) return;
    failureReported = true;
    reportReliabilityIssue("recovery.restart_reconciliation_failed");
  });
  const providerCommands = yield* ProviderCommandReactor;
  const engine = yield* OrchestrationEngineService;
  const snapshotQuery = yield* ProjectionSnapshotQuery;
  const readModel = yield* engine.getReadModel();

  const pendingInteractions = yield* ProjectionPendingInteractionRepository;
  const unsettled = yield* pendingInteractions.listUnsettled({}).pipe(
    Effect.catchCause((cause) =>
      Effect.logWarning("failed to read restart-orphaned callbacks", { cause }).pipe(
        Effect.tap(() => noteFailure),
        Effect.as([]),
      ),
    ),
  );
  const unsettledByThread = new Map(Object.entries(Arr.groupBy(unsettled, (row) => row.threadId)));
  const runtimeRows = yield* ProviderSessionRuntimeRepository;
  const deadRuntimeThreadIds = new Set(
    (yield* runtimeRows.list({ excludeStopped: true }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("failed to read restart-orphaned provider runtimes", { cause }).pipe(
          Effect.tap(() => noteFailure),
          Effect.as([]),
        ),
      ),
    ))
      .filter((row) => row.status !== "stopped")
      .map((row) => row.threadId),
  );
  const now = new Date().toISOString();
  const processStartedAt = new Date(Date.now() - process.uptime() * 1000).toISOString();
  const readTaskLifecycleActivities = (threadIds: ReadonlyArray<ThreadId>, mode?: "discovery") =>
    snapshotQuery.listTaskLifecycleActivitiesByThreads(threadIds, mode).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("failed to read restart-orphaned task activities", { cause }).pipe(
          Effect.tap(() => noteFailure),
          Effect.as([]),
        ),
      ),
    );
  const threadsNeedingRestartCleanup: Array<(typeof readModel.threads)[number]> = [];
  for (const threads of Arr.chunksOf(readModel.threads, TASK_DISCOVERY_THREAD_BATCH_SIZE)) {
    const taskActivitiesByThread = new Map(
      Object.entries(
        Arr.groupBy(
          yield* readTaskLifecycleActivities(
            threads.map((thread) => thread.id),
            "discovery",
          ),
          (row) => row.threadId,
        ),
      ),
    );
    for (const thread of threads) {
      if (
        needsRestartReconciliation(thread) ||
        threadHasCheckpointRevertInProgress(thread) ||
        thread.hasPendingApprovals ||
        thread.hasPendingUserInput ||
        unsettledByThread.has(thread.id) ||
        deadRuntimeThreadIds.has(thread.id) ||
        (thread.parentThreadId != null && deadRuntimeThreadIds.has(thread.parentThreadId)) ||
        findRestartOrphanedTasks(
          taskActivitiesByThread.get(thread.id) ?? thread.activities ?? [],
          processStartedAt,
        ).length > 0
      ) {
        threadsNeedingRestartCleanup.push(thread);
      }
    }
  }
  if (threadsNeedingRestartCleanup.length === 0) {
    return;
  }

  const reconciled = yield* Effect.forEach(
    threadsNeedingRestartCleanup,
    (thread) =>
      providerCommands
        .withRestartOrphanedThread(
          thread.id,
          Effect.gen(function* () {
            const pendingInteractions = unsettledByThread.get(thread.id);
            const fallback = pendingInteractions ? { ...thread, pendingInteractions } : thread;
            // Normally one lease-held read; if it fails, fall back to independent reads so a malformed old task cannot strand a message or callback.
            const restart = yield* snapshotQuery.getThreadRestartContextById(thread.id).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("retrying restart reconciliation with thread detail", {
                  threadId: thread.id,
                  cause,
                }).pipe(Effect.as(Option.none())),
              ),
            );
            let detailWithFullTasks: ReconcilableThread;
            if (Option.isSome(restart)) {
              detailWithFullTasks = {
                ...restart.value,
                activities: restart.value.activities.toSorted(compareReconcilableActivities),
              };
            } else {
              const detail = yield* snapshotQuery.getThreadDetailById(thread.id).pipe(
                Effect.map((detail) => Option.getOrElse(detail, () => fallback)),
                Effect.catchCause((cause) =>
                  Effect.logWarning(
                    "restart turn reconciliation continuing without thread activities",
                    {
                      threadId: thread.id,
                      cause,
                    },
                  ).pipe(
                    Effect.tap(() => noteFailure),
                    Effect.as(fallback),
                  ),
                ),
              );
              detailWithFullTasks = {
                ...detail,
                activities: mergeActivitiesWithFullTaskHistory(
                  detail.activities ?? [],
                  yield* readTaskLifecycleActivities([thread.id]),
                ),
              };
            }
            const commands = planRestartTurnReconciliation({
              threads: [detailWithFullTasks],
              pendingInteractions: pendingInteractions ?? [],
              now,
              retireTasksStartedBefore: processStartedAt,
            });
            yield* Effect.forEach(
              commands,
              (command) =>
                engine.dispatch(command).pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning("failed to reconcile restart-stuck turn", {
                      threadId: command.threadId,
                      cause,
                    }).pipe(Effect.tap(() => noteFailure)),
                  ),
                ),
              { discard: true },
            );
            return commands.length;
          }),
        )
        .pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("failed to verify restart-orphaned thread ownership", {
              threadId: thread.id,
              cause,
            }).pipe(
              Effect.tap(() => noteFailure),
              Effect.as(Option.none()),
            ),
          ),
          Effect.map(Option.getOrElse(() => 0)),
        ),
    { concurrency: 4 },
  );
  const threadIds = threadsNeedingRestartCleanup.flatMap((thread, index) =>
    reconciled[index] ? [thread.id] : [],
  );
  if (threadIds.length > 0) {
    yield* Effect.logInfo("reconciling restart-stuck turns", {
      commandCount: reconciled.reduce((total, count) => total + count, 0),
      threadCount: threadIds.length,
      threadIds,
    });
  }
});
