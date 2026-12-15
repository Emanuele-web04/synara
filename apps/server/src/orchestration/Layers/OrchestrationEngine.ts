import type {
  ChatAttachment,
  OrchestrationEvent,
  OrchestrationReadModel,
  OrchestrationThreadActivity,
  ProjectId,
  SpaceId,
  TurnId,
} from "@synara/contracts";
import { OrchestrationCommand, ORCHESTRATION_WS_METHODS, ThreadId } from "@synara/contracts";
import { collectTailTurnIds } from "@synara/shared/conversationEdit";
import { canSessionFinishBackgroundTasks } from "@synara/shared/backgroundTasks";
import {
  collectArchivedWithThread,
  isAgentCreatedChildThread,
} from "@synara/shared/threadHierarchy";
import { makeKeyedDrainableWorker } from "@synara/shared/KeyedDrainableWorker";
import { SIDECHAT_INACTIVITY_EXPIRY_MS, sidechatExpiryMs } from "@synara/shared/sidechatExpiry";
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Layer,
  Option,
  PubSub,
  Ref,
  Schema,
  Semaphore,
  Scope,
  Stream,
} from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { ServerConfig } from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import {
  toPersistenceSqlError,
  type OrchestrationEventStoreError,
  type PersistenceSqlError,
} from "../../persistence/Errors.ts";
import { OrchestrationEventStore } from "../../persistence/Services/OrchestrationEventStore.ts";
import {
  OrchestrationCommandReceiptRepository,
  type OrchestrationCommandReceipt,
} from "../../persistence/Services/OrchestrationCommandReceipts.ts";
import { ManagedAttachmentRepository } from "../../persistence/Services/ManagedAttachments.ts";
import { ManagedAttachmentRepositoryLive } from "../../persistence/Layers/ManagedAttachments.ts";
import { ProjectionThreadMessageRepository } from "../../persistence/Services/ProjectionThreadMessages.ts";
import { ProjectionThreadMessageRepositoryLive } from "../../persistence/Layers/ProjectionThreadMessages.ts";
import { selectTurnRemoval, selectRevertedTurnIds } from "../../persistence/turnRemoval.ts";
import { orchestrationMessageFromStoredMessage } from "../../persistence/projectionThreadMessageRow.ts";
import {
  LOCAL_LOOPBACK_ATTACHMENT_PRINCIPAL,
  type ManagedAttachmentPrincipal,
} from "../../managedAttachmentPrincipal.ts";
import {
  COMMAND_PRODUCED_NO_EVENTS,
  OrchestrationCommandAdmissionError,
  OrchestrationCommandIdentityCollisionError,
  OrchestrationCommandInvariantError,
  OrchestrationCommandInternalError,
  OrchestrationCommandPreviouslyRejectedError,
  OrchestrationCommandTimeoutError,
  OrchestrationTurnRemovedError,
  type OrchestrationDispatchError,
} from "../Errors.ts";
import {
  fingerprintOrchestrationCommand,
  type OrchestrationCommandFingerprint,
} from "../commandFingerprint.ts";
import {
  ORCHESTRATION_COMMAND_CONTROL_RESERVE,
  ORCHESTRATION_COMMAND_QUEUE_CAPACITY,
  ORCHESTRATION_EVENT_PUBSUB_CAPACITY,
  type OrchestrationCommandAdmissionDecision,
  orchestrationCommandLane,
  isQuiescingCommandAdmissible,
} from "../orchestrationAdmission.ts";
import { decideOrchestrationCommand } from "../decider.ts";
import {
  discardMaterializedThreadGoalFile,
  isOversizedThreadGoal,
  materializeThreadGoalFile,
  pruneThreadGoalFiles,
  readMaterializedThreadGoalText,
  threadGoalFileNameFromReference,
  threadGoalFileReference,
} from "../threadGoalMaterialization.ts";
import { PROJECT_METADATA_SNAPSHOT_PROJECTORS } from "../projectMetadataProjection.ts";
import { createEmptyReadModel, projectEvent } from "../projector.ts";
import {
  OrchestrationProjectionPipeline,
  type ShellMetadataOrchestrationEvent,
} from "../Services/ProjectionPipeline.ts";
import { ORCHESTRATION_PROJECTOR_NAMES } from "./ProjectionPipeline.ts";
import { ProjectionSnapshotQuery } from "../Services/ProjectionSnapshotQuery.ts";
import { REQUIRED_SNAPSHOT_PROJECTORS } from "./ProjectionSnapshotQuery.ts";
import {
  OrchestrationEngineService,
  type OrchestrationEngineShape,
} from "../Services/OrchestrationEngine.ts";

const ORCHESTRATION_DISPATCH_TIMEOUT_MS = 45_000;
const ORCHESTRATION_COMMAND_CONCURRENCY = 4;
const PROJECTION_RECOVERY_RETRY_DELAYS_MS = [100, 500, 2_000, 10_000, 30_000] as const;
/** Coalesce/skip full projection rebuilds when large state DBs make repair multi-minute. */
const PROJECTION_REPAIR_COOLDOWN_MS = 120_000;
const REQUIRED_REPAIR_PROJECTORS = Object.values(ORCHESTRATION_PROJECTOR_NAMES);
const CHECKPOINT_REVERT_LIFECYCLE_ACTIVITY_KINDS: ReadonlySet<string> = new Set([
  "checkpoint.revert.started",
  "checkpoint.revert.succeeded",
  "checkpoint.revert.failed",
]);
export const DEFAULT_MAX_RETAINED_COMMAND_READ_MODEL_DETAIL_THREADS = 4;
export const DEFAULT_MAX_RETAINED_COMMAND_READ_MODEL_DETAIL_CHARS = 2 * 1024 * 1024;

function isCommandReadModelThreadActive(
  thread: OrchestrationReadModel["threads"][number],
): boolean {
  return (
    thread.session?.status === "starting" ||
    thread.session?.status === "running" ||
    thread.latestTurn?.state === "running" ||
    thread.messages.some((message) => message.streaming)
  );
}

function hasCompactableThreadDetail(thread: OrchestrationReadModel["threads"][number]): boolean {
  return (
    thread.messages.length > 0 ||
    thread.checkpoints.length > 0 ||
    thread.activities.some(
      (activity) => !CHECKPOINT_REVERT_LIFECYCLE_ACTIVITY_KINDS.has(activity.kind),
    )
  );
}

// Payloads are immutable JSON. Long tool output strings can be counted without
// copying them. Bound work for deeply nested inputs and stop at the eviction limit.
function estimatePayloadChars(value: Schema.Json, budget: number, depth = 0): number {
  if (typeof value === "string") return value.length;
  if (value === null || typeof value !== "object") return 8;
  if (depth >= 32) return budget + 1;
  let chars = 2;
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    const entry = (value as Readonly<Record<string, Schema.Json>>)[key]!;
    chars += key.length + 2;
    if (chars > budget) break;
    chars += estimatePayloadChars(entry, budget - chars, depth + 1);
    if (chars > budget) break;
  }
  return chars;
}

// Only idle activities enter this cache. Weak keys follow the lifetime of the
// projected activity, including replacement of a progress row with the same id.
const idleActivityChars = new WeakMap<OrchestrationThreadActivity, number>();

function estimateThreadDetailChars(thread: OrchestrationReadModel["threads"][number]): number {
  const limit = DEFAULT_MAX_RETAINED_COMMAND_READ_MODEL_DETAIL_CHARS;
  let chars = thread.checkpoints.length * 256;
  for (const message of thread.messages) {
    chars += message.text.length + 128;
    if (chars > limit) return chars;
  }
  for (const activity of thread.activities) {
    if (CHECKPOINT_REVERT_LIFECYCLE_ACTIVITY_KINDS.has(activity.kind)) continue;
    let size = idleActivityChars.get(activity);
    if (size === undefined) {
      size = activity.summary.length + 256 + estimatePayloadChars(activity.payload, limit);
      idleActivityChars.set(activity, size);
    }
    chars += size;
    if (chars > limit) break;
  }
  return chars;
}

function compactThreadDetail(
  thread: OrchestrationReadModel["threads"][number],
): OrchestrationReadModel["threads"][number] {
  const retainedActivities = thread.activities.filter((activity) =>
    CHECKPOINT_REVERT_LIFECYCLE_ACTIVITY_KINDS.has(activity.kind),
  );
  return {
    ...thread,
    messages: [],
    checkpoints: [],
    activities: retainedActivities,
  };
}

type CommandExecutionState = "queued" | "in-flight" | "abandoned";
type DispatchTimeoutDecision = { kind: "abandon" } | { kind: "wait" };
type OrchestrationEnginePhase = "running" | "quiescing" | "draining" | "stopped";

// Finalization claims server-staged snapshots at the same transaction boundary as its message.
function commandAttachmentClaim(command: OrchestrationCommand): {
  attachments: ReadonlyArray<ChatAttachment>;
  threadId: ThreadId;
  messageId: string;
} | null {
  if (command.type === "thread.turn.start") {
    return {
      attachments: command.message.attachments,
      threadId: command.threadId,
      messageId: command.message.messageId,
    };
  }
  if (
    (command.type === "thread.message.assistant.complete" ||
      command.type === "thread.message.assistant.delta") &&
    command.attachments !== undefined
  ) {
    return {
      attachments: command.attachments,
      threadId: command.threadId,
      messageId: command.messageId,
    };
  }
  return null;
}

interface CommandEnvelope {
  command: OrchestrationCommand;
  settleOnly: boolean;
  attachmentPrincipal: ManagedAttachmentPrincipal;
  result: Deferred.Deferred<{ sequence: number }, OrchestrationDispatchError>;
  executionState: Ref.Ref<CommandExecutionState>;
  deadlineAtMs: number;
}

interface EngineAdmissionState {
  readonly phase: OrchestrationEnginePhase;
  readonly outstanding: number;
  readonly idle: Deferred.Deferred<void>;
}

type CommittedCommandResult = {
  readonly committedEvents: OrchestrationEvent[];
  readonly lastSequence: number;
  readonly nextCommandReadModel: OrchestrationReadModel;
};

function commandToAggregateRef(command: OrchestrationCommand): {
  readonly aggregateKind: "space" | "project" | "thread";
  readonly aggregateId: SpaceId | ProjectId | ThreadId;
} {
  switch (command.type) {
    case "space.create":
    case "space.meta.update":
    case "space.reorder":
    case "space.delete":
    case "space.projects.assign":
      return {
        aggregateKind: "space",
        aggregateId: command.spaceId,
      };
    case "project.create":
    case "project.meta.update":
    case "project.delete":
      return {
        aggregateKind: "project",
        aggregateId: command.projectId,
      };
    default:
      return {
        aggregateKind: "thread",
        aggregateId: command.threadId,
      };
  }
}

// Space and project metadata events share the synchronous "shell" projection path: they
// are cheap, sidebar-visible rows that must be queryable the moment the command commits.
function isShellMetadataEvent(event: OrchestrationEvent): event is ShellMetadataOrchestrationEvent {
  return (
    event.type === "space.created" ||
    event.type === "space.meta-updated" ||
    event.type === "space.order-updated" ||
    event.type === "space.deleted" ||
    event.type === "project.created" ||
    event.type === "project.meta-updated" ||
    event.type === "project.deleted"
  );
}

