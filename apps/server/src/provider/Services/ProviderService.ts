import type { CodexImportSource } from "../codexImportRollout";
/**
 * ProviderService - Service interface for provider sessions, turns, and checkpoints.
 *
 * Acts as the cross-provider facade used by transports (WebSocket/RPC). It
 * resolves provider adapters through `ProviderAdapterRegistry`, routes
 * session-scoped calls via `ProviderSessionDirectory`, and exposes one unified
 * provider event stream to callers.
 *
 * Uses Effect `ServiceMap.Service` for dependency injection and returns typed
 * domain errors for validation, session, codex, and checkpoint workflows.
 *
 * @module ProviderService
 */
import type {
  ClaudeCacheObservation,
  ProviderBackgroundTaskInput,
  ProviderForkThreadInput,
  ProviderForkThreadResult,
  ProviderInstanceId,
  ProviderInterruptTurnInput,
  ProviderKind,
  ModelSelection,
  RuntimeMode,
  ProviderRespondToRequestInput,
  ProviderRespondToUserInputInput,
  ProviderRuntimeEvent,
  ProviderSendTurnInput,
  ProviderStartReviewInput,
  ProviderSteerTurnInput,
  ProviderSession,
  ProviderSessionStartInput,
  ProviderStartOptions,
  ProviderSteerSubagentInput,
  ProviderStopSessionInput,
  ProviderStopTaskInput,
  ThreadId,
  TurnId,
  ProviderTurnStartResult,
} from "@synara/contracts";
import { ServiceMap } from "effect";
import type { Deferred, Effect, Stream } from "effect";

import type { ProviderServiceError } from "../Errors.ts";
import type { PersistedProviderRuntimeEvent } from "../../persistence/Services/ProviderRuntimeEvents.ts";
import type {
  ProviderAdapterCapabilities,
  ProviderTurnDispatchOptions,
} from "./ProviderAdapter.ts";

export type ProviderRuntimeEventPumpStatus = "starting" | "healthy" | "recovering" | "degraded";

export interface ProviderRuntimeEventPumpHealth {
  readonly provider: ProviderKind;
  readonly status: ProviderRuntimeEventPumpStatus;
  readonly consecutiveFailures: number;
  readonly updatedAt: string;
  readonly lastEventAt?: string;
  readonly lastError?: string;
  readonly quarantinedEvents?: number;
  readonly lastQuarantinedEventId?: string;
  readonly lastQuarantinedAt?: string;
}

export interface ProviderSessionStartOutcome {
  readonly session: ProviderSession;
  readonly nativeResumeAttempted: boolean;
  readonly nativeResumeSucceeded: boolean;
  readonly priorTranscriptBootstrapPending: boolean;
}

export interface ProviderSessionStartOutcomeOptions {
  /**
   * Persist a pending transcript bootstrap when this start cannot restore
   * provider-native context, even if no native resume was attempted. A failed
   * native resume always registers it. The caller clears it only after the
   * provider has accepted the bootstrap turn.
   */
  readonly registerPriorTranscriptBootstrapOnFreshStart?: boolean;
  /**
   * The caller moves the thread to this provider on purpose (a stored provider
   * rebind). A persisted binding owned by another provider driver gives up its
   * native continuation, like the reset a handoff requests first, and the
   * fresh session carries the prior transcript instead. A binding of the same
   * driver stays protected: another home or account still cannot take it over.
   */
  readonly abandonOtherProviderContinuation?: boolean;
  /** An explicit handoff to another account of this driver starts a fresh session. */
  readonly startFreshForAccountHandoff?: true;
}

/** Durable identity of one Stop; its authority never transfers to a later turn. */
export interface ProviderRuntimeStopControlReceipt {
  readonly controlRequestId: string;
  readonly observedLifecycleGeneration: string | null;
  readonly turnId: TurnId | null;
  readonly providerThreadId?: string;
  readonly retiredLifecycleGeneration?: string;
}

/** Internal Stop observation, captured with the runtime under its lifecycle lock. */
export interface ProviderRuntimeSessionStopTarget {
  readonly session: ProviderSession | null;
  readonly lifecycleGeneration: string | null;
  /** Startup-adopted ownership that no operation in this server has touched. */
  readonly inheritedLifecycleGeneration?: string;
  readonly stopControlReceipt?: ProviderRuntimeStopControlReceipt;
}

