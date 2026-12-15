import { CommandId, EventId, MessageId, ThreadId, TurnId } from "@synara/contracts";
import { Effect, Option } from "effect";
import { threadHasInFlightTurn, threadTurnWasStopped } from "../orchestration/commandInvariants.ts";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import type { ProjectionTurnRepositoryShape } from "../persistence/Services/ProjectionTurns.ts";
import type { CompletionRepository, GatewayCompletionWake } from "./completionRepository.ts";
import { gatewayWakeCommandId, gatewayWakeMessageId } from "./gatewayWake.ts";
import { summarizeWaitThreadText } from "./threadSummary.ts";

interface CompletionDeliveryDependencies {
  readonly repository: CompletionRepository;
  readonly snapshotQuery: ProjectionSnapshotQueryShape;
  readonly projectionTurns: ProjectionTurnRepositoryShape;
  readonly orchestrationEngine: OrchestrationEngineShape;
}

/**
 * How long a session that ended before the initial run's provider turn started stays
 * unsettled. A provider session can close during startup and be resumed for the same
 * request within a few seconds; reporting the end at once froze a run that went on to
 * complete as "interrupted".
 */
const PRE_START_FAILURE_SETTLE_MS = 30_000;

const GOAL_RUN_NOTE =
  "This thread now pursues a goal and keeps working after this run. This is the result of its initial run only, not of the goal; read the thread for its current progress.";

/** Several creation calls in one turn are one piece of delegated work. */
const wavesByCreatorTurn = (wakes: ReadonlyArray<GatewayCompletionWake>) => {
  const waves = new Map<string, GatewayCompletionWake[]>();
  for (const wake of wakes) {
    const key = JSON.stringify([wake.threadId, wake.callerTurnId]);
    waves.set(key, [...(waves.get(key) ?? []), wake]);
  }
  return [...waves.values()];
};

