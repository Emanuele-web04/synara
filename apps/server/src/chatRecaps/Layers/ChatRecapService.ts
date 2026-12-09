// FILE: ChatRecapService.ts (layer)
// Purpose: Inbox chat recaps (Stable and Beta, Beta label). Listens for chats whose turn ended, waits until the chat has
//          been quiet a few seconds, then writes one short recap of that turn with the text model
//          chosen in Settings (the same `generateThreadRecap` the chat's side panel uses): a new
//          message in the Inbox chat. Serves the recaps, their read marks and a live stream.
// Layer: Server domain service + reactor
// Notes: CHAT_RECAPS_BETA_FEATURE is not Beta-only; a host where it is off listens to nothing,
//        writes nothing and refuses every RPC. Like Mates, Stable requires Synara Alto (the same
//        server-side check, apps/server/src/mates/matesGate.ts): without it no recap is written,
//        every RPC is refused with `subscription-required` and open streams end. The `inboxChatRecapsEnabled` setting turns the writing off; reading
//        and marking stay available so the Inbox can still be read.

import {
  CHAT_RECAP_MAX_LENGTH,
  CHAT_RECAPS_PAGE_DEFAULT,
  type ChatRecap,
  type ChatRecapId,
  type ChatRecapOutcome,
  type ChatRecapStreamEvent,
  type ChatRecapsCursor,
  type OrchestrationEvent,
  type ProjectId,
  type ThreadId,
  type TurnId,
} from "@synara/contracts";
import { CHAT_RECAPS_BETA_FEATURE } from "@synara/shared/betaFeatures";
import {
  mergeProviderStartOptions,
  providerStartOptionsFromInstance,
  resolveModelSelectionInstanceId,
  resolveProviderInstance,
} from "@synara/shared/providerInstances";
import { providerStartOptionsFromServerSettings } from "@synara/shared/serverSettings";
import {
  Cause,
  Clock,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Layer,
  Option,
  PubSub,
  Queue,
  Semaphore,
  Stream,
} from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { accountStateDirectory } from "../../accountAuth.ts";
import { isServerBetaFeatureEnabled } from "../../betaFeatureGate.ts";
import { resolveThreadWorkspaceCwd } from "../../checkpointing/Utils.ts";
import { TextGeneration } from "../../git/Services/TextGeneration.ts";
import { resolveTextGenerationInputForSelection } from "../../git/textGenerationSelection.ts";
import { ServerConfig } from "../../config.ts";
import {
  checkServerMatesAltoAccess,
  onServerAltoAccessRevoked,
  requiresServerMatesAlto,
} from "../../mates/matesGate.ts";
import { OrchestrationEngineService } from "../../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { settleTurnStateFromSession } from "../../orchestration/turnLifecycle.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import {
  CHAT_RECAP_DEBOUNCE_MS,
  CHAT_RECAP_GENERATION_TIMEOUT_MS,
  CHAT_RECAP_MESSAGE_LIMIT,
  chatRecapNeedsYou,
  chatRecapStillCurrent,
  planChatRecap,
} from "../chatRecapPlan.ts";
import {
  CHAT_RECAPS_SUBSCRIPTION_REQUIRED_MESSAGE,
  CHAT_RECAPS_UNAVAILABLE_MESSAGE,
  ChatRecapService,
  ChatRecapServiceError,
  type ChatRecapServiceShape,
} from "../Services/ChatRecapService.ts";

/** Recaps written at once; more chats ending together wait their turn. */
const GENERATION_CONCURRENCY = 2;
/** Live events a slow Inbox may fall behind by before its stream drops the oldest. */
const STREAM_QUEUE_CAPACITY = 256;

interface ChatRecapRow {
  readonly id: string;
  readonly threadId: string;
  readonly projectId: string;
  readonly turnId: string;
  readonly outcome: string;
  readonly recap: string;
  readonly needsYou: number;
  readonly filesChanged: number | null;
  readonly durationMs: number | null;
  readonly createdAt: string;
  readonly readAt: string | null;
}

const toRecap = (row: ChatRecapRow): ChatRecap => ({
  id: row.id as ChatRecapId,
  threadId: row.threadId as ThreadId,
  projectId: row.projectId as ProjectId,
  turnId: row.turnId as TurnId,
  outcome: row.outcome as ChatRecapOutcome,
  recap: row.recap,
  needsYou: row.needsYou === 1,
  filesChanged: row.filesChanged,
  durationMs: row.durationMs,
  createdAt: row.createdAt,
  readAt: row.readAt,
});

