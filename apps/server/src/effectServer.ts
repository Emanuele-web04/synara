import { remoteConnectionsUnavailableReason } from "./remoteFeaturePolicy";
import { ProjectionPendingInteractionRepositoryLive } from "./persistence/Layers/ProjectionPendingInteractions";
import { ProjectionTurnRepositoryLive } from "./persistence/Layers/ProjectionTurns";
import { ProviderSessionRuntimeRepositoryLive } from "./persistence/Layers/ProviderSessionRuntime";
import http from "node:http";

import type { ServerSettingsError } from "@synara/contracts";
import {
  Cause,
  Clock,
  Effect,
  Exit,
  FileSystem,
  Layer,
  Path,
  Schema,
  Scope,
  ServiceMap,
} from "effect";
import { HttpRouter } from "effect/unstable/http";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { agentGatewayRouteLayer } from "./agentGateway/httpRoute";
import { AgentGatewayCredentials } from "./agentGateway/Services/AgentGatewayCredentials";
import { AutomationRunReactor } from "./automation/Services/AutomationRunReactor";
import { AutomationScheduler } from "./automation/Services/AutomationScheduler";
import { AutomationService } from "./automation/Services/AutomationService";
import { TodoService } from "./todo/Services/TodoService";
import {
  clearPersistedServerRuntimeState,
  makePersistedServerRuntimeState,
  persistServerRuntimeState,
} from "./serverRuntimeState";
import { remoteAccessPolicyError, ServerConfig } from "./config";
import { resolveListeningPort } from "./startupAccess";
import { patchBunWebSocketCloseEventCompatibility } from "./bunWebSocketCompatibility";
import { makeEffectHttpRouteLayer } from "./http";
import { Keybindings } from "./keybindings";
import {
  ManagedAttachmentCleanup,
  type ManagedAttachmentCleanupShape,
} from "./managedAttachmentCleanup";
import {
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "./orchestration/Services/OrchestrationEngine";
import {
  OrchestrationReactor,
  type OrchestrationReactorShape,
} from "./orchestration/Services/OrchestrationReactor";
import { ProjectionSnapshotQuery } from "./orchestration/Services/ProjectionSnapshotQuery";
import { ProviderCommandReactor } from "./orchestration/Services/ProviderCommandReactor";
import { ProjectionPendingInteractionRepository } from "./persistence/Services/ProjectionPendingInteractions";
import { ThreadDeletionReactor } from "./orchestration/Services/ThreadDeletionReactor";
import { ThreadSnoozeReactor } from "./orchestration/Services/ThreadSnoozeReactor";
import { UsageLimitRecoveryReactor } from "./orchestration/Services/UsageLimitRecoveryReactor";
import {
  claimQuitResumeRecordAtStartup,
  captureCrashResumeRecord,
  persistCrashResumeRecord,
  type QuitResumeRecordRead,
  readPendingQuitResumeRecord,
  resumeQuitInterruptedChats,
} from "./orchestration/quitResume";
import { reconcileRestartStuckTurns } from "./orchestration/startupTurnReconciliation";
import { ProviderSessionReaper } from "./provider/Services/ProviderSessionReaper";
import { ProviderRuntimeReconciler } from "./provider/Services/ProviderRuntimeReconciler";
import { ProviderService, type ProviderServiceShape } from "./provider/Services/ProviderService";
import { ServerLifecycleEvents } from "./serverLifecycleEvents";
import { ServerRuntimeStartup } from "./serverRuntimeStartup";
import { KeepAwakeService } from "./keepAwake";
import { ServerSettingsService } from "./serverSettings";
import { makeServerReadiness } from "./server/readiness";
import { makeServerShutdownController, type ServerShutdownController } from "./serverShutdown";
import { makeBoundedNodeHttpServer } from "./nodeHttpServer";
import { websocketRpcRouteLayer } from "./wsRpc";
import { recoverGitHandoffOperations } from "./gitHandoffOperations";
import { externalMcpRouteLayer } from "./externalMcp/httpRoute";
import { hostRemoteWebSocketRouteLayer } from "./remoteSessions";
import { hostConnectionRouteLayer } from "./hostConnections/httpRoute";
import { ExternalMcpGateway } from "./externalMcp/Services/ExternalMcpGateway";
import { ExternalMcpService } from "./externalMcp/Services/ExternalMcpService";
import { mcpConnectorsRouteLayer } from "./mcpConnectors/httpRoute";
import { McpConnectors } from "./mcpConnectors/Services/McpConnectors";

export interface ServerShape {
  readonly start: Effect.Effect<
    http.Server,
    ServerLifecycleError | ServerSettingsError,
    | Scope.Scope
    | ServerConfig
    | AgentGatewayCredentials
    | ExternalMcpGateway
    | ExternalMcpService
    | McpConnectors
    | FileSystem.FileSystem
    | Path.Path
    | Keybindings
    | KeepAwakeService
    | ManagedAttachmentCleanup
    | AutomationRunReactor
    | AutomationScheduler
    | AutomationService
    | TodoService
    | ServerLifecycleEvents
    | OrchestrationEngineService
    | OrchestrationReactor
    | ProjectionPendingInteractionRepository
    | ProjectionSnapshotQuery
    | ProviderCommandReactor
    | ProviderSessionReaper
    | ProviderRuntimeReconciler
    | ProviderService
    | ServerRuntimeStartup
    | ServerSettingsService
    | ThreadDeletionReactor
    | ThreadSnoozeReactor
    | UsageLimitRecoveryReactor
    | SqlClient.SqlClient
  >;
  readonly stopSignal: Effect.Effect<void, never>;
}

export class Server extends ServiceMap.Service<Server, ServerShape>()(
  "synara/effectServer/Server",
) {}

export class ServerLifecycleError extends Schema.TaggedErrorClass<ServerLifecycleError>()(
  "ServerLifecycleError",
  {
    operation: Schema.String,
    cause: Schema.optional(Schema.Defect),
  },
) {}

export function closeServerRuntimePipeline(input: {
  readonly orchestrationEngine: Pick<OrchestrationEngineShape, "quiesce" | "drain" | "stop">;
  readonly providerService: Pick<ProviderServiceShape, "closeRuntimeEvents">;
  readonly orchestrationReactor: Pick<OrchestrationReactorShape, "drainProviderCommands">;
  readonly managedAttachmentCleanup: Pick<ManagedAttachmentCleanupShape, "drain">;
  readonly subscriptionsScope: Scope.Closeable;
}): Effect.Effect<void> {
  return Effect.gen(function* () {
    // Each owner still releases its resources if earlier teardown fails.
    let failure: Cause.Cause<never> | undefined;
    const settle = (operation: Effect.Effect<unknown>) =>
      Effect.exit(operation).pipe(
        Effect.map((exit) => {
          if (Exit.isFailure(exit)) {
            failure = failure ? Cause.combine(failure, exit.cause) : exit.cause;
          }
        }),
      );
    yield* settle(
      input.orchestrationEngine.quiesce.pipe(Effect.andThen(input.orchestrationEngine.drain)),
    );

    // The desktop may force-stop the backend. Give both passes one budget and
    // reserve time for adapter teardown and the existing scope finalizers.
    const drainBudgetMs = 2_000;
    const startedAt = yield* Clock.currentTimeNanos;
    const drainProviderCommands = (phase: "before-close" | "after-close") =>
      Effect.gen(function* () {
        const elapsedMs = Number((yield* Clock.currentTimeNanos) - startedAt) / 1_000_000;
        const remainingMs = drainBudgetMs - elapsedMs;
        const timeLimitMs = phase === "before-close" ? Math.min(1_000, remainingMs) : remainingMs;
        const timedOut = () =>
          Effect.logWarning("provider shutdown drain reached its deadline", { phase });
        if (timeLimitMs <= 0) return yield* timedOut();
        yield* input.orchestrationReactor.drainProviderCommands.pipe(
          // Scope finalizers run uninterruptibly. The barrier is a cancellable
          // wait on durable workers, which remain owned by subscriptionsScope.
          Effect.interruptible,
          Effect.timeoutOrElse({ duration: timeLimitMs, onTimeout: timedOut }),
          Effect.catchCause((cause) =>
            Effect.logWarning("provider shutdown drain did not complete", { phase, cause }),
          ),
        );
      });

    yield* settle(drainProviderCommands("before-close"));
    yield* settle(input.providerService.closeRuntimeEvents);
    yield* settle(drainProviderCommands("after-close"));
    yield* settle(
      Scope.close(input.subscriptionsScope, failure ? Exit.failCause(failure) : Exit.void),
    );
    yield* settle(input.managedAttachmentCleanup.drain);
    yield* settle(input.orchestrationEngine.stop);
    if (failure) yield* Effect.failCause(failure);
  }).pipe(Effect.uninterruptible);
}

/**
 * Starts the subscriber pipeline in the order restart recovery depends on.
 *
 * The orchestration reactor starts first: runtime ingestion replays the
 * provider events the previous process journaled but never ingested, so a turn
 * whose terminal event reached the journal completes normally instead of being
 * reported as interrupted. Restart reconciliation then settles the turns whose
 * runtimes died with that process. The remaining reactors start last, because
 * their first pass reads thread state (a heartbeat automation skips a target
 * thread with an active turn, the runtime reconciler settles stale running
 * turns) and a restart-orphaned turn still reads as running until
 * reconciliation settles it.
 */
export function startServerRuntimePipeline<R>(input: {
  readonly orchestrationReactor: Pick<
    OrchestrationReactorShape,
    "start" | "reconcileSettledOpenTurns"
  >;
  readonly reconcileRestartStuckTurns: Effect.Effect<void, never, R>;
  readonly reactors: ReadonlyArray<{
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }>;
  readonly subscriptionsScope: Scope.Scope;
}): Effect.Effect<void, never, R> {
  return Effect.gen(function* () {
    yield* Scope.provide(input.orchestrationReactor.start, input.subscriptionsScope);
    yield* input.reconcileRestartStuckTurns;
    // The reconciliation above terminalizes durable turn projections without a
    // provider terminal event. Remove their replay-ledger rows now so the next
    // process start cannot replay state-dependent commands against the terminal
    // projection.
    yield* input.orchestrationReactor.reconcileSettledOpenTurns;
    yield* Effect.forEach(
      input.reactors,
      (reactor) => Scope.provide(reactor.start(), input.subscriptionsScope),
      { concurrency: "unbounded", discard: true },
    );
  });
}

export const createEffectServer = Effect.fn(function* (
  shutdownController: ServerShutdownController,
) {
  const config = yield* ServerConfig;
  const remotePolicyError = remoteAccessPolicyError(config);
  if (remotePolicyError) {
    return yield* new ServerLifecycleError({
      operation: "validateRemoteAccessPolicy",
      cause: new Error(remotePolicyError),
    });
  }
  const agentGatewayCredentials = yield* AgentGatewayCredentials;
  const automationRunReactor = yield* AutomationRunReactor;
  const automationScheduler = yield* AutomationScheduler;
  const keybindings = yield* Keybindings;
  const managedAttachmentCleanup = yield* ManagedAttachmentCleanup;
  const lifecycleEvents = yield* ServerLifecycleEvents;
  const orchestrationEngine = yield* OrchestrationEngineService;
  const orchestrationReactor = yield* OrchestrationReactor;
  const providerService = yield* ProviderService;
  const providerSessionReaper = yield* ProviderSessionReaper;
  const providerRuntimeReconciler = yield* ProviderRuntimeReconciler;
  const runtimeStartup = yield* ServerRuntimeStartup;
  const serverSettings = yield* ServerSettingsService;
  const keepAwake = yield* KeepAwakeService;
  const threadDeletionReactor = yield* ThreadDeletionReactor;
  const threadSnoozeReactor = yield* ThreadSnoozeReactor;
  const usageLimitRecoveryReactor = yield* UsageLimitRecoveryReactor;
  const readiness = yield* makeServerReadiness;

  // Start keybindings and settings concurrently before serving config snapshots;
  // they own independent config files and watchers.
  yield* Effect.all(
    [
      keybindings.start.pipe(
        Effect.catch((error) =>
          Effect.logWarning("failed to start keybindings runtime on startup", {
            path: error.configPath,
            detail: error.detail,
            cause: error.cause,
          }),
        ),
      ),
      serverSettings.start,
    ],
    { concurrency: "unbounded", discard: true },
  );
  yield* readiness.markPushBusReady;
  yield* readiness.markKeybindingsReady;

  let nodeServer: http.Server | null = null;
  patchBunWebSocketCloseEventCompatibility();
  // Keep embedded/test callers safe if they construct ServerConfig without
  // passing through the CLI's loopback-default resolution.
  const listenOptions = { host: config.host ?? "127.0.0.1", port: config.port };
  const httpServer = yield* makeBoundedNodeHttpServer(() => {
    nodeServer = http.createServer();
    return nodeServer;
  }, listenOptions).pipe(
    Effect.mapError((cause) => new ServerLifecycleError({ operation: "httpServerListen", cause })),
  );

  const routesLayer = Layer.mergeAll(
    makeEffectHttpRouteLayer(readiness, shutdownController),
    websocketRpcRouteLayer,
    agentGatewayRouteLayer,
    externalMcpRouteLayer,
    ...(remoteConnectionsUnavailableReason(config.stateDir)
      ? []
      : [hostRemoteWebSocketRouteLayer, hostConnectionRouteLayer]),
    mcpConnectorsRouteLayer,
  );
  const httpApp = yield* HttpRouter.toHttpEffect(routesLayer);
  yield* httpServer
    .serve(httpApp)
    .pipe(
      Effect.mapError((cause) => new ServerLifecycleError({ operation: "httpServerServe", cause })),
    );

  const listeningPort = resolveListeningPort(
    (nodeServer as http.Server | null)?.address() ?? null,
    config.port,
  );
  agentGatewayCredentials.setListeningPort(listeningPort);
  yield* persistServerRuntimeState({
    path: config.serverRuntimeStatePath,
    state: makePersistedServerRuntimeState({
      config,
      port: listeningPort,
    }),
  }).pipe(
    Effect.mapError(
      (cause) => new ServerLifecycleError({ operation: "persistServerRuntimeState", cause }),
    ),
  );
  yield* Effect.addFinalizer(() => clearPersistedServerRuntimeState(config.serverRuntimeStatePath));
  yield* readiness.markHttpListening;

  const subscriptionsScope = yield* Scope.make("sequential");
  let runtimePipelineStarted = false;
  yield* Effect.addFinalizer(() =>
    Effect.suspend(() =>
      closeServerRuntimePipeline({
        orchestrationEngine,
        providerService,
        orchestrationReactor: {
          drainProviderCommands: runtimePipelineStarted
            ? orchestrationReactor.drainProviderCommands
            : Effect.void,
        },
        managedAttachmentCleanup,
        subscriptionsScope,
      }),
    ),
  );
  const previousResumeRecord = yield* readPendingQuitResumeRecord(config.quitResumeStatePath);
  let inMemoryCrashResume: QuitResumeRecordRead = { kind: "absent" };
  yield* startServerRuntimePipeline({
    orchestrationReactor,
    // Heal turns orphaned by the previous process exit (their in-memory runtimes
    // died, so they can never complete on their own) before clients can observe
    // the stale "Working" state.
    reconcileRestartStuckTurns: Effect.gen(function* () {
      // Journal replay has finished; capture only work still orphaned now.
      // An explicit quit record (including an invalid one) takes precedence.
      if (previousResumeRecord.kind === "absent") {
        const crashResumeRecord = yield* captureCrashResumeRecord;
        if (crashResumeRecord.kind === "record") {
          // Keep the captured intent if this startup dies during reconciliation.
          inMemoryCrashResume = yield* persistCrashResumeRecord({
            path: config.quitResumeStatePath,
            record: crashResumeRecord.record,
          });
        }
      }
      yield* reconcileRestartStuckTurns;
    }).pipe(
      Effect.provide(ProjectionPendingInteractionRepositoryLive),
      Effect.provide(ProjectionTurnRepositoryLive),
      Effect.provide(ProviderSessionRuntimeRepositoryLive),
    ),
    reactors: [
      automationScheduler,
      automationRunReactor,
      threadDeletionReactor,
      threadSnoozeReactor,
      usageLimitRecoveryReactor,
      providerSessionReaper,
      providerRuntimeReconciler,
      { start: () => keepAwake.start },
    ],
    subscriptionsScope,
  });
  runtimePipelineStarted = true;
  yield* readiness.markOrchestrationSubscriptionsReady;
  yield* readiness.markTerminalSubscriptionsReady;
  yield* recoverGitHandoffOperations((command) => orchestrationEngine.dispatch(command)).pipe(
    Effect.mapError(
      (cause) => new ServerLifecycleError({ operation: "recoverGitHandoffOperations", cause }),
    ),
  );
  // Consume only after reconciliation, before admitting commands. If startup
  // fails earlier, both explicit quit and crash records remain available.
  const claimedResumeRecord = yield* claimQuitResumeRecordAtStartup;
  // A disk claim wins. Only a failed write can supply this same-startup fallback.
  const quitResumeRecord =
    claimedResumeRecord.kind === "absent" ? inMemoryCrashResume : claimedResumeRecord;
  yield* runtimeStartup.markCommandReady;
  // Notify the Electron desktop supervisor over Node IPC immediately so it does
  // not wait for the next /health poll interval before releasing the renderer.
  if (typeof process.send === "function") {
    try {
      process.send({ type: "synara:server:startup-ready", port: listeningPort });
    } catch {
      // Ignore closed IPC channels when running outside or after desktop teardown.
    }
  }
  // The recorded chats get their continuation turn now that the orphaned turns
  // above are settled. Forked so the (rare) dispatch work never delays readiness.
  yield* resumeQuitInterruptedChats(quitResumeRecord).pipe(Effect.forkIn(subscriptionsScope));

  yield* lifecycleEvents.publish({
    type: "welcome",
    payload: {
      cwd: config.cwd,
      homeDir: config.homeDir,
      chatWorkspaceRoot: config.chatWorkspaceRoot,
      studioWorkspaceRoot: config.studioWorkspaceRoot,
      groupsWorkspaceRoot: config.groupsWorkspaceRoot,
      projectName: config.cwd.split(/[\\/]/).filter(Boolean).at(-1) ?? config.cwd,
    },
  });
  yield* lifecycleEvents.publish({
    type: "ready",
    payload: { at: new Date().toISOString() },
  });

  if (!nodeServer) {
    return yield* new ServerLifecycleError({ operation: "httpServerListen" });
  }
  return nodeServer as http.Server;
});

export const ServerLive = Layer.effect(
  Server,
  Effect.gen(function* () {
    const shutdownController = yield* makeServerShutdownController();
    return {
      start: createEffectServer(shutdownController) as ServerShape["start"],
      stopSignal: shutdownController.stopSignal,
    } satisfies ServerShape;
  }),
);