export interface PersistedProviderSessionProfile {
  readonly provider: ProviderKind;
  readonly modelSelection?: ModelSelection;
  readonly runtimeMode?: RuntimeMode;
  readonly enableComputerControl: boolean;
}

/**
 * ProviderServiceShape - Service API for provider session and turn orchestration.
 */
export interface ProviderServiceShape {
  readonly startClaudeCompaction?: (input: {
    readonly threadId: ThreadId;
    readonly turnId: TurnId;
    readonly cancellation?: Deferred.Deferred<void>;
  }) => Effect.Effect<ProviderTurnStartResult, ProviderServiceError>;
  /** Signal local compaction preparation cancellation without delivering a provider command. */
  readonly cancelClaudeCompactionDiscovery?: (
    threadId: ThreadId,
  ) => Effect.Effect<void, ProviderServiceError>;
  readonly requiresModelSelectionRestart?: (
    threadId: ThreadId,
    modelSelection: ModelSelection,
  ) => Effect.Effect<boolean | undefined, ProviderServiceError>;
  readonly getClaudeCacheObservation?: (
    threadId: ThreadId,
  ) => Effect.Effect<ClaudeCacheObservation | undefined, ProviderServiceError>;
  /**
   * Start a provider session.
   */
  readonly startSession: (
    threadId: ThreadId,
    input: ProviderSessionStartInput,
  ) => Effect.Effect<ProviderSession, ProviderServiceError>;

  /**
   * Start a provider session and report whether the adapter confirmed that it
   * restored the provider-native session named by the supplied cursor.
   */
  readonly startSessionWithOutcome?: (
    threadId: ThreadId,
    input: ProviderSessionStartInput,
    options?: ProviderSessionStartOutcomeOptions,
  ) => Effect.Effect<ProviderSessionStartOutcome, ProviderServiceError>;

  /** Mark a persisted prior-transcript bootstrap as accepted by the provider. */
  readonly completePriorTranscriptBootstrap?: (input: {
    readonly threadId: ThreadId;
    /**
     * Pin terminal-confirmed acceptance to its runtime. Explicit discard and
     * immediate Codex acknowledgement do not supply a terminal generation.
     */
    readonly expectedLifecycleGeneration?: string;
  }) => Effect.Effect<void, ProviderServiceError>;

  /**
   * Send a provider turn.
   */
  readonly sendTurn: (
    input: ProviderSendTurnInput,
    options?: ProviderTurnDispatchOptions,
  ) => Effect.Effect<ProviderTurnStartResult, ProviderServiceError>;

  /**
   * Redirect an active provider turn toward a new prompt when supported.
   */
  readonly steerTurn: (
    input: ProviderSteerTurnInput,
    options?: ProviderTurnDispatchOptions,
  ) => Effect.Effect<ProviderTurnStartResult, ProviderServiceError>;

  /**
   * Start a native provider review run when supported by the routed adapter.
   */
  readonly startReview: (
    input: ProviderStartReviewInput,
  ) => Effect.Effect<ProviderTurnStartResult, ProviderServiceError>;

  /**
   * Fork a provider thread natively when the underlying adapter supports it.
   *
   * Returns a persisted provider-native fork binding when available, otherwise
   * `null` so callers can fall back to orchestration-only history.
   */
  readonly forkThread?: (
    input: ProviderForkThreadInput,
  ) => Effect.Effect<ProviderForkThreadResult | null, ProviderServiceError>;

  /** Copy an external native conversation without ever resuming the original. */
  readonly importExternalThread?: (input: {
    readonly threadId: ThreadId;
    readonly provider: "codex" | "claudeAgent";
    readonly externalThreadId: string;
    readonly codexImportSource?: CodexImportSource;
    readonly sourceCwd: string;
    readonly cwd?: string;
    readonly modelSelection: ModelSelection;
    readonly providerOptions?: ProviderStartOptions;
    readonly runtimeMode: RuntimeMode;
    /**
     * Claude only: the account whose store holds the original, when the copy
     * continues with the `modelSelection` account instead. The copy is made in
     * the source store and bound to the destination; the caller moves the copy
     * file into the destination store before it is resumed.
     */
    readonly sourceProviderInstanceId?: ProviderInstanceId;
  }) => Effect.Effect<
    ProviderForkThreadResult & { readonly codexImportGeneration?: string },
    ProviderServiceError
  >;