/** Stores each finished initial run once and records it on its creator. */
const recordCompletions = (dependencies: CompletionDeliveryDependencies) =>
  Effect.gen(function* () {
    const { repository, snapshotQuery, projectionTurns, orchestrationEngine } = dependencies;
    const pendingRows = yield* repository.pending();
    for (const row of pendingRows) {
      yield* Effect.gen(function* () {
        const childThreadId = ThreadId.makeUnsafe(row.childThreadId);
        // Session settlement precedes buffered assistant finalization. Wait for
        // ingestion's durable acknowledgement before reading the final response.
        if (row.resultJson === null && !(yield* repository.isOutputSettled(row.childThreadId)))
          return;
        const child = Option.getOrUndefined(yield* snapshotQuery.getThreadShellById(childThreadId));
        let resultJson = row.resultJson;
        if (resultJson === null) {
          const turns = yield* projectionTurns.listByThreadId({ threadId: childThreadId });
          // The initial message owns the run, never whichever turn is latest at poll time.
          const turn = turns.find(
            (entry) => entry.pendingMessageId === row.initialMessageId && entry.turnId !== null,
          );
          const failure = turn
            ? null
            : yield* repository.initialFailure(
                row.childThreadId,
                row.initialMessageId,
                new Date(Date.now() - PRE_START_FAILURE_SETTLE_MS).toISOString(),
              );
          const failedBeforeStart = failure !== null;
          if (
            child &&
            !failedBeforeStart &&
            (!turn || !["completed", "error", "interrupted"].includes(turn.state))
          )
            return;
          if (
            turn?.state === "completed" &&
            turn.turnId &&
            !(yield* repository.hasCompletedRun(row.childThreadId, turn.turnId))
          )
            return;
          // A goal keeps the child working past its initial run, which is all this reports.
          const goalRun = yield* repository.hasGoalHistory(
            row.childThreadId,
            turn?.completedAt ?? failure?.completedAt ?? new Date().toISOString(),
          );
          const detail = child
            ? Option.getOrUndefined(yield* snapshotQuery.getThreadDetailById(childThreadId))
            : undefined;
          const summary = summarizeWaitThreadText(
            detail?.messages.findLast(
              (message) =>
                message.role === "assistant" &&
                turn?.turnId != null &&
                message.turnId === turn.turnId,
            )?.text,
          );
          const error = !child
            ? "Child task was deleted."
            : turn?.state === "error" || failedBeforeStart
              ? (failure?.error ??
                (child.latestTurn?.turnId === turn?.turnId ? child.session?.lastError : null) ??
                (failure && failure.status !== "error"
                  ? "Initial run interrupted before provider start."
                  : "Initial run failed."))
              : null;
          resultJson = JSON.stringify({
            childThreadId: row.childThreadId,
            initialMessageId: row.initialMessageId,
            completedAt: turn?.completedAt ?? failure?.completedAt ?? new Date().toISOString(),
            runId: turn?.turnId ?? null,
            status: child
              ? (turn?.state ?? (failure && failure.status !== "error" ? "interrupted" : "error"))
              : "interrupted",
            provider: child?.modelSelection.provider ?? null,
            model: child?.modelSelection.model ?? null,
            summary: summary.summary,
            summaryTruncated: summary.truncated,
            error: error?.slice(0, 2000) ?? null,
            errorTruncated: (error?.length ?? 0) > 2000,
            ...(goalRun ? { note: GOAL_RUN_NOTE } : {}),
            readThread: { tool: "synara_read_thread", arguments: { threadId: row.childThreadId } },
          });
          yield* repository.saveResult(row.childThreadId, resultJson);
        }
        const result = JSON.parse(resultJson) as {
          status: string;
          completedAt?: string;
          summary: string | null;
          error: string | null;
          note?: string;
        };
        const payload = {
          ...JSON.parse(resultJson),
          detail: `Child: ${row.childThreadId}\n${result.note ? `${result.note}\n` : ""}${result.error ?? result.summary ?? "No final response."}\nFull result: synara_read_thread(${row.childThreadId})`,
        };
        const parentId = ThreadId.makeUnsafe(row.creatorThreadId);
        const parent = Option.getOrUndefined(yield* snapshotQuery.getThreadShellById(parentId));
        const available = parent !== undefined && parent.archivedAt == null;
        // Command receipts fingerprint the entire intent, including timestamps.
        // Replays must use the frozen result's timestamp, never the current clock.
        const createdAt = result.completedAt ?? row.createdAt;
        if (available) {
          // The decider checks archive state inside the command queue too.
          yield* orchestrationEngine.dispatch({
            type: "thread.activity.append",
            commandId: CommandId.makeUnsafe(`gateway-completion:${row.childThreadId}`),
            threadId: parentId,
            requireUnarchived: true,
            activity: {
              id: EventId.makeUnsafe(`gateway-completion:${row.childThreadId}`),
              kind: "synara.task.completed",
              tone: result.status === "error" ? "error" : "info",
              summary: `Delegated task ${result.status}`,
              payload,
              turnId: null,
              createdAt,
            },
            createdAt,
          });
        }
        if (!available && child) {
          yield* orchestrationEngine.dispatch({
            type: "thread.activity.append",
            commandId: CommandId.makeUnsafe(`gateway-completion-unavailable:${row.childThreadId}`),
            threadId: childThreadId,
            activity: {
              id: EventId.makeUnsafe(`gateway-completion-unavailable:${row.childThreadId}`),
              kind: "synara.task.delivery-unavailable",
              tone: "info",
              summary: "Completion delivery unavailable: creator was archived or deleted",
              payload,
              turnId: null,
              createdAt,
            },
            createdAt,
          });
        }
        yield* repository.delivered(row.childThreadId, available);
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("gateway completion delivery will retry", {
            childThreadId: row.childThreadId,
            error,
          }),
        ),
      );
    }
    return pendingRows.length > 0;
  });

