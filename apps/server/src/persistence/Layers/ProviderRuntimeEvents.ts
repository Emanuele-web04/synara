import { isDeepStrictEqual } from "node:util";
import { NonNegativeInt, ProviderRuntimeEvent } from "@synara/contracts";
import { Effect, Layer, Schema } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { normalizeOptionalRuntimeDetail } from "../../provider/providerRuntimeEventDetail.ts";
import { selectTurnRemoval } from "../turnRemoval.ts";
import { stripDiagnosticImages } from "../../provider/stripDiagnosticImages.ts";
import {
  PersistenceDecodeError,
  toPersistenceDecodeCauseError,
  toPersistenceDecodeError,
  toPersistenceSqlError,
} from "../Errors.ts";
import {
  CHECKPOINT_RUNTIME_CONSUMER,
  PROVIDER_RUNTIME_INGESTION_CONSUMER,
  PROVIDER_RUNTIME_EVENT_MAX_BYTES,
  PROVIDER_RUNTIME_EVENT_RETAIN_ACCEPTED,
  ProviderRuntimeEventRepository,
  type PersistedProviderRuntimeEvent,
  type ProviderRuntimeEventRepositoryShape,
} from "../Services/ProviderRuntimeEvents.ts";

/**
 * How far the consumer cursor may advance between journal retention scans.
 *
 * Retention keeps every event of an open turn plus a trailing diagnostic tail,
 * so while a turn streams there is nothing new to delete, yet the scan has no
 * lower bound and re-probes the whole retained backlog on every single event —
 * quadratic in the length of a turn (measured: 1.38 ms/event at 8k events,
 * 3.07 ms/event at 16k events, ~25 s cumulative).
 *
 * Scanning once per interval instead makes that cost linear-ish while changing
 * nothing about what is retained: skipping a scan can only delay a delete, and
 * every event that settles a turn forces a scan immediately, so the backlog of
 * a finished turn is still released as soon as it becomes deletable. The bound
 * on extra retained rows is one interval's worth of accepted events.
 *
 * Deliberately matched to PROVIDER_RUNTIME_EVENT_RETAIN_ACCEPTED: roughly one
 * scan per tail-length of accepted events falling out of the diagnostic tail.
 */
const PROVIDER_RUNTIME_EVENT_RETENTION_SCAN_INTERVAL = PROVIDER_RUNTIME_EVENT_RETAIN_ACCEPTED;
const CHECKPOINT_RUNTIME_RETENTION_DELETE_LIMIT = 1024;

const ProviderRuntimeEventJson = Schema.fromJsonString(ProviderRuntimeEvent);
const encodeEvent = Schema.encodeEffect(ProviderRuntimeEventJson);
const decodeEvent = Schema.decodeUnknownEffect(ProviderRuntimeEventJson);
const normalizeEvent = Schema.decodeUnknownEffect(ProviderRuntimeEvent);

const StoredRowSchema = Schema.Struct({
  sequence: NonNegativeInt,
  eventJson: Schema.String,
});
const decodeStoredRow = Schema.decodeUnknownEffect(StoredRowSchema);
const SequenceRowSchema = Schema.Struct({ sequence: NonNegativeInt });
const decodeSequenceRow = Schema.decodeUnknownEffect(SequenceRowSchema);

/**
 * Longest-prefix string truncation that never splits a UTF-8 code point.
 * Returns the whole string when it already fits.
 */
export const truncateUtf8ToBytes = (value: string, maxBytes: number): string => {
  const encoded = Buffer.from(value, "utf8");
  if (encoded.byteLength <= maxBytes) return value;
  let prefixEnd = maxBytes;
  while (prefixEnd > 0 && ((encoded[prefixEnd] ?? 0) & 0xc0) === 0x80) {
    prefixEnd -= 1;
  }
  return encoded.subarray(0, prefixEnd).toString("utf8");
};

/**
 * Budget assigned to every string leaf so a single oversized field (typically a
 * provider tool result copied verbatim into `payload.detail` or `payload.data`)
 * never exhausts the durable journal budget by itself.
 */
const JOURNAL_STRING_LEAF_BUDGET_BYTES = 64 * 1024;

/**
 * Shrink every string leaf inside a runtime event payload to the per-leaf
 * budget, recursing through records and arrays. Non-string leaves are kept:
 * they are either small structural fields or values with no safe truncation.
 */
export const shrinkRuntimeEventStrings = (value: unknown): unknown => {
  if (typeof value === "string") {
    return truncateUtf8ToBytes(value, JOURNAL_STRING_LEAF_BUDGET_BYTES);
  }
  if (Array.isArray(value)) {
    return value.map(shrinkRuntimeEventStrings);
  }
  if (value !== null && typeof value === "object") {
    // Preserve provider-supplied keys such as "__proto__" as own data.
    return Object.fromEntries(
      Object.entries(value).map(([key, leaf]) => [key, shrinkRuntimeEventStrings(leaf)]),
    );
  }
  return value;
};

const encodeValidatedEvent = (event: ProviderRuntimeEvent) =>
  encodeEvent(event).pipe(Effect.map((eventJson) => ({ event, eventJson })));

const encodeCanonicalEvent = (event: ProviderRuntimeEvent) =>
  encodeValidatedEvent(event).pipe(
    // Providers can supply padded strings before schema encoding. Decode only
    // on rejection so already-canonical streaming events take one schema pass.
    Effect.catch(() => normalizeEvent(event).pipe(Effect.flatMap(encodeValidatedEvent))),
  );