  /**
   * Interrupt a running provider turn.
   */
  readonly interruptTurn: (
    input: ProviderInterruptTurnInput & {
      /** Internal conditional Stop authority; never part of the wire input. */
      readonly expectedLifecycleGeneration?: string | null;
      readonly controlRequestId?: string;
      /** Refuse a different active turn even inside the same runtime generation. */
      readonly exactTurnId?: boolean;
    },
  ) => Effect.Effect<void, ProviderServiceError>;

  /**
   * Stop a provider-native background task. No-op when the routed adapter does
   * not support task control.
   */
  readonly stopTask: (input: ProviderStopTaskInput) => Effect.Effect<void, ProviderServiceError>;

  /**
   * Move an in-flight foreground task to the background. No-op when the routed
   * adapter does not support task control.
   */
  readonly backgroundTask: (
    input: ProviderBackgroundTaskInput,
  ) => Effect.Effect<void, ProviderServiceError>;

  /**
   * Deliver a mid-task user message to a running subagent of an active session.
   */
  readonly steerSubagent: (
    input: ProviderSteerSubagentInput,
  ) => Effect.Effect<void, ProviderServiceError>;

  /**
   * Respond to a provider approval request.
   */
  readonly respondToRequest: (
    input: ProviderRespondToRequestInput,
  ) => Effect.Effect<void, ProviderServiceError>;

  /**
   * Respond to a provider structured user-input request.
   */
  readonly respondToUserInput: (
    input: ProviderRespondToUserInputInput,
  ) => Effect.Effect<void, ProviderServiceError>;

  /**
   * Stop a provider session.
   */
  readonly stopSession: (
    input: ProviderStopSessionInput,
  ) => Effect.Effect<void, ProviderServiceError>;

  /** Restore a missing active turn on its existing live routing binding. */
  readonly restoreRunningBinding?: (input: {
    readonly threadId: ThreadId;
    readonly expectedTurnId: TurnId;
    readonly expectedLifecycleGeneration: string;
  }) => Effect.Effect<void, ProviderServiceError>;

  /** Recover a vanished row only from already committed metadata for the exact live owner. */
  readonly restoreMissingRunningBinding?: (input: {
    readonly threadId: ThreadId;
    readonly provider: ProviderSession["provider"];
    readonly providerInstanceId: ProviderInstanceId;
    readonly expectedTurnId: TurnId;
  }) => Effect.Effect<void, ProviderServiceError>;

  /**
   * Stop only the live adapter process/session while preserving the persisted
   * provider binding and resume cursor for a subsequent restart.
   */
  readonly stopRuntimeSession?: (input: {
    readonly threadId: ThreadId;
    /** Idle reapers must revalidate activity and live ownership under the lifecycle lock. */
    readonly onlyIfIdleSince?: string;
    /** Internal recovery authority: refuse a new foreground turn under the lifecycle fence. */
    readonly onlyIfNoActiveTurn?: true;
    /** A conditional Stop must not tear down a replacement lifecycle epoch. */
    readonly expectedLifecycleGeneration?: string | null;
    readonly controlRequestId?: string;
  }) => Effect.Effect<void, ProviderServiceError>;

  /** Observe one Stop target atomically; this is not a transport contract. */
  readonly getRuntimeSessionStopTarget?: (input: {
    readonly threadId: ThreadId;
  }) => Effect.Effect<ProviderRuntimeSessionStopTarget, ProviderServiceError>;

