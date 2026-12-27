import {
  CommandId,
  EventId,
  MessageId,
  ProjectId,
  ThreadCreatedPayload,
  ThreadId,
  TurnId,
  type OrchestrationEvent,
} from "@synara/contracts";
import { assert, it } from "@effect/vitest";
import { Effect, Layer, Schema, Stream } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import {
  isShellRelevantEvent,
  SHELL_REPLAY_FILTER,
} from "../../orchestration/threadShellEvents.ts";
import { PersistenceDecodeError } from "../Errors.ts";
import { OrchestrationEventStore } from "../Services/OrchestrationEventStore.ts";
import {
  buildReadEventRowsFromSequenceQuery,
  OrchestrationEventStoreLive,
} from "./OrchestrationEventStore.ts";
import { SqlitePersistenceMemory } from "./Sqlite.ts";
import { ServerSettingsService } from "../../serverSettings.ts";

const layer = it.layer(
  OrchestrationEventStoreLive.pipe(Layer.provideMerge(SqlitePersistenceMemory)),
);

const providerInstanceSettingsLayer = it.layer(
  OrchestrationEventStoreLive.pipe(
    Layer.provideMerge(SqlitePersistenceMemory),
    Layer.provideMerge(
      ServerSettingsService.layerTest({
        providerInstances: {
          work: {
            driver: "claudeAgent",
            enabled: true,
            config: { homePath: "/tmp/claude-work" },
          },
        },
      }),
    ),
  ),
);

