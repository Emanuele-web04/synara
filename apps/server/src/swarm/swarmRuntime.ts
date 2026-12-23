import {
  CommandId,
  isSwarmTaskTerminal,
  MessageId,
  type OrchestrationCommand,
  type OrchestrationThreadShell,
  type ProviderKind,
  type ServerProviderUsageSnapshot,
  type SwarmId,
  type SwarmRecord,
  type SwarmTaskRecord,
  type SwarmUsageHold,
  ThreadId,
} from "@synara/contracts";
import {
  canSessionAnswerPendingRequests,
  threadHasInFlightTurn,
} from "@synara/shared/groupThreadState";
import { Clock, Effect, Option, type Scope } from "effect";

import type { makeCreateThreadsHandler } from "../agentGateway/creationCoordinator";
import { parseRecoverableCreationPlan } from "../agentGateway/operationPlan";
import {
  isTerminalAgentGatewayOperationStatus,
  type AgentGatewayOperationRepositoryShape,
} from "../agentGateway/Services/AgentGatewayOperationRepository";
import { summarizeWaitThreadText } from "../agentGateway/threadSummary";
import { errorText } from "../agentGateway/toolInput";
import { GatewayToolError } from "../agentGateway/toolRuntime";
import type { GitCoreShape } from "../git/Services/GitCore";
import type { OrchestrationCommandReceiptRepositoryShape } from "../persistence/Services/OrchestrationCommandReceipts";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery";
import {
  SwarmRepositoryError,
  type SwarmRepositoryShape,
} from "../persistence/Services/SwarmRepository";
import { isServerSwarmsEnabled } from "./swarmGate";
import {
  renderSwarmVerifierPrompt,
  renderSwarmWakeMessage,
  renderSwarmWorkerPrompt,
} from "./swarmPrompts";
import { readAccountUsage, usageAccountKey, usageHoldFor } from "./usageGuard";

/** Usage limits, quit-resume and provider restarts revive a failed turn within this window. */
export const TURN_FAILURE_SETTLE_MS = 60_000;
export const NEVER_STARTED_MS = 10 * 60_000;
const USAGE_READ_INTERVAL_MS = 60_000;
export const WAKE_RETRY_MS = 60_000;
const MAX_START_ATTEMPTS = 2;

const isVerifying = (task: SwarmTaskRecord) =>
  task.state === "verifying" || task.verifierThreadId !== null;

export type ThreadObservation =
  | { readonly kind: "working" }
  | { readonly kind: "waiting" }
  | { readonly kind: "done" | "failed"; readonly summary: string | null };

export interface SwarmRuntimeDependencies {
  readonly repository: SwarmRepositoryShape;
  readonly snapshotQuery: Pick<
    ProjectionSnapshotQueryShape,
    "getThreadShellById" | "getThreadDetailById" | "getProjectShellById"
  >;
  readonly orchestrationEngine: Pick<OrchestrationEngineShape, "dispatch">;
  readonly commandReceipts:
    | Pick<OrchestrationCommandReceiptRepositoryShape, "getByCommandId">
    | undefined;
  readonly operations: Pick<AgentGatewayOperationRepositoryShape, "getByScope">;
  readonly isOutputSettled: (threadId: ThreadId) => Effect.Effect<boolean, unknown>;
  readonly git: Pick<GitCoreShape, "readBranchContext">;
  readonly createThreads: Effect.Success<ReturnType<typeof makeCreateThreadsHandler>>;
  readonly readUsage: (
    provider: ProviderKind,
  ) => Effect.Effect<readonly ServerProviderUsageSnapshot[], unknown>;
  readonly pruneArchivedWorktrees: Effect.Effect<void>;
}