const storageError = (cause: unknown) =>
  new ChatRecapServiceError({ message: "Chat recaps storage failed", code: "storage", cause });

/** The recap text the contract accepts: one line, trimmed, never longer than its cap. */
export function clipChatRecap(text: string): string {
  const single = text.replace(/\s+/gu, " ").trim();
  return single.length <= CHAT_RECAP_MAX_LENGTH
    ? single
    : `${single.slice(0, CHAT_RECAP_MAX_LENGTH - 1).trimEnd()}…`;
}

/** The thread a domain event says ended a turn, removed, or touched files in a finished turn. */
export function chatRecapSignalOf(event: OrchestrationEvent):
  | {
      readonly type: "ended";
      readonly threadId: ThreadId;
      readonly changedFiles?: { readonly turnId: TurnId; readonly paths: string[] };
    }
  | { readonly type: "removed"; readonly threadId: ThreadId }
  | null {
  switch (event.type) {
    case "thread.session-set":
      return settleTurnStateFromSession(event.payload.session, "running") === null
        ? null
        : { type: "ended", threadId: event.payload.threadId };
    case "thread.turn-diff-completed":
      return {
        type: "ended",
        threadId: event.payload.threadId,
        changedFiles: {
          turnId: event.payload.turnId,
          paths: event.payload.files.map((file) => file.path),
        },
      };
    case "thread.deleted":
    case "thread.archived":
      return { type: "removed", threadId: event.payload.threadId };
    default:
      return null;
  }
}