layer("OrchestrationEventStore", (it) => {
  it.effect("rejects a shell cursor when a purge removes the journal tail or leaves a hole", () =>
    Effect.gen(function* () {
      const store = yield* OrchestrationEventStore;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.makeUnsafe("shell-resume-test");
      const at = "2026-10-31T19:30:00.000Z";
      const append = () =>
        store.append({
          type: "thread.unarchived",
          eventId: EventId.makeUnsafe(crypto.randomUUID()),
          aggregateKind: "thread",
          aggregateId: threadId,
          occurredAt: at,
          commandId: CommandId.makeUnsafe(crypto.randomUUID()),
          causationEventId: null,
          correlationId: null,
          metadata: {},
          payload: { threadId, updatedAt: at },
        });
      const cursor = (yield* append()).sequence;
      const removed = (yield* append()).sequence;
      assert.isTrue(yield* store.hasCompleteShellReplaySuffix(cursor, 1));
      assert.isFalse(yield* store.hasCompleteShellReplaySuffix(cursor, 0));
      yield* sql`DELETE FROM orchestration_events WHERE sequence = ${removed}`;
      assert.equal(yield* store.getHighWaterSequence(), cursor);
      assert.isFalse(yield* store.hasCompleteShellReplaySuffix(cursor, 128));
      const newHead = (yield* append()).sequence;
      assert.isFalse(yield* store.hasCompleteShellReplaySuffix(cursor, 128));
      assert.isTrue(yield* store.hasCompleteShellReplaySuffix(newHead, 128));
    }),
  );

  it.effect("finds only this thread's Stops strictly after the source admission sequence", () =>
    Effect.gen(function* () {
      const store = yield* OrchestrationEventStore;
      const threadId = ThreadId.makeUnsafe("thread-stop-after-source");
      const otherThreadId = ThreadId.makeUnsafe("thread-stop-after-other");
      const createdAt = "2026-10-31T19:30:00.000Z";
      const append = (
        type:
          | "thread.turn-interrupt-requested"
          | "thread.session-stop-requested"
          | "thread.unarchived",
        owner = threadId,
      ) =>
        store.append({
          type,
          eventId: EventId.makeUnsafe(`stop-after-${owner}-${type}-${crypto.randomUUID()}`),
          aggregateKind: "thread",
          aggregateId: owner,
          occurredAt: createdAt,
          commandId: CommandId.makeUnsafe(crypto.randomUUID()),
          causationEventId: null,
          correlationId: null,
          metadata: {},
          payload:
            type === "thread.unarchived"
              ? { threadId: owner, updatedAt: createdAt }
              : { threadId: owner, createdAt },
        } as Omit<OrchestrationEvent, "sequence">);
      assert.isFalse(yield* store.hasThreadStopAfter(threadId, 0));
      yield* append("thread.turn-interrupt-requested");
      const source = yield* append("thread.unarchived");
      assert.isFalse(yield* store.hasThreadStopAfter(threadId, source.sequence));
      yield* append("thread.session-stop-requested", otherThreadId);
      yield* append("thread.unarchived");
      assert.isFalse(yield* store.hasThreadStopAfter(threadId, source.sequence));
      const interrupted = yield* append("thread.turn-interrupt-requested");
      assert.isTrue(yield* store.hasThreadStopAfter(threadId, source.sequence));
      assert.isFalse(yield* store.hasThreadStopAfter(threadId, interrupted.sequence));
      const stopped = yield* append("thread.session-stop-requested");
      assert.isTrue(yield* store.hasThreadStopAfter(threadId, interrupted.sequence));
      assert.isFalse(yield* store.hasThreadStopAfter(threadId, stopped.sequence));
      assert.isFalse(yield* store.hasThreadStopAfter(otherThreadId, stopped.sequence));
      const highWater = yield* store.getHighWaterSequence();
      yield* store.hasThreadStopAfter(threadId, source.sequence);
      assert.equal(yield* store.getHighWaterSequence(), highWater);
    }),
  );

  it.effect(
    "ignores stale explicit turn targets while retaining untargeted and session Stops",
    () =>
      Effect.gen(function* () {
        const store = yield* OrchestrationEventStore;
        const sql = yield* SqlClient.SqlClient;
        const sourceSequence = yield* store.getHighWaterSequence();
        const staleTurnId = TurnId.makeUnsafe("stop-target-previous-turn");
        const actualTurnId = TurnId.makeUnsafe("stop-target-actual-turn");
        const targetedThreadId = ThreadId.makeUnsafe("stop-targeted-thread");
        const untargetedThreadId = ThreadId.makeUnsafe("stop-untargeted-thread");
        const nullTargetThreadId = ThreadId.makeUnsafe("stop-null-target-thread");
        const sessionThreadId = ThreadId.makeUnsafe("stop-session-thread");
        const createdAt = "2026-10-31T19:30:00.000Z";
        const interrupt = (threadId: ThreadId, turnId?: TurnId) =>
          store.append({
            type: "thread.turn-interrupt-requested",
            eventId: EventId.makeUnsafe(crypto.randomUUID()),
            aggregateKind: "thread",
            aggregateId: threadId,
            occurredAt: createdAt,
            commandId: CommandId.makeUnsafe(crypto.randomUUID()),
            causationEventId: null,
            correlationId: null,
            metadata: {},
            payload: { threadId, ...(turnId ? { turnId } : {}), createdAt },
          });
        yield* interrupt(targetedThreadId, staleTurnId);
        assert.isFalse(
          yield* store.hasThreadStopAfter(targetedThreadId, sourceSequence, actualTurnId),
        );
        assert.isTrue(
          yield* store.hasThreadStopAfter(targetedThreadId, sourceSequence, staleTurnId),
        );
        assert.isTrue(yield* store.hasThreadStopAfter(targetedThreadId, sourceSequence));
        const matching = yield* interrupt(targetedThreadId, actualTurnId);
        assert.isTrue(
          yield* store.hasThreadStopAfter(targetedThreadId, sourceSequence, actualTurnId),
        );
        assert.isFalse(
          yield* store.hasThreadStopAfter(targetedThreadId, matching.sequence, actualTurnId),
        );
        yield* interrupt(untargetedThreadId);
        assert.isTrue(
          yield* store.hasThreadStopAfter(untargetedThreadId, sourceSequence, actualTurnId),
        );
        const legacyNull = yield* interrupt(nullTargetThreadId);
        yield* sql`
        UPDATE orchestration_events
        SET payload_json = json_set(payload_json, '$.turnId', NULL)
        WHERE sequence = ${legacyNull.sequence}
      `;
        const nullTargetMatches = yield* store
          .hasThreadStopAfter(nullTargetThreadId, sourceSequence, actualTurnId)
          .pipe(
            Effect.ensuring(
              sql`
              UPDATE orchestration_events
              SET payload_json = json_remove(payload_json, '$.turnId')
              WHERE sequence = ${legacyNull.sequence}
            `.pipe(Effect.orDie),
            ),
          );
        assert.isTrue(nullTargetMatches);
        yield* store.append({
          type: "thread.session-stop-requested",
          eventId: EventId.makeUnsafe(crypto.randomUUID()),
          aggregateKind: "thread",
          aggregateId: sessionThreadId,
          occurredAt: createdAt,
          commandId: CommandId.makeUnsafe(crypto.randomUUID()),
          causationEventId: null,
          correlationId: null,
          metadata: {},
          payload: { threadId: sessionThreadId, createdAt },
        });
        assert.isTrue(
          yield* store.hasThreadStopAfter(sessionThreadId, sourceSequence, actualTurnId),
        );
      }),
  );

  it.effect("reads accepted Stops from SQLite after rebuilding the event store service", () =>
    Effect.gen(function* () {
      const store = yield* OrchestrationEventStore;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.makeUnsafe("thread-rebuilt-stop-query");
      const createdAt = "2026-10-31T19:30:00.000Z";
      const sourceSequence = yield* store.getHighWaterSequence();
      const accepted = yield* store.append({
        type: "thread.turn-interrupt-requested",
        eventId: EventId.makeUnsafe("rebuilt-stop-accepted"),
        aggregateKind: "thread",
        aggregateId: threadId,
        occurredAt: createdAt,
        commandId: CommandId.makeUnsafe("rebuilt-stop-command"),
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: { threadId, createdAt },
      });
      const rebuilt = yield* Effect.gen(function* () {
        const fresh = yield* OrchestrationEventStore;
        const events = yield* Stream.runCollect(
          fresh.readThreadEventsFromSequence(threadId, sourceSequence),
        );
        return {
          stopped: yield* fresh.hasThreadStopAfter(threadId, sourceSequence),
          afterStop: yield* fresh.hasThreadStopAfter(threadId, accepted.sequence),
          eventIds: Array.from(events).map((event) => event.eventId),
        };
      }).pipe(
        Effect.provide(
          Layer.fresh(OrchestrationEventStoreLive).pipe(
            Layer.provide(Layer.succeed(SqlClient.SqlClient, sql)),
          ),
        ),
        Effect.scoped,
      );
      assert.isTrue(rebuilt.stopped);
      assert.isFalse(rebuilt.afterStop);
      assert.deepStrictEqual(rebuilt.eventIds, [accepted.eventId]);
    }),
  );

  it.effect("strips provider passwords and environments before appending turn events", () =>
    Effect.gen(function* () {
      const eventStore = yield* OrchestrationEventStore;
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-07-11T10:00:00.000Z";

      const appended = yield* eventStore.append({
        type: "thread.turn-start-requested",
        eventId: EventId.makeUnsafe("evt-provider-options-sanitized"),
        aggregateKind: "thread",
        aggregateId: ThreadId.makeUnsafe("thread-provider-options-sanitized"),
        occurredAt: now,
        commandId: CommandId.makeUnsafe("cmd-provider-options-sanitized"),
        causationEventId: null,
        correlationId: CommandId.makeUnsafe("cmd-provider-options-sanitized"),
        metadata: {},
        payload: {
          threadId: ThreadId.makeUnsafe("thread-provider-options-sanitized"),
          messageId: MessageId.makeUnsafe("message-provider-options-sanitized"),
          modelSelection: {
            provider: "opencode",
            instanceId: "opencode_work",
            model: "openai/gpt-5",
          },
          providerOptions: {
            codex: {
              homePath: "/tmp/codex-work",
              environment: { CODEX_API_KEY: "codex-secret" },
            },
            droid: {
              binaryPath: "/usr/local/bin/droid",
              environment: { DROID_TOKEN: "droid-env-secret" },
            },
            opencode: {
              serverUrl: "https://opencode.example.test",
              serverPassword: "opencode-secret",
              environment: { OPENCODE_TOKEN: "opencode-env-secret" },
            },
          },
          dispatchMode: "queue",
          runtimeMode: "full-access",
          interactionMode: "default",
          createdAt: now,
        },
      });

      const expectedProviderOptions = {
        codex: { homePath: "/tmp/codex-work", environment: {} },
        droid: { binaryPath: "/usr/local/bin/droid", environment: {} },
        opencode: { serverUrl: "https://opencode.example.test", environment: {} },
      };
      assert.equal(
        appended.type === "thread.turn-start-requested"
          ? appended.payload.providerOptions?.opencode?.serverPassword
          : undefined,
        "opencode-secret",
      );

      const [stored] = yield* sql<{ readonly payloadJson: string }>`
        SELECT payload_json AS "payloadJson"
        FROM orchestration_events
        WHERE event_id = 'evt-provider-options-sanitized'
      `;
      const storedPayload = JSON.parse(stored?.payloadJson ?? "{}") as {
        readonly providerOptions?: unknown;
      };
      assert.deepStrictEqual(storedPayload.providerOptions, expectedProviderOptions);

      const replayed = yield* Stream.runCollect(
        eventStore.readFromSequence(0, Number.MAX_SAFE_INTEGER),
      ).pipe(Effect.map((chunk) => Array.from(chunk)));
      const replayedTurn = replayed.find(
        (event) => event.eventId === EventId.makeUnsafe("evt-provider-options-sanitized"),
      );
      assert.deepStrictEqual(
        replayedTurn?.type === "thread.turn-start-requested"
          ? replayedTurn.payload.providerOptions
          : undefined,
        expectedProviderOptions,
      );
    }),
  );

  it.effect("projector replay pages keep the primary-key range scan for every filter shape", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const baseRequest = {
        sequenceExclusive: 10,
        throughSequenceInclusive: 1_000,
        limit: 500,
      };
      const requests = [
        {
          ...baseRequest,
          filterEnabled: false,
          includeBoundaryEvent: false,
          eventTypes: [],
          activityKinds: [],
          excludeStreamingReplies: false,
        },
        {
          ...baseRequest,
          filterEnabled: true,
          includeBoundaryEvent: true,
          eventTypes: ["thread.activity-appended", "thread.created"],
          activityKinds: [],
          excludeStreamingReplies: false,
        },
        {
          ...baseRequest,
          filterEnabled: true,
          includeBoundaryEvent: true,
          eventTypes: ["thread.activity-appended"],
          activityKinds: ["approval.requested"],
          excludeStreamingReplies: true,
        },
        {
          ...baseRequest,
          filterEnabled: true,
          includeBoundaryEvent: true,
          eventTypes: [],
          activityKinds: [],
          excludeStreamingReplies: false,
        },
        {
          ...baseRequest,
          filterEnabled: true,
          includeBoundaryEvent: false,
          eventTypes: ["thread.activity-appended"],
          activityKinds: ["approval.requested"],
          excludeStreamingReplies: true,
        },
      ];

      for (const request of requests) {
        const [query, params] = buildReadEventRowsFromSequenceQuery(sql, request).compile();
        const plan = yield* sql.unsafe<{ readonly detail: string }>(
          `EXPLAIN QUERY PLAN ${query}`,
          params,
        );
        const details = plan.map((row) => row.detail).join("\n");
        for (const fragment of [
          /SEARCH orchestration_events/,
          /USING INTEGER PRIMARY KEY/,
          /rowid>/,
          /rowid</,
        ]) {
          assert.match(
            details,
            fragment,
            `expected PK range scan (${fragment}), got plan:\n${details}\nfor request: ${JSON.stringify(request)}`,
          );
        }
        assert.notMatch(
          details,
          /MULTI-INDEX OR|TEMP B-TREE/,
          `plan regressed to index-OR or temp sort:\n${details}\nfor request: ${JSON.stringify(request)}`,
        );
      }
    }),
  );

  it.effect("reads stable newest-first pages from one thread stream", () =>
    Effect.gen(function* () {
      const eventStore = yield* OrchestrationEventStore;
      const now = "2026-07-20T12:00:00.000Z";
      const threadId = ThreadId.makeUnsafe("thread-diagnostic-page");
      const creation = yield* eventStore.append({
        type: "thread.created",
        eventId: EventId.makeUnsafe("evt-thread-diagnostic-created"),
        aggregateKind: "thread",
        aggregateId: threadId,
        occurredAt: now,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: Schema.decodeUnknownSync(ThreadCreatedPayload)({
          threadId,
          projectId: "project-thread-diagnostics",
          title: "Diagnostics",
          modelSelection: { provider: "codex", model: "fixture" },
          branch: null,
          worktreePath: null,
          createdAt: now,
          updatedAt: now,
        }),
      });
      const first = yield* eventStore.append({
        type: "thread.archived",
        eventId: EventId.makeUnsafe("evt-thread-diagnostic-first"),
        aggregateKind: "thread",
        aggregateId: threadId,
        occurredAt: now,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: { threadId, archivedAt: now, updatedAt: now },
      });
      const unrelated = yield* eventStore.append({
        type: "thread.archived",
        eventId: EventId.makeUnsafe("evt-thread-diagnostic-unrelated"),
        aggregateKind: "thread",
        aggregateId: ThreadId.makeUnsafe("thread-diagnostic-unrelated"),
        occurredAt: now,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: {
          threadId: ThreadId.makeUnsafe("thread-diagnostic-unrelated"),
          archivedAt: now,
          updatedAt: now,
        },
      });
      const sameThreadNonDetail = yield* eventStore.append({
        type: "thread.deleted",
        eventId: EventId.makeUnsafe("evt-thread-diagnostic-non-detail"),
        aggregateKind: "thread",
        aggregateId: threadId,
        occurredAt: now,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: { threadId, deletedAt: now },
      });
      const second = yield* eventStore.append({
        type: "thread.unarchived",
        eventId: EventId.makeUnsafe("evt-thread-diagnostic-second"),
        aggregateKind: "thread",
        aggregateId: threadId,
        occurredAt: now,
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        payload: { threadId, updatedAt: now },
      });

      assert.equal(yield* eventStore.getThreadHighWaterSequence(threadId), second.sequence);
      const latest = yield* eventStore.readThreadEvents({
        threadId,
        throughSequenceInclusive: second.sequence,
        limit: 1,
      });
      assert.deepEqual(
        latest.map((event) => event.sequence),
        [second.sequence],
      );
      const older = yield* eventStore.readThreadEvents({
        threadId,
        throughSequenceInclusive: second.sequence,
        beforeSequenceExclusive: second.sequence,
        limit: 10,
        eventTypes: ["thread.archived"],
      });
      assert.deepEqual(
        older.map((event) => event.sequence),
        [first.sequence],
      );
      const catchup = yield* Stream.runCollect(
        eventStore.readThreadEventsFromSequence(threadId, first.sequence, 10, second.sequence),
      ).pipe(Effect.map((events) => Array.from(events)));
      assert.deepEqual(
        catchup.map((event) => event.sequence),
        [sameThreadNonDetail.sequence, second.sequence],
      );
      const detailCatchup = yield* Stream.runCollect(
        eventStore.readThreadEventsFromSequence(threadId, first.sequence, 1, second.sequence, [
          "thread.unarchived",
        ]),
      ).pipe(Effect.map((events) => Array.from(events)));
      assert.deepEqual(
        detailCatchup.map((event) => event.sequence),
        [second.sequence],
      );
      const range = {
        threadId,
        sequenceExclusive: creation.sequence,
        throughSequenceInclusive: second.sequence,
        limit: 2,
      };
      assert.isFalse(yield* eventStore.canReplayThreadEventsInRange(range));
      assert.isTrue(yield* eventStore.canReplayThreadEventsInRange({ ...range, limit: 3 }));
      assert.isFalse(
        yield* eventStore.canReplayThreadEventsInRange({
          ...range,
          sequenceExclusive: creation.sequence - 1,
          throughSequenceInclusive: creation.sequence - 1,
        }),
      );
      assert.isTrue(
        yield* eventStore.canReplayThreadEventsInRange({
          ...range,
          sequenceExclusive: first.sequence,
        }),
      );
      assert.isTrue(
        yield* eventStore.canReplayThreadEventsInRange({
          ...range,
          throughSequenceInclusive: unrelated.sequence,
          limit: 1,
        }),
      );
    }),
  );

  it.effect("stores json columns as strings and replays decoded events", () =>
    Effect.gen(function* () {
      const eventStore = yield* OrchestrationEventStore;
      const sql = yield* SqlClient.SqlClient;
      const now = new Date().toISOString();
      const startSequence = yield* eventStore.getHighWaterSequence();

      const appended = yield* eventStore.append({
        type: "project.created",
        eventId: EventId.makeUnsafe("evt-store-roundtrip"),
        aggregateKind: "project",
        aggregateId: ProjectId.makeUnsafe("project-roundtrip"),
        occurredAt: now,
        commandId: CommandId.makeUnsafe("cmd-store-roundtrip"),
        causationEventId: null,
        correlationId: CommandId.makeUnsafe("cmd-store-roundtrip"),
        metadata: {
          adapterKey: "codex",
        },
        payload: {
          projectId: ProjectId.makeUnsafe("project-roundtrip"),
          title: "Roundtrip Project",
          workspaceRoot: "/tmp/project-roundtrip",
          defaultModelSelection: null,
          scripts: [],
          createdAt: now,
          updatedAt: now,
        },
      });

      const storedRows = yield* sql<{
        readonly payloadJson: string;
        readonly metadataJson: string;
      }>`
        SELECT
          payload_json AS "payloadJson",
          metadata_json AS "metadataJson"
        FROM orchestration_events
        WHERE event_id = ${appended.eventId}
      `;
      assert.equal(storedRows.length, 1);
      assert.equal(typeof storedRows[0]?.payloadJson, "string");
      assert.equal(typeof storedRows[0]?.metadataJson, "string");
      assert.equal(JSON.parse(storedRows[0]!.metadataJson).persistedEventSchemaVersion, 1);

      const replayed = yield* Stream.runCollect(
        eventStore.readFromSequence(startSequence, 10),
      ).pipe(Effect.map((chunk) => Array.from(chunk)));
      assert.equal(replayed.length, 1);
      assert.equal(replayed[0]?.type, "project.created");
      assert.equal(replayed[0]?.metadata.adapterKey, "codex");
    }),
  );

  it.effect("filters sparse projector replay before decoding unrelated activity payloads", () =>
    Effect.gen(function* () {
      const eventStore = yield* OrchestrationEventStore;
      const now = "2026-08-09T00:00:00.000Z";
      const threadId = ThreadId.makeUnsafe("thread-filtered-replay");
      const appendActivity = (eventId: string, kind: string) =>
        eventStore.append({
          type: "thread.activity-appended",
          eventId: EventId.makeUnsafe(eventId),
          aggregateKind: "thread",
          aggregateId: threadId,
          occurredAt: now,
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          payload: {
            threadId,
            activity: {
              id: EventId.makeUnsafe(`${eventId}-activity`),
              tone: "info",
              kind,
              summary: kind,
              payload: {},
              turnId: null,
              createdAt: now,
            },
          },
        } as Parameters<typeof eventStore.append>[0]);

      yield* appendActivity("evt-filtered-replay-noise", "context-window.updated");
      const relevant = yield* appendActivity("evt-filtered-replay-relevant", "approval.requested");
      const replayed = yield* Stream.runCollect(
        eventStore.readFromSequence(0, Number.MAX_SAFE_INTEGER, relevant.sequence, {
          eventTypes: ["thread.activity-appended"],
          activityKinds: ["approval.requested"],
        }),
      ).pipe(Effect.map((events) => Array.from(events)));

      assert.deepEqual(
        replayed.map((event) => event.eventId),
        [relevant.eventId],
      );
    }),
  );

  it.effect("reads every shell-relevant event without decoding streamed reply text", () =>
    Effect.gen(function* () {
      const eventStore = yield* OrchestrationEventStore;
      const at = "2026-12-24T00:00:00.000Z";
      const threadId = ThreadId.makeUnsafe("thread-shell-replay");
      const append = (type: string, payload: Record<string, unknown>) =>
        eventStore.append({
          type,
          eventId: EventId.makeUnsafe(crypto.randomUUID()),
          aggregateKind: "thread",
          aggregateId: threadId,
          occurredAt: at,
          commandId: null,
          causationEventId: null,
          correlationId: null,
          metadata: {},
          payload: { threadId, ...payload },
        } as Parameters<typeof eventStore.append>[0]);
      const message = (role: string, streaming: boolean) =>
        append("thread.message-sent", {
          messageId: `message-${role}`,
          role,
          text: "text",
          turnId: null,
          streaming,
          createdAt: at,
          updatedAt: at,
        });
      const activity = (kind: string, payload: unknown = {}) =>
        append("thread.activity-appended", {
          activity: {
            id: crypto.randomUUID(),
            tone: "info",
            kind,
            summary: kind,
            payload,
            turnId: null,
            createdAt: at,
          },
        });
      const cursor = (yield* append("thread.unarchived", { updatedAt: at })).sequence;
      yield* message("user", false);
      yield* message("user", true);
      const delta = yield* message("assistant", true);
      yield* message("assistant", false);
      yield* activity("tool.updated");
      yield* activity("approval.requested");
      yield* activity("runtime.warning", { nativeEventType: "background_tasks_changed" });
      yield* activity("task.completed", { taskId: "task" });
      const through = (yield* append("thread.unarchived", { updatedAt: at })).sequence;
      const read = (filter?: typeof SHELL_REPLAY_FILTER) =>
        Stream.runCollect(
          eventStore.readFromSequence(cursor, Number.MAX_SAFE_INTEGER, through, filter),
        ).pipe(Effect.map((events) => Array.from(events)));

      const filtered = yield* read(SHELL_REPLAY_FILTER);
      const relevant = (yield* read()).filter(isShellRelevantEvent);
      assert.lengthOf(relevant, 7);
      assert.deepEqual(filtered.filter(isShellRelevantEvent), relevant);
      assert.notInclude(
        filtered.map((event) => event.sequence),
        delta.sequence,
      );
    }),
  );

  it.effect("normalizes imported Synara model-selection shapes during replay", () =>
    Effect.gen(function* () {
      const eventStore = yield* OrchestrationEventStore;
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-05-05T14:39:18.000Z";

      yield* sql`
        INSERT INTO orchestration_events (
          event_id,
          aggregate_kind,
          stream_id,
          stream_version,
          event_type,
          occurred_at,
          command_id,
          causation_event_id,
          correlation_id,
          actor_kind,
          payload_json,
          metadata_json
        )
        VALUES
        (
          ${EventId.makeUnsafe("evt-import-project-created")},
          ${"project"},
          ${ProjectId.makeUnsafe("project-imported")},
          ${0},
          ${"project.created"},
          ${now},
          ${CommandId.makeUnsafe("cmd-import-project-created")},
          ${null},
          ${null},
          ${"server"},
          ${JSON.stringify({
            projectId: "project-imported",
            title: "Imported Project",
            workspaceRoot: "/tmp/imported",
            defaultModelSelection: {
              instanceId: "codex",
              model: "imported-project-model",
            },
            scripts: [],
            createdAt: now,
            updatedAt: now,
          })},
          ${"{}"}
        ),
        (
          ${EventId.makeUnsafe("evt-import-thread-created")},
          ${"thread"},
          ${ThreadId.makeUnsafe("thread-imported")},
          ${0},
          ${"thread.created"},
          ${now},
          ${CommandId.makeUnsafe("cmd-import-thread-created")},
          ${null},
          ${null},
          ${"server"},
          ${JSON.stringify({
            threadId: "thread-imported",
            projectId: "project-imported",
            title: "Imported Thread",
            modelSelection: {
              provider: "codex",
              model: "gpt-5.5",
              options: [{ id: "reasoningEffort", value: "medium" }],
            },
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt: now,
            updatedAt: now,
          })},
          ${"{}"}
        ),
        (
          ${EventId.makeUnsafe("evt-import-turn-start")},
          ${"thread"},
          ${ThreadId.makeUnsafe("thread-imported")},
          ${1},
          ${"thread.turn-start-requested"},
          ${now},
          ${CommandId.makeUnsafe("cmd-import-turn-start")},
          ${null},
          ${null},
          ${"server"},
          ${JSON.stringify({
            threadId: "thread-imported",
            messageId: "message-imported",
            modelSelection: {
              provider: "codex",
              model: "gpt-5.5",
              options: [{ id: "reasoningEffort", value: "medium" }],
            },
            dispatchMode: "queue",
            dispatchOrigin: "user",
            runtimeMode: "full-access",
            interactionMode: "default",
            createdAt: now,
          })},
          ${"{}"}
        )
      `;

      const replayed = yield* Stream.runCollect(
        eventStore.readFromSequence(0, Number.MAX_SAFE_INTEGER),
      ).pipe(Effect.map((chunk) => Array.from(chunk)));
      const projectCreated = replayed.find(
        (event) => event.eventId === EventId.makeUnsafe("evt-import-project-created"),
      );
      const threadCreated = replayed.find(
        (event) => event.eventId === EventId.makeUnsafe("evt-import-thread-created"),
      );
      const turnStartRequested = replayed.find(
        (event) => event.eventId === EventId.makeUnsafe("evt-import-turn-start"),
      );

      assert.deepStrictEqual(
        projectCreated?.type === "project.created"
          ? projectCreated.payload.defaultModelSelection
          : null,
        {
          provider: "codex",
          instanceId: "codex",
          model: "imported-project-model",
        },
      );
      assert.deepStrictEqual(
        threadCreated?.type === "thread.created" ? threadCreated.payload.modelSelection : null,
        {
          provider: "codex",
          instanceId: "codex",
          model: "gpt-5.5",
          options: {
            reasoningEffort: "medium",
          },
        },
      );
      assert.deepStrictEqual(
        turnStartRequested?.type === "thread.turn-start-requested"
          ? turnStartRequested.payload.modelSelection
          : null,
        {
          provider: "codex",
          instanceId: "codex",
          model: "gpt-5.5",
          options: {
            reasoningEffort: "medium",
          },
        },
      );
    }),
  );

  it.effect("fails with PersistenceDecodeError when stored json is invalid", () =>
    Effect.gen(function* () {
      const eventStore = yield* OrchestrationEventStore;
      const sql = yield* SqlClient.SqlClient;
      const now = new Date().toISOString();
      const startSequence = yield* eventStore.getHighWaterSequence();

      yield* sql`
        INSERT INTO orchestration_events (
          event_id,
          aggregate_kind,
          stream_id,
          stream_version,
          event_type,
          occurred_at,
          command_id,
          causation_event_id,
          correlation_id,
          actor_kind,
          payload_json,
          metadata_json
        )
        VALUES (
          ${EventId.makeUnsafe("evt-store-invalid-json")},
          ${"project"},
          ${ProjectId.makeUnsafe("project-invalid-json")},
          ${0},
          ${"project.created"},
          ${now},
          ${CommandId.makeUnsafe("cmd-store-invalid-json")},
          ${null},
          ${null},
          ${"server"},
          ${"{"},
          ${"{}"}
        )
      `;

      const replayResult = yield* Effect.result(
        Stream.runCollect(eventStore.readFromSequence(startSequence, 10)),
      );
      assert.equal(replayResult._tag, "Failure");
      if (replayResult._tag === "Failure") {
        assert.ok(Schema.is(PersistenceDecodeError)(replayResult.failure));
        assert.match(
          replayResult.failure.operation,
          /OrchestrationEventStore\.readFromSequence:rowToEvent\(sequence=\d+, type=project\.created\)/,
        );
      }
    }),
  );

  it.effect("rejects future event schema versions with exact row diagnostics", () =>
    Effect.gen(function* () {
      const eventStore = yield* OrchestrationEventStore;
      const sql = yield* SqlClient.SqlClient;
      const now = new Date().toISOString();
      const startSequence = yield* eventStore.getHighWaterSequence();

      yield* sql`
        INSERT INTO orchestration_events (
          event_id,
          aggregate_kind,
          stream_id,
          stream_version,
          event_type,
          occurred_at,
          command_id,
          causation_event_id,
          correlation_id,
          actor_kind,
          payload_json,
          metadata_json
        )
        VALUES (
          ${EventId.makeUnsafe("evt-store-future-schema")},
          ${"project"},
          ${ProjectId.makeUnsafe("project-future-schema")},
          ${0},
          ${"project.created"},
          ${now},
          ${CommandId.makeUnsafe("cmd-store-future-schema")},
          ${null},
          ${null},
          ${"server"},
          ${JSON.stringify({
            projectId: "project-future-schema",
            title: "Future schema",
            workspaceRoot: "/tmp/project-future-schema",
            defaultModelSelection: null,
            scripts: [],
            createdAt: now,
            updatedAt: now,
          })},
          ${JSON.stringify({ persistedEventSchemaVersion: 2 })}
        )
      `;

      const replayResult = yield* Effect.result(
        Stream.runCollect(eventStore.readFromSequence(startSequence, 10)),
      );
      assert.equal(replayResult._tag, "Failure");
      if (replayResult._tag === "Failure") {
        assert.ok(Schema.is(PersistenceDecodeError)(replayResult.failure));
        assert.match(replayResult.failure.operation, /sequence=\d+, type=project\.created/);
        assert.ok(
          replayResult.failure.issue.includes("Unsupported persisted event schema version 2"),
          replayResult.failure.issue,
        );
      }
    }),
  );
});

