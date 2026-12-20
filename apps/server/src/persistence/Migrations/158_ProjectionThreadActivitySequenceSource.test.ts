import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import migration from "./158_ProjectionThreadActivitySequenceSource.ts";

const at = "2026-12-20T00:00:00.000Z";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))(
  "158_ProjectionThreadActivitySequenceSource",
  (it) => {
    it.effect("backfills orchestration vs runtime sequence_source and is replay-safe", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* runMigrations({ toMigrationInclusive: 157 });

        yield* sql`
          INSERT INTO orchestration_events (
            sequence, event_id, aggregate_kind, stream_id, stream_version,
            event_type, occurred_at, command_id, causation_event_id,
            correlation_id, actor_kind, payload_json, metadata_json
          ) VALUES
            (10, 'evt-orch', 'thread', 'thread-1', 1, 'thread.activity-appended', ${at}, 'cmd-1', NULL, NULL, 'server',
              '{"threadId":"thread-1","activity":{"id":"act-orch","tone":"info","kind":"thread.note","summary":"s","payload":{},"createdAt":"2026-12-20T00:00:00.000Z"}}', '{}'),
            (11, 'evt-rt', 'thread', 'thread-1', 2, 'thread.activity-appended', ${at}, 'cmd-2', NULL, NULL, 'provider',
              '{"threadId":"thread-1","activity":{"id":"act-rt","tone":"tool","kind":"tool.completed","summary":"s","payload":{},"sequence":500,"createdAt":"2026-12-20T00:00:00.000Z"}}', '{}'),
            (12, 'evt-bad', 'thread', 'thread-1', 3, 'thread.activity-appended', ${at}, 'cmd-3', NULL, NULL, 'provider',
              '{not-valid-json', '{}')
        `;

        yield* sql`
          INSERT INTO projection_thread_activities (
            activity_id, thread_id, turn_id, tone, kind, summary, payload_json, created_at, sequence
          ) VALUES
            ('act-orch', 'thread-1', NULL, 'info', 'thread.note', 's', '{}', ${at}, 10),
            ('act-rt', 'thread-1', NULL, 'tool', 'tool.completed', 's', '{}', ${at}, 500),
            ('act-null', 'thread-1', NULL, 'info', 'thread.note', 's', '{}', ${at}, NULL)
        `;

        const executed = yield* runMigrations({ toMigrationInclusive: 158 });
        assert.deepEqual(executed, [[158, "ProjectionThreadActivitySequenceSource"]]);

        const readRows = () =>
          sql<{ readonly activityId: string; readonly sequenceSource: string | null }>`
            SELECT activity_id AS "activityId", sequence_source AS "sequenceSource"
            FROM projection_thread_activities
            ORDER BY activity_id ASC
          `;

        const first = yield* readRows();
        assert.deepEqual(first, [
          { activityId: "act-null", sequenceSource: null },
          { activityId: "act-orch", sequenceSource: "orchestration" },
          { activityId: "act-rt", sequenceSource: "runtime" },
        ]);

        // Re-running migration directly must be idempotent and preserve existing rows.
        yield* migration;
        assert.deepEqual(yield* readRows(), first);
      }),
    );
  },
);