export const makeChatRecapService = (options?: {
  readonly enabled?: boolean;
  readonly debounceMs?: number;
  /** Whether this host's plan allows recaps right now. Default: always. */
  readonly hasAccess?: Effect.Effect<boolean>;
  /** Calls `listener` when this host learns its access is gone. Returns the unsubscribe. */
  readonly onAccessRevoked?: (listener: () => void) => () => void;
}) =>
  Effect.gen(function* () {
    const enabled = options?.enabled ?? isServerBetaFeatureEnabled(CHAT_RECAPS_BETA_FEATURE);
    const debounce = Duration.millis(options?.debounceMs ?? CHAT_RECAP_DEBOUNCE_MS);
    const sql = yield* SqlClient.SqlClient;
    const snapshotQuery = yield* ProjectionSnapshotQuery;
    const serverSettings = yield* ServerSettingsService;
    const textGeneration = yield* TextGeneration;
    const layerScope = yield* Effect.scope;
    const events = yield* PubSub.unbounded<ChatRecapStreamEvent>();
    const generationPermits = yield* Semaphore.make(GENERATION_CONCURRENCY);
    /** The armed recap per chat; a newer turn end replaces it. */
    const armed = new Map<ThreadId, Fiber.Fiber<void>>();
    /** Paths the latest diffed turn of each chat touched, until its recap is written. */
    const pendingFiles = new Map<
      ThreadId,
      { readonly turnId: TurnId; readonly paths: ReadonlyArray<string> }
    >();

    const hasAccess = options?.hasAccess ?? Effect.succeed(true);
    const onAccessRevoked = options?.onAccessRevoked ?? (() => () => undefined);
    const subscriptionRequired = () =>
      new ChatRecapServiceError({
        message: CHAT_RECAPS_SUBSCRIPTION_REQUIRED_MESSAGE,
        code: "subscription-required",
      });
    const requireEnabled = Effect.gen(function* () {
      if (!enabled) {
        return yield* Effect.fail(
          new ChatRecapServiceError({
            message: CHAT_RECAPS_UNAVAILABLE_MESSAGE,
            code: "unavailable",
          }),
        );
      }
      if (!(yield* hasAccess)) return yield* Effect.fail(subscriptionRequired());
    });
    const publish = (event: ChatRecapStreamEvent) =>
      PubSub.publish(events, event).pipe(Effect.asVoid);

    // ── Storage ──────────────────────────────────────────────────────

    const selectColumns = sql`
      recap_id AS "id", thread_id AS "threadId", project_id AS "projectId", turn_id AS "turnId",
      outcome, recap, needs_you AS "needsYou", files_changed AS "filesChanged",
      duration_ms AS "durationMs", created_at AS "createdAt", read_at AS "readAt"
    `;

    /** The chat's newest recap. */
    const readLatest = (threadId: ThreadId) =>
      sql<ChatRecapRow>`
        SELECT ${selectColumns} FROM inbox_chat_recaps WHERE thread_id = ${threadId}
        ORDER BY created_at DESC, recap_id DESC LIMIT 1
      `.pipe(
        Effect.map((rows) => (rows[0] ? toRecap(rows[0]) : null)),
        Effect.mapError(storageError),
      );

    const unreadCount = sql<{ readonly count: number }>`
      SELECT COUNT(*) AS "count" FROM inbox_chat_recaps WHERE read_at IS NULL
    `.pipe(
      Effect.map((rows) => Number(rows[0]?.count ?? 0)),
      Effect.mapError(storageError),
    );

    const readPage = (before: ChatRecapsCursor | undefined, limit: number) =>
      Effect.gen(function* () {
        const rows = yield* sql<ChatRecapRow>`
          SELECT ${selectColumns} FROM inbox_chat_recaps
          ${
            before ? sql`WHERE (created_at, recap_id) < (${before.createdAt}, ${before.id})` : sql``
          }
          ORDER BY created_at DESC, recap_id DESC
          LIMIT ${limit + 1}
        `.pipe(Effect.mapError(storageError));
        const recaps = rows.slice(0, limit).map(toRecap);
        const last = recaps.at(-1);
        return {
          recaps,
          nextCursor:
            rows.length > limit && last ? { createdAt: last.createdAt, id: last.id } : null,
          unreadCount: yield* unreadCount,
        };
      });

    /** False when this turn already has its recap (written meanwhile). */
    const insert = (recap: ChatRecap) =>
      sql<{ readonly id: string }>`
        INSERT INTO inbox_chat_recaps (
          recap_id, thread_id, project_id, turn_id, outcome, recap, needs_you, files_changed,
          duration_ms, created_at, read_at
        )
        VALUES (
          ${recap.id}, ${recap.threadId}, ${recap.projectId}, ${recap.turnId}, ${recap.outcome},
          ${recap.recap}, ${recap.needsYou ? 1 : 0}, ${recap.filesChanged}, ${recap.durationMs},
          ${recap.createdAt}, NULL
        )
        ON CONFLICT (thread_id, turn_id) DO NOTHING
        RETURNING recap_id AS "id"
      `.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.mapError(storageError),
      );

    // ── Writing a recap ──────────────────────────────────────────────

    /** The Settings text model, or null when its provider is turned off. */
    const resolveRouting = Effect.gen(function* () {
      const settings = yield* serverSettings.getSettings;
      const selection = settings.textGenerationModelSelection;
      const instance = resolveProviderInstance(settings, {
        provider: selection.provider,
        instanceId: resolveModelSelectionInstanceId(selection),
      });
      if (!instance?.enabled) return null;
      return resolveTextGenerationInputForSelection(
        selection,
        mergeProviderStartOptions(
          providerStartOptionsFromServerSettings(settings),
          providerStartOptionsFromInstance(instance),
        ),
        instance.driver,
      );
    });

    const readThread = (threadId: ThreadId) =>
      snapshotQuery.getThreadShellById(threadId).pipe(Effect.map(Option.getOrUndefined));

    const writeRecap = (threadId: ThreadId): Effect.Effect<void, unknown> =>
      Effect.gen(function* () {
        const settings = yield* serverSettings.getSettings;
        if (!settings.inboxChatRecapsEnabled) return;
        if (!(yield* hasAccess)) return;
        const thread = yield* readThread(threadId);
        const existing = yield* readLatest(threadId);
        const context = yield* snapshotQuery.getThreadMentionContextById(threadId, {
          messageLimit: CHAT_RECAP_MESSAGE_LIMIT,
        });
        const plan = planChatRecap({
          thread,
          messages: Option.isSome(context) ? context.value.messages : [],
          existing: existing
            ? {
                turnId: existing.turnId,
                recap: existing.recap,
                atMs: Date.parse(existing.createdAt) || 0,
              }
            : null,
          // Files another turn touched are not this turn's.
          changedFiles: (() => {
            const files = pendingFiles.get(threadId);
            return files && files.turnId === thread?.latestTurn?.turnId ? files.paths : [];
          })(),
          nowMs: yield* Clock.currentTimeMillis,
        });
        if (plan.kind === "skip" || !thread) {
          if (plan.kind === "skip") {
            yield* Effect.logDebug("Chat recap skipped", { threadId, reason: plan.reason });
          }
          return;
        }

        let text: string;
        if (plan.kind === "write") {
          text = plan.recap;
        } else {
          const routing = yield* resolveRouting;
          if (!routing) {
            yield* Effect.logInfo("Chat recap skipped", { threadId, reason: "no-routing" });
            return;
          }
          const project = yield* snapshotQuery.getProjectShellById(thread.projectId);
          const cwd = Option.isSome(project)
            ? resolveThreadWorkspaceCwd({ thread, projects: [project.value] })
            : undefined;
          const generated = yield* textGeneration
            .generateThreadRecap({
              cwd: cwd ?? process.cwd(),
              newMaterial: plan.newMaterial,
              currentState: plan.currentState,
              ...(routing.codexHomePath ? { codexHomePath: routing.codexHomePath } : {}),
              modelSelection: routing.modelSelection,
              ...(routing.providerOptions ? { providerOptions: routing.providerOptions } : {}),
            })
            .pipe(Effect.timeoutOption(Duration.millis(CHAT_RECAP_GENERATION_TIMEOUT_MS)));
          if (Option.isNone(generated)) {
            yield* Effect.logWarning("Chat recap timed out", { threadId });
            return;
          }
          text = generated.value.recap;
        }
        const recapText = clipChatRecap(text);
        if (recapText.length === 0) return;

        // A newer turn started while the model wrote: that turn writes its own recap.
        const latest = yield* readThread(threadId);
        if (!latest || !chatRecapStillCurrent(latest, plan.turnId)) return;
        const now = new Date(yield* Clock.currentTimeMillis).toISOString();
        const recap: ChatRecap = {
          id: crypto.randomUUID() as ChatRecapId,
          threadId,
          projectId: latest.projectId,
          turnId: plan.turnId,
          outcome: plan.outcome,
          recap: recapText,
          // Read again: an approval may have opened while the model wrote.
          needsYou: chatRecapNeedsYou(latest),
          filesChanged: plan.filesChanged,
          durationMs: plan.durationMs,
          createdAt: now,
          readAt: null,
        };
        pendingFiles.delete(threadId);
        if (!(yield* insert(recap))) return;
        yield* publish({ type: "recap-added", recap, unreadCount: yield* unreadCount });
      });

    const noteTurnEnded: ChatRecapServiceShape["noteTurnEnded"] = (input) =>
      Effect.suspend(() => {
        if (!enabled) return Effect.void;
        if (input.changedFiles && input.changedFiles.paths.length > 0) {
          pendingFiles.set(input.threadId, input.changedFiles);
        }
        const previous = armed.get(input.threadId);
        return Effect.gen(function* () {
          if (previous) yield* Fiber.interrupt(previous);
          const fiber = yield* Effect.sleep(debounce).pipe(
            Effect.andThen(generationPermits.withPermits(1)(writeRecap(input.threadId))),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.void
                : Effect.logWarning("Chat recap failed", {
                    threadId: input.threadId,
                    cause: Cause.pretty(cause),
                  }),
            ),
            Effect.ensuring(
              Effect.sync(() => {
                if (armed.get(input.threadId) === fiber) armed.delete(input.threadId);
              }),
            ),
            Effect.forkIn(layerScope),
          );
          armed.set(input.threadId, fiber);
        });
      });

    const removeThread: ChatRecapServiceShape["removeThread"] = (threadId) =>
      Effect.gen(function* () {
        if (!enabled) return;
        const previous = armed.get(threadId);
        if (previous) {
          armed.delete(threadId);
          yield* Fiber.interrupt(previous);
        }
        pendingFiles.delete(threadId);
        const removed = yield* sql<{ readonly id: string }>`
          DELETE FROM inbox_chat_recaps WHERE thread_id = ${threadId}
          RETURNING recap_id AS "id"
        `;
        if (removed.length === 0) return;
        yield* publish({
          type: "thread-recaps-removed",
          threadId,
          unreadCount: yield* unreadCount,
        });
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Chat recap removal failed", { threadId, cause: Cause.pretty(cause) }),
        ),
      );

    // ── Reads and read marks ─────────────────────────────────────────

    const list: ChatRecapServiceShape["list"] = (input) =>
      requireEnabled.pipe(
        Effect.andThen(readPage(input.before, input.limit ?? CHAT_RECAPS_PAGE_DEFAULT)),
      );

    const markIds = (threadIds: ReadonlyArray<ThreadId> | null) =>
      Effect.gen(function* () {
        yield* requireEnabled;
        const readAt = new Date(yield* Clock.currentTimeMillis).toISOString();
        const rows = yield* (
          threadIds === null
            ? sql<{ readonly threadId: string }>`
                UPDATE inbox_chat_recaps SET read_at = ${readAt}
                WHERE read_at IS NULL
                RETURNING thread_id AS "threadId"
              `
            : sql<{ readonly threadId: string }>`
                UPDATE inbox_chat_recaps SET read_at = ${readAt}
                WHERE read_at IS NULL AND thread_id IN ${sql.in(threadIds)}
                RETURNING thread_id AS "threadId"
              `
        ).pipe(Effect.mapError(storageError));
        const changed = [...new Set(rows.map((row) => row.threadId as ThreadId))];
        const count = yield* unreadCount;
        if (changed.length > 0) {
          yield* publish({ type: "recaps-read", threadIds: changed, readAt, unreadCount: count });
        }
        return { threadIds: changed, readAt, unreadCount: count };
      });

    const markRead: ChatRecapServiceShape["markRead"] = (input) => markIds(input.threadIds);
    const markAllRead: ChatRecapServiceShape["markAllRead"] = () => markIds(null);

    const streamEvents: ChatRecapServiceShape["streamEvents"] = () =>
      Stream.unwrap(
        Effect.gen(function* () {
          // Listen before the admission check, so losing access during it is not missed.
          const revoked = yield* Deferred.make<void, ChatRecapServiceError>();
          const unsubscribe = onAccessRevoked(() =>
            Deferred.doneUnsafe(revoked, Effect.fail(subscriptionRequired())),
          );
          yield* Effect.addFinalizer(() => Effect.sync(unsubscribe));
          yield* requireEnabled;
          const liveQueue = yield* Queue.sliding<ChatRecapStreamEvent, Cause.Done>(
            STREAM_QUEUE_CAPACITY,
          );
          // Subscribe before the snapshot so nothing written in between is missed.
          const subscription = yield* PubSub.subscribe(events);
          yield* Stream.fromSubscription(subscription).pipe(
            Stream.runIntoQueue(liveQueue),
            Effect.forkScoped,
          );
          const page = yield* readPage(undefined, CHAT_RECAPS_PAGE_DEFAULT);
          return Stream.concat(
            Stream.succeed({ type: "snapshot" as const, ...page }),
            Stream.fromQueue(liveQueue),
          ).pipe(Stream.interruptWhen(Deferred.await(revoked)));
        }),
      );

    // A chat deleted or archived while this server was down, or while the listener missed its
    // event, would keep its recaps: drop every recap whose chat is gone at startup. Not while
    // the chats are not there at all (a projection being rebuilt): that would drop them all.
    if (enabled) {
      yield* sql`
        DELETE FROM inbox_chat_recaps
        WHERE EXISTS (SELECT 1 FROM projection_threads)
          AND thread_id NOT IN (
            SELECT thread_id FROM projection_threads
            WHERE deleted_at IS NULL AND archived_at IS NULL
          )
      `.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Chat recap cleanup failed", { cause: Cause.pretty(cause) }),
        ),
      );
    }

    return {
      list,
      markRead,
      markAllRead,
      streamEvents,
      noteTurnEnded,
      removeThread,
    } satisfies ChatRecapServiceShape;
  });