providerInstanceSettingsLayer("OrchestrationEventStore with settings", (it) => {
  it.effect("uses provider instance settings when replaying providerless model selections", () =>
    Effect.gen(function* () {
      const eventStore = yield* OrchestrationEventStore;
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-05-05T14:39:18.000Z";

      yield* sql`
        INSERT INTO orchestration_events (
          event_id,
          aggregate_kind,
          stream_id,
          stream_version,
          event_type,
          occurred_at,
          command_id,
          causation_event_id,
          correlation_id,
          actor_kind,
          payload_json,
          metadata_json
        )
        VALUES (
          ${EventId.makeUnsafe("evt-settings-thread-created")},
          ${"thread"},
          ${ThreadId.makeUnsafe("thread-settings-instance")},
          ${0},
          ${"thread.created"},
          ${now},
          ${CommandId.makeUnsafe("cmd-settings-thread-created")},
          ${null},
          ${null},
          ${"server"},
          ${JSON.stringify({
            threadId: "thread-settings-instance",
            projectId: "project-settings-instance",
            title: "Settings Instance Thread",
            modelSelection: {
              instanceId: "work",
              model: "custom-model",
            },
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt: now,
            updatedAt: now,
          })},
          ${"{}"}
        )
      `;

      const replayed = yield* Stream.runCollect(eventStore.readFromSequence(0, 10)).pipe(
        Effect.map((chunk) => Array.from(chunk)),
      );
      const threadCreated = replayed.find(
        (event) => event.eventId === EventId.makeUnsafe("evt-settings-thread-created"),
      );

      assert.deepStrictEqual(
        threadCreated?.type === "thread.created" ? threadCreated.payload.modelSelection : null,
        {
          provider: "claudeAgent",
          instanceId: "work",
          model: "custom-model",
        },
      );
    }),
  );
});