const makeOrchestrationEngine = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const eventStore = yield* OrchestrationEventStore;
  const commandReceiptRepository = yield* OrchestrationCommandReceiptRepository;
  const managedAttachments = yield* ManagedAttachmentRepository;
  const messageRepository = yield* ProjectionThreadMessageRepository;
  const projectionPipeline = yield* OrchestrationProjectionPipeline;
  const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;
  const serverConfig = yield* ServerConfig;
  const serverSettings = yield* Effect.serviceOption(ServerSettingsService);
  const deciderWorkspacePaths = {
    homeDir: serverConfig.homeDir,
    chatWorkspaceRoot: serverConfig.chatWorkspaceRoot,
  } as const;

  let commandReadModel = createEmptyReadModel(new Date().toISOString());
  // Insertion-ordered LRU of idle threads carrying compactable detail in
  // `commandReadModel` mapped to their estimated detail size in characters.
  const detailThreadOrder = new Map<ThreadId, number>();

  const compactIdleCommandReadModelDetail = (
    model: OrchestrationReadModel,
    events: ReadonlyArray<OrchestrationEvent>,
  ): OrchestrationReadModel => {
    const touchedThreadIds = new Set<ThreadId>();
    for (const event of events) {
      if (event.aggregateKind === "thread") {
        touchedThreadIds.add(ThreadId.makeUnsafe(event.aggregateId));
      } else if ("threadId" in event.payload && typeof event.payload.threadId === "string") {
        touchedThreadIds.add(ThreadId.makeUnsafe(event.payload.threadId));
      }
    }
    if (touchedThreadIds.size === 0) return model;
    let threadsToCompact: Set<ThreadId> | undefined;
    for (const id of touchedThreadIds) detailThreadOrder.delete(id);
    for (const thread of model.threads) {
      if (!touchedThreadIds.has(thread.id)) continue;
      if (!isCommandReadModelThreadActive(thread) && hasCompactableThreadDetail(thread)) {
        const chars = estimateThreadDetailChars(thread);
        if (chars > DEFAULT_MAX_RETAINED_COMMAND_READ_MODEL_DETAIL_CHARS) {
          // A single oversized chat cannot fit even after evicting every neighbour.
          (threadsToCompact ??= new Set()).add(thread.id);
        } else {
          detailThreadOrder.set(thread.id, chars);
        }
      }
      touchedThreadIds.delete(thread.id);
      if (touchedThreadIds.size === 0) break;
    }

    let idleChars = 0;
    for (const chars of detailThreadOrder.values()) idleChars += chars;
    let remainingIdleCount = detailThreadOrder.size;
    for (const [threadId, chars] of detailThreadOrder) {
      if (
        remainingIdleCount <= DEFAULT_MAX_RETAINED_COMMAND_READ_MODEL_DETAIL_THREADS &&
        idleChars <= DEFAULT_MAX_RETAINED_COMMAND_READ_MODEL_DETAIL_CHARS
      ) {
        break;
      }
      (threadsToCompact ??= new Set()).add(threadId);
      detailThreadOrder.delete(threadId);
      remainingIdleCount -= 1;
      idleChars -= chars;
    }

    if (!threadsToCompact) {
      return model;
    }

    return {
      ...model,
      threads: model.threads.map((thread) =>
        threadsToCompact.has(thread.id) ? compactThreadDetail(thread) : thread,
      ),
    };
  };

  const refreshLatestTurnsAfterRewind = Effect.fnUntraced(function* (
    model: OrchestrationReadModel,
    threadIds: ReadonlyArray<ThreadId>,
  ) {
    // The command cache can lack the checkpoints or messages a rewind uses to
    // find its new latest turn. The hot projection owns the surviving turns.
    const latestTurns = new Map(
      yield* Effect.forEach(threadIds, (threadId) =>
        projectionSnapshotQuery
          .getLatestTurnByThreadId(threadId)
          .pipe(Effect.map((latestTurn) => [threadId, latestTurn] as const)),
      ),
    );
    return {
      ...model,
      threads: model.threads.map((thread) => {
        const latestTurn = latestTurns.get(thread.id);
        return latestTurn === undefined ? thread : { ...thread, latestTurn };
      }),
    };
  });

  const eventPubSub = yield* PubSub.sliding<OrchestrationEvent>(
    ORCHESTRATION_EVENT_PUBSUB_CAPACITY,
  );
  const eventPublicationLock = yield* Semaphore.make(1);
  let lastPublishedSequence = 0;
  const initiallyIdle = yield* Deferred.make<void>();
  yield* Deferred.succeed(initiallyIdle, undefined).pipe(Effect.orDie);
  const engineAdmissionState = yield* Ref.make<EngineAdmissionState>({
    phase: "running",
    outstanding: 0,
    idle: initiallyIdle,
  });
  // Preparation stays in the aggregate workers. Only callers ready to enter
  // the atomic decision/commit/publication section compete here. Priority is
  // nonpreemptive: it cannot interrupt the current holder, bypass a same-key
  // predecessor, or make a command ready while all four workers are preparing.
  type MaintenanceTicket = { readonly priority: number; readonly ready: Deferred.Deferred<void> };
  const maintenanceWaiters: MaintenanceTicket[] = [];
  let activeMaintenanceTicket: MaintenanceTicket | undefined;
  const withMaintenancePriority =
    (priority: number) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const ticket: MaintenanceTicket = { priority, ready: yield* Deferred.make<void>() };
          yield* Effect.sync(() => {
            if (activeMaintenanceTicket === undefined) {
              activeMaintenanceTicket = ticket;
              Deferred.doneUnsafe(ticket.ready, Effect.void);
            } else {
              maintenanceWaiters.push(ticket);
            }
          });
          return yield* restore(Deferred.await(ticket.ready)).pipe(
            Effect.andThen(restore(effect)),
            Effect.ensuring(
              Effect.sync(() => {
                if (activeMaintenanceTicket !== ticket) {
                  const index = maintenanceWaiters.indexOf(ticket);
                  if (index >= 0) maintenanceWaiters.splice(index, 1);
                  return;
                }
                activeMaintenanceTicket = undefined;
                if (maintenanceWaiters.length === 0) return;
                // Equal priorities retain registration order. Select the next
                // holder before signaling it, so newcomers cannot steal its lease.
                let nextIndex = 0;
                for (let index = 1; index < maintenanceWaiters.length; index++) {
                  if (
                    maintenanceWaiters[index]!.priority < maintenanceWaiters[nextIndex]!.priority
                  ) {
                    nextIndex = index;
                  }
                }
                const next = maintenanceWaiters.splice(nextIndex, 1)[0]!;
                activeMaintenanceTicket = next;
                Deferred.doneUnsafe(next.ready, Effect.void);
              }),
            ),
          );
        }),
      );
  const maintenanceLock = {
    withPriority: withMaintenancePriority,
    withPermits: (_permits: 1) => withMaintenancePriority(2),
  };
  const commandPriority = (envelope: CommandEnvelope) =>
    envelope.settleOnly
      ? 0
      : { control: 0, user: 1, normal: 2 }[orchestrationCommandLane(envelope.command.type)];
  const projectionDirty = yield* Ref.make(false);
  const projectionCatchUpInFlight = yield* Ref.make(false);
  const projectionRetryAttempts = yield* Ref.make(0);
  const projectionLastFailure = yield* Ref.make<string | null>(null);
  const projectionRecoveryScope = yield* Scope.make("sequential");
  yield* Effect.addFinalizer(() => Scope.close(projectionRecoveryScope, Exit.void));
  // Full projection repair is multi-minute on large state DBs. Coalesce concurrent
  // callers onto one rebuild and skip thrash when a repair just completed.
  type ProjectionRepairError = OrchestrationDispatchError | OrchestrationEventStoreError;
  const projectionRepairInFlight = yield* Ref.make<Deferred.Deferred<
    OrchestrationReadModel,
    ProjectionRepairError
  > | null>(null);
  const lastSuccessfulProjectionRepairAtMs = yield* Ref.make(0);

  // Reactors can dispatch commands while consuming these events. Waiting for
  // a slow subscriber here would occupy command workers and block progress. Keep a
  // bounded live window; subscribers recover overflow from the durable log.
  const publishCommittedEvent = (event: OrchestrationEvent) =>
    eventPublicationLock
      .withPermits(1)(
        Effect.suspend(() =>
          event.sequence <= lastPublishedSequence
            ? Effect.void
            : PubSub.publish(eventPubSub, event).pipe(
                Effect.andThen(
                  Effect.sync(() => {
                    lastPublishedSequence = Math.max(lastPublishedSequence, event.sequence);
                  }),
                ),
              ),
        ),
      )
      .pipe(Effect.uninterruptible);

  const makeCommandTimeoutError = (command: OrchestrationCommand) =>
    new OrchestrationCommandTimeoutError({
      commandId: command.commandId,
      commandType: command.type,
      timeoutMs: ORCHESTRATION_DISPATCH_TIMEOUT_MS,
    });

  const makeCommandInternalError = (
    command: OrchestrationCommand,
    detail = "The orchestration worker crashed before the command could finish.",
  ) =>
    new OrchestrationCommandInternalError({
      commandId: command.commandId,
      commandType: command.type,
      detail,
    });

  const validateCommandReceiptIdentity = (
    receipt: OrchestrationCommandReceipt,
    fingerprint: OrchestrationCommandFingerprint,
  ): Effect.Effect<void, OrchestrationCommandIdentityCollisionError> => {
    if (
      receipt.fingerprintVersion === fingerprint.version &&
      receipt.commandFingerprint === fingerprint.value
    ) {
      return Effect.void;
    }
    const detail =
      receipt.fingerprintVersion === null || receipt.commandFingerprint === null
        ? "The stored receipt predates verifiable command fingerprints; retry with a new command ID."
        : "The command ID is already bound to different command content.";
    return Effect.fail(
      new OrchestrationCommandIdentityCollisionError({
        commandId: receipt.commandId,
        detail,
      }),
    );
  };

  const validateAcceptedAttachmentRetry = (
    command: OrchestrationCommand,
    principal: ManagedAttachmentPrincipal,
  ): Effect.Effect<void, OrchestrationCommandPreviouslyRejectedError | PersistenceSqlError> =>
    Effect.gen(function* () {
      const claim = commandAttachmentClaim(command);
      if (!claim) return;
      const requestedIds = claim.attachments
        .filter((attachment) => attachment.type === "image" || attachment.type === "file")
        .map((attachment) => attachment.id)
        .sort();
      const claimed = yield* Effect.forEach(
        requestedIds,
        (attachmentId) => managedAttachments.findClaimedById({ attachmentId }),
        { concurrency: 1 },
      );
      const claimedAttachments = claimed.flatMap((attachment) =>
        Option.isSome(attachment) ? [attachment.value] : [],
      );
      const exactIdentity =
        requestedIds.length === claimedAttachments.length &&
        claimedAttachments.every(
          (attachment) =>
            attachment.ownerThreadId === claim.threadId &&
            attachment.ownerKind === principal.ownerKind &&
            attachment.ownerId === principal.ownerId &&
            attachment.claimMessageId === claim.messageId,
        );
      if (!exactIdentity) {
        return yield* new OrchestrationCommandPreviouslyRejectedError({
          commandId: command.commandId,
          detail:
            "The command ID was already accepted with a different managed attachment set or owner.",
        });
      }
    });

  const resolveStoredCommandOutcome = (
    command: OrchestrationCommand,
    principal: ManagedAttachmentPrincipal,
    settleOnly: boolean,
  ): Effect.Effect<{ sequence: number }, OrchestrationDispatchError, never> =>
    Effect.gen(function* () {
      const receiptExit = yield* Effect.exit(
        commandReceiptRepository.getByCommandId({
          commandId: command.commandId,
        }),
      );
      const existingReceipt = receiptExit._tag === "Success" ? receiptExit.value : Option.none();
      if (Option.isNone(existingReceipt)) {
        return yield* makeCommandTimeoutError(command);
      }
      const fingerprint = fingerprintOrchestrationCommand(command);
      yield* validateCommandReceiptIdentity(existingReceipt.value, fingerprint);
      if (existingReceipt.value.status === "accepted") {
        if (!settleOnly) yield* validateAcceptedAttachmentRetry(command, principal);
        return {
          sequence: existingReceipt.value.resultSequence,
        };
      }
      return yield* new OrchestrationCommandPreviouslyRejectedError({
        commandId: command.commandId,
        detail: existingReceipt.value.error ?? "Previously rejected.",
      });
    });

  // When persisted command reconciliation detects a projection gap, supervise retries while idle instead of waiting
  // for unrelated future traffic to rediscover the dirty cursor.
  const scheduleProjectionCatchUp: (input: {
    readonly eventType: OrchestrationEvent["type"];
    readonly sequence: number;
  }) => Effect.Effect<void> = Effect.fn(function* (input) {
    const shouldStart = yield* Ref.modify(
      projectionCatchUpInFlight,
      (inFlight): readonly [boolean, boolean] => [!inFlight, true],
    );
    if (!shouldStart) {
      return;
    }

    yield* Effect.logWarning("scheduling orchestration projection catch-up").pipe(
      Effect.annotateLogs({
        eventType: input.eventType,
        sequence: input.sequence,
      }),
    );
    const recoverUntilHealthy = Effect.gen(function* () {
      while (yield* Ref.get(projectionDirty)) {
        const outcome = yield* Effect.exit(
          maintenanceLock.withPermits(1)(
            projectionPipeline.bootstrap.pipe(
              Effect.andThen(Ref.set(projectionDirty, false)),
              Effect.andThen(Ref.set(projectionRetryAttempts, 0)),
              Effect.andThen(Ref.set(projectionLastFailure, null)),
            ),
          ),
        );
        if (outcome._tag === "Success") {
          yield* Effect.log("orchestration projection catch-up completed").pipe(
            Effect.annotateLogs({
              eventType: input.eventType,
              sequence: input.sequence,
            }),
          );
          return;
        }

        const retryAttempts = yield* Ref.updateAndGet(
          projectionRetryAttempts,
          (attempts) => attempts + 1,
        );
        const failure = Cause.pretty(outcome.cause);
        yield* Ref.set(projectionLastFailure, failure);
        const retryDelayMs =
          PROJECTION_RECOVERY_RETRY_DELAYS_MS[
            Math.min(retryAttempts - 1, PROJECTION_RECOVERY_RETRY_DELAYS_MS.length - 1)
          ] ?? 30_000;
        yield* Effect.logWarning("orchestration projection catch-up failed; retrying").pipe(
          Effect.annotateLogs({
            eventType: input.eventType,
            sequence: input.sequence,
            retryAttempts,
            retryDelayMs,
            cause: failure,
          }),
        );
        yield* Effect.sleep(`${retryDelayMs} millis`);
      }
    }).pipe(
      Effect.ensuring(Ref.set(projectionCatchUpInFlight, false)),
      // A dirty notification can arrive while the previous supervisor is
      // completing. Recheck after surrendering its claim; interruption skips
      // this tail so scope closure cannot launch another recovery fiber.
      Effect.andThen(Ref.get(projectionDirty)),
      Effect.flatMap((dirty) => (dirty ? scheduleProjectionCatchUp(input) : Effect.void)),
    );

    yield* recoverUntilHealthy.pipe(Effect.forkIn(projectionRecoveryScope), Effect.asVoid);
  });

  const getProjectionCatchUpStatus: OrchestrationEngineShape["getProjectionCatchUpStatus"] =
    Effect.gen(function* () {
      const [dirty, inFlight, retryAttempts, lastFailure] = yield* Effect.all([
        Ref.get(projectionDirty),
        Ref.get(projectionCatchUpInFlight),
        Ref.get(projectionRetryAttempts),
        Ref.get(projectionLastFailure),
      ]);
      // Lag is measured directly from the cursor table so a projector that
      // stalled without tripping the recovery dirty flag (or whose cursor row
      // was deleted by an interrupted repair) is still visible here. Only the
      // snapshot-fence cursors are lag-scored: the live path advances each
      // per-projector cursor only when its predicate matches (checkpoints
      // rejects every live event), so individual cursors legitimately trail
      // the journal between bootstraps and scoring them would report a healthy
      // system as permanently degraded. Missing rows follow that same fence
      // scope: predicate-specific cursors are legitimately absent until their
      // first matching event, while a missing required fence cursor makes the
      // snapshot sequence incomplete. A read
      // failure must not masquerade as health: the probe still answers (a
      // failing /health body is worse than a degraded one), but reports
      // state "unknown" so a database outage is distinguishable from both a
      // healthy system and a diagnosed lag.
      const lag = yield* Effect.gen(function* () {
        const highWaterSequence = yield* eventStore.getHighWaterSequence();
        const stateRows = yield* sql<{
          readonly projector: string;
          readonly lastAppliedSequence: number;
        }>`
          SELECT projector, last_applied_sequence AS "lastAppliedSequence"
          FROM projection_state
        `;
        const sequenceByProjector = new Map(
          stateRows.map((row) => [row.projector, row.lastAppliedSequence] as const),
        );
        const lagByProjector: Record<string, number> = {};
        const missingProjectors: string[] = [];
        for (const projector of REQUIRED_SNAPSHOT_PROJECTORS) {
          const sequence = sequenceByProjector.get(projector);
          if (sequence === undefined) {
            continue;
          }
          const projectorLag = highWaterSequence - sequence;
          if (projectorLag > 0) {
            lagByProjector[projector] = projectorLag;
          }
        }
        if (stateRows.length > 0) {
          for (const projector of REQUIRED_SNAPSHOT_PROJECTORS) {
            if (!sequenceByProjector.has(projector)) {
              missingProjectors.push(projector);
            }
          }
        }
        return { probeFailed: false, highWaterSequence, lagByProjector, missingProjectors };
      }).pipe(
        Effect.catch(() =>
          Effect.succeed({
            probeFailed: true,
            highWaterSequence: 0,
            lagByProjector: {} as Record<string, number>,
            missingProjectors: [] as string[],
          }),
        ),
      );
      const degraded =
        dirty || lag.missingProjectors.length > 0 || Object.keys(lag.lagByProjector).length > 0;
      return {
        // A failed probe with the dirty flag set is still a known degradation;
        // "unknown" is reserved for a failed probe with no other evidence.
        state: degraded ? "degraded" : lag.probeFailed ? "unknown" : "healthy",
        inFlight,
        retryAttempts,
        lastFailure,
        highWaterSequence: lag.highWaterSequence,
        lagByProjector: lag.lagByProjector,
        missingProjectors: lag.missingProjectors,
      };
    });

  const refreshCommandReadModelFromProjectionState = Effect.gen(function* () {
    const nextCommandReadModel = yield* projectionSnapshotQuery.getCommandReadModel();
    const hotRows = yield* sql<{ readonly sequence: number }>`
      SELECT last_applied_sequence AS sequence FROM projection_state
      WHERE projector = 'projection.hot'
    `;
    // Command rows belong to the hot phase. A lagging shell cursor must neither
    // discard newer command state nor prevent a shell-only refresh from removing
    // purged rows. The transport snapshot keeps its separate, conservative fence.
    const commandSequence = Math.max(
      nextCommandReadModel.snapshotSequence,
      hotRows[0]?.sequence ?? 0,
    );
    if (commandSequence < commandReadModel.snapshotSequence) {
      return commandReadModel;
    }
    commandReadModel = { ...nextCommandReadModel, snapshotSequence: commandSequence };
    detailThreadOrder.clear();
    return commandReadModel;
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logError("failed to refresh orchestration command read model").pipe(
        Effect.annotateLogs({
          cause: Cause.pretty(cause),
        }),
        Effect.flatMap(() =>
          Effect.fail(
            new OrchestrationCommandInternalError({
              commandId: "repair-local-state",
              commandType: ORCHESTRATION_WS_METHODS.repairState,
              detail:
                "Projection state changed, but the refreshed command snapshot could not be loaded.",
            }),
          ),
        ),
      ),
    ),
  );

  const overlayThread = (
    model: OrchestrationReadModel,
    thread: OrchestrationReadModel["threads"][number],
  ): OrchestrationReadModel => {
    const existingThread = model.threads.find((entry) => entry.id === thread.id);
    // The command cache may contain only deltas received since a restart.
    // Durable detail includes the complete text, now including pending chunks.
    // Overlaying that detail with a partial cache would truncate completion.
    const hasThread = existingThread !== undefined;
    return {
      ...model,
      threads: hasThread
        ? model.threads.map((entry) => (entry.id === thread.id ? thread : entry))
        : [...model.threads, thread],
    };
  };

  const loadThreadDetailForDecider = (
    command: OrchestrationCommand,
    model: OrchestrationReadModel,
    threadId: ThreadId,
  ): Effect.Effect<OrchestrationReadModel, OrchestrationDispatchError> =>
    (command.type === "thread.fork.create" && command.importedMessages === "source-thread"
      ? projectionSnapshotQuery.getThreadDetailForExportById(threadId)
      : projectionSnapshotQuery.getThreadDetailById(threadId)
    ).pipe(
      Effect.map((threadOption) =>
        Option.match(threadOption, {
          onNone: () => model,
          onSome: (thread) => overlayThread(model, thread),
        }),
      ),
      Effect.mapError(
        (error) =>
          new OrchestrationCommandInternalError({
            commandId: command.commandId,
            commandType: command.type,
            detail: `Failed to load thread detail for command validation: ${error.message}`,
          }),
      ),
    );

  // The aggregate worker serializes this lookup with rewinds. Memoize only
  // the last turn per thread so streaming never scans history per token.
  const lastAssistantTurn = new Map<ThreadId, { turnId: TurnId; removed: boolean }>();
  const isAssistantTurnRemovedUnderLock = Effect.fnUntraced(function* (
    threadId: ThreadId,
    turnId: TurnId,
  ) {
    const cached = lastAssistantTurn.get(threadId);
    if (cached?.turnId === turnId) return cached.removed;
    const rows = yield* selectTurnRemoval(sql, threadId, turnId).pipe(
      Effect.mapError(toPersistenceSqlError("OrchestrationEngine.isAssistantTurnRemovedUnderLock")),
    );
    const removed = rows.length > 0;
    if (lastAssistantTurn.size >= 256) lastAssistantTurn.clear();
    lastAssistantTurn.set(threadId, { turnId, removed });
    return removed;
  });

  const buildDeciderReadModel = (
    command: OrchestrationCommand,
  ): Effect.Effect<OrchestrationReadModel, OrchestrationDispatchError> => {
    switch (command.type) {
      case "thread.handoff.create":
      case "thread.fork.create":
        return loadThreadDetailForDecider(command, commandReadModel, command.sourceThreadId);
      case "thread.claude-cache.set":
        return command.hold
          ? loadThreadDetailForDecider(command, commandReadModel, command.threadId)
          : Effect.succeed(commandReadModel);
      case "thread.turn.start": {
        const modelWithSourcePlan = command.sourceProposedPlan
          ? loadThreadDetailForDecider(
              command,
              commandReadModel,
              command.sourceProposedPlan.threadId,
            )
          : Effect.succeed(commandReadModel);
        if (!command.asyncUserInputResponse) return modelWithSourcePlan;

        // Both identities are reserved in the durable transcript. A source plan
        // can also be present, so overlay the messages on the hydrated model.
        const messageIds = new Set([
          command.asyncUserInputResponse.messageId,
          command.message.messageId,
        ]);
        return Effect.all([
          modelWithSourcePlan,
          Effect.forEach(messageIds, (messageId) =>
            messageRepository.getByThreadAndMessageId({ threadId: command.threadId, messageId }),
          ).pipe(
            Effect.mapError(
              (error) =>
                new OrchestrationCommandInternalError({
                  commandId: command.commandId,
                  commandType: command.type,
                  detail: `Failed to load asynchronous question and response identities: ${error.message}`,
                }),
            ),
          ),
        ]).pipe(
          Effect.map(([model, stored]) => {
            const thread = model.threads.find((entry) => entry.id === command.threadId);
            if (!thread) return model;
            const messages = stored
              .filter(Option.isSome)
              .map(({ value }) => orchestrationMessageFromStoredMessage(value));
            return overlayThread(model, {
              ...thread,
              messages: [
                ...thread.messages.filter(
                  (entry) => !messages.some((message) => message.id === entry.id),
                ),
                ...messages,
              ],
            });
          }),
        );
      }
      case "thread.conversation.rollback":
      case "thread.message.edit-and-resend":
      case "thread.approval.respond":
      case "thread.user-input.respond":
      case "thread.sidechat.expire":
        return loadThreadDetailForDecider(command, commandReadModel, command.threadId);
      case "thread.message.user.bind-turn":
      case "thread.message.user.set-turn-boundary": {
        const thread = commandReadModel.threads.find((entry) => entry.id === command.threadId);
        if (!thread || thread.messages.some((entry) => entry.id === command.messageId)) {
          return Effect.succeed(commandReadModel);
        }
        return messageRepository
          .getByThreadAndMessageId({ threadId: command.threadId, messageId: command.messageId })
          .pipe(
            Effect.mapError(
              (error) =>
                new OrchestrationCommandInternalError({
                  commandId: command.commandId,
                  commandType: command.type,
                  detail: `Failed to load the user message for turn binding: ${error.message}`,
                }),
            ),
            Effect.map((message) =>
              Option.isNone(message)
                ? commandReadModel
                : overlayThread(commandReadModel, {
                    ...thread,
                    messages: [
                      ...thread.messages,
                      orchestrationMessageFromStoredMessage(message.value),
                    ],
                  }),
            ),
          );
      }
      case "thread.message.assistant.delta": {
        // The command model only holds messages touched since startup. The
        // first delta for any other message reads that exact row, so a late
        // delta for a message finalized before a restart cannot reopen it.
        const thread = commandReadModel.threads.find((entry) => entry.id === command.threadId);
        if (!thread || thread.messages.some((entry) => entry.id === command.messageId)) {
          return Effect.succeed(commandReadModel);
        }
        return messageRepository
          .getByThreadAndMessageId({ threadId: command.threadId, messageId: command.messageId })
          .pipe(
            Effect.mapError(
              (error) =>
                new OrchestrationCommandInternalError({
                  commandId: command.commandId,
                  commandType: command.type,
                  detail: `Failed to load the streamed assistant message: ${error.message}`,
                }),
            ),
            Effect.map((message) =>
              Option.isNone(message)
                ? commandReadModel
                : overlayThread(commandReadModel, {
                    ...thread,
                    messages: [orchestrationMessageFromStoredMessage(message.value)],
                  }),
            ),
          );
      }
      case "thread.message.assistant.complete":
        // Read the exact message, including a resumed message older than the
        // transcript window. This avoids loading a whole thread to finalize it.
        return messageRepository
          .getByThreadAndMessageId({ threadId: command.threadId, messageId: command.messageId })
          .pipe(
            Effect.mapError(
              (error) =>
                new OrchestrationCommandInternalError({
                  commandId: command.commandId,
                  commandType: command.type,
                  detail: `Failed to load the complete assistant message: ${error.message}`,
                }),
            ),
            Effect.flatMap((message) => {
              const model = commandReadModel.threads.some((entry) => entry.id === command.threadId)
                ? Effect.succeed(commandReadModel)
                : loadThreadDetailForDecider(command, commandReadModel, command.threadId);
              return model.pipe(
                Effect.map((readModel) => {
                  const thread = readModel.threads.find((entry) => entry.id === command.threadId);
                  // A missing projection row must not discard text still in cache.
                  // SQL failures stay errors; a present row remains authoritative.
                  if (!thread || Option.isNone(message)) return readModel;
                  return overlayThread(readModel, {
                    ...thread,
                    messages: [orchestrationMessageFromStoredMessage(message.value)],
                  });
                }),
              );
            }),
          );
      default:
        return Effect.succeed(commandReadModel);
    }
  };

  // Rebuild only the project/space projection rows and snapshot cursors.
  // Existing thread/chat projection rows stay in place so older installs do not
  // lose history that is no longer fully represented in orchestration_events.
  const resetDerivedProjectionState = sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`DELETE FROM projection_spaces`;
      yield* sql`DELETE FROM projection_projects`;
      yield* sql`
        DELETE FROM projection_state
        WHERE projector IN ${sql.in(PROJECT_METADATA_SNAPSHOT_PROJECTORS)}
      `;
    }),
  );

  const backupDerivedProjectionState = sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`DROP TABLE IF EXISTS temp_repair_projection_spaces`;
      yield* sql`DROP TABLE IF EXISTS temp_repair_projection_projects`;
      yield* sql`DROP TABLE IF EXISTS temp_repair_projection_state`;
      yield* sql`CREATE TEMP TABLE temp_repair_projection_spaces AS SELECT * FROM projection_spaces`;
      yield* sql`CREATE TEMP TABLE temp_repair_projection_projects AS SELECT * FROM projection_projects`;
      yield* sql`CREATE TEMP TABLE temp_repair_projection_state AS SELECT * FROM projection_state`;
    }),
  );

  const restoreDerivedProjectionState = sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`DELETE FROM projection_spaces`;
      yield* sql`INSERT INTO projection_spaces SELECT * FROM temp_repair_projection_spaces`;
      yield* sql`DELETE FROM projection_projects`;
      yield* sql`INSERT INTO projection_projects SELECT * FROM temp_repair_projection_projects`;
      yield* sql`DELETE FROM projection_state`;
      yield* sql`INSERT INTO projection_state SELECT * FROM temp_repair_projection_state`;
    }),
  );

  const dropProjectionRepairBackup = sql.withTransaction(
    Effect.gen(function* () {
      yield* sql`DROP TABLE IF EXISTS temp_repair_projection_spaces`;
      yield* sql`DROP TABLE IF EXISTS temp_repair_projection_projects`;
      yield* sql`DROP TABLE IF EXISTS temp_repair_projection_state`;
    }),
  );

  const verifyProjectionRepairFence = (repairFence: number) =>
    Effect.gen(function* () {
      if (repairFence === 0) {
        return;
      }
      const rows = yield* sql<{
        readonly projector: string;
        readonly lastAppliedSequence: number;
      }>`
        SELECT
          projector,
          last_applied_sequence AS "lastAppliedSequence"
        FROM projection_state
        WHERE projector IN ${sql.in(REQUIRED_REPAIR_PROJECTORS)}
      `;
      const cursorByProjector = new Map(
        rows.map((row) => [row.projector, row.lastAppliedSequence] as const),
      );
      const laggingProjectors = REQUIRED_REPAIR_PROJECTORS.filter(
        (projector) => (cursorByProjector.get(projector) ?? -1) < repairFence,
      );
      if (laggingProjectors.length > 0) {
        return yield* new OrchestrationCommandInternalError({
          commandId: "repair-local-state",
          commandType: ORCHESTRATION_WS_METHODS.repairState,
          detail:
            `Rebuilt local projections did not reach captured event fence ${repairFence}. ` +
            `Lagging projectors: ${laggingProjectors.join(", ")}.`,
        });
      }
    }).pipe(
      Effect.catchTag("SqlError", (sqlError) =>
        Effect.fail(
          new OrchestrationCommandInternalError({
            commandId: "repair-local-state",
            commandType: ORCHESTRATION_WS_METHODS.repairState,
            detail: `Failed to verify the rebuilt projection fence: ${sqlError.message}`,
          }),
        ),
      ),
    );

  // Callers must build this effect inside a fiber (see `runEnvelope`): the body
  // runs synchronously, so anything it throws is only contained when it is raised
  // while an effect is being evaluated.
  const processEnvelope = (envelope: CommandEnvelope): Effect.Effect<void, never> => {
    const remainingBudgetMs = Math.max(0, envelope.deadlineAtMs - Date.now());
    const commandFingerprint = fingerprintOrchestrationCommand(envelope.command);
    // A materialized goal file is a candidate until its command commits: the
    // write happens before invariants run, so a rejection must drop it instead
    // of leaving up to the payload bound on disk. `goalFileCommitted` flips only
    // after the commit transaction resolves — a timed-out command that turns out
    // to have committed (accepted receipt) keeps its file.
    let materializedGoalFilePath: string | undefined;
    let materializedGoalFileWrite: Promise<string> | undefined;
    let goalFileCommitted = false;
    let commitAttempted = false;
    let reconciliationAttempted = false;
    const discardUncommittedGoalFile = Effect.gen(function* () {
      if (goalFileCommitted) {
        return;
      }
      // An interrupt can land while the write is still in flight — the yield
      // assignment in the command body then never runs, and unlinking first
      // would race the write. Await it so the cleanup sees the settled path.
      const pendingWrite = materializedGoalFileWrite;
      if (pendingWrite !== undefined) {
        const settledPath = yield* Effect.promise(() =>
          pendingWrite.then(
            (path) => path,
            () => undefined,
          ),
        );
        materializedGoalFilePath ??= settledPath;
        materializedGoalFileWrite = undefined;
      }
      const filePath = materializedGoalFilePath;
      materializedGoalFilePath = undefined;
      if (filePath === undefined) {
        return;
      }
      // The flag alone cannot prove non-commit: an interrupt delivered inside
      // the commit transaction can land the write without the flag statement
      // ever running. The accepted receipt is the source of truth — a command
      // with one owns its file; only a command with none loses the candidate.
      const receiptExit = yield* Effect.exit(
        commandReceiptRepository.getByCommandId({ commandId: envelope.command.commandId }),
      );
      // A failed lookup cannot establish non-commit. Leave the candidate for
      // a later authoritative prune rather than deleting an accepted objective.
      if (receiptExit._tag === "Failure") return;
      const receipt = receiptExit.value;
      if (Option.isSome(receipt) && receipt.value.status === "accepted") {
        return;
      }
      yield* Effect.promise(() => discardMaterializedThreadGoalFile(filePath));
    });
    const reconcileCommandReadModelUnderLock = Effect.suspend(() => {
      if (!commitAttempted || reconciliationAttempted) return Effect.void;
      reconciliationAttempted = true;
      return Effect.gen(function* () {
        const persistedEvents = yield* Stream.runCollect(
          eventStore.readFromSequence(commandReadModel.snapshotSequence),
        ).pipe(Effect.map((chunk): OrchestrationEvent[] => Array.from(chunk)));
        if (persistedEvents.length === 0) {
          return;
        }

        let nextCommandReadModel = commandReadModel;
        let rewoundThreadIds: Set<ThreadId> | undefined;
        for (const persistedEvent of persistedEvents) {
          nextCommandReadModel = yield* projectEvent(nextCommandReadModel, persistedEvent);
          if (
            persistedEvent.type === "thread.reverted" ||
            (persistedEvent.type === "thread.conversation-rolled-back" &&
              persistedEvent.payload.numTurns > 0)
          ) {
            (rewoundThreadIds ??= new Set()).add(persistedEvent.payload.threadId);
          }
        }
        if (rewoundThreadIds) {
          nextCommandReadModel = yield* refreshLatestTurnsAfterRewind(nextCommandReadModel, [
            ...rewoundThreadIds,
          ]);
        }
        commandReadModel = compactIdleCommandReadModelDetail(nextCommandReadModel, persistedEvents);

        for (const persistedEvent of persistedEvents) {
          yield* publishCommittedEvent(persistedEvent);
        }
        yield* Ref.set(projectionDirty, true);
        const lastEvent = persistedEvents.at(-1)!;
        yield* scheduleProjectionCatchUp({
          eventType: lastEvent.type,
          sequence: lastEvent.sequence,
        });
      });
    });
    const reconcileCommandReadModelAfterDispatchFailure = Effect.suspend(() =>
      !commitAttempted || reconciliationAttempted
        ? Effect.void
        : maintenanceLock.withPriority(commandPriority(envelope))(
            reconcileCommandReadModelUnderLock,
          ),
    );

    const runCommand = Effect.gen(function* () {
      const shouldSkip = yield* Ref.modify(envelope.executionState, (state) => {
        if (state === "abandoned") {
          return [true, state] as const;
        }
        return [false, "in-flight"] as const;
      });
      if (shouldSkip) {
        return;
      }

      if (remainingBudgetMs === 0) {
        return yield* makeCommandTimeoutError(envelope.command);
      }

      const existingReceipt = yield* commandReceiptRepository.getByCommandId({
        commandId: envelope.command.commandId,
      });
      if (Option.isSome(existingReceipt)) {
        const identityResult = yield* Effect.result(
          validateCommandReceiptIdentity(existingReceipt.value, commandFingerprint),
        );
        if (identityResult._tag === "Failure") {
          yield* Deferred.fail(envelope.result, identityResult.failure);
          return;
        }
        if (existingReceipt.value.status === "accepted") {
          // Settlement reads a fingerprint-bound receipt and cannot reclaim or
          // deliver attachments. Its verdict must survive reconnect ownership changes.
          if (!envelope.settleOnly) {
            yield* validateAcceptedAttachmentRetry(envelope.command, envelope.attachmentPrincipal);
          }
          yield* Deferred.succeed(envelope.result, {
            sequence: existingReceipt.value.resultSequence,
          });
          return;
        }
        yield* Deferred.fail(
          envelope.result,
          new OrchestrationCommandPreviouslyRejectedError({
            commandId: envelope.command.commandId,
            detail: existingReceipt.value.error ?? "Previously rejected.",
          }),
        );
        return;
      }

      if (envelope.settleOnly) {
        const detail =
          "The connection was interrupted before this message was accepted. Please send it again.";
        const aggregateRef = commandToAggregateRef(envelope.command);
        // This runs under the same commit lock as normal dispatch. The
        // receipt fences a delayed original RPC, including one still outside
        // the engine in startup/normalization when settlement arrived.
        const inserted = yield* maintenanceLock.withPriority(commandPriority(envelope))(
          commandReceiptRepository.insert({
            commandId: envelope.command.commandId,
            aggregateKind: aggregateRef.aggregateKind,
            aggregateId: aggregateRef.aggregateId,
            acceptedAt: new Date().toISOString(),
            resultSequence: commandReadModel.snapshotSequence,
            status: "rejected",
            error: detail,
            fingerprintVersion: commandFingerprint.version,
            commandFingerprint: commandFingerprint.value,
          }),
        );
        if (!inserted) {
          return yield* makeCommandInternalError(
            envelope.command,
            "Failed to settle the original message.",
          );
        }
        yield* Deferred.fail(
          envelope.result,
          new OrchestrationCommandPreviouslyRejectedError({
            commandId: envelope.command.commandId,
            detail,
          }),
        );
        return;
      }

      let command: OrchestrationCommand = envelope.command;
      if (command.type === "thread.turn.start") {
        const pendingImport = yield* sql<{ readonly thread_id: string }>`
          SELECT thread_id FROM project_import_origins
          WHERE thread_id = ${command.threadId} AND status = 'pending'
          LIMIT 1
        `.pipe(Effect.mapError(toPersistenceSqlError("OrchestrationEngine.pendingProjectImport")));
        if (pendingImport.length > 0) {
          return yield* new OrchestrationCommandInvariantError({
            commandType: command.type,
            detail:
              "This conversation is still being imported. Finish or retry its import before sending a message.",
          });
        }
      }
      const claimInput = commandAttachmentClaim(command);
      if (claimInput) {
        const attachmentCommand = command;
        const attachments = yield* Effect.forEach(
          claimInput.attachments,
          (attachment) => {
            if (attachment.type === "assistant-selection") {
              return Effect.succeed<ChatAttachment>(attachment);
            }
            return managedAttachments
              .findServerOwned({
                attachmentId: attachment.id,
                ownerThreadId: claimInput.threadId,
                ownerKind: envelope.attachmentPrincipal.ownerKind,
                ownerId: envelope.attachmentPrincipal.ownerId,
                now: new Date().toISOString(),
              })
              .pipe(
                Effect.flatMap((found) =>
                  Option.match(found, {
                    onNone: () =>
                      Effect.fail(
                        new OrchestrationCommandInvariantError({
                          commandType: attachmentCommand.type,
                          detail: `Managed attachment ${attachment.id} is unavailable, expired, or owned by another session/thread.`,
                        }),
                      ),
                    onSome: (blob) => {
                      if (
                        (blob.kind !== "image" && blob.kind !== "file") ||
                        (attachmentCommand.type !== "thread.turn.start" && blob.kind !== "image")
                      ) {
                        return Effect.fail(
                          new OrchestrationCommandInvariantError({
                            commandType: attachmentCommand.type,
                            detail: `Managed attachment ${attachment.id} has unsupported kind '${blob.kind}'.`,
                          }),
                        );
                      }
                      return Effect.succeed<ChatAttachment>({
                        type: blob.kind,
                        id: blob.attachmentId,
                        name: blob.originalName,
                        mimeType: blob.mimeType,
                        sizeBytes: blob.sizeBytes!,
                        ...(attachmentCommand.type !== "thread.turn.start" &&
                        attachment.type === "image" &&
                        attachment.sourcePath !== undefined
                          ? { sourcePath: attachment.sourcePath }
                          : {}),
                      });
                    },
                  }),
                ),
              );
          },
          { concurrency: 1 },
        );
        command =
          attachmentCommand.type === "thread.turn.start"
            ? { ...attachmentCommand, message: { ...attachmentCommand.message, attachments } }
            : attachmentCommand.type === "thread.message.assistant.complete" ||
                attachmentCommand.type === "thread.message.assistant.delta"
              ? {
                  ...attachmentCommand,
                  attachments: attachments.filter((item) => item.type === "image"),
                }
              : attachmentCommand;
      }

      if (command.type === "thread.meta.update" && isOversizedThreadGoal(command.goal)) {
        // A goal is re-injected into every provider turn — a huge inline goal
        // would bloat each prompt. Materialize it to a per-command file and
        // persist a resolvable "read this file" reference instead (same
        // contract Codex uses for oversized input). The per-command filename
        // keeps a rejected update from overwriting the file a live reference
        // still points at; the reference only commits if the command does.
        const goalCommand = command;
        const oversizedGoal = command.goal;
        // Keep the write promise reachable from cleanup: an interrupt during
        // the await must not unlink underneath a write that still lands.
        const goalFileWrite = materializeThreadGoalFile({
          stateDir: serverConfig.stateDir,
          threadId: goalCommand.threadId,
          commandId: goalCommand.commandId,
          goal: oversizedGoal,
        });
        materializedGoalFileWrite = goalFileWrite;
        const goalFilePath = yield* Effect.tryPromise({
          try: () => goalFileWrite,
          catch: () =>
            makeCommandInternalError(
              goalCommand,
              "Could not materialize the oversized thread goal to a file.",
            ),
        });
        materializedGoalFilePath = goalFilePath;
        command = { ...goalCommand, goal: threadGoalFileReference(goalFilePath) };
      }

      let resolvedGoal: string | null = null;
      if (command.type === "thread.meta.update" && command.goalAchieved === true) {
        const persistedGoal =
          commandReadModel.threads.find((entry) => entry.id === command.threadId)?.goal ?? "";
        const goalCommand = command;
        resolvedGoal = yield* Effect.promise(() =>
          readMaterializedThreadGoalText({
            stateDir: serverConfig.stateDir,
            threadId: goalCommand.threadId,
            goal: persistedGoal,
          }),
        );
      }

      const committedCommand = yield* maintenanceLock.withPriority(commandPriority(envelope))(
        Effect.gen(function* () {
          if (
            command.type === "thread.meta.update" &&
            command.expectedTitleSequence !== undefined
          ) {
            const currentTitleSequence = yield* eventStore
              .getThreadTitleHighWaterSequence(command.threadId)
              .pipe(
                Effect.mapError(() =>
                  makeCommandInternalError(
                    command,
                    "Could not verify the thread title revision before the conditional update.",
                  ),
                ),
              );
            if (currentTitleSequence !== command.expectedTitleSequence) {
              return yield* new OrchestrationCommandInvariantError({
                commandType: command.type,
                detail: `Thread '${command.threadId}' title changed before the conditional update.`,
              });
            }
          }

          if (command.type === "thread.claude-cache.set" && command.hold) {
            // Admission runs in the command worker, so a stop cannot slip between
            // this durable fence and the atomic review/session events below.
            const cancellation = yield* Stream.runHead(
              eventStore.readThreadEventsFromSequence(
                command.threadId,
                command.hold.sourceEventSequence,
                1,
                commandReadModel.snapshotSequence,
                [
                  "thread.session-stop-requested",
                  "thread.archived",
                  "thread.deleted",
                  "thread.sidechat-expired",
                  "thread.conversation-rolled-back",
                ],
              ),
            ).pipe(
              Effect.mapError(() =>
                makeCommandInternalError(
                  command,
                  "Could not verify Claude cache hold authorization.",
                ),
              ),
            );
            if (Option.isSome(cancellation)) {
              return yield* new OrchestrationCommandInvariantError({
                commandType: command.type,
                detail: COMMAND_PRODUCED_NO_EVENTS,
              });
            }
          }

          if (
            command.type === "thread.revert.complete" ||
            command.type === "thread.conversation.rollback.complete"
          ) {
            // Invalidate before attempting the transaction, including uncertain commits.
            lastAssistantTurn.delete(command.threadId);
          } else if (
            (command.type === "thread.message.assistant.delta" ||
              command.type === "thread.message.assistant.complete") &&
            command.turnId !== undefined &&
            (yield* isAssistantTurnRemovedUnderLock(command.threadId, command.turnId))
          ) {
            return yield* new OrchestrationTurnRemovedError({
              threadId: command.threadId,
              turnId: command.turnId,
            });
          }

          let deciderReadModel = yield* buildDeciderReadModel(command);
          if (command.type === "thread.turn.start" && command.gatewayCompletionPrecondition) {
            const thread = deciderReadModel.threads.find((entry) => entry.id === command.threadId);
            if (thread) {
              // Wake admission is serialized with user sends and Stop. Read
              // the committed message because the command cache omits this timestamp.
              const latestUserMessageAt = yield* messageRepository
                .getLatestUserMessageAt({ threadId: command.threadId })
                .pipe(
                  Effect.mapError((error) =>
                    makeCommandInternalError(
                      command,
                      `Failed to verify the last user message for gateway continuation: ${error.message}`,
                    ),
                  ),
                );
              deciderReadModel = overlayThread(deciderReadModel, {
                ...thread,
                latestUserMessageAt,
              });
            }
          }
          if (resolvedGoal !== null && command.type === "thread.meta.update") {
            const currentThread = deciderReadModel.threads.find(
              (entry) => entry.id === command.threadId,
            );
            if (currentThread !== undefined)
              deciderReadModel = overlayThread(deciderReadModel, {
                ...currentThread,
                goal: resolvedGoal,
              });
          }
          let backgroundTaskThreadIds: ReadonlySet<ThreadId> | undefined;
          if (command.type === "thread.archive" && command.includeAgentCreatedChildren) {
            // Compacted command state omits task activities; read the same persisted
            // thread-wide counts the client receives in its sidebar shells.
            const candidates = collectArchivedWithThread(
              deciderReadModel.threads,
              command.threadId,
              true,
            )
              .filter(
                (thread) =>
                  isAgentCreatedChildThread(thread) &&
                  canSessionFinishBackgroundTasks(thread.session?.status),
              )
              .map((thread) => thread.id);
            if (candidates.length > 0) {
              const shells = yield* projectionSnapshotQuery
                .getThreadShellsByIds(candidates)
                .pipe(
                  Effect.mapError((error) =>
                    makeCommandInternalError(
                      command,
                      `Failed to verify background tasks before archiving: ${error.message}`,
                    ),
                  ),
                );
              backgroundTaskThreadIds = new Set(
                shells
                  .filter((thread) => (thread.pendingBackgroundTaskCount ?? 0) > 0)
                  .map((thread) => thread.id),
              );
            }
          }
          const eventBase = yield* decideOrchestrationCommand({
            command,
            readModel: deciderReadModel,
            workspacePaths: deciderWorkspacePaths,
            backgroundTaskThreadIds,
          });
          const eventBases = Array.isArray(eventBase) ? eventBase : [eventBase];
          const transactionalCommitEffect: Effect.Effect<
            CommittedCommandResult,
            OrchestrationDispatchError,
            never
          > = Effect.gen(function* () {
            if (command.type === "thread.sidechat.expire") {
              // The timer may have fired before a live settings update while this
              // command waited in the queue. Validate at the persistence owner, since
              // interrupting the caller cannot withdraw an already-admitted envelope.
              // Standalone compatibility layers retain their original one-hour default.
              const expiryMs = Option.isSome(serverSettings)
                ? sidechatExpiryMs(
                    (yield* serverSettings.value.getSettings.pipe(
                      Effect.mapError(() =>
                        makeCommandInternalError(
                          command,
                          "Could not verify the side chat expiry setting.",
                        ),
                      ),
                    )).sidechatExpiry,
                  )
                : SIDECHAT_INACTIVITY_EXPIRY_MS;
              if (
                expiryMs === null ||
                Date.now() < Date.parse(command.expectedLastActivityAt) + expiryMs
              ) {
                return yield* new OrchestrationCommandInvariantError({
                  commandType: command.type,
                  detail: "Side chat is not due under the current expiry setting.",
                });
              }
            }
            const committedEvents: OrchestrationEvent[] = [];
            let nextCommandReadModel = commandReadModel;

            const attachmentClaim = commandAttachmentClaim(command);
            if (attachmentClaim) {
              const attachmentIds = attachmentClaim.attachments
                .filter((attachment) => attachment.type === "image" || attachment.type === "file")
                .map((attachment) => attachment.id);
              const claim = yield* managedAttachments.claimForAcceptedTurn({
                attachmentIds,
                ownerThreadId: attachmentClaim.threadId,
                ownerKind: envelope.attachmentPrincipal.ownerKind,
                ownerId: envelope.attachmentPrincipal.ownerId,
                commandId: command.commandId,
                messageId: attachmentClaim.messageId,
                now: new Date().toISOString(),
              });
              if (claim.status !== "claimed") {
                return yield* new OrchestrationCommandInvariantError({
                  commandType: command.type,
                  detail: `Managed attachment claim was rejected: ${claim.reason}.`,
                });
              }
            }

            // A checkpoint request must observe a durable cut of native events,
            // not the timing of two independent live subscriptions. The SQLite
            // transaction owns both this fence and the command receipt.
            const needsCheckpointFence = eventBases.some(
              (event) =>
                event.type === "thread.turn-start-requested" ||
                event.type === "thread.checkpoint-revert-requested" ||
                event.type === "thread.turn-diff-completed",
            );
            const checkpointRuntimeSequence = needsCheckpointFence
              ? ((yield* sql<{ readonly sequence: number }>`
                  SELECT COALESCE(MAX(sequence), 0) AS sequence FROM provider_runtime_events
                `)[0]?.sequence ?? 0)
              : undefined;
            for (let nextEvent of eventBases) {
              if (nextEvent.type === "thread.reverted") {
                const removed = yield* selectRevertedTurnIds(sql, nextEvent.payload);
                nextEvent = {
                  ...nextEvent,
                  payload: {
                    ...nextEvent.payload,
                    removedTurnIds: removed.map((row) => row.turnId),
                  },
                };
              } else if (
                nextEvent.type === "thread.conversation-rolled-back" &&
                nextEvent.payload.numTurns > 0 &&
                nextEvent.payload.removedTurnIds === undefined
              ) {
                // Older callers can omit the tail identities. Resolve them
                // against the same ordered rows as the rollback projection.
                const { threadId, messageId } = nextEvent.payload;
                const rows = yield* messageRepository.listByThreadId({ threadId });
                const removedTurnIds = collectTailTurnIds({
                  messages: rows.map((row) => ({ id: row.messageId, turnId: row.turnId })),
                  messageId,
                });
                nextEvent = { ...nextEvent, payload: { ...nextEvent.payload, removedTurnIds } };
              } else if (
                nextEvent.type === "thread.meta-updated" &&
                nextEvent.payload.projectId !== undefined
              ) {
                // These owners address threads by project as well as ID. Never
                // strand a schedule or a Hub worker midway through a family move.
                const id = nextEvent.payload.threadId;
                const [owner] = yield* sql<{ reason: string }>`
                  SELECT 'Reassign the automation before moving this thread.' AS reason
                  FROM automation_definitions WHERE archived_at IS NULL
                    AND (target_thread_id = ${id} OR source_thread_id = ${id})
                  UNION ALL SELECT 'This worker belongs to a Hub.'
                  FROM project_agent_managed_workers WHERE thread_id = ${id}
                  UNION ALL SELECT 'This thread belongs to an external integration.'
                  FROM external_mcp_tasks WHERE thread_id = ${id}
                  UNION ALL SELECT 'Finish importing this thread before moving it.'
                  FROM project_import_origins WHERE thread_id = ${id} AND status = 'pending'
                  LIMIT 1`;
                if (owner)
                  return yield* new OrchestrationCommandInvariantError({
                    commandType: command.type,
                    detail: owner.reason,
                  });
              }
              const savedEvent = yield* eventStore.append(
                checkpointRuntimeSequence === undefined
                  ? nextEvent
                  : {
                      ...nextEvent,
                      metadata: { ...nextEvent.metadata, checkpointRuntimeSequence },
                    },
              );
              nextCommandReadModel = yield* projectEvent(nextCommandReadModel, savedEvent);
              if (isShellMetadataEvent(savedEvent)) {
                yield* projectionPipeline.projectMetadataEvent(savedEvent);
              } else {
                yield* projectionPipeline.projectHotEventInCurrentTransaction(savedEvent);
              }
              committedEvents.push(savedEvent);
            }

            const lastSavedEvent = committedEvents.at(-1) ?? null;
            if (lastSavedEvent === null) {
              return yield* new OrchestrationCommandInvariantError({
                commandType: envelope.command.type,
                detail: COMMAND_PRODUCED_NO_EVENTS,
              });
            }

            const receiptInserted = yield* commandReceiptRepository.insert({
              commandId: envelope.command.commandId,
              aggregateKind: lastSavedEvent.aggregateKind,
              aggregateId: lastSavedEvent.aggregateId,
              acceptedAt: lastSavedEvent.occurredAt,
              resultSequence: lastSavedEvent.sequence,
              status: "accepted",
              error: null,
              fingerprintVersion: commandFingerprint.version,
              commandFingerprint: commandFingerprint.value,
            });
            if (!receiptInserted) {
              return yield* new OrchestrationCommandIdentityCollisionError({
                commandId: envelope.command.commandId,
                detail: "A receipt with this command ID appeared while the command was committing.",
              });
            }

            if (
              command.type === "thread.revert.complete" ||
              (command.type === "thread.conversation.rollback.complete" && command.numTurns > 0)
            ) {
              nextCommandReadModel = yield* refreshLatestTurnsAfterRewind(nextCommandReadModel, [
                command.threadId,
              ]);
            }
            return {
              committedEvents,
              lastSequence: lastSavedEvent.sequence,
              nextCommandReadModel,
            } as const;
          }).pipe(
            Effect.catchCause((cause): Effect.Effect<never, OrchestrationDispatchError, never> => {
              if (Cause.hasInterruptsOnly(cause)) {
                return Effect.interrupt;
              }
              const typedFailure = Cause.findErrorOption(cause);
              if (
                Option.isSome(typedFailure) &&
                (typedFailure.value instanceof OrchestrationCommandInvariantError ||
                  typedFailure.value instanceof OrchestrationCommandIdentityCollisionError)
              ) {
                return Effect.fail(typedFailure.value);
              }
              return Effect.logError(
                "orchestration command crashed inside persistence transaction",
              ).pipe(
                Effect.annotateLogs({
                  commandId: envelope.command.commandId,
                  commandType: envelope.command.type,
                  cause: Cause.pretty(cause),
                }),
                Effect.flatMap(() =>
                  Effect.fail(
                    makeCommandInternalError(
                      envelope.command,
                      "The command hit an unexpected internal error before it could be saved.",
                    ),
                  ),
                ),
              );
            }),
          );

          // The transaction and bounded publication are one cancellation
          // boundary. A committed model must not lose its publication after
          // the model has advanced. Waiting for maintenance remains cancellable.
          return yield* Effect.gen(function* () {
            commitAttempted = true;
            const committed = yield* sql
              .withTransaction(transactionalCommitEffect)
              .pipe(
                Effect.catchTag("SqlError", (sqlError) =>
                  Effect.fail(
                    toPersistenceSqlError("OrchestrationEngine.processEnvelope:transaction")(
                      sqlError,
                    ),
                  ),
                ),
              );
            commandReadModel = compactIdleCommandReadModelDetail(
              committed.nextCommandReadModel,
              committed.committedEvents,
            );
            for (const event of committed.committedEvents) {
              yield* publishCommittedEvent(event);
            }
            return committed;
          }).pipe(Effect.uninterruptible);
        }).pipe(
          Effect.onExit((exit) =>
            exit._tag === "Failure"
              ? reconcileCommandReadModelUnderLock.pipe(Effect.catchCause(() => Effect.void))
              : Effect.void,
          ),
        ),
      );

      // Commit is durable: the candidate file is now owned by the accepted
      // update and governed by the post-commit prune, not the failure cleanup.
      goalFileCommitted = true;

      // Goal-file housekeeping only runs once the command committed: the
      // accepted update decides which files still matter — a fresh oversized
      // goal keeps only its own file, a goal moved back inline / marked
      // achieved or a deleted thread drops the directory (also sweeping files
      // orphaned by rejected materializations). Rejected commands never reach
      // here, so a failure can't delete a file a live reference still uses.
      const goalFilesDropThreadId =
        command.type === "thread.delete"
          ? command.threadId
          : command.type === "thread.meta.update" &&
              (command.goal !== undefined || command.goalAchieved === true)
            ? command.threadId
            : null;
      if (goalFilesDropThreadId !== null) {
        yield* Effect.tryPromise({
          try: () =>
            pruneThreadGoalFiles({
              stateDir: serverConfig.stateDir,
              threadId: goalFilesDropThreadId,
              // Retain the committed goal's reference, including an unchanged
              // reference saved by Edit goal; achievement/inline goals have none.
              keepFileName:
                threadGoalFileNameFromReference({
                  stateDir: serverConfig.stateDir,
                  threadId: goalFilesDropThreadId,
                  goal:
                    committedCommand.nextCommandReadModel.threads.find(
                      (thread) => thread.id === goalFilesDropThreadId,
                    )?.goal ?? "",
                }) ?? undefined,
            }),
          catch: (error) => error,
        }).pipe(
          Effect.catch((error) =>
            Effect.logWarning("Thread goal file cleanup failed.", {
              threadId: goalFilesDropThreadId,
              error: error instanceof Error ? error.message : String(error),
            }),
          ),
        );
      }

      yield* Deferred.succeed(envelope.result, { sequence: committedCommand.lastSequence });
    }).pipe(
      // Interrupts never surface as a typed failure, so they need their own
      // cleanup hook. This finalizer is scoped to the gen, so it runs both when
      // the timeout race interrupts it and on an external worker interrupt —
      // after inner transaction finalizers, so the receipt read is definitive:
      // an accepted receipt means the commit landed and owns the file.
      Effect.onInterrupt(() => discardUncommittedGoalFile),
      Effect.timeoutOption(remainingBudgetMs),
      Effect.flatMap((outcome) =>
        Option.match(outcome, {
          onNone: () => Effect.fail(makeCommandTimeoutError(envelope.command)),
          onSome: Effect.succeed,
        }),
      ),
      Effect.catch((error: OrchestrationDispatchError) =>
        Effect.gen(function* () {
          yield* reconcileCommandReadModelAfterDispatchFailure.pipe(
            Effect.catch(() =>
              Effect.logWarning(
                "failed to reconcile orchestration read model after dispatch failure",
              ).pipe(
                Effect.annotateLogs({
                  commandId: envelope.command.commandId,
                  snapshotSequence: commandReadModel.snapshotSequence,
                }),
              ),
            ),
          );

          if (Schema.is(OrchestrationCommandTimeoutError)(error)) {
            const resolvedTimeoutOutcome = yield* resolveStoredCommandOutcome(
              envelope.command,
              envelope.attachmentPrincipal,
              envelope.settleOnly,
            ).pipe(
              Effect.match({
                onFailure: (resolvedError) => ({ _tag: "Left" as const, left: resolvedError }),
                onSuccess: (value) => ({ _tag: "Right" as const, right: value }),
              }),
            );
            if (resolvedTimeoutOutcome._tag === "Right") {
              yield* Deferred.succeed(envelope.result, resolvedTimeoutOutcome.right);
              return;
            }
            error = resolvedTimeoutOutcome.left;
          }

          if (Schema.is(OrchestrationCommandInvariantError)(error)) {
            const aggregateRef = commandToAggregateRef(envelope.command);
            yield* maintenanceLock.withPriority(commandPriority(envelope))(
              commandReceiptRepository
                .insert({
                  commandId: envelope.command.commandId,
                  aggregateKind: aggregateRef.aggregateKind,
                  aggregateId: aggregateRef.aggregateId,
                  acceptedAt: new Date().toISOString(),
                  resultSequence: commandReadModel.snapshotSequence,
                  status: "rejected",
                  error: error.message,
                  fingerprintVersion: commandFingerprint.version,
                  commandFingerprint: commandFingerprint.value,
                })
                .pipe(Effect.catch(() => Effect.void)),
            );
          }
          yield* discardUncommittedGoalFile;
          yield* Deferred.fail(envelope.result, error);
        }),
      ),
      Effect.catchCause((cause): Effect.Effect<void, never, never> => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.interrupt;
        }
        return Effect.gen(function* () {
          yield* reconcileCommandReadModelAfterDispatchFailure.pipe(
            Effect.catch(() =>
              Effect.logWarning(
                "failed to reconcile orchestration read model after unexpected worker failure",
              ).pipe(
                Effect.annotateLogs({
                  commandId: envelope.command.commandId,
                  snapshotSequence: commandReadModel.snapshotSequence,
                }),
              ),
            ),
          );

          yield* Effect.logError("orchestration worker crashed while processing command").pipe(
            Effect.annotateLogs({
              commandId: envelope.command.commandId,
              commandType: envelope.command.type,
              cause: Cause.pretty(cause),
            }),
          );

          const resolvedCrashOutcome = yield* resolveStoredCommandOutcome(
            envelope.command,
            envelope.attachmentPrincipal,
            envelope.settleOnly,
          ).pipe(
            Effect.match({
              onFailure: (resolvedError) => ({ _tag: "Left" as const, left: resolvedError }),
              onSuccess: (value) => ({ _tag: "Right" as const, right: value }),
            }),
          );

          if (resolvedCrashOutcome._tag === "Right") {
            yield* Deferred.succeed(envelope.result, resolvedCrashOutcome.right);
            return;
          }

          const resolvedError = resolvedCrashOutcome.left;
          yield* discardUncommittedGoalFile;
          yield* Deferred.fail(
            envelope.result,
            Schema.is(OrchestrationCommandTimeoutError)(resolvedError)
              ? makeCommandInternalError(envelope.command)
              : resolvedError,
          );
        });
      }),
    );

    return runCommand;
  };

  yield* projectionPipeline.bootstrap;

  commandReadModel = yield* projectionSnapshotQuery.getCommandReadModel();
  lastPublishedSequence = yield* eventStore.getHighWaterSequence();

  const finishEnvelope = Ref.modify(engineAdmissionState, (current) => {
    const outstanding = Math.max(0, current.outstanding - 1);
    return [
      outstanding === 0 ? current.idle : null,
      {
        ...current,
        outstanding,
      },
    ] as const;
  }).pipe(
    Effect.flatMap((idle) =>
      idle === null ? Effect.void : Deferred.succeed(idle, undefined).pipe(Effect.orDie),
    ),
  );

  /**
   * Runs one envelope with the worker's structural safety net.
   *
   * `processEnvelope` builds its effect synchronously, so a throw raised while
   * building it (schema/normalization helpers, read-model access, anything added
   * to that body later) would otherwise propagate into the worker's `flatMap`
   * before `Effect.ensuring` is attached: the envelope would never be finished
   * (`outstanding` leaks, `drain` hangs, the caller waits out the dispatch
   * timeout) and the defect would kill the worker fiber, wedging every later
   * command. Building it inside `Effect.suspend` turns that into a defect of this
   * effect, which is contained per envelope so one poisoned command fails alone.
   */
  const runEnvelope = (envelope: CommandEnvelope): Effect.Effect<void> =>
    Effect.suspend(() => processEnvelope(envelope)).pipe(
      Effect.catchCause((cause): Effect.Effect<void> => {
        if (Cause.hasInterruptsOnly(cause)) {
          return Effect.interrupt;
        }
        return Effect.logError("orchestration worker defect while processing command").pipe(
          Effect.annotateLogs({
            commandId: envelope.command.commandId,
            commandType: envelope.command.type,
            cause: Cause.pretty(cause),
          }),
          Effect.andThen(
            Deferred.fail(envelope.result, makeCommandInternalError(envelope.command)),
          ),
          Effect.asVoid,
        );
      }),
      // Last resort: even a defect raised by the handler above (a throwing getter
      // on the command, say) must not escape into the worker loop.
      Effect.catchCause(
        (cause): Effect.Effect<void> =>
          Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.void,
      ),
      Effect.ensuring(finishEnvelope),
    );

  const worker = yield* makeKeyedDrainableWorker(runEnvelope, {
    key: (envelope) => {
      const aggregate = commandToAggregateRef(envelope.command);
      return `${aggregate.aggregateKind}:${aggregate.aggregateId}`;
    },
    concurrency: ORCHESTRATION_COMMAND_CONCURRENCY,
    // Released engine reservations can overlap the closing worker finalizers.
    // Admission is owned solely by engineAdmissionState, including its reserve.
    capacity: ORCHESTRATION_COMMAND_QUEUE_CAPACITY + ORCHESTRATION_COMMAND_CONCURRENCY,
    priority: commandPriority,
  });

  const drain: OrchestrationEngineShape["drain"] = Effect.suspend(
    function awaitIdle(): Effect.Effect<void> {
      return Ref.get(engineAdmissionState).pipe(
        Effect.flatMap((current) => Deferred.await(current.idle)),
        Effect.andThen(Ref.get(engineAdmissionState)),
        Effect.flatMap((current) =>
          current.outstanding === 0 ? Effect.void : Effect.suspend(awaitIdle),
        ),
      );
    },
  );

  const quiesce: OrchestrationEngineShape["quiesce"] = Ref.update(
    engineAdmissionState,
    (current): EngineAdmissionState =>
      current.phase === "running"
        ? {
            ...current,
            phase: "quiescing",
          }
        : current,
  );

  const stop: OrchestrationEngineShape["stop"] = Effect.uninterruptible(
    Ref.update(
      engineAdmissionState,
      (current): EngineAdmissionState =>
        current.phase === "stopped"
          ? current
          : {
              ...current,
              phase: "draining",
            },
    ).pipe(
      Effect.andThen(worker.stop),
      Effect.andThen(drain),
      Effect.andThen(
        Ref.update(
          engineAdmissionState,
          (current): EngineAdmissionState => ({
            ...current,
            phase: "stopped",
          }),
        ),
      ),
    ),
  );

  // Registered after the workers so LIFO finalization gracefully drains accepted
  // commands before interrupting the consumers. The event bus closes
  // only after the worker has finished every durable publication.
  yield* Effect.addFinalizer(() => stop.pipe(Effect.andThen(PubSub.shutdown(eventPubSub))));
  yield* Effect.log("orchestration engine started").pipe(
    Effect.annotateLogs({ sequence: commandReadModel.snapshotSequence }),
  );

  const readEvents: OrchestrationEngineShape["readEvents"] = (fromSequenceExclusive) =>
    eventStore.readFromSequence(fromSequenceExclusive);
  const readEventsThrough: OrchestrationEngineShape["readEventsThrough"] = (
    fromSequenceExclusive,
    throughSequenceInclusive,
    limit = Number.MAX_SAFE_INTEGER,
  ) => eventStore.readFromSequence(fromSequenceExclusive, limit, throughSequenceInclusive);
  const readThreadEvents: OrchestrationEngineShape["readThreadEvents"] = (
    threadId,
    fromSequenceExclusive,
    eventTypes,
  ) =>
    eventStore.readThreadEventsFromSequence(
      threadId,
      fromSequenceExclusive,
      undefined,
      undefined,
      eventTypes,
    );
  const readThreadEventsThrough: OrchestrationEngineShape["readThreadEventsThrough"] = (
    threadId,
    fromSequenceExclusive,
    throughSequenceInclusive,
    eventTypes,
    limit = Number.MAX_SAFE_INTEGER,
  ) =>
    fromSequenceExclusive >= throughSequenceInclusive
      ? Stream.empty
      : eventStore.readThreadEventsFromSequence(
          threadId,
          fromSequenceExclusive,
          limit,
          throughSequenceInclusive,
          eventTypes,
        );
  const getEventHighWaterSequence = eventStore.getHighWaterSequence();
  const getThreadTitleHighWaterSequence = (threadId: string) =>
    eventStore.getThreadTitleHighWaterSequence(threadId);
  const subscribeDomainEvents: OrchestrationEngineShape["subscribeDomainEvents"] =
    eventPublicationLock.withPermits(1)(
      Effect.gen(function* () {
        // Capture the cursor atomically with attachment, so a publication cannot
        // fall between the live subscription and its initial replay boundary.
        const subscription = yield* PubSub.subscribe(eventPubSub);
        let cursor = lastPublishedSequence;
        return Stream.fromEffectRepeat(PubSub.take(subscription)).pipe(
          Stream.flatMap((event) => {
            if (event.sequence <= cursor) return Stream.empty;
            const gap =
              event.sequence > cursor + 1
                ? eventStore
                    .readFromSequence(cursor, Number.MAX_SAFE_INTEGER, event.sequence - 1)
                    .pipe(Stream.orDie)
                : Stream.empty;
            return Stream.concat(gap, Stream.succeed(event)).pipe(
              Stream.tap((delivered) =>
                Effect.sync(() => {
                  cursor = delivered.sequence;
                }),
              ),
            );
          }),
        );
      }),
    );

  // Compatibility bridge for older tests and out-of-tree callers. Production
  // code should use ProjectionSnapshotQuery directly instead of depending on
  // the command engine to own a hydrated read model.
  const getReadModel = () => Effect.sync(() => commandReadModel);
  const refreshCommandReadModel: OrchestrationEngineShape["refreshCommandReadModel"] = () =>
    maintenanceLock.withPermits(1)(refreshCommandReadModelFromProjectionState);

  const dispatch: OrchestrationEngineShape["dispatch"] = (command, context) =>
    Effect.gen(function* () {
      const result = yield* Deferred.make<{ sequence: number }, OrchestrationDispatchError>();
      const executionState = yield* Ref.make<CommandExecutionState>("queued");
      const envelope: CommandEnvelope = {
        command,
        settleOnly: context?.settleOnly === true,
        attachmentPrincipal: context?.attachmentPrincipal ?? LOCAL_LOOPBACK_ATTACHMENT_PRINCIPAL,
        result,
        executionState,
        deadlineAtMs: Date.now() + ORCHESTRATION_DISPATCH_TIMEOUT_MS,
      };
      const nextIdle = yield* Deferred.make<void>();
      const admission = yield* Effect.uninterruptible(
        Ref.modify(
          engineAdmissionState,
          (current): readonly [OrchestrationCommandAdmissionDecision, EngineAdmissionState] => {
            if (
              current.phase === "draining" ||
              current.phase === "stopped" ||
              (current.phase === "quiescing" &&
                !envelope.settleOnly &&
                !isQuiescingCommandAdmissible(command.type))
            ) {
              return [{ accepted: false, reason: "stopped" as const }, current] as const;
            }
            const lane = envelope.settleOnly ? "control" : orchestrationCommandLane(command.type);
            const limit =
              lane === "control"
                ? ORCHESTRATION_COMMAND_QUEUE_CAPACITY
                : ORCHESTRATION_COMMAND_QUEUE_CAPACITY - ORCHESTRATION_COMMAND_CONTROL_RESERVE;
            if (current.outstanding >= limit) {
              return [{ accepted: false, reason: "overloaded" }, current] as const;
            }
            const decision = { accepted: true } as const;
            return [
              decision,
              {
                ...current,
                outstanding: current.outstanding + 1,
                idle: current.outstanding === 0 ? nextIdle : current.idle,
              },
            ] as const;
          },
        ).pipe(
          // Engine reservations and worker closure have separate lifecycles.
          // If worker admission loses that race, roll back our reservation once.
          Effect.flatMap((decision) =>
            decision.accepted
              ? worker.tryEnqueue(envelope).pipe(
                  Effect.as(decision),
                  Effect.catchTag("DrainableWorkerAdmissionError", (error) =>
                    finishEnvelope.pipe(
                      Effect.as({
                        accepted: false,
                        reason: error.reason === "overloaded" ? "overloaded" : "stopped",
                      } as const),
                    ),
                  ),
                )
              : Effect.succeed(decision),
          ),
        ),
      );
      if (!admission.accepted) {
        return yield* new OrchestrationCommandAdmissionError({
          commandId: command.commandId,
          commandType: command.type,
          capacity: ORCHESTRATION_COMMAND_QUEUE_CAPACITY,
          reservedCapacity: ORCHESTRATION_COMMAND_CONTROL_RESERVE,
          reason: admission.reason,
        });
      }
      return yield* Deferred.await(result).pipe(
        Effect.timeoutOption(`${ORCHESTRATION_DISPATCH_TIMEOUT_MS} millis`),
        Effect.flatMap((outcome) =>
          Option.match(outcome, {
            onNone: () =>
              Ref.modify(
                executionState,
                (state): readonly [DispatchTimeoutDecision, CommandExecutionState] =>
                  state === "queued"
                    ? [{ kind: "abandon" }, "abandoned"]
                    : [{ kind: "wait" }, state],
              ).pipe(
                Effect.flatMap((decision) =>
                  decision.kind === "wait"
                    ? Effect.logWarning(
                        "orchestration dispatch exceeded queue timeout while command was already in flight",
                      ).pipe(
                        Effect.annotateLogs({
                          commandId: command.commandId,
                          commandType: command.type,
                          timeoutMs: ORCHESTRATION_DISPATCH_TIMEOUT_MS,
                        }),
                        Effect.flatMap(() => Deferred.await(result)),
                      )
                    : Effect.logWarning(
                        "orchestration dispatch timed out before command started",
                      ).pipe(
                        Effect.annotateLogs({
                          commandId: command.commandId,
                          commandType: command.type,
                          timeoutMs: ORCHESTRATION_DISPATCH_TIMEOUT_MS,
                        }),
                        Effect.flatMap(() => Effect.fail(makeCommandTimeoutError(command))),
                      ),
                ),
              ),
            onSome: Effect.succeed,
          }),
        ),
      );
    });

  // Used by the settings screen to rebuild local indexes without deleting chats.
  // Also invoked by empty-route / desktop recovery paths — those can stampede.
  const runProjectionRepair: OrchestrationEngineShape["repairState"] = () =>
    maintenanceLock.withPermits(1)(
      Effect.gen(function* () {
        yield* Effect.log("repairing orchestration projection state");
        const previousCommandReadModel = commandReadModel;
        const repairFence = yield* eventStore.getHighWaterSequence().pipe(
          Effect.mapError(
            (error) =>
              new OrchestrationCommandInternalError({
                commandId: "repair-local-state",
                commandType: ORCHESTRATION_WS_METHODS.repairState,
                detail: `Failed to capture the durable event fence before repair: ${error.message}`,
              }),
          ),
        );

        yield* backupDerivedProjectionState.pipe(
          Effect.catchTag("SqlError", (sqlError) =>
            Effect.logError("failed to back up derived orchestration projection state").pipe(
              Effect.annotateLogs({
                cause: Cause.pretty(Cause.fail(sqlError)),
              }),
              Effect.flatMap(() =>
                Effect.fail(
                  new OrchestrationCommandInternalError({
                    commandId: "repair-local-state",
                    commandType: ORCHESTRATION_WS_METHODS.repairState,
                    detail: "Failed to stage the current local state before rebuilding it.",
                  }),
                ),
              ),
            ),
          ),
        );

        const rebuild = resetDerivedProjectionState.pipe(
          Effect.tapError((error) =>
            Effect.logError("failed to reset derived orchestration projection state").pipe(
              Effect.annotateLogs({ cause: Cause.pretty(Cause.fail(error)) }),
            ),
          ),
          Effect.mapError(
            () =>
              new OrchestrationCommandInternalError({
                commandId: "repair-local-state",
                commandType: ORCHESTRATION_WS_METHODS.repairState,
                detail: "Failed to clear the local projection cache before rebuilding it.",
              }),
          ),
          Effect.andThen(projectionPipeline.bootstrap),
          Effect.andThen(verifyProjectionRepairFence(repairFence)),
          Effect.andThen(refreshCommandReadModelFromProjectionState),
        );
        // Cancellation may stop the rebuild, but the backup must be restored
        // before the maintenance lock admits a reader or another repair.
        return yield* Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            const rebuilt = yield* Effect.exit(restore(rebuild));
            if (Exit.isFailure(rebuilt)) {
              commandReadModel = previousCommandReadModel;
              const restored = yield* Effect.exit(restoreDerivedProjectionState);
              if (Exit.isFailure(restored)) {
                yield* Effect.logError(
                  "failed to restore orchestration projection backup after rebuild failure",
                ).pipe(
                  Effect.annotateLogs({
                    rebuildCause: Cause.pretty(rebuilt.cause),
                    restoreCause: Cause.pretty(restored.cause),
                  }),
                );
                return yield* new OrchestrationCommandInternalError({
                  commandId: "repair-local-state",
                  commandType: ORCHESTRATION_WS_METHODS.repairState,
                  detail:
                    "Projection repair failed and its staged backup could not be restored. Restart Synara before retrying repair.",
                });
              }
            }
            yield* dropProjectionRepairBackup.pipe(Effect.catchCause(() => Effect.void));
            if (Exit.isSuccess(rebuilt)) return rebuilt.value;
            if (Cause.hasInterruptsOnly(rebuilt.cause)) return yield* Effect.interrupt;
            yield* Effect.logError(
              "failed to rebuild orchestration projections from event log",
            ).pipe(Effect.annotateLogs({ cause: Cause.pretty(rebuilt.cause) }));
            const error = Cause.findErrorOption(rebuilt.cause);
            if (Option.isSome(error) && Schema.is(OrchestrationCommandInternalError)(error.value))
              return yield* error.value;
            return yield* new OrchestrationCommandInternalError({
              commandId: "repair-local-state",
              commandType: ORCHESTRATION_WS_METHODS.repairState,
              detail: "Failed to rebuild local projections from the saved event history.",
            });
          }),
        );
      }).pipe(
        // Replay can rewrite rows while every cursor lands back where it was, so a
        // shell snapshot memoized before or during repair (or a partial replay a
        // failed restore left behind) must not be served or kept until it ends.
        (repair) => projectionSnapshotQuery.withShellSnapshotMemoSuspended?.(repair) ?? repair,
      ),
    );

  const repairState: OrchestrationEngineShape["repairState"] = () =>
    Effect.gen(function* () {
      const nowMs = Date.now();
      const lastSuccessMs = yield* Ref.get(lastSuccessfulProjectionRepairAtMs);
      if (lastSuccessMs > 0 && nowMs - lastSuccessMs < PROJECTION_REPAIR_COOLDOWN_MS) {
        yield* Effect.log(
          "skipping orchestration projection repair (recent successful rebuild)",
        ).pipe(
          Effect.annotateLogs({
            cooldownMs: PROJECTION_REPAIR_COOLDOWN_MS,
            ageMs: nowMs - lastSuccessMs,
          }),
        );
        return yield* maintenanceLock.withPermits(1)(refreshCommandReadModelFromProjectionState);
      }

      return yield* Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const joinDeferred = yield* Deferred.make<
            OrchestrationReadModel,
            ProjectionRepairError
          >();
          const existing = yield* Ref.modify(
            projectionRepairInFlight,
            (current) => [current, current ?? joinDeferred] as const,
          );
          if (existing) {
            yield* Effect.log("joining in-flight orchestration projection repair");
            return yield* restore(Deferred.await(existing));
          }

          const exit = yield* Effect.exit(restore(runProjectionRepair()));
          if (Exit.isSuccess(exit)) yield* Ref.set(lastSuccessfulProjectionRepairAtMs, Date.now());
          // A joiner has its own lifetime. Report leader cancellation as a retryable failure.
          const waiterExit =
            Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
              ? Exit.fail(
                  new OrchestrationCommandInternalError({
                    commandId: "repair-local-state",
                    commandType: ORCHESTRATION_WS_METHODS.repairState,
                    detail:
                      "Projection repair was interrupted before it finished. Retry the repair.",
                  }),
                )
              : exit;
          yield* Deferred.done(joinDeferred, waiterExit);
          yield* Ref.set(projectionRepairInFlight, null);
          if (Exit.isFailure(exit)) return yield* Effect.failCause(exit.cause);
          return exit.value;
        }),
      );
    });

  return {
    quiesce,
    drain,
    stop,
    getProjectionCatchUpStatus,
    getReadModel,
    refreshCommandReadModel,
    readEvents,
    readEventsThrough,
    readThreadEvents,
    readThreadEventsThrough,
    getEventHighWaterSequence,
    isAssistantTurnRemoved: (threadId, turnId) =>
      Effect.suspend(() => {
        // Only populate the shared memo under the writer lock. A lookup started
        // before a rewind must never repopulate it after invalidation.
        const cached = lastAssistantTurn.get(threadId);
        return cached?.turnId === turnId
          ? Effect.succeed(cached.removed)
          : maintenanceLock.withPermits(1)(isAssistantTurnRemovedUnderLock(threadId, turnId));
      }),
    hasThreadStopAfter: (threadId, sequenceExclusive, turnId) =>
      eventStore.hasThreadStopAfter(threadId, sequenceExclusive, turnId),
    getThreadTitleHighWaterSequence,
    subscribeDomainEvents,
    dispatch,
    repairState,
    // Each access creates a fresh PubSub subscription so that multiple
    // consumers (Effect RPC, ProviderRuntimeIngestion, CheckpointReactor, etc.)
    // each independently receive all domain events.
    get streamDomainEvents(): OrchestrationEngineShape["streamDomainEvents"] {
      return Stream.unwrap(subscribeDomainEvents);
    },
  } satisfies OrchestrationEngineShape;
});

export const OrchestrationEngineLive = Layer.effect(
  OrchestrationEngineService,
  makeOrchestrationEngine,
).pipe(
  Layer.provide(ProjectionThreadMessageRepositoryLive),
  Layer.provideMerge(ManagedAttachmentRepositoryLive),
);