export const makeSwarmRuntime = Effect.fn(function* (dependencies: SwarmRuntimeDependencies) {
  const { repository, snapshotQuery, orchestrationEngine } = dependencies;
  const scope: Scope.Scope = yield* Effect.scope;
  const runtimeStartedAtMs = yield* Clock.currentTimeMillis;
  const launching = new Set<string>();
  const wakeRetryAt = new Map<SwarmId, number>();
  const haltRequests = new Map<string, number | "sent">();
  const usageReads = new Map<
    ProviderKind,
    { readonly atMs: number; readonly snapshots: readonly ServerProviderUsageSnapshot[] }
  >();

  const threadShell = (threadId: ThreadId) =>
    snapshotQuery.getThreadShellById(threadId).pipe(Effect.map(Option.getOrNull));

  const launch = <E>(taskId: string, run: Effect.Effect<void, E>) =>
    Effect.suspend(() => {
      if (launching.has(taskId)) return Effect.void;
      launching.add(taskId);
      return run.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("swarm worker launch will retry", { taskId, cause }),
        ),
        Effect.ensuring(Effect.sync(() => launching.delete(taskId))),
        Effect.forkIn(scope),
        Effect.asVoid,
      );
    });

  const usageFor = (provider: ProviderKind) =>
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const cached = usageReads.get(provider);
      if (cached && nowMs - cached.atMs < USAGE_READ_INTERVAL_MS) return cached.snapshots;
      const snapshots = yield* dependencies.readUsage(provider).pipe(
        Effect.catch((error) =>
          Effect.logWarning("swarm usage read failed", { provider, error }).pipe(
            Effect.as([
              {
                provider,
                updatedAt: new Date(nowMs).toISOString(),
                limits: [],
                usageLines: [],
                source: "live-usage",
                status: "error" as const,
              },
            ]),
          ),
        ),
      );
      usageReads.set(provider, { atMs: nowMs, snapshots });
      return snapshots;
    });

  const holdFor = (
    swarm: Pick<SwarmRecord, "limits" | "unmeteredProviders">,
    account: SwarmTaskRecord["target"],
  ) =>
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      return usageHoldFor({
        account,
        reading: readAccountUsage(yield* usageFor(account.provider), account, nowMs),
        stopPercent: swarm.limits.usageStopPercent,
        unmeteredProviders: swarm.unmeteredProviders,
      });
    });

  /** Providers whose usage cannot be read now, so the plan card can say the stop does not cover them. */
  const unmeteredProviders = (accounts: readonly SwarmTaskRecord["target"][]) =>
    Effect.gen(function* () {
      const nowMs = yield* Clock.currentTimeMillis;
      const unmetered = new Set<ProviderKind>();
      for (const account of accounts) {
        const reading = readAccountUsage(yield* usageFor(account.provider), account, nowMs);
        if (reading.kind !== "metered") unmetered.add(account.provider);
      }
      return [...unmetered];
    });

  const quietFor = (since: string) =>
    Clock.currentTimeMillis.pipe(
      Effect.map((nowMs) => nowMs - Math.max(Date.parse(since), runtimeStartedAtMs)),
    );
  const hasSessionEnded = (shell: OrchestrationThreadShell) =>
    shell.session !== null && ["error", "stopped", "interrupted"].includes(shell.session.status);

  const hasBackgroundWork = (shell: OrchestrationThreadShell) =>
    (shell.pendingBackgroundTaskCount ?? 0) > 0;

  const observe = (
    threadId: ThreadId,
    hasReported: boolean,
  ): Effect.Effect<ThreadObservation, unknown> =>
    Effect.gen(function* () {
      const shell = yield* threadShell(threadId);
      if (!shell) return { kind: "failed", summary: "The chat for this task was deleted." };
      if (
        (shell.hasPendingApprovals || shell.hasPendingUserInput) &&
        canSessionAnswerPendingRequests(shell.session)
      ) {
        return { kind: "waiting" };
      }
      if (
        shell.usageLimitRecovery != null ||
        threadHasInFlightTurn(shell) ||
        // A dev server left running never ends by itself, so a reported result does not wait for it.
        (hasBackgroundWork(shell) && !(hasReported && shell.latestTurn?.state === "completed"))
      ) {
        return { kind: "working" };
      }
      const turn = shell.latestTurn;
      if (!turn) {
        if (
          hasSessionEnded(shell) &&
          (yield* quietFor(shell.updatedAt)) >= TURN_FAILURE_SETTLE_MS
        ) {
          return {
            kind: "failed",
            summary: shell.session?.lastError ?? "The task ended before it started.",
          };
        }
        return (yield* quietFor(shell.createdAt)) >= NEVER_STARTED_MS
          ? { kind: "failed", summary: "The task never started." }
          : { kind: "working" };
      }
      if (turn.state === "completed") {
        // The session settles before its buffered final message is written.
        if (!(yield* dependencies.isOutputSettled(threadId))) return { kind: "working" };
        const detail = Option.getOrNull(yield* snapshotQuery.getThreadDetailById(threadId));
        const reply = detail?.messages.findLast(
          (message) => message.role === "assistant" && message.turnId === turn.turnId,
        );
        return { kind: "done", summary: summarizeWaitThreadText(reply?.text).summary };
      }
      if ((yield* quietFor(turn.completedAt ?? shell.updatedAt)) < TURN_FAILURE_SETTLE_MS) {
        return { kind: "working" };
      }
      return {
        kind: "failed",
        summary:
          turn.state === "interrupted"
            ? "The task was interrupted."
            : (shell.session?.lastError ?? "The task failed."),
      };
    });

  const requestHalt = (
    command: Extract<
      OrchestrationCommand,
      { type: "thread.turn.interrupt" | "thread.usage-limit.cancel" | "thread.session.stop" }
    >,
  ) =>
    Effect.gen(function* () {
      const key = command.commandId;
      const attempt = haltRequests.get(key) ?? 0;
      if (attempt === "sent") return;
      // Replay the same retry IDs after restart so accepted stops are never sent twice.
      const commandId = attempt === 0 ? key : CommandId.makeUnsafe(`${key}:retry:${attempt}`);
      const accepted = yield* orchestrationEngine.dispatch({ ...command, commandId }).pipe(
        Effect.as(true),
        Effect.catchTags({
          OrchestrationCommandInvariantError: () => Effect.succeed(false),
          OrchestrationCommandPreviouslyRejectedError: () => Effect.succeed(false),
          OrchestrationCommandIdentityCollisionError: (error) =>
            Effect.gen(function* () {
              if (!dependencies.commandReceipts) return yield* Effect.fail(error);
              const receipt = yield* dependencies.commandReceipts.getByCommandId({ commandId });
              if (Option.isNone(receipt)) return yield* Effect.fail(error);
              return receipt.value.status === "accepted";
            }),
        }),
      );
      if (!accepted) {
        haltRequests.set(key, attempt + 1);
        return;
      }
      haltRequests.set(key, "sent");
    });

  /** Interrupting a turn leaves background commands and subagents running; only ending the session stops them. */
  const stopSession = (task: SwarmTaskRecord, shell: OrchestrationThreadShell) =>
    requestHalt({
      type: "thread.session.stop",
      commandId: CommandId.makeUnsafe(
        `swarm:${task.id}:end-session:${shell.id}:${shell.latestTurn?.turnId ?? "first-turn"}`,
      ),
      threadId: shell.id,
      createdAt: new Date().toISOString(),
    });

  /** Whether background work is still there, so the caller keeps the slot until the stop is confirmed. */
  const endBackgroundWork = (task: SwarmTaskRecord, threadId: ThreadId) =>
    Effect.gen(function* () {
      const shell = yield* threadShell(threadId);
      if (!shell || !hasBackgroundWork(shell)) return false;
      yield* stopSession(task, shell);
      return true;
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("swarm background work could not be stopped and will be retried", {
          threadId,
          error,
        }).pipe(Effect.as(true)),
      ),
    );

  const finishTask = (
    taskId: string,
    result: Pick<SwarmTaskRecord, "state" | "verdict"> & { readonly summary: string | null },
    isCurrent: (current: SwarmTaskRecord) => boolean = () => true,
  ) =>
    repository.updateTask(taskId, (current) =>
      isSwarmTaskTerminal(current) || !isCurrent(current)
        ? null
        : {
            ...current,
            state: result.state,
            verdict: result.verdict,
            resultSummary: result.summary?.slice(0, 4_000) ?? null,
            slotHeld: false,
          },
    );

  const createSwarmThread = (input: {
    readonly swarm: SwarmRecord;
    readonly task: SwarmTaskRecord;
    readonly coordinator: OrchestrationThreadShell;
    readonly role: "worker" | "verifier";
    readonly title: string;
    readonly prompt: string;
    readonly target: SwarmTaskRecord["target"];
    readonly environment: "local" | "worktree";
    readonly sourceCheckout?: string | undefined;
  }) =>
    Effect.gen(function* () {
      const { swarm, task, role } = input;
      const isWorker = role === "worker";
      const attempt = isWorker ? task.attempt : task.verifierAttempt;
      const workItemId = `${task.id}:${role}:${attempt}`;
      const awaitsThread = (current: SwarmTaskRecord) =>
        isWorker
          ? current.state === "starting" && current.workerThreadId === null
          : current.state === "verifying" && current.verifierThreadId === null;
      const startFailed = (reason: string, canRetry: boolean) =>
        Effect.gen(function* () {
          if (canRetry && attempt + 1 < MAX_START_ATTEMPTS) {
            yield* repository.updateTask(task.id, (current) =>
              awaitsThread(current)
                ? isWorker
                  ? { ...current, attempt: attempt + 1 }
                  : { ...current, verifierAttempt: attempt + 1 }
                : null,
            );
            return;
          }
          yield* finishTask(
            task.id,
            isWorker
              ? { state: "failed", verdict: null, summary: reason }
              : {
                  state: "completed",
                  verdict: "inconclusive",
                  summary: `${task.resultSummary ?? ""}\n\nNot verified: ${reason}`.trim(),
                },
            awaitsThread,
          );
        });
      // The pass may hold a task read before an earlier launch recorded its thread.
      const latest = yield* repository.getTask(task.id);
      if (!latest || !awaitsThread(latest)) return;
      const openOperation = dependencies.operations
        .getByScope({
          callerThreadId: swarm.threadId,
          callerTurnId: `swarm-work:${workItemId}`,
          operationKind: "create_threads",
        })
        .pipe(
          Effect.map((operation) =>
            operation && !isTerminalAgentGatewayOperationStatus(operation.status)
              ? operation
              : null,
          ),
        );
      const operation = yield* openOperation;
      if (operation) {
        // Startup recovery has already run, so an operation still open here never settles in this process.
        const planned = yield* Effect.try({
          try: () => parseRecoverableCreationPlan(operation.planJson, operation.operationId),
          catch: (error) => error,
        });
        const leftovers = yield* Effect.forEach(planned, (entry) =>
          threadShell(ThreadId.makeUnsafe(entry.ids.threadId)),
        );
        yield* startFailed(
          "Synara stopped while creating this chat and could not clean it up.",
          leftovers.every((shell) => shell === null),
        );
        return;
      }
      const result = yield* dependencies.createThreads(
        {
          requestId: workItemId,
          threads: [
            {
              prompt: input.prompt,
              title: input.title,
              target: input.target,
              projectId: swarm.projectId,
              environment: input.environment,
            },
          ],
        },
        {
          kind: "swarm-work",
          callerThreadId: swarm.threadId,
          workItemId,
          sourceTurnId: null,
          inheritedRuntimeMode: input.coordinator.runtimeMode,
          sourceCheckout: input.sourceCheckout,
          assertAuthority: () =>
            Effect.gen(function* () {
              const [currentSwarm, currentTask] = [
                yield* repository.get(swarm.id),
                yield* repository.getTask(task.id),
              ];
              if (
                currentSwarm?.status !== "running" ||
                !currentTask ||
                !awaitsThread(currentTask)
              ) {
                return yield* Effect.fail(new Error("The swarm no longer needs this thread."));
              }
            }).pipe(
              Effect.mapError((error) => new GatewayToolError("swarm_inactive", errorText(error))),
            ),
          recordWorker: (threadId, baseRef) =>
            repository
              .updateTask(task.id, (current) =>
                awaitsThread(current)
                  ? isWorker
                    ? { ...current, workerThreadId: threadId, baseRef, state: "working" }
                    : { ...current, verifierThreadId: threadId }
                  : null,
              )
              .pipe(
                Effect.flatMap((saved) =>
                  (isWorker ? saved.workerThreadId : saved.verifierThreadId) === threadId
                    ? Effect.void
                    : Effect.fail(
                        new SwarmRepositoryError({
                          message: "The swarm no longer needs this thread.",
                          code: "conflict",
                        }),
                      ),
                ),
              ),
        },
      );
      if (!result.isError || (yield* openOperation)) return;
      const content = result.content.find((entry) => entry.type === "text");
      yield* startFailed(
        content?.type === "text" ? content.text : "The thread could not be created.",
        true,
      );
    });

  const startWorker = (
    swarm: SwarmRecord,
    task: SwarmTaskRecord,
    coordinator: OrchestrationThreadShell,
  ) =>
    launch(
      task.id,
      Effect.gen(function* () {
        const project = Option.getOrNull(yield* snapshotQuery.getProjectShellById(swarm.projectId));
        const isRepo =
          project !== null &&
          (yield* dependencies.git.readBranchContext(project.workspaceRoot)).isRepo;
        yield* createSwarmThread({
          swarm,
          task,
          coordinator,
          role: "worker",
          title: task.title,
          prompt: renderSwarmWorkerPrompt(swarm, task),
          target: task.target,
          environment: isRepo ? "worktree" : "local",
        });
      }),
    );

  const verifiersFor = (swarm: SwarmRecord, task: SwarmTaskRecord) =>
    swarm.verifierTargets.filter((target) => target.provider !== task.target.provider);

  const startVerifier = (
    swarm: SwarmRecord,
    task: SwarmTaskRecord,
    coordinator: OrchestrationThreadShell,
    target: SwarmTaskRecord["target"],
  ) =>
    launch(
      task.id,
      Effect.gen(function* () {
        const worker = task.workerThreadId ? yield* threadShell(task.workerThreadId) : null;
        const checkout = worker?.worktreePath ?? undefined;
        yield* createSwarmThread({
          swarm,
          task,
          coordinator,
          role: "verifier",
          title: `Verify: ${task.title}`,
          prompt: renderSwarmVerifierPrompt(task, checkout ? task.baseRef : null),
          target,
          environment: checkout ? "worktree" : "local",
          sourceCheckout: checkout,
        });
      }),
    );

  const archiveVerifier = (task: SwarmTaskRecord) =>
    orchestrationEngine
      .dispatch({
        type: "thread.archive",
        commandId: CommandId.makeUnsafe(`swarm:${task.id}:archive-verifier`),
        threadId: task.verifierThreadId!,
      })
      .pipe(
        Effect.andThen(dependencies.pruneArchivedWorktrees),
        Effect.catch((error) =>
          Effect.logWarning("swarm verifier chat could not be archived", {
            taskId: task.id,
            error,
          }),
        ),
      );

  const advanceVerification = (
    swarm: SwarmRecord,
    task: SwarmTaskRecord,
    coordinator: OrchestrationThreadShell,
  ) =>
    Effect.gen(function* () {
      if (task.verifierThreadId === null) {
        if (launching.has(task.id)) return [];
        const holds: SwarmUsageHold[] = [];
        for (const target of verifiersFor(swarm, task)) {
          const hold = yield* holdFor(swarm, target);
          if (hold) {
            holds.push(hold);
            continue;
          }
          const claimed = task.slotHeld ? task : yield* repository.claim(task.id);
          if (claimed) yield* startVerifier(swarm, claimed, coordinator, target);
          return [];
        }
        if (task.slotHeld) {
          yield* repository.updateTask(task.id, (current) =>
            isSwarmTaskTerminal(current) ? null : { ...current, slotHeld: false },
          );
        }
        return holds;
      }
      const seen = yield* observe(task.verifierThreadId, task.verifierReport !== null);
      if (seen.kind === "working" || seen.kind === "waiting") {
        const state = seen.kind === "waiting" ? "waiting" : "verifying";
        yield* repository.updateTask(task.id, (current) =>
          isSwarmTaskTerminal(current) || current.state === state ? null : { ...current, state },
        );
        return [];
      }
      if (yield* endBackgroundWork(task, task.verifierThreadId)) return [];
      const latest = (yield* repository.getTask(task.id)) ?? task;
      const verdict =
        seen.kind === "done" && latest.verifierReport
          ? latest.verifierReport.outcome
          : "inconclusive";
      const findings = latest.verifierReport?.summary ?? seen.summary ?? "No verdict was reported.";
      yield* finishTask(task.id, {
        state: verdict === "failed" ? "failed" : "completed",
        verdict,
        summary:
          verdict === "passed"
            ? latest.resultSummary
            : `${verdict === "failed" ? "Verification failed" : "Not verified"}: ${findings}`,
      });
      if (verdict === "passed") yield* archiveVerifier(task);
      return [];
    });

  const advanceWorker = (
    swarm: SwarmRecord,
    task: SwarmTaskRecord,
    coordinator: OrchestrationThreadShell,
  ) =>
    Effect.gen(function* () {
      if (task.workerThreadId === null) return yield* startWorker(swarm, task, coordinator);
      const seen = yield* observe(task.workerThreadId, task.workerReport !== null);
      if (seen.kind === "working" || seen.kind === "waiting") {
        const state = seen.kind;
        yield* repository.updateTask(task.id, (current) =>
          isSwarmTaskTerminal(current) || current.state === state ? null : { ...current, state },
        );
        return;
      }
      if (yield* endBackgroundWork(task, task.workerThreadId)) return;
      const report = ((yield* repository.getTask(task.id)) ?? task).workerReport;
      const summary = report?.summary ?? seen.summary;
      if (seen.kind === "failed" || report?.outcome === "failed") {
        yield* finishTask(task.id, {
          state: "failed",
          verdict: null,
          summary: seen.kind === "failed" ? (seen.summary ?? summary) : summary,
        });
        return;
      }
      if (verifiersFor(swarm, task).length === 0) {
        yield* finishTask(task.id, { state: "completed", verdict: null, summary });
        return;
      }
      yield* repository.updateTask(task.id, (current) =>
        isSwarmTaskTerminal(current)
          ? null
          : { ...current, state: "verifying", resultSummary: summary?.slice(0, 4_000) ?? null },
      );
    });

  const settleSwarm = (swarm: SwarmRecord, tasks: readonly SwarmTaskRecord[]) => {
    const createdAt = new Date().toISOString();
    if (tasks.every(isSwarmTaskTerminal)) {
      return repository.updateSwarm(swarm.id, (current) =>
        current.status === "running"
          ? {
              ...current,
              status: "completed",
              usageHolds: [],
              pendingWake: { kind: "finished", attempt: 0, createdAt },
            }
          : null,
      );
    }
    const probes = tasks.filter((task) => task.probe);
    if (swarm.probeCleared || !probes.every(isSwarmTaskTerminal)) return Effect.succeed(swarm);
    const probeFailed = probes.some((task) => task.state !== "completed");
    return repository.updateSwarm(swarm.id, (current) =>
      current.status !== "running"
        ? null
        : probeFailed
          ? {
              ...current,
              status: "paused",
              usageHolds: [],
              pendingWake: { kind: "probe-failed", attempt: 0, createdAt },
            }
          : { ...current, probeCleared: true },
    );
  };

  /** Requests that the chat stop; false once nothing in it is running or about to run. */
  const haltThread = (task: SwarmTaskRecord, threadId: ThreadId) =>
    Effect.gen(function* () {
      const shell = yield* threadShell(threadId);
      if (!shell || shell.archivedAt !== null) return false;
      const recovery = shell.usageLimitRecovery ?? null;
      const isStarting =
        shell.latestTurn === null &&
        !hasSessionEnded(shell) &&
        (yield* quietFor(shell.createdAt)) < NEVER_STARTED_MS;
      const isRunning = threadHasInFlightTurn(shell) || isStarting;
      const createdAt = new Date().toISOString();
      if (recovery) {
        yield* requestHalt({
          type: "thread.usage-limit.cancel",
          commandId: CommandId.makeUnsafe(`swarm:${task.id}:stop:${recovery.id}`),
          threadId,
          recoveryId: recovery.id,
          createdAt,
        });
      }
      if (isRunning) {
        const turnId = shell.session?.activeTurnId ?? shell.latestTurn?.turnId ?? "first-turn";
        yield* requestHalt({
          type: "thread.turn.interrupt",
          commandId: CommandId.makeUnsafe(`swarm:${task.id}:stop:${threadId}:${turnId}`),
          threadId,
          createdAt,
        });
      }
      const isBackgroundBusy = !isRunning && hasBackgroundWork(shell);
      if (isBackgroundBusy) yield* stopSession(task, shell);
      return recovery !== null || isRunning || isBackgroundBusy;
    }).pipe(
      Effect.catch((error) =>
        Effect.logWarning("swarm chat could not be stopped and will be retried", {
          threadId,
          error,
        }).pipe(Effect.as(true)),
      ),
    );

  const releaseStopped = (swarm: SwarmRecord) =>
    Effect.gen(function* () {
      let isBusy = false;
      const idle: SwarmTaskRecord[] = [];
      for (const task of yield* repository.tasks(swarm.id)) {
        if (!task.slotHeld) continue;
        const halted = yield* Effect.forEach(
          [task.workerThreadId, task.verifierThreadId].filter((threadId) => threadId !== null),
          (threadId) => haltThread(task, threadId),
        );
        if (halted.includes(true)) {
          isBusy = true;
          continue;
        }
        idle.push(task);
      }
      if (!isBusy && (yield* threadShell(swarm.threadId)) === null) {
        yield* repository.remove(swarm.id);
        return;
      }
      for (const task of idle) {
        yield* repository.updateTask(task.id, (current) => ({ ...current, slotHeld: false }));
      }
    });

  const stop = (swarmId: SwarmId) =>
    Effect.gen(function* () {
      const swarm = yield* repository.stop(swarmId);
      if (swarm.status === "stopped") {
        yield* releaseStopped(swarm).pipe(
          Effect.catch((error) =>
            Effect.logWarning("swarm workers could not all be stopped; will retry", {
              swarmId,
              error,
            }),
          ),
        );
      }
      return swarm;
    });

  const deliverWake = (swarm: SwarmRecord, coordinator: OrchestrationThreadShell) =>
    Effect.gen(function* () {
      const wake = swarm.pendingWake;
      if (
        !wake ||
        coordinator.hasPendingApprovals ||
        coordinator.hasPendingUserInput ||
        coordinator.claudeCacheReview != null ||
        coordinator.usageLimitRecovery != null
      ) {
        return;
      }
      const nowMs = yield* Clock.currentTimeMillis;
      if (nowMs < (wakeRetryAt.get(swarm.id) ?? 0)) return;
      const commandId = `swarm:${swarm.id}:${wake.kind}:${wake.attempt}`;
      const text = renderSwarmWakeMessage(swarm, yield* repository.tasks(swarm.id), wake.kind);
      const isDelivered = yield* orchestrationEngine
        .dispatch({
          type: "thread.turn.start",
          commandId: CommandId.makeUnsafe(commandId),
          threadId: swarm.threadId,
          dispatchOrigin: "agent",
          dispatchMode: "queue",
          runtimeMode: coordinator.runtimeMode,
          interactionMode: coordinator.interactionMode,
          message: {
            messageId: MessageId.makeUnsafe(`${commandId}:message`),
            role: "user",
            text,
            attachments: [],
          },
          createdAt: wake.createdAt,
        })
        .pipe(
          Effect.as(true),
          Effect.catchTags({
            // The ID was accepted before a crash; only the message built now differs.
            OrchestrationCommandIdentityCollisionError: () => Effect.succeed(true),
            // A rejection is stored against its command ID, so another try needs a new one.
            OrchestrationCommandInvariantError: () => Effect.succeed(false),
            OrchestrationCommandPreviouslyRejectedError: () => Effect.succeed(false),
          }),
        );
      if (!isDelivered) wakeRetryAt.set(swarm.id, nowMs + WAKE_RETRY_MS);
      yield* repository.updateSwarm(swarm.id, (current) =>
        current.pendingWake
          ? {
              ...current,
              pendingWake: isDelivered ? null : { ...wake, attempt: wake.attempt + 1 },
            }
          : null,
      );
    });

  const advance = (initial: SwarmRecord) =>
    Effect.gen(function* () {
      if (initial.status === "stopped") return yield* releaseStopped(initial);
      const coordinator = yield* threadShell(initial.threadId);
      if (!coordinator || coordinator.archivedAt != null) {
        const isIdle = (yield* repository.tasks(initial.id)).every((task) => !task.slotHeld);
        if (!coordinator && isIdle) return yield* repository.remove(initial.id);
        return yield* stop(initial.id);
      }
      let swarm = initial;
      if (swarm.status === "running") {
        const holds = new Map<string, SwarmUsageHold>();
        for (const task of yield* repository.tasks(swarm.id)) {
          if (task.state === "queued" || isSwarmTaskTerminal(task)) continue;
          if (isVerifying(task)) {
            for (const hold of yield* advanceVerification(swarm, task, coordinator)) {
              holds.set(usageAccountKey(hold), hold);
            }
          } else {
            yield* advanceWorker(swarm, task, coordinator);
          }
        }
        const tasks = yield* repository.tasks(swarm.id);
        swarm = yield* settleSwarm(swarm, tasks);
        if (swarm.status === "running") {
          for (const task of tasks) {
            if (task.state !== "queued" || (!swarm.probeCleared && !task.probe)) continue;
            const hold =
              holds.get(usageAccountKey(task.target)) ?? (yield* holdFor(swarm, task.target));
            if (hold) {
              holds.set(usageAccountKey(hold), hold);
              continue;
            }
            const claimed = yield* repository.claim(task.id);
            if (!claimed) break;
            yield* startWorker(swarm, claimed, coordinator);
          }
          const usageHolds = [...holds.values()];
          swarm = yield* repository.updateSwarm(swarm.id, (current) =>
            current.status !== "running" ||
            JSON.stringify(current.usageHolds) === JSON.stringify(usageHolds)
              ? null
              : { ...current, usageHolds },
          );
        }
      }
      yield* deliverWake(swarm, coordinator);
    });

  /** Returns whether live swarms remain, so the scan loop can go idle. */
  const pass = Effect.gen(function* () {
    if (!isServerSwarmsEnabled()) return false;
    const live = yield* repository.listLive();
    for (const swarm of live) {
      yield* advance(swarm).pipe(
        Effect.catch((error) =>
          Effect.logWarning("swarm pass failed and will retry", { swarmId: swarm.id, error }),
        ),
      );
    }
    return live.length > 0;
  }).pipe(
    Effect.catch((error) =>
      Effect.logWarning("swarm scan failed", { error }).pipe(Effect.as(true)),
    ),
  );

  return { pass, stop, unmeteredProviders };
});

export type SwarmRuntime = Effect.Success<ReturnType<typeof makeSwarmRuntime>>;