const encodePersistableEvent = (input: ProviderRuntimeEvent) =>
  Effect.gen(function* () {
    const persisted = yield* encodeCanonicalEvent(
      stripDiagnosticImages(input) as ProviderRuntimeEvent,
    ).pipe(Effect.mapError(toPersistenceDecodeError("ProviderRuntimeEvent.append.encode")));
    const originalBytes = Buffer.byteLength(persisted.eventJson, "utf8");
    if (originalBytes <= PROVIDER_RUNTIME_EVENT_MAX_BYTES) {
      return persisted;
    }
    const event = persisted.event;

    // Keep the raw envelope for diagnostics, without a second copy of the oversized data.
    const raw = event.raw && {
      source: event.raw.source,
      ...(event.raw.method !== undefined ? { method: event.raw.method } : {}),
      ...(event.raw.messageType !== undefined ? { messageType: event.raw.messageType } : {}),
      payload: {
        synaraTruncated: true,
        reason: "provider runtime event exceeded the durable journal size limit",
        originalBytes,
      },
    };
    // A large diagnostic copy alone can push a valid reply over budget.
    // Try dropping just that copy before touching any canonical fields.
    if (raw) {
      const canonical = { ...event, raw };
      const json = yield* encodeEvent(canonical).pipe(
        Effect.mapError(toPersistenceDecodeError("ProviderRuntimeEvent.append.compact")),
      );
      if (Buffer.byteLength(json, "utf8") <= PROVIDER_RUNTIME_EVENT_MAX_BYTES) {
        return { event: canonical, eventJson: json };
      }
    }
    // Preserve approval arguments when trimming the detail alone suffices.
    if (event.type === "request.opened") {
      const { detail } = event.payload;
      const request = normalizeOptionalRuntimeDetail({
        ...event,
        ...(raw ? { raw } : {}),
        payload: {
          ...event.payload,
          detail: detail && truncateUtf8ToBytes(detail, JOURNAL_STRING_LEAF_BUDGET_BYTES),
        },
      });
      const json = yield* encodeEvent(request).pipe(
        Effect.mapError(toPersistenceDecodeError("ProviderRuntimeEvent.append.compact")),
      );
      if (Buffer.byteLength(json, "utf8") <= PROVIDER_RUNTIME_EVENT_MAX_BYTES)
        return { event: request, eventJson: json };
    }

    // Truncation can leave whitespace at the end of a previously valid detail.
    const compactedEvent = {
      ...normalizeOptionalRuntimeDetail({
        ...event,
        payload: shrinkRuntimeEventStrings(event.payload),
      } as ProviderRuntimeEvent),
      ...(raw ? { raw } : {}),
    } as ProviderRuntimeEvent;
    const compacted = yield* encodeCanonicalEvent(compactedEvent).pipe(
      Effect.mapError(toPersistenceDecodeError("ProviderRuntimeEvent.append.compact")),
    );
    if (Buffer.byteLength(compacted.eventJson, "utf8") <= PROVIDER_RUNTIME_EVENT_MAX_BYTES) {
      return compacted;
    }

    return yield* new PersistenceDecodeError({
      operation: "ProviderRuntimeEvent.append",
      issue: `Provider runtime event exceeds ${PROVIDER_RUNTIME_EVENT_MAX_BYTES} bytes after payload truncation and raw compaction.`,
    });
  });

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  const append: ProviderRuntimeEventRepositoryShape["append"] = (event) =>
    Effect.gen(function* () {
      const persistable = yield* encodePersistableEvent(normalizeOptionalRuntimeDetail(event));
      const persistedEvent = persistable.event;
      const eventJson = persistable.eventJson;
      const appendResult = yield* sql
        .withTransaction(
          Effect.gen(function* () {
            // SQLite reserves the AUTOINCREMENT rowid before conflict handling, so duplicate event
            // IDs consume sequence values. Sequence is a cursor, not a dense counter; gaps are valid.
            const inserted = yield* sql<Record<string, unknown>>`
            INSERT INTO provider_runtime_events (
              event_id, thread_id, turn_id, lifecycle_generation, event_type,
              event_json, persisted_at
            ) VALUES (
              ${persistedEvent.eventId}, ${persistedEvent.threadId}, ${persistedEvent.turnId ?? null},
              ${persistedEvent.lifecycleGeneration ?? null},
              ${persistedEvent.type}, ${eventJson}, ${new Date().toISOString()}
            )
            ON CONFLICT(event_id) DO NOTHING
            RETURNING sequence
            `;
            if (inserted[0] !== undefined) {
              return { inserted: true as const, row: inserted[0] };
            }

            const existing = yield* sql<Record<string, unknown>>`
              SELECT sequence, event_json AS "eventJson"
              FROM provider_runtime_events
              WHERE event_id = ${persistedEvent.eventId}
          `;
            return { inserted: false as const, row: existing[0] };
          }),
        )
        .pipe(Effect.mapError(toPersistenceSqlError("ProviderRuntimeEvent.append")));
      const persisted = appendResult.inserted
        ? yield* decodeSequenceRow(appendResult.row).pipe(
            Effect.map((row) => ({ sequence: row.sequence, eventJson })),
            Effect.mapError(toPersistenceDecodeError("ProviderRuntimeEvent.append.row")),
          )
        : yield* decodeStoredRow(appendResult.row).pipe(
            Effect.mapError(toPersistenceDecodeError("ProviderRuntimeEvent.append.conflictRow")),
          );
      if (persisted.eventJson !== eventJson) {
        // Provider payloads can be reconstructed with a different property order.
        // Compare the actual JSON values only on a byte mismatch, keeping ordered
        // arrays significant and returning the original journal representation.
        const sameContent = yield* Effect.try({
          try: () => isDeepStrictEqual(JSON.parse(persisted.eventJson), JSON.parse(eventJson)),
          catch: toPersistenceDecodeCauseError("ProviderRuntimeEvent.append.conflictRow"),
        });
        if (sameContent) {
          const original = yield* decodeEvent(persisted.eventJson).pipe(
            Effect.mapError(toPersistenceDecodeError("ProviderRuntimeEvent.append.conflictRow")),
          );
          return { sequence: persisted.sequence, event: original };
        }
        return yield* new PersistenceDecodeError({
          operation: "ProviderRuntimeEvent.append",
          issue: `Provider event '${persistedEvent.eventId}' was reused with different content.`,
        });
      }
      return {
        sequence: persisted.sequence,
        event: persistedEvent,
      } satisfies PersistedProviderRuntimeEvent;
    });

  const getHighWaterSequence = sql<{ readonly highWaterSequence: number }>`
    SELECT COALESCE(MAX(sequence), 0) AS "highWaterSequence"
    FROM provider_runtime_events
  `.pipe(
    Effect.map((rows) => rows[0]?.highWaterSequence ?? 0),
    Effect.mapError(toPersistenceSqlError("ProviderRuntimeEvent.getHighWaterSequence")),
  );

  const readAfter: ProviderRuntimeEventRepositoryShape["readAfter"] = (input) => {
    const limit = Math.max(1, Math.min(1_000, Math.floor(input.limit)));
    const checkpointFilter = input.checkpointRelevantOnly
      ? sql`AND (
          event_type IN ('turn.started', 'turn.completed')
          OR CASE WHEN event_type = 'item.completed'
            THEN json_extract(event_json, '$.payload.itemType') = 'file_change'
            ELSE 0 END
        )`
      : sql``;
    return Effect.gen(function* () {
      const rows = yield* sql<Record<string, unknown>>`
        SELECT sequence, event_json AS "eventJson"
        FROM provider_runtime_events
        WHERE sequence > ${input.sequenceExclusive}
          AND sequence <= ${input.throughSequenceInclusive}
          ${checkpointFilter}
        ORDER BY sequence ASC
        LIMIT ${limit}
      `.pipe(Effect.mapError(toPersistenceSqlError("ProviderRuntimeEvent.readAfter")));
      return yield* Effect.forEach(
        rows,
        (unknownRow) =>
          Effect.gen(function* () {
            const row = yield* decodeStoredRow(unknownRow).pipe(
              Effect.mapError(toPersistenceDecodeError("ProviderRuntimeEvent.readAfter.row")),
            );
            const event = yield* decodeEvent(row.eventJson).pipe(
              Effect.mapError(
                toPersistenceDecodeError(
                  `ProviderRuntimeEvent.readAfter(sequence=${row.sequence})`,
                ),
              ),
            );
            return { sequence: row.sequence, event } satisfies PersistedProviderRuntimeEvent;
          }),
        { concurrency: 1 },
      );
    });
  };

  const getThreadCoverage: ProviderRuntimeEventRepositoryShape["getThreadCoverage"] = (threadId) =>
    sql<{
      readonly retainedCount: number;
      readonly oldestSequence: number | null;
      readonly highWaterSequence: number;
    }>`
      SELECT
        COUNT(*) AS "retainedCount",
        MIN(sequence) AS "oldestSequence",
        COALESCE(MAX(sequence), 0) AS "highWaterSequence"
      FROM provider_runtime_events
      WHERE thread_id = ${threadId}
    `.pipe(
      Effect.map(
        (rows) => rows[0] ?? { retainedCount: 0, oldestSequence: null, highWaterSequence: 0 },
      ),
      Effect.mapError(toPersistenceSqlError("ProviderRuntimeEvent.getThreadCoverage")),
    );

  const readThreadEvents: ProviderRuntimeEventRepositoryShape["readThreadEvents"] = (input) => {
    const beforeSequence = input.beforeSequenceExclusive ?? Number.MAX_SAFE_INTEGER;
    const afterSequence = input.afterSequenceExclusive ?? 0;
    const turnFilter = input.turnId === undefined ? sql`` : sql`AND turn_id = ${input.turnId}`;
    const eventFilter = input.eventId === undefined ? sql`` : sql`AND event_id = ${input.eventId}`;
    const typeFilter =
      input.eventTypes === undefined || input.eventTypes.length === 0
        ? sql``
        : sql`AND event_type IN ${sql.in(input.eventTypes)}`;
    return Effect.gen(function* () {
      const rows = yield* sql<Record<string, unknown>>`
        SELECT sequence, event_json AS "eventJson"
        FROM provider_runtime_events
        WHERE thread_id = ${input.threadId}
          AND sequence <= ${input.throughSequenceInclusive}
          AND sequence < ${beforeSequence}
          AND sequence > ${afterSequence}
          ${turnFilter}
          ${typeFilter}
          ${eventFilter}
        ORDER BY sequence DESC
        LIMIT ${Math.max(1, Math.min(201, Math.floor(input.limit)))}
      `.pipe(Effect.mapError(toPersistenceSqlError("ProviderRuntimeEvent.readThreadEvents")));
      return yield* Effect.forEach(
        rows,
        (unknownRow) =>
          Effect.gen(function* () {
            const row = yield* decodeStoredRow(unknownRow).pipe(
              Effect.mapError(
                toPersistenceDecodeError("ProviderRuntimeEvent.readThreadEvents.row"),
              ),
            );
            const event = yield* decodeEvent(row.eventJson).pipe(
              Effect.mapError(
                toPersistenceDecodeError(
                  `ProviderRuntimeEvent.readThreadEvents(sequence=${row.sequence})`,
                ),
              ),
            );
            return { sequence: row.sequence, event } satisfies PersistedProviderRuntimeEvent;
          }),
        { concurrency: 1 },
      );
    });
  };

  const readAcceptedOpenTurnEvents: ProviderRuntimeEventRepositoryShape["readAcceptedOpenTurnEvents"] =
    (input) => {
      const limit = Math.max(1, Math.min(1_000, Math.floor(input.limit)));
      return Effect.gen(function* () {
        const rows = yield* sql<Record<string, unknown>>`
          SELECT event.sequence, event.event_json AS "eventJson"
          FROM provider_runtime_events AS event
          INNER JOIN provider_runtime_open_turns AS open_turn
            ON open_turn.thread_id = event.thread_id
           AND open_turn.turn_id = event.turn_id
           AND event.sequence >= open_turn.first_sequence
          INNER JOIN provider_runtime_event_consumers AS consumer
            ON consumer.consumer_name = ${input.consumerName}
           AND event.sequence <= consumer.last_acked_sequence
          WHERE event.sequence > ${input.sequenceExclusive}
          ORDER BY event.sequence ASC
          LIMIT ${limit}
        `.pipe(
          Effect.mapError(toPersistenceSqlError("ProviderRuntimeEvent.readAcceptedOpenTurnEvents")),
        );
        return yield* Effect.forEach(
          rows,
          (unknownRow) =>
            Effect.gen(function* () {
              const row = yield* decodeStoredRow(unknownRow).pipe(
                Effect.mapError(
                  toPersistenceDecodeError("ProviderRuntimeEvent.readAcceptedOpenTurnEvents.row"),
                ),
              );
              const event = yield* decodeEvent(row.eventJson).pipe(
                Effect.mapError(
                  toPersistenceDecodeError(
                    `ProviderRuntimeEvent.readAcceptedOpenTurnEvents(sequence=${row.sequence})`,
                  ),
                ),
              );
              return { sequence: row.sequence, event } satisfies PersistedProviderRuntimeEvent;
            }),
          { concurrency: 1 },
        );
      });
    };

  // Exclusive lower bound for the next ingestion retention sweep. After a sweep
  // through X, every surviving row at or below `tailFloor = min(tail) - 1` is
  // outside the diagnostic tail, so it survived only because its turn is open
  // or the checkpoint cursor still protects it. Neither changes silently:
  //   - a settling turn forces a full sweep (from 0) in the same transaction;
  //   - out-of-band open-turn pruning resets the floor to 0;
  //   - a checkpoint ACK lowers the floor to the previous checkpoint cursor,
  //     since only rows above it can lose checkpoint protection.
  // So a sweep may start above the floor without missing a deletable row, and
  // the rows of a long running turn are not rescanned every interval (measured:
  // 31 ms per sweep at 100k retained rows, all on the event loop). The one
  // release this does not track is a turnless or already-settled file_change
  // notification superseded by a later one; it is deleted by the next full
  // sweep or checkpoint prune pass, which scan from the start.
  // Process-local on purpose: a restart starts at 0 and rescans once.
  // `sweepFloorEpoch` changes on every lowering so a sweep that was already
  // running never raises the floor over a lowering it did not observe.
  let sweepFloorSequence = 0;
  let sweepFloorEpoch = 0;

  const lowerSweepFloor = (sequence: number) => {
    sweepFloorSequence = Math.min(sweepFloorSequence, Math.max(0, sequence));
    sweepFloorEpoch += 1;
  };

  // Open-turn rows keep their whole event range on the startup replay path
  // (`rebuildAcceptedOpenTurnState`, which runs before the server listens), so
  // rows that can never produce output again must not survive: settled turns,
  // turns of purged or deleted threads, and turns of archived threads that the
  // projection does not consider running (archiving neither interrupts a turn
  // nor is permanent, so a still-running turn on an archived thread stays).
  // Pruning is one-way: once a turn's row is gone, its journal rows become
  // eligible for the retention sweep below, so every criterion here must
  // describe a turn that can no longer emit output.
  const pruneSettledOpenTurns: ProviderRuntimeEventRepositoryShape["pruneSettledOpenTurns"] =
    Effect.sync(
      // Rows of any turn pruned here become sweepable wherever they are.
      () => lowerSweepFloor(0),
    ).pipe(
      Effect.andThen(sql`
      DELETE FROM provider_runtime_open_turns
      WHERE EXISTS (
        SELECT 1
        FROM projection_turns AS turn
        WHERE turn.thread_id = provider_runtime_open_turns.thread_id
          AND turn.turn_id = provider_runtime_open_turns.turn_id
          AND turn.state IN ('interrupted', 'completed', 'error')
      )
      OR EXISTS (${selectTurnRemoval(
        sql,
        sql.literal("provider_runtime_open_turns.thread_id"),
        sql.literal("provider_runtime_open_turns.turn_id"),
      )})
      OR NOT EXISTS (
        SELECT 1
        FROM projection_threads AS thread
        WHERE thread.thread_id = provider_runtime_open_turns.thread_id
          AND thread.deleted_at IS NULL
      )
      OR (
        EXISTS (
          SELECT 1
          FROM projection_threads AS thread
          WHERE thread.thread_id = provider_runtime_open_turns.thread_id
            AND thread.archived_at IS NOT NULL
        )
        AND NOT EXISTS (
          SELECT 1
          FROM projection_turns AS turn
          WHERE turn.thread_id = provider_runtime_open_turns.thread_id
            AND turn.turn_id = provider_runtime_open_turns.turn_id
            AND turn.state NOT IN ('interrupted', 'completed', 'error')
        )
      )
    `),
      Effect.andThen(Effect.suspend(() => pruneCheckpointAcceptedHistory)),
      Effect.asVoid,
      Effect.mapError(toPersistenceSqlError("ProviderRuntimeEvent.pruneSettledOpenTurns")),
    );

  const getConsumerCursor: ProviderRuntimeEventRepositoryShape["getConsumerCursor"] = (
    consumerName,
  ) =>
    sql<{ readonly lastAckedSequence: number }>`
        SELECT last_acked_sequence AS "lastAckedSequence"
        FROM provider_runtime_event_consumers
        WHERE consumer_name = ${consumerName}
      `.pipe(
      Effect.flatMap((rows) =>
        rows[0] === undefined
          ? Effect.fail(
              new PersistenceDecodeError({
                operation: "ProviderRuntimeEvent.getConsumerCursor",
                issue: `Consumer '${consumerName}' is not registered.`,
              }),
            )
          : Effect.succeed(rows[0].lastAckedSequence),
      ),
      Effect.mapError((error) =>
        error instanceof PersistenceDecodeError
          ? error
          : toPersistenceSqlError("ProviderRuntimeEvent.getConsumerCursor")(error),
      ),
    );

  const hasPendingEventsForThreads: ProviderRuntimeEventRepositoryShape["hasPendingEventsForThreads"] =
    (input) => {
      if (input.threadIds.length === 0) return Effect.succeed(false);
      return Effect.gen(function* () {
        const cursor = yield* getConsumerCursor(input.consumerName);
        const rows = yield* sql<{ readonly present: number }>`
          SELECT 1 AS present
          FROM provider_runtime_events
          WHERE sequence > ${cursor}
            AND thread_id IN ${sql.in(input.threadIds)}
          LIMIT 1
        `.pipe(
          Effect.mapError(toPersistenceSqlError("ProviderRuntimeEvent.hasPendingEventsForThreads")),
        );
        return rows.length > 0;
      });
    };

  type AckedEventRow = {
    readonly sequence: number;
    readonly eventType: string;
    readonly threadId: string;
    readonly turnId: string | null;
  };

  const isTerminalTurnEventType = (eventType: string) =>
    eventType === "turn.completed" || eventType === "turn.aborted";
  const isThreadTerminalEventType = (eventType: string) =>
    eventType === "session.exited" || eventType === "runtime.error";

  // Open-turn bookkeeping for one accepted row. Runs inside the caller's
  // transaction, in journal order.
  const recordAckedOpenTurn = (event: AckedEventRow, updatedAt: string) =>
    Effect.gen(function* () {
      const isTerminalTurnEvent = isTerminalTurnEventType(event.eventType);
      const isThreadTerminalEvent = isThreadTerminalEventType(event.eventType);
      if (event.turnId !== null && !isTerminalTurnEvent && !isThreadTerminalEvent) {
        yield* sql`
          INSERT INTO provider_runtime_open_turns (
            thread_id, turn_id, first_sequence, updated_at
          ) VALUES (
            ${event.threadId}, ${event.turnId}, ${event.sequence}, ${updatedAt}
          )
          ON CONFLICT (thread_id, turn_id) DO UPDATE SET
            first_sequence = MIN(
              provider_runtime_open_turns.first_sequence,
              excluded.first_sequence
            ),
            updated_at = excluded.updated_at
        `;
      } else if (event.turnId !== null) {
        yield* sql`
          DELETE FROM provider_runtime_open_turns
          WHERE thread_id = ${event.threadId} AND turn_id = ${event.turnId}
        `;
      } else if (isThreadTerminalEvent) {
        yield* sql`
          DELETE FROM provider_runtime_open_turns
          WHERE thread_id = ${event.threadId}
        `;
      } else if (isTerminalTurnEvent) {
        yield* sql`
          DELETE FROM provider_runtime_open_turns
          WHERE thread_id = ${event.threadId}
            AND 1 = (
              SELECT COUNT(*) FROM provider_runtime_open_turns
              WHERE thread_id = ${event.threadId}
            )
        `;
      }
      return isTerminalTurnEvent || isThreadTerminalEvent;
    });

  // Pending rows are above the cursor. Accepted rows for an open turn remain
  // replayable until its terminal output is accepted; all other accepted
  // history is bounded to a diagnostic tail. The checkpoint consumer skips a
  // file notification superseded by a newer one before turn completion, so
  // only the newest of such a burst stays protected by its cursor.
  const deleteAcceptedHistoryBetween = (
    fromSequenceExclusive: number,
    throughSequence: number,
  ) => sql`
    DELETE FROM provider_runtime_events AS event
    WHERE event.sequence > ${fromSequenceExclusive}
      AND event.sequence <= ${throughSequence}
      AND NOT EXISTS (
        SELECT 1 FROM provider_runtime_event_consumers AS checkpoint
        WHERE checkpoint.consumer_name = ${CHECKPOINT_RUNTIME_CONSUMER}
          AND event.sequence > checkpoint.last_acked_sequence
          AND (
            event.event_type IN ('turn.started', 'turn.completed')
            OR (event.event_type = 'item.completed'
              AND json_extract(event.event_json, '$.payload.itemType') = 'file_change'
              AND NOT EXISTS (SELECT 1 FROM provider_runtime_events AS later
                WHERE later.thread_id = event.thread_id AND later.sequence > event.sequence
                  AND later.event_type = 'item.completed'
                  AND json_extract(later.event_json, '$.payload.itemType') = 'file_change'
                  AND NOT EXISTS (SELECT 1 FROM provider_runtime_events AS terminal
                    WHERE terminal.thread_id = event.thread_id AND terminal.event_type = 'turn.completed'
                      AND terminal.sequence > event.sequence AND terminal.sequence < later.sequence)))
          )
      )
      AND NOT EXISTS (
        SELECT 1
        FROM provider_runtime_open_turns AS open_turn
        WHERE open_turn.thread_id = event.thread_id
          AND open_turn.turn_id = event.turn_id
          AND event.sequence >= open_turn.first_sequence
      )
      AND event.sequence NOT IN (
        SELECT sequence
        FROM provider_runtime_events
        WHERE sequence <= ${throughSequence}
        ORDER BY sequence DESC
        LIMIT ${PROVIDER_RUNTIME_EVENT_RETAIN_ACCEPTED}
      )
  `;

  // Runs inside the caller's transaction. A settling ACK scans from 0; any
  // other sweep starts at the floor left by the previous committed sweep. The
  // returned floor is only a candidate: the caller applies it after commit.
  const sweepAcceptedHistoryThrough = (throughSequence: number, settlesOpenTurns: boolean) =>
    Effect.gen(function* () {
      const epoch = sweepFloorEpoch;
      const fromSequenceExclusive = settlesOpenTurns
        ? 0
        : Math.min(sweepFloorSequence, throughSequence);
      yield* deleteAcceptedHistoryBetween(fromSequenceExclusive, throughSequence);
      const tail = yield* sql<{ readonly sequence: number | null }>`
        SELECT MIN(sequence) AS sequence FROM (
          SELECT sequence
          FROM provider_runtime_events
          WHERE sequence <= ${throughSequence}
          ORDER BY sequence DESC
          LIMIT ${PROVIDER_RUNTIME_EVENT_RETAIN_ACCEPTED}
        )
      `;
      const tailMin = tail[0]?.sequence ?? null;
      return { epoch, floor: tailMin === null ? 0 : tailMin - 1 };
    });

  const rememberSweepFloor = (candidate: { epoch: number; floor: number } | null) =>
    // Only a committed sweep may raise the floor, and only when nothing lowered
    // it meanwhile; a rolled back transaction leaves it where it was.
    Effect.sync(() => {
      if (candidate !== null && candidate.epoch === sweepFloorEpoch) {
        sweepFloorSequence = candidate.floor;
      }
    });

  // Highest cursor position whose retention scan has already run. Process-local
  // on purpose: it is a "do not rescan yet" hint, never a durability record. A
  // restart resets it to 0, which makes the next cursor advance scan — the safe
  // direction, since the only effect of losing it is pruning sooner.
  let lastRetentionScanSequence = 0;

  const rememberRetentionScan = (retentionScanSequence: number | null) =>
    // Only a committed scan may move the hint forward; a rolled back
    // transaction leaves it where it was so the next advance rescans.
    Effect.sync(() => {
      if (retentionScanSequence !== null) {
        lastRetentionScanSequence = Math.max(lastRetentionScanSequence, retentionScanSequence);
      }
    });

  // Same process-local hint for checkpoint ACK pruning: each pass is bounded,
  // and the ingestion sweep still honors the live checkpoint cursor, so an
  // amortized pass only delays reclaiming rows, never retains them forever.
  let lastCheckpointPruneSequence = 0;

  const rememberCheckpointPrune = (pruneSequence: number | null) =>
    Effect.sync(() => {
      if (pruneSequence !== null) {
        lastCheckpointPruneSequence = Math.max(lastCheckpointPruneSequence, pruneSequence);
      }
    });

  const readConsumerCursorForUpdate = (consumerName: string) =>
    sql<{ readonly lastAckedSequence: number }>`
      SELECT last_acked_sequence AS "lastAckedSequence"
      FROM provider_runtime_event_consumers
      WHERE consumer_name = ${consumerName}
    `.pipe(Effect.map((rows) => rows[0]?.lastAckedSequence));

  const moveConsumerCursor = (input: {
    readonly consumerName: string;
    readonly fromSequence: number;
    readonly toSequence: number;
    readonly updatedAt: string;
  }) =>
    sql<{ readonly sequence: number }>`
      UPDATE provider_runtime_event_consumers
      SET last_acked_sequence = ${input.toSequence}, updated_at = ${input.updatedAt}
      WHERE consumer_name = ${input.consumerName}
        AND last_acked_sequence = ${input.fromSequence}
      RETURNING last_acked_sequence AS sequence
    `.pipe(Effect.map((rows) => rows.length === 1));

  // Release at most one bounded batch per ACK/owned maintenance pass. The
  // ingestion cursor remains the deletion boundary and owns open-turn state.
  const pruneCheckpointAcceptedHistory = sql.withTransaction(
    Effect.gen(function* () {
      const ingestionCursor = yield* readConsumerCursorForUpdate(
        PROVIDER_RUNTIME_INGESTION_CONSUMER,
      );
      const checkpointCursor = yield* readConsumerCursorForUpdate(CHECKPOINT_RUNTIME_CONSUMER);
      if (ingestionCursor === undefined || checkpointCursor === undefined) return;
      yield* sql`DELETE FROM provider_runtime_events WHERE sequence IN (
      SELECT event.sequence FROM provider_runtime_events AS event
      WHERE event.sequence <= ${ingestionCursor}
        AND NOT (event.sequence > ${checkpointCursor} AND (
          event.event_type IN ('turn.started', 'turn.completed')
          OR (event.event_type = 'item.completed' AND json_extract(event.event_json, '$.payload.itemType') = 'file_change'
            AND NOT EXISTS (SELECT 1 FROM provider_runtime_events AS later
                WHERE later.thread_id = event.thread_id AND later.sequence > event.sequence
                  AND later.event_type = 'item.completed'
                  AND json_extract(later.event_json, '$.payload.itemType') = 'file_change'
                  AND NOT EXISTS (SELECT 1 FROM provider_runtime_events AS terminal
                    WHERE terminal.thread_id = event.thread_id AND terminal.event_type = 'turn.completed'
                      AND terminal.sequence > event.sequence AND terminal.sequence < later.sequence)))))
        AND NOT EXISTS (SELECT 1 FROM provider_runtime_open_turns AS open_turn
          WHERE open_turn.thread_id = event.thread_id AND open_turn.turn_id = event.turn_id AND event.sequence >= open_turn.first_sequence)
        AND event.sequence NOT IN (SELECT sequence FROM provider_runtime_events WHERE sequence <= ${ingestionCursor}
          ORDER BY sequence DESC LIMIT ${PROVIDER_RUNTIME_EVENT_RETAIN_ACCEPTED})
      ORDER BY event.sequence ASC LIMIT ${CHECKPOINT_RUNTIME_RETENTION_DELETE_LIMIT}
    )`;
    }),
  );

  const advanceConsumerCursor: ProviderRuntimeEventRepositoryShape["advanceConsumerCursor"] = (
    input,
  ) => {
    let retentionScanSequence: number | null = null;
    let checkpointPruneSequence: number | null = null;
    let sweepFloorCandidate: { epoch: number; floor: number } | null = null;
    return sql
      .withTransaction(
        Effect.gen(function* () {
          const cursor = yield* readConsumerCursorForUpdate(input.consumerName);
          if (cursor === undefined) return false;
          if (cursor >= input.eventSequence) return true;

          // Event ids are idempotent and SQLite may leave sequence gaps after a
          // conflicting insert. Contiguity therefore means the exact next
          // stored row, not arithmetic sequence + 1.
          const nextRows = yield* sql<{ readonly sequence: number | null }>`
            SELECT MIN(sequence) AS sequence
            FROM provider_runtime_events
            WHERE sequence > ${cursor}
          `;
          if (nextRows[0]?.sequence !== input.eventSequence) return false;

          const eventRows = yield* sql<AckedEventRow>`
            SELECT sequence, event_type AS "eventType", thread_id AS "threadId", turn_id AS "turnId"
            FROM provider_runtime_events
            WHERE sequence = ${input.eventSequence}
          `;
          const event = eventRows[0];
          if (!event) return false;

          const advanced = yield* moveConsumerCursor({
            consumerName: input.consumerName,
            fromSequence: cursor,
            toSequence: input.eventSequence,
            updatedAt: input.updatedAt,
          });
          if (!advanced) return false;
          if (input.consumerName === CHECKPOINT_RUNTIME_CONSUMER) lowerSweepFloor(cursor);

          if (
            input.consumerName === CHECKPOINT_RUNTIME_CONSUMER &&
            input.eventSequence - lastCheckpointPruneSequence >=
              PROVIDER_RUNTIME_EVENT_RETENTION_SCAN_INTERVAL
          ) {
            checkpointPruneSequence = input.eventSequence;
            yield* pruneCheckpointAcceptedHistory;
          }
          if (input.consumerName !== PROVIDER_RUNTIME_INGESTION_CONSUMER) return true;
          const settlesOpenTurns = yield* recordAckedOpenTurn(event, input.updatedAt);

          // Nothing below the cursor can become deletable while a turn only
          // grows, so the scan is worth running when a turn just settled (its
          // whole backlog is releasable now) or when enough events have piled up
          // since the last scan. See the interval constant for why this is safe.
          if (
            !settlesOpenTurns &&
            input.eventSequence - lastRetentionScanSequence <
              PROVIDER_RUNTIME_EVENT_RETENTION_SCAN_INTERVAL
          ) {
            return true;
          }
          retentionScanSequence = input.eventSequence;
          sweepFloorCandidate = yield* sweepAcceptedHistoryThrough(
            input.eventSequence,
            settlesOpenTurns,
          );
          return true;
        }),
      )
      .pipe(
        Effect.tap(() => rememberRetentionScan(retentionScanSequence)),
        Effect.tap(() => rememberSweepFloor(sweepFloorCandidate)),
        Effect.tap(() => rememberCheckpointPrune(checkpointPruneSequence)),
        Effect.mapError(toPersistenceSqlError("ProviderRuntimeEvent.advanceConsumerCursor")),
      );
  };

  // Batch acknowledgement validates a stored target and moves its cursor in
  // one transaction. Only ingestion rereads metadata for every accepted row to
  // maintain open turns. Other consumers prove just the target, leaving that
  // bookkeeping to ingestion; checkpoint retention remains protected by its ACK.
  const advanceConsumerCursorThrough: ProviderRuntimeEventRepositoryShape["advanceConsumerCursorThrough"] =
    (input) => {
      let retentionScanSequence: number | null = null;
      let checkpointPruneSequence: number | null = null;
      let sweepFloorCandidate: { epoch: number; floor: number } | null = null;
      return sql
        .withTransaction(
          Effect.gen(function* () {
            const cursor = yield* readConsumerCursorForUpdate(input.consumerName);
            if (cursor === undefined) return false;
            if (cursor >= input.throughSequence) return true;

            // Only ingestion owns per-row turn bookkeeping. Every other
            // consumer proves a stored target without materializing the range.
            if (input.consumerName !== PROVIDER_RUNTIME_INGESTION_CONSUMER) {
              const target = yield* sql<{
                sequence: number;
              }>`SELECT sequence FROM provider_runtime_events WHERE sequence = ${input.throughSequence}`;
              if (target.length !== 1) return false;
              const advanced = yield* moveConsumerCursor({
                consumerName: input.consumerName,
                fromSequence: cursor,
                toSequence: input.throughSequence,
                updatedAt: input.updatedAt,
              });
              if (!advanced) return false;
              if (input.consumerName === CHECKPOINT_RUNTIME_CONSUMER) lowerSweepFloor(cursor);
              if (
                input.consumerName === CHECKPOINT_RUNTIME_CONSUMER &&
                input.throughSequence - lastCheckpointPruneSequence >=
                  PROVIDER_RUNTIME_EVENT_RETENTION_SCAN_INTERVAL
              ) {
                checkpointPruneSequence = input.throughSequence;
                yield* pruneCheckpointAcceptedHistory;
              }
              return true;
            }

            const events = yield* sql<AckedEventRow>`
              SELECT sequence, event_type AS "eventType", thread_id AS "threadId", turn_id AS "turnId"
              FROM provider_runtime_events
              WHERE sequence > ${cursor} AND sequence <= ${input.throughSequence}
              ORDER BY sequence ASC
            `;
            // The target must be a stored row: a page always ends on one, so a
            // miss means the journal changed underneath the caller.
            if (
              events.length === 0 ||
              events[events.length - 1]!.sequence !== input.throughSequence
            ) {
              return false;
            }

            const advanced = yield* moveConsumerCursor({
              consumerName: input.consumerName,
              fromSequence: cursor,
              toSequence: input.throughSequence,
              updatedAt: input.updatedAt,
            });
            if (!advanced) return false;

            if (input.consumerName !== PROVIDER_RUNTIME_INGESTION_CONSUMER) return true;
            let settlesOpenTurns = false;
            for (const event of events) {
              if (yield* recordAckedOpenTurn(event, input.updatedAt)) settlesOpenTurns = true;
            }

            if (
              !settlesOpenTurns &&
              input.throughSequence - lastRetentionScanSequence <
                PROVIDER_RUNTIME_EVENT_RETENTION_SCAN_INTERVAL
            ) {
              return true;
            }
            retentionScanSequence = input.throughSequence;
            sweepFloorCandidate = yield* sweepAcceptedHistoryThrough(
              input.throughSequence,
              settlesOpenTurns,
            );
            return true;
          }),
        )
        .pipe(
          Effect.tap(() => rememberRetentionScan(retentionScanSequence)),
          Effect.tap(() => rememberSweepFloor(sweepFloorCandidate)),
          Effect.tap(() => rememberCheckpointPrune(checkpointPruneSequence)),
          Effect.mapError(
            toPersistenceSqlError("ProviderRuntimeEvent.advanceConsumerCursorThrough"),
          ),
        );
    };

  return {
    append,
    getHighWaterSequence,
    readAfter,
    getThreadCoverage,
    readThreadEvents,
    readAcceptedOpenTurnEvents,
    pruneSettledOpenTurns,
    getConsumerCursor,
    hasPendingEventsForThreads,
    advanceConsumerCursor,
    advanceConsumerCursorThrough,
  } satisfies ProviderRuntimeEventRepositoryShape;
});

export const ProviderRuntimeEventRepositoryLive = Layer.effect(
  ProviderRuntimeEventRepository,
  make,
);