/** The service plus its listener on the orchestration events (hosts with the feature on). */
export const ChatRecapServiceLive = Layer.effect(
  ChatRecapService,
  Effect.gen(function* () {
    const serverConfig = yield* ServerConfig;
    const credentialDir = accountStateDirectory(serverConfig.baseDir, serverConfig.devUrl);
    // Alto on Stable, free on Beta, Canary and Dev: the same check and flavors as Mates.
    const service = yield* makeChatRecapService({
      hasAccess: Effect.suspend(() =>
        requiresServerMatesAlto()
          ? Effect.promise(() => checkServerMatesAltoAccess(credentialDir))
          : Effect.succeed(true),
      ),
      onAccessRevoked: (listener) =>
        requiresServerMatesAlto()
          ? onServerAltoAccessRevoked((dir) => {
              if (dir === credentialDir) listener();
            })
          : () => undefined,
    });
    if (isServerBetaFeatureEnabled(CHAT_RECAPS_BETA_FEATURE)) {
      const orchestrationEngine = yield* OrchestrationEngineService;
      yield* Stream.runForEach(orchestrationEngine.streamDomainEvents, (event) => {
        const signal = chatRecapSignalOf(event);
        if (!signal) return Effect.void;
        return signal.type === "removed"
          ? service.removeThread(signal.threadId)
          : service.noteTurnEnded(signal);
      }).pipe(Effect.forkScoped);
    }
    return service;
  }),
);