  /** Internal SQL-only recovery mutation under the existing lifecycle lease.
   * The callback must not start/replay provider work or reacquire this lease. */
  readonly withRuntimeSessionStopTarget?: <A, E, R>(
    input: { readonly threadId: ThreadId },
    use: (target: ProviderRuntimeSessionStopTarget) => Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | ProviderServiceError, R>;

  /**
   * Whether provider-native background tasks are currently keeping the
   * thread's runtime alive. Restart-oriented recovery paths must check this
   * before stopRuntimeSession: killing the shared subprocess silently
   * terminates those tasks.
   */
  readonly hasLiveRuntimeTasks?: (input: { readonly threadId: ThreadId }) => Effect.Effect<boolean>;

  /**
   * The extra folders the thread's persisted runtime was launched with, or undefined
   * without a binding. Covers runtimes this process recovered or prewarmed itself.
   */
  readonly getSessionAdditionalDirectories?: (
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<string> | undefined, ProviderServiceError>;

  /**
   * Forget a stale provider-native resume cursor while preserving local routing
   * metadata such as provider options and runtime mode.
   */
  readonly clearSessionResumeCursor?: (input: {
    readonly threadId: ThreadId;
    /** Clear only persisted resume state without stopping a runtime that owns live tasks. */
    readonly preserveActiveRuntime?: boolean;
    /**
     * Persist that the next fresh session start must bootstrap retained thread
     * transcript context (for example after a restart-based conversation rollback).
     */
    readonly priorTranscriptBootstrapPending?: boolean;
  }) => Effect.Effect<void, ProviderServiceError>;

  /**
   * List active provider sessions.
   *
   * Aggregates runtime session lists from all registered adapters.
   */
  readonly listSessions: () => Effect.Effect<ReadonlyArray<ProviderSession>>;

  /**
   * List the contexts an adapter keeps after a failed stop for cleanup
   * retries. They are not live and `listSessions` leaves them out, but their
   * process may still be running, so safety checks such as the checkpoint
   * revert guard read this view as well.
   */
  readonly listRetainedSessions?: () => Effect.Effect<ReadonlyArray<ProviderSession>>;

  /** Read the settings that produced a persisted native resume cursor. */
  readonly getPersistedSessionProfile: (
    threadId: ThreadId,
  ) => Effect.Effect<PersistedProviderSessionProfile | undefined, ProviderServiceError>;

  /**
   * Read static capabilities for a provider adapter.
   */
  readonly getCapabilities: (
    provider: ProviderKind,
  ) => Effect.Effect<ProviderAdapterCapabilities, ProviderServiceError>;

  /**
   * Roll back provider conversation state by a number of turns.
   */
  readonly rollbackConversation: (input: {
    readonly threadId: ThreadId;
    readonly numTurns: number;
  }) => Effect.Effect<void, ProviderServiceError>;

  /**
   * Start a thread's stopped runtime from its persisted binding ahead of the
   * next turn, through the same recovery a turn send would run. Resolves true
   * only when it started one; a live runtime, an active turn, or nothing to
   * resume is a no-op.
   */
  readonly prewarmSession?: (input: {
    readonly threadId: ThreadId;
  }) => Effect.Effect<boolean, ProviderServiceError>;

  /**
   * Launch the runtime a draft's first turn would launch, ahead of that turn.
   * At most one is held across all providers, never for a thread that already
   * has a binding or a live runtime, and the adapter reaps it when no turn
   * adopts it. Resolves true only when it launched one.
   */
  readonly prewarmDraftSession?: (
    threadId: ThreadId,
    input: ProviderSessionStartInput,
  ) => Effect.Effect<boolean, ProviderServiceError>;

  /** Tear down the runtime `prewarmDraftSession` holds for this draft, if any. */
  readonly releaseDraftPrewarm?: (threadId: ThreadId) => Effect.Effect<void>;

  /**
   * Trigger provider-native context compaction for a thread.
   */
  readonly compactThread: (input: {
    readonly threadId: ThreadId;
  }) => Effect.Effect<void, ProviderServiceError>;

  /**
   * Stop provider event producers, drain the lossless fan-out while subscribers
   * are still live, and then close the publication bus. Safe to call repeatedly.
   */
  readonly closeRuntimeEvents: Effect.Effect<void>;

  /**
   * Snapshot the supervised runtime-event pumps. The state is operational
   * evidence for reconciliation and diagnostics, not provider availability.
   */
  readonly getRuntimeEventPumpHealth?: () => Effect.Effect<
    ReadonlyArray<ProviderRuntimeEventPumpHealth>
  >;

  /**
   * Canonical provider runtime event stream.
   *
   * Fan-out is owned by ProviderService (not by a standalone event-bus service).
   */
  readonly streamEvents: Stream.Stream<ProviderRuntimeEvent>;

  /**
   * Canonical runtime events paired with their already-durable journal sequence.
   *
   * Durable production services expose this stream so the ingestion worker can
   * drain through the accepted row without appending the same event again.
   * Lightweight/test services may omit it and retain the append-on-ingest path.
   */
  readonly streamPersistedEvents?: Stream.Stream<PersistedProviderRuntimeEvent>;
}

/**
 * ProviderService - Service tag for provider orchestration.
 */
export class ProviderService extends ServiceMap.Service<ProviderService, ProviderServiceShape>()(
  "synara/provider/Services/ProviderService",
) {}
