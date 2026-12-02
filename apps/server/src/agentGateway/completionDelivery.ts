import { CommandId, EventId, MessageId, ThreadId, TurnId } from "@synara/contracts";
import { Effect, Option } from "effect";
import { threadHasInFlightTurn } from "../orchestration/commandInvariants.ts";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import type { ProjectionTurnRepositoryShape } from "../persistence/Services/ProjectionTurns.ts";
import type { CompletionRepository } from "./completionRepository.ts";
import { gatewayWakeCommandId, gatewayWakeMessageId } from "./gatewayWake.ts";
import { summarizeWaitThreadText } from "./threadSummary.ts";

interface CompletionDeliveryDependencies {
  readonly repository: CompletionRepository;
  readonly snapshotQuery: ProjectionSnapshotQueryShape;
  readonly projectionTurns: ProjectionTurnRepositoryShape;
  readonly orchestrationEngine: OrchestrationEngineShape;
}

/** Re-read durable state on every pass; no in-memory terminal-event ownership. */
export const deliverGatewayCompletions = (dependencies: CompletionDeliveryDependencies) =>
  Effect.gen(function* () {
    const { repository, snapshotQuery, projectionTurns, orchestrationEngine } = dependencies;
    for (const row of yield* repository.pending()) {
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
            : yield* repository.initialFailure(row.childThreadId, row.initialMessageId);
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
          const goalUnsupported = yield* repository.hasGoalHistory(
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
          const error = goalUnsupported
            ? "Completion delivery does not support goals. This is not a goal-completion notification; read the child for its current progress."
            : !child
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
            status: goalUnsupported
              ? "error"
              : child
                ? (turn?.state ?? (failure && failure.status !== "error" ? "interrupted" : "error"))
                : "interrupted",
            provider: child?.modelSelection.provider ?? null,
            model: child?.modelSelection.model ?? null,
            summary: summary.summary,
            summaryTruncated: summary.truncated,
            error: error?.slice(0, 2000) ?? null,
            errorTruncated: (error?.length ?? 0) > 2000,
            readThread: { tool: "synara_read_thread", arguments: { threadId: row.childThreadId } },
          });
          yield* repository.saveResult(row.childThreadId, resultJson);
        }
        const result = JSON.parse(resultJson) as {
          status: string;
          completedAt?: string;
          summary: string | null;
          error: string | null;
        };
        const payload = {
          ...JSON.parse(resultJson),
          detail: `Child: ${row.childThreadId}\n${result.error ?? result.summary ?? "No final response."}\nFull result: synara_read_thread(${row.childThreadId})`,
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
    const wakes = yield* repository.pendingWakes();
    for (const wake of wakes) {
      // Several creation calls in one turn are one piece of delegated work: the creator
      // is resumed once, by the first wave, when every wave of that turn has finished.
      const wave = wakes.filter(
        (entry) => entry.threadId === wake.threadId && entry.callerTurnId === wake.callerTurnId,
      );
      if (wave[0] !== wake) continue;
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
          parent.usageLimitRecoveryCancelledTurnId === wake.sourceTurnId ||
          latestTurn.state === "interrupted" ||
          latestTurn.state === "error" ||
          parent.modelSelection.provider !== wake.provider ||
          parent.modelSelection.instanceId !== (wake.instanceId ?? undefined) ||
          parent.runtimeMode !== wake.runtimeMode
        ) {
          yield* finishWave(waveOperationIds);
          return;
        }
        if (
          wake.siblingsRunning > 0 ||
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
  });