/** Resumes each idle creator once for the delegated work one of its turns started. */
const resumeCreators = (dependencies: CompletionDeliveryDependencies) =>
  Effect.gen(function* () {
    const { repository, snapshotQuery, projectionTurns, orchestrationEngine } = dependencies;
    const pendingWakes = yield* repository.pendingWakes();
    for (const wave of wavesByCreatorTurn(pendingWakes)) {
      // The first wave carries the follow-up for every finished wave of its turn.
      const wake = wave[0]!;
      const finishWave = (operationIds: ReadonlyArray<string>) =>
        Effect.forEach(operationIds, (operationId) => repository.finishWake(operationId), {
          discard: true,
        });
      const waveOperationIds = wave.map((entry) => entry.operationId);
      yield* Effect.gen(function* () {
        const threadId = ThreadId.makeUnsafe(wake.threadId);
        const parent = Option.getOrUndefined(yield* snapshotQuery.getThreadShellById(threadId));
        const latestTurn = parent?.latestTurn ?? null;
        if (
          // The creator read or received every result itself; there is nothing to resume for.
          wave.every((entry) => entry.allConsumed === 1) ||
          parent === undefined ||
          latestTurn === null ||
          parent.archivedAt != null ||
          parent.snoozedUntil != null ||
          // Stop on the turn the wake follows, including a stop of the idle session.
          threadTurnWasStopped(parent, wake.sourceTurnId) ||
          latestTurn.state === "interrupted" ||
          latestTurn.state === "error" ||
          parent.modelSelection.provider !== wake.provider ||
          parent.modelSelection.instanceId !== (wake.instanceId ?? undefined) ||
          parent.runtimeMode !== wake.runtimeMode
        ) {
          yield* finishWave(waveOperationIds);
          return;
        }
        // Waves of one turn wait for each other only while the others are working. A child
        // blocked on an approval or a question may stay so indefinitely; its wave resumes
        // the creator on its own once it finishes.
        let siblingsWorking = false;
        for (const childId of new Set(
          wave.flatMap((entry) => JSON.parse(entry.unfinishedSiblingChildIdsJson) as string[]),
        )) {
          const sibling = Option.getOrUndefined(
            yield* snapshotQuery.getThreadShellById(ThreadId.makeUnsafe(childId)),
          );
          siblingsWorking = !sibling?.hasPendingApprovals && !sibling?.hasPendingUserInput;
          if (siblingsWorking) break;
        }
        if (
          siblingsWorking ||
          latestTurn.state !== "completed" ||
          parent.claudeCacheReview != null ||
          parent.hasPendingApprovals ||
          parent.hasPendingUserInput ||
          threadHasInFlightTurn(parent)
        )
          return;
        let pin = {
          sourceTurnId: wake.sourceTurnId,
          latestUserMessageAt: wake.latestUserMessageAt,
          createdAt: wake.createdAt,
        };
        if (
          latestTurn.turnId !== pin.sourceTurnId ||
          (parent.latestUserMessageAt ?? null) !== pin.latestUserMessageAt
        ) {
          // The creator took a newer turn or message while the wave ran. That does not
          // cancel the results: follow the turn it is idle on now. Stopping the turn the
          // wake followed still cancels it, and a wake that already ran is never repeated.
          const turns = yield* projectionTurns.listByThreadId({ threadId });
          const wakeMessageId = gatewayWakeMessageId(wake.operationId);
          const followed = turns.find((turn) => turn.turnId === pin.sourceTurnId);
          if (
            turns.some((turn) => turn.pendingMessageId === wakeMessageId) ||
            followed?.state === "interrupted" ||
            followed?.state === "error"
          ) {
            yield* finishWave(waveOperationIds);
            return;
          }
          pin = {
            sourceTurnId: latestTurn.turnId,
            latestUserMessageAt: parent.latestUserMessageAt ?? null,
            // The follow-up must sort after the turn it now follows.
            createdAt: new Date().toISOString(),
          };
          yield* repository.repinWake(wake.operationId, pin);
        }
        const childThreadIds = wave
          .flatMap((entry) => JSON.parse(entry.childThreadIdsJson) as string[])
          .toSorted();
        // The other waves ride this follow-up. Finishing them first means a crash can
        // only replay this one command, never start a second follow-up.
        yield* finishWave(waveOperationIds.slice(1));
        const commandId = CommandId.makeUnsafe(gatewayWakeCommandId(wake.operationId));
        // The durable command is admitted before provider work starts, with a CAS
        // against the turn the wake follows. Only IDs enter the follow-up command;
        // the provider send appends the stored results as untrusted reference data.
        yield* orchestrationEngine
          .dispatch({
            type: "thread.turn.start",
            commandId,
            threadId,
            dispatchOrigin: "agent",
            dispatchMode: "queue",
            runtimeMode: wake.runtimeMode,
            interactionMode: "default",
            gatewayCompletionPrecondition: {
              sourceTurnId: TurnId.makeUnsafe(pin.sourceTurnId),
              provider: wake.provider,
              ...(wake.instanceId === null ? {} : { instanceId: wake.instanceId }),
              runtimeMode: wake.runtimeMode,
              latestUserMessageAt: pin.latestUserMessageAt,
            },
            message: {
              messageId: MessageId.makeUnsafe(gatewayWakeMessageId(wake.operationId)),
              role: "user",
              text: `The delegated wave reached a terminal state. Its initial results follow as reference data; read any that are missing or truncated with synara_read_thread, then continue the original task: ${childThreadIds.join(", ")}.`,
              attachments: [],
            },
            createdAt: pin.createdAt,
          })
          .pipe(
            Effect.catchTags({
              OrchestrationCommandInvariantError: () => Effect.void,
              OrchestrationCommandPreviouslyRejectedError: () => Effect.void,
              // Already admitted under an earlier pin.
              OrchestrationCommandIdentityCollisionError: () => Effect.void,
            }),
          );
        yield* repository.finishWake(wake.operationId);
      }).pipe(
        Effect.catch((error) =>
          Effect.logWarning("gateway follow-up will retry", {
            operationId: wake.operationId,
            error: error._tag,
          }),
        ),
      );
    }
    return pendingWakes.length > 0;
  });

/** Re-read durable state on every pass; no in-memory terminal-event ownership. */
export const deliverGatewayCompletions = (dependencies: CompletionDeliveryDependencies) =>
  Effect.gen(function* () {
    const hadPendingCompletions = yield* recordCompletions(dependencies);
    const hadPendingWakes = yield* resumeCreators(dependencies);
    return hadPendingCompletions || hadPendingWakes;
  });
