// FILE: profileStatsArchive.test.ts
// Purpose: Coverage for the snapshot-then-purge flow: purging a thread must
// free its rows while leaving every Profile stat unchanged.
// Layer: Server stats tests
// Exports: Vitest coverage for ProfileStatsArchive.

import { antigravitySessionDigest } from "./provider/antigravityCli";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { MessageId, ThreadId, TurnId, type AutomationRunStatus } from "@synara/contracts";
import {
  AUTOMATION_RUN_TRANSITIONS,
  isTerminalAutomationRunStatus,
} from "@synara/shared/automationRunLifecycle";
import { Effect, Layer } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { beforeEach, describe, expect, it } from "vitest";

import {
  CheckpointStore,
  type CheckpointStoreShape,
} from "./checkpointing/Services/CheckpointStore";
import {
  checkpointRefForThreadMessageStart,
  checkpointRefForThreadTurnStart,
} from "./checkpointing/Utils";
import { ServerConfig } from "./config";
import { SqlitePersistenceMemory } from "./persistence/Layers/Sqlite";
import {
  ORCHESTRATION_EVENT_DELIVERY_TRANSITIONS,
  PROVIDER_COMMAND_REACTOR_CONSUMER,
  type OrchestrationEventDeliveryState,
} from "./persistence/Services/OrchestrationEventDeliveries";
import {
  QUEUED_TURN_PROMOTION_TRANSITIONS,
  type QueuedTurnPromotionState,
} from "./persistence/Services/QueuedTurnPromotions";
import { ProfileStatsQuery, ProfileStatsQueryLive } from "./profileStats";
import {
  aggregateThreadTurnSnapshotRows,
  aggregateThreadTokenRows,
  ProfileStatsArchive,
  ProfileStatsArchiveLive,
} from "./profileStatsArchive";

import { makeUsageAnalyticsQuery } from "./usageAnalyticsStats";

interface DeletedCheckpointRefCall {
  readonly cwd: string;
  readonly liveThreadId?: string;
  readonly checkpointRefs: ReadonlyArray<string>;
}

const deletedCheckpointRefCalls: DeletedCheckpointRefCall[] = [];

function recordDeletedCheckpointRefs(
  input: Parameters<CheckpointStoreShape["deleteCheckpointRefs"]>[0],
) {
  deletedCheckpointRefCalls.push({
    cwd: input.cwd,
    ...(input.liveThreadId === undefined ? {} : { liveThreadId: input.liveThreadId }),
    checkpointRefs: input.checkpointRefs.map((checkpointRef) => String(checkpointRef)),
  });
}

let isGitRepositoryImpl: CheckpointStoreShape["isGitRepository"] = () => Effect.succeed(true);
let deleteCheckpointRefsImpl: CheckpointStoreShape["deleteCheckpointRefs"] = (input) =>
  Effect.sync(() => recordDeletedCheckpointRefs(input));

const checkpointStoreTestLayer = Layer.succeed(CheckpointStore, {
  isGitRepository: (cwd) => isGitRepositoryImpl(cwd),
  captureCheckpoint: () => Effect.die("unused checkpoint store test method"),
  copyCheckpointRef: () => Effect.die("unused checkpoint store test method"),
  hasCheckpointRef: () => Effect.die("unused checkpoint store test method"),
  restoreCheckpoint: () => Effect.die("unused checkpoint store test method"),
  reverseCheckpointDiff: () => Effect.die("unused checkpoint store test method"),
  diffCheckpoints: () => Effect.die("unused checkpoint store test method"),
  deleteCheckpointRefs: (input) => deleteCheckpointRefsImpl(input),
} satisfies CheckpointStoreShape);

const testLayer = Layer.mergeAll(ProfileStatsQueryLive, ProfileStatsArchiveLive).pipe(
  Layer.provideMerge(checkpointStoreTestLayer),
  Layer.provideMerge(SqlitePersistenceMemory),
  Layer.provide(
    ServerConfig.layerTest(process.cwd(), {
      prefix: "synara-profile-stats-archive-test-",
    }),
  ),
  Layer.provide(NodeServices.layer),
);

function runArchiveTest<A, E>(
  effect: Effect.Effect<A, E, ProfileStatsQuery | ProfileStatsArchive | SqlClient.SqlClient>,
) {
  return effect.pipe(Effect.provide(testLayer), Effect.scoped, Effect.runPromise);
}

const seedTwoThreadsWithActivity = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    INSERT INTO projection_projects (
      project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at
    )
    VALUES (
      'project-archive',
      'Archive',
      '/work/archive',
      '{}',
      '2026-06-12T09:00:00.000Z',
      '2026-06-12T09:00:00.000Z',
      NULL
    )
  `;

  yield* sql`
    INSERT INTO projection_threads (
      thread_id, project_id, title, model_selection_json, runtime_mode,
      interaction_mode, env_mode, created_at, updated_at, deleted_at
    )
    VALUES
      (
        'thread-keep',
        'project-archive',
        'Kept Thread',
        '{"provider":"opencode","instanceId":"work","model":"anthropic/claude-sonnet-4-6","options":{"effort":"max"}}',
        'full-access', 'default', 'local',
        '2026-06-13T08:00:00.000Z', '2026-06-13T08:00:00.000Z', NULL
      ),
      (
        'thread-purge',
        'project-archive',
        'Purged Thread',
        '{"provider":"codex","model":"gpt-5-codex","options":{"reasoningEffort":"high"}}',
        'full-access', 'default', 'local',
        '2026-06-13T09:00:00.000Z', '2026-06-13T09:00:00.000Z', NULL
      )
  `;

  yield* sql`
    INSERT INTO projection_thread_messages (
      message_id, thread_id, turn_id, role, text, skills_json, mentions_json,
      is_streaming, source, dispatch_origin, created_at, updated_at
    )
    VALUES
      (
        'message-keep-1', 'thread-keep', 'turn-keep-1', 'user',
        'keep one', NULL, NULL,
        0, 'native', 'user', '2026-06-13T08:05:00.000Z', '2026-06-13T08:05:00.000Z'
      ),
      (
        'message-purge-1', 'thread-purge', 'turn-purge-1', 'user',
        'Use /check-code here',
        '[{"name":"check-code","path":"/skills/check-code/SKILL.md"}]', NULL,
        0, 'native', 'user', '2026-06-13T09:05:00.000Z', '2026-06-13T09:05:00.000Z'
      ),
      (
        'message-purge-2', 'thread-purge', 'turn-purge-2', 'user',
        'purge two', NULL, '[{"name":"reviewer","path":"agent://reviewer"}]',
        0, 'native', 'agent', '2026-06-14T10:05:00.000Z', '2026-06-14T10:05:00.000Z'
      )
  `;

  yield* sql`
    INSERT INTO orchestration_events (
      event_id, aggregate_kind, stream_id, stream_version, event_type,
      occurred_at, command_id, actor_kind, payload_json, metadata_json
    )
    VALUES
      (
        'event-keep-1', 'thread', 'thread-keep', 1, 'thread.turn-start-requested',
        '2026-06-13T08:05:00.000Z', 'cmd-keep-turn', 'client',
        '{"threadId":"thread-keep","modelSelection":{"provider":"opencode","instanceId":"work","model":"anthropic/claude-sonnet-4-6","options":{"effort":"max"}}}',
        '{}'
      ),
      (
        'event-purge-create', 'thread', 'thread-purge', 1, 'thread.created',
        '2026-06-13T09:00:00.000Z', 'cmd-purge-create', 'client',
        '{"threadId":"thread-purge","projectId":"project-archive","title":"Purged Thread"}',
        '{}'
      ),
      (
        'event-purge-1', 'thread', 'thread-purge', 2, 'thread.turn-start-requested',
        '2026-06-13T09:05:00.000Z', 'cmd-purge-turn', 'client',
        '{"threadId":"thread-purge","modelSelection":{"provider":"codex","model":"gpt-5-codex","options":{"reasoningEffort":"high"}}}',
        '{}'
      ),
      (
        'event-purge-2', 'thread', 'thread-purge', 3, 'thread.turn-start-requested',
        '2026-06-14T10:05:00.000Z', NULL, 'client',
        '{"threadId":"thread-purge"}',
        '{}'
      ),
      (
        'event-purge-delete', 'thread', 'thread-purge', 4, 'thread.deleted',
        '2026-06-14T10:10:00.000Z', 'cmd-purge-delete', 'user',
        '{"threadId":"thread-purge","deletedAt":"2026-06-14T10:10:00.000Z"}',
        '{}'
      )
  `;

  yield* sql`
    INSERT INTO orchestration_command_receipts (
      command_id, aggregate_kind, aggregate_id, accepted_at, result_sequence, status, error
    )
    VALUES
      (
        'cmd-keep-turn', 'thread', 'thread-keep',
        '2026-06-13T08:05:00.000Z', 1, 'accepted', NULL
      ),
      (
        'cmd-purge-create', 'thread', 'thread-purge',
        '2026-06-13T09:00:00.000Z', 2, 'accepted', NULL
      ),
      (
        'cmd-purge-turn', 'thread', 'thread-purge',
        '2026-06-13T09:05:00.000Z', 2, 'accepted', NULL
      ),
      (
        'cmd-purge-delete', 'thread', 'thread-purge',
        '2026-06-14T10:10:00.000Z', 3, 'accepted', NULL
      )
  `;

  yield* sql`
    INSERT INTO projection_thread_activities (
      activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at
    )
    VALUES
      (
        'activity-keep-1', 'thread-keep', 'turn-keep-1', 'info',
        'context-window.updated', 'tokens updated',
        '{"totalProcessedTokens":1000}', 1, '2026-06-13T08:06:00.000Z'
      ),
      (
        'activity-purge-1', 'thread-purge', 'turn-purge-1', 'info',
        'context-window.updated', 'tokens updated',
        '{"totalProcessedTokens":3000}', 1, '2026-06-13T09:06:00.000Z'
      ),
      (
        'activity-purge-2', 'thread-purge', 'turn-purge-2', 'info',
        'context-window.updated', 'tokens updated',
        '{"totalProcessedTokens":5000}', 2, '2026-06-13T18:45:00.000Z'
      )
  `;

  yield* sql`
    INSERT INTO projection_turns (
      thread_id, turn_id, pending_message_id, assistant_message_id, state,
      requested_at, started_at, completed_at, checkpoint_turn_count,
      checkpoint_ref, checkpoint_status, checkpoint_files_json
    )
    VALUES
      (
        'thread-keep', 'turn-keep-1', 'message-keep-1', NULL, 'completed',
        '2026-06-13T08:05:00.000Z', '2026-06-13T08:05:10.000Z',
        '2026-06-13T08:06:00.000Z', 1,
        'refs/historical/checkpoints/dGhyZWFkLWtlZXA/turn/1', 'captured', '[]'
      ),
      (
        'thread-purge', 'turn-purge-1', 'message-purge-1', NULL, 'completed',
        '2026-06-13T09:05:00.000Z', '2026-06-13T09:05:10.000Z',
        '2026-06-13T09:06:00.000Z', 1,
        'refs/historical/checkpoints/dGhyZWFkLXB1cmdl/turn/1', 'captured', '[]'
      ),
      (
        'thread-purge', 'turn-purge-2', 'message-purge-2', NULL, 'completed',
        '2026-06-14T10:05:00.000Z', '2026-06-14T10:05:10.000Z',
        '2026-06-14T10:06:00.000Z', 2,
        'provider-diff:event-purge-2', 'captured', '[]'
      )
  `;
});

const acknowledgeProviderCommandJournal = (sql: SqlClient.SqlClient) =>
  sql`
    UPDATE orchestration_consumer_state
    SET last_acked_sequence = (
      SELECT COALESCE(MAX(sequence), 0) FROM orchestration_events
    ),
    updated_at = '2026-07-14T00:00:00.000Z'
    WHERE consumer_name = ${PROVIDER_COMMAND_REACTOR_CONSUMER}
  `;

describe("ProfileStatsArchive", () => {
  it("archives the deduplication digest before removing an Antigravity runtime row", async () => {
    await runArchiveTest(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const archive = yield* ProfileStatsArchive;
        yield* seedTwoThreadsWithActivity;
        yield* acknowledgeProviderCommandJournal(sql);
        yield* sql`
          UPDATE projection_threads
          SET model_selection_json = '{"provider":"antigravity","model":"gemini-4-neon"}'
          WHERE thread_id = 'thread-purge'
        `;
        yield* sql`
          UPDATE projection_thread_activities
          SET payload_json = json_set(payload_json, '$.provider', 'antigravity')
          WHERE thread_id = 'thread-purge'
        `;
        yield* sql`
          INSERT INTO provider_session_runtime
            (thread_id, provider_name, adapter_key, runtime_mode, status, last_seen_at, resume_cursor_json)
          VALUES (
            'thread-purge', 'antigravity', 'antigravity', 'full-access', 'stopped',
            '2026-06-14T10:00:00.000Z', '{"sessionId":"purge-claim"}'
          )
        `;

        expect(yield* archive.purgeThreadWithStatsSnapshot({ threadId: "thread-purge" })).toBe(
          true,
        );
        const snapshot = yield* sql<{ digest: string }>`
          SELECT DISTINCT antigravity_session_digest AS digest
          FROM profile_stats_deleted_tokens
          WHERE thread_id = 'thread-purge' AND provider = 'antigravity'
        `;
        expect(snapshot).toEqual([{ digest: antigravitySessionDigest("purge-claim") }]);
      }),
    );
  });

  it("snapshots reasoning from canonical model option rows", () => {
    expect(
      aggregateThreadTurnSnapshotRows(
        [
          {
            payloadJson:
              '{"modelSelection":{"provider":"codex","instanceId":"codex_work","model":"gpt-5-codex","options":[{"id":"reasoningEffort","value":"high"}]}}',
          },
        ],
        null,
      ),
    ).toEqual([
      {
        provider: "codex",
        instanceId: "codex_work",
        model: "gpt-5-codex",
        reasoning: "high",
        turnCount: 1,
      },
    ]);
  });

  beforeEach(() => {
    deletedCheckpointRefCalls.length = 0;
    isGitRepositoryImpl = () => Effect.succeed(true);
    deleteCheckpointRefsImpl = (input) => Effect.sync(() => recordDeletedCheckpointRefs(input));
  });

  it("takes cumulative deltas per counter provider when a thread switches providers and back", () => {
    const rows = aggregateThreadTokenRows([
      {
        totalProcessedTokens: 100_000,
        usedTokens: null,
        provider: "codex",
        model: "gpt-5-codex",
        createdAt: "2026-06-13T12:00:00.000Z",
      },
      {
        totalProcessedTokens: 5_000,
        usedTokens: null,
        provider: "opencode",
        model: "sonnet",
        createdAt: "2026-06-13T12:10:00.000Z",
      },
      {
        totalProcessedTokens: 110_000,
        usedTokens: null,
        provider: "codex",
        model: "gpt-5-codex",
        createdAt: "2026-06-13T12:20:00.000Z",
      },
    ]);

    expect(rows.map((row) => row.tokens)).toEqual([100_000, 5_000, 10_000]);
  });

  it("preserves independent native usage counters and legacy fallback through purge", async () => {
    await runArchiveTest(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const stats = yield* ProfileStatsQuery;
        const archive = yield* ProfileStatsArchive;
        yield* seedTwoThreadsWithActivity;
        yield* acknowledgeProviderCommandJournal(sql);
        yield* sql`DELETE FROM projection_thread_activities`;
        const samples = [
          { totalProcessedTokens: 1_000 },
          { usageSessionId: "", totalProcessedTokens: 1_500 },
          { usageSessionId: "a:generation-1", usedTokens: 900 },
          { usageSessionId: "a:generation-1", totalProcessedTokens: 1_000 },
          { usageSessionId: "a:generation-1", totalProcessedTokens: 1_500 },
          { usageSessionId: "b", totalProcessedTokens: 1_500 },
          { usageSessionId: "b", totalProcessedTokens: 2_000 },
          { usageSessionId: "a:generation-2", totalProcessedTokens: 2_000 },
          { usageSessionId: "c", usedTokens: 800 },
          { usageSessionId: "c", usedTokens: 1_000 },
        ];
        for (const [index, sample] of samples.entries()) {
          yield* sql`
            INSERT INTO projection_thread_activities (
              activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at
            ) VALUES (
              ${`native-session-${index}`}, 'thread-purge', 'turn-purge-1', 'info',
              'context-window.updated', 'tokens',
              ${JSON.stringify({ provider: "codex", ...sample })}, ${index + 1},
              ${`2026-06-13T12:${String(index).padStart(2, "0")}:00.000Z`}
            )
          `;
        }
        const before = yield* stats.getProfileTokenStats({ utcOffsetMinutes: 0 });
        // Legacy 1,500 + session A 2,000 + session B 2,000 + used-only C 1,000.
        expect(before.lifetimeTotalTokens).toBe(6_500);
        expect(yield* archive.purgeThreadWithStatsSnapshot({ threadId: "thread-purge" })).toBe(
          true,
        );
        const after = yield* stats.getProfileTokenStats({ utcOffsetMinutes: 0 });
        expect(after).toEqual(before);
      }),
    );
  });

  it("archives usedTokens-only model groups even when another group has cumulative telemetry", () => {
    const rows = aggregateThreadTokenRows([
      {
        totalProcessedTokens: 2000,
        usedTokens: 1200,
        provider: "codex",
        model: "gpt-5-codex",
        createdAt: "2026-06-13T12:02:00.000Z",
      },
      {
        totalProcessedTokens: null,
        usedTokens: 300,
        provider: "codex",
        model: "gpt-5-codex",
        createdAt: "2026-06-13T12:03:00.000Z",
      },
      {
        totalProcessedTokens: 2500,
        usedTokens: 1500,
        provider: "codex",
        model: "gpt-5-codex",
        createdAt: "2026-06-13T12:04:00.000Z",
      },
      {
        totalProcessedTokens: null,
        usedTokens: 700,
        provider: "pi",
        model: "claude-haiku-4-5",
        createdAt: "2026-06-13T12:11:00.000Z",
      },
      {
        totalProcessedTokens: null,
        usedTokens: 1700,
        provider: "pi",
        model: "claude-haiku-4-5",
        createdAt: "2026-06-13T12:12:00.000Z",
      },
    ]);

    expect(rows).toEqual([
      {
        createdAt: "2026-06-13T12:02:00.000Z",
        provider: "codex",
        instanceId: "codex",
        model: "gpt-5-codex",
        tokens: 2000,
      },
      {
        createdAt: "2026-06-13T12:04:00.000Z",
        provider: "codex",
        instanceId: "codex",
        model: "gpt-5-codex",
        tokens: 500,
      },
      {
        createdAt: "2026-06-13T12:11:00.000Z",
        provider: "pi",
        instanceId: "pi",
        model: "claude-haiku-4-5",
        tokens: 700,
      },
      {
        createdAt: "2026-06-13T12:12:00.000Z",
        provider: "pi",
        instanceId: "pi",
        model: "claude-haiku-4-5",
        tokens: 1000,
      },
    ]);
  });

  it("computes cumulative deltas across agent turns before excluding their usage", () => {
    const rows = aggregateThreadTokenRows([
      {
        totalProcessedTokens: 1_000,
        usedTokens: null,
        provider: "codex",
        model: "gpt-5.5",
        dispatchOrigin: "user",
        createdAt: "2026-06-13T12:00:00.000Z",
      },
      {
        totalProcessedTokens: 2_500,
        usedTokens: null,
        provider: "codex",
        model: "gpt-5.5",
        dispatchOrigin: "agent",
        createdAt: "2026-06-13T12:01:00.000Z",
      },
      {
        totalProcessedTokens: 3_000,
        usedTokens: null,
        provider: "codex",
        model: "gpt-5.5",
        dispatchOrigin: "user",
        createdAt: "2026-06-13T12:02:00.000Z",
      },
    ]);

    expect(rows.map(({ createdAt, tokens }) => ({ createdAt, tokens }))).toEqual([
      { createdAt: "2026-06-13T12:00:00.000Z", tokens: 1_000 },
      { createdAt: "2026-06-13T12:02:00.000Z", tokens: 500 },
    ]);
  });

  it("removes legacy Claude rows before computing other providers' archive deltas", () => {
    const rows = aggregateThreadTokenRows([
      {
        totalProcessedTokens: 1_000,
        usedTokens: null,
        provider: "codex",
        model: "gpt-5.5",
        createdAt: "2026-06-13T12:00:00.000Z",
      },
      {
        totalProcessedTokens: 99_000,
        usedTokens: null,
        provider: "claudeAgent",
        model: "claude-fable-5",
        createdAt: "2026-06-13T12:01:00.000Z",
      },
      {
        totalProcessedTokens: 1_500,
        usedTokens: null,
        provider: "codex",
        model: "gpt-5.5",
        createdAt: "2026-06-13T12:02:00.000Z",
      },
      {
        totalProcessedTokens: null,
        usedTokens: 100,
        provider: "pi",
        model: "pi",
        createdAt: "2026-06-13T12:03:00.000Z",
      },
      {
        totalProcessedTokens: null,
        usedTokens: 9_000,
        provider: "claudeAgent",
        model: "claude-opus-4-8",
        createdAt: "2026-06-13T12:04:00.000Z",
      },
      {
        totalProcessedTokens: null,
        usedTokens: 150,
        provider: "pi",
        model: "pi",
        createdAt: "2026-06-13T12:05:00.000Z",
      },
    ]);

    expect(
      rows.map(({ provider, createdAt, tokens }) => ({ provider, createdAt, tokens })),
    ).toEqual([
      { provider: "codex", createdAt: "2026-06-13T12:00:00.000Z", tokens: 1_000 },
      { provider: "codex", createdAt: "2026-06-13T12:02:00.000Z", tokens: 500 },
      { provider: "pi", createdAt: "2026-06-13T12:03:00.000Z", tokens: 100 },
      { provider: "pi", createdAt: "2026-06-13T12:05:00.000Z", tokens: 50 },
    ]);
  });

  it("keeps a stamped activity provider instead of a mismatched thread fallback", () => {
    const rows = aggregateThreadTokenRows(
      [
        {
          totalProcessedTokens: 1_500,
          usedTokens: null,
          provider: "pi",
          model: null,
          createdAt: "2026-06-13T12:00:00.000Z",
        },
      ],
      { provider: "codex", model: "gpt-5.5" },
    );

    expect(rows).toEqual([
      {
        createdAt: "2026-06-13T12:00:00.000Z",
        provider: "pi",
        instanceId: "pi",
        model: null,
        tokens: 1_500,
      },
    ]);
  });

  it("archives verified Claude results and legacy evidence without reintroducing block totals", async () => {
    await runArchiveTest(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const stats = yield* ProfileStatsQuery;
        const archive = yield* ProfileStatsArchive;
        yield* seedTwoThreadsWithActivity;
        yield* acknowledgeProviderCommandJournal(sql);
        // Independent child threads are real work. Only provider-native mirrors
        // are excluded from Claude result accounting.
        yield* sql`
          UPDATE projection_threads
          SET parent_thread_id = 'thread-keep', creation_source = 'synara_mcp'
          WHERE thread_id = 'thread-purge'
        `;
        yield* sql`
        UPDATE projection_thread_activities SET payload_json = '{"provider":"claudeAgent","totalProcessedTokens":999999}'
        WHERE thread_id = 'thread-purge'
      `;
        for (const [turnId, payload] of [
          [
            "verified",
            {
              provider: "claudeAgent",
              tokenAccountingVersion: 1,
              modelUsage: {
                "claude-fable-5": {
                  inputTokens: 100,
                  outputTokens: 40,
                  cacheReadInputTokens: 800,
                  cacheCreationInputTokens: 60,
                  costUSD: 0.01,
                  contextWindow: 200_000,
                  maxOutputTokens: 32_000,
                },
              },
            },
          ],
          ["legacy", { provider: "claudeAgent" }],
        ] as const) {
          yield* sql`
          INSERT INTO projection_thread_activities
            (activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at)
          VALUES (${turnId}, 'thread-purge', ${turnId}, 'info', 'turn.completed', 'done',
            ${JSON.stringify(payload)}, 100, '2026-06-13T18:45:00Z')
        `;
        }
        yield* sql`
        INSERT INTO profile_stats_claude_legacy_usage VALUES ('thread-purge', 'legacy', 500)
      `;
        const before = yield* stats.getProfileTokenStats({ utcOffsetMinutes: 330 });
        yield* archive.purgeThreadWithStatsSnapshot({
          threadId: ThreadId.makeUnsafe("thread-purge"),
        });
        expect(yield* stats.getProfileTokenStats({ utcOffsetMinutes: 330 })).toEqual(before);
        expect(
          yield* sql`
        SELECT tokens, token_accounting_version AS version FROM profile_stats_deleted_tokens
        WHERE provider = 'claudeAgent' ORDER BY tokens
      `,
        ).toEqual([
          { tokens: 500, version: 1 },
          { tokens: 1000, version: 1 },
        ]);
        expect(yield* sql`SELECT * FROM profile_stats_claude_legacy_usage`).toEqual([]);
      }),
    );
  });

  it("archives provider-native child usage when the parent has no model breakdown", async () => {
    await runArchiveTest(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const stats = yield* ProfileStatsQuery;
        const archive = yield* ProfileStatsArchive;
        yield* seedTwoThreadsWithActivity;
        yield* sql`
          INSERT INTO projection_threads (
            thread_id, project_id, title, model_selection_json, runtime_mode,
            interaction_mode, env_mode, created_at, updated_at, parent_thread_id, creation_source
          )
          VALUES (
            'thread-native-uncovered', 'project-archive', 'Native child',
            '{"provider":"claudeAgent","model":"claude-fable-5"}',
            'full-access', 'default', 'local',
            '2026-06-13T12:00:00.000Z', '2026-06-13T12:00:00.000Z',
            'thread-keep', 'provider_native'
          )
        `;
        yield* sql`
          INSERT INTO projection_thread_activities (
            activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at
          )
          VALUES (
            'native-uncovered-result', 'thread-native-uncovered', 'native-uncovered-turn',
            'info', 'turn.completed', 'done',
            '{"provider":"claudeAgent","tokenAccountingVersion":1,"modelUsage":{"claude-fable-5":{"inputTokens":1000,"outputTokens":500}}}',
            1, '2026-06-13T12:01:00.000Z'
          )
        `;
        yield* acknowledgeProviderCommandJournal(sql);

        const before = yield* stats.getProfileTokenStats({ utcOffsetMinutes: 0 });
        expect(before.models).toContainEqual(
          expect.objectContaining({ provider: "claudeAgent", tokens: 1_500 }),
        );
        yield* archive.purgeThreadWithStatsSnapshot({
          threadId: ThreadId.makeUnsafe("thread-native-uncovered"),
        });
        expect(yield* stats.getProfileTokenStats({ utcOffsetMinutes: 0 })).toEqual(before);
        expect(
          yield* sql`
            SELECT tokens FROM profile_stats_deleted_tokens
            WHERE thread_id = 'thread-native-uncovered' AND provider = 'claudeAgent'
          `,
        ).toEqual([{ tokens: 1_500 }]);
      }),
    );
  });

  it("retains automated Claude tokens for Analytics while keeping Profile user-only", async () => {
    await runArchiveTest(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const stats = yield* ProfileStatsQuery;
        const archive = yield* ProfileStatsArchive;
        yield* seedTwoThreadsWithActivity;
        yield* acknowledgeProviderCommandJournal(sql);
        yield* sql`
          INSERT INTO projection_thread_messages (
            message_id, thread_id, turn_id, role, text, is_streaming, source, dispatch_origin,
            created_at, updated_at
          )
          VALUES ('m-auto', 'thread-purge', 'turn-auto', 'user', 'run', 0, 'native', 'automation',
            '2026-06-13T18:40:00.000Z', '2026-06-13T18:40:00.000Z')
        `;
        yield* sql`
          INSERT INTO projection_turns (
            thread_id, turn_id, pending_message_id, state, requested_at, started_at, completed_at,
            checkpoint_files_json
          )
          VALUES ('thread-purge', 'turn-auto', 'm-auto', 'completed', '2026-06-13T18:40:00.000Z',
            '2026-06-13T18:40:00.000Z', '2026-06-13T18:45:00.000Z', '[]')
        `;
        yield* sql`
          INSERT INTO projection_thread_activities
            (activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at)
          VALUES ('auto-result', 'thread-purge', 'turn-auto', 'info', 'turn.completed', 'done',
            '{"provider":"claudeAgent","tokenAccountingVersion":1,"mainLoopTokens":7000}',
            100, '2026-06-13T18:45:00Z')
        `;

        const analytics = yield* makeUsageAnalyticsQuery();
        const window = { from: "2026-06-13T00:00:00.000Z", to: "2026-06-14T00:00:00.000Z" };
        const before = yield* stats.getProfileTokenStats({ utcOffsetMinutes: 330 });
        const automatedTokens = (yield* analytics.getUsageAnalytics(window)).tokens.filter(
          (row) => row.origin === "automation",
        );
        expect(automatedTokens).toEqual([
          expect.objectContaining({
            provider: "claudeAgent",
            tokens: 7_000,
            projectId: "project-archive",
          }),
        ]);
        yield* archive.purgeThreadWithStatsSnapshot({
          threadId: ThreadId.makeUnsafe("thread-purge"),
        });

        expect(yield* stats.getProfileTokenStats({ utcOffsetMinutes: 330 })).toEqual(before);
        expect(
          (yield* analytics.getUsageAnalytics(window)).tokens.filter(
            (row) => row.origin === "automation",
          ),
        ).toEqual(automatedTokens);
      }),
    );
  });

  it("purges a thread's rows while keeping every profile stat unchanged", async () => {
    await runArchiveTest(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const statsQuery = yield* ProfileStatsQuery;
        const archive = yield* ProfileStatsArchive;

        yield* seedTwoThreadsWithActivity;
        yield* sql`
          INSERT INTO project_import_history (thread_id, revision, state_json)
          VALUES ('thread-purge', 1, '{"messages":["cached imported text"]}')
        `;
        yield* acknowledgeProviderCommandJournal(sql);
        yield* sql`
          INSERT INTO external_mcp_integrations (
            integration_id, name, audience, client_kind, credential_hash,
            capabilities_json, created_at, expires_at, rate_limit_per_minute,
            concurrency_limit
          ) VALUES (
            'integration-purge', 'Purge integration', 'synara.external-mcp', 'other',
            'credential-purge', '["tasks.create","tasks.read"]',
            '2026-06-13T17:00:00.000Z', '2027-06-13T17:00:00.000Z', 60, 1
          )
        `;
        yield* sql`
          INSERT INTO external_mcp_operations (
            operation_id, integration_id, request_id, fingerprint, requested_count,
            plan_json, status, result_json, created_at, updated_at
          ) VALUES (
            'operation-purge', 'integration-purge', 'request-purge', 'fingerprint-purge', 1,
            '[]', 'completed', '{}', '2026-06-13T17:00:00.000Z',
            '2026-06-13T17:01:00.000Z'
          )
        `;
        yield* sql`
          INSERT INTO external_mcp_tasks (
            integration_id, operation_id, request_id, thread_id, project_id,
            status, created_at, updated_at
          ) VALUES (
            'integration-purge', 'operation-purge', 'request-purge', 'thread-purge',
            'project-archive', 'created', '2026-06-13T17:00:00.000Z',
            '2026-06-13T17:01:00.000Z'
          )
        `;

        const statsBefore = yield* statsQuery.getProfileStats({ utcOffsetMinutes: 0 });
        const tokenStatsBefore = yield* statsQuery.getProfileTokenStats({ utcOffsetMinutes: 0 });
        expect(statsBefore.providerModels).toContainEqual(
          expect.objectContaining({
            provider: "opencode",
            instanceId: "work",
            model: "anthropic/claude-sonnet-4-6",
          }),
        );
        expect(tokenStatsBefore.models).toContainEqual(
          expect.objectContaining({
            provider: "opencode",
            instanceId: "work",
            model: "anthropic/claude-sonnet-4-6",
          }),
        );
        // Half-hour offset: the 18:45Z token activity lands on the NEXT local
        // day for +05:30, so this catches any archive-side day re-bucketing drift.
        const statsBeforeIst = yield* statsQuery.getProfileStats({ utcOffsetMinutes: 330 });
        const tokenStatsBeforeIst = yield* statsQuery.getProfileTokenStats({
          utcOffsetMinutes: 330,
        });

        const purged = yield* archive.purgeThreadWithStatsSnapshot({ threadId: "thread-purge" });
        expect(purged).toBe(true);

        // Every row the purged thread owned is gone.
        const remaining = yield* sql<{
          readonly threads: number;
          readonly messages: number;
          readonly turns: number;
          readonly importedHistory: number;
        }>`
          SELECT
            (SELECT COUNT(*) FROM projection_threads WHERE thread_id = 'thread-purge') AS threads,
            (
              SELECT COUNT(*)
              FROM projection_thread_messages
              WHERE thread_id = 'thread-purge'
            ) AS messages,
            (SELECT COUNT(*) FROM projection_turns WHERE thread_id = 'thread-purge') AS turns,
            (SELECT COUNT(*) FROM project_import_history WHERE thread_id = 'thread-purge') AS "importedHistory"
        `;
        expect(remaining[0]).toMatchObject({
          threads: 0,
          messages: 0,
          turns: 0,
          importedHistory: 0,
        });
        expect(
          yield* sql<{ readonly status: string; readonly activeClaims: number }>`
            SELECT
              tasks.status,
              (
                SELECT COUNT(*)
                FROM external_mcp_active_capacity_claims
                WHERE integration_id = 'integration-purge'
              ) AS activeClaims
            FROM external_mcp_tasks AS tasks
            WHERE tasks.thread_id = 'thread-purge'
          `,
        ).toEqual([{ status: "failed", activeClaims: 0 }]);
        expect(deletedCheckpointRefCalls).toEqual([
          {
            cwd: "/work/archive",
            liveThreadId: "thread-purge",
            checkpointRefs: [
              "refs/historical/checkpoints/dGhyZWFkLXB1cmdl/turn/1",
              String(
                checkpointRefForThreadTurnStart(
                  ThreadId.makeUnsafe("thread-purge"),
                  TurnId.makeUnsafe("turn-purge-1"),
                ),
              ),
              String(
                checkpointRefForThreadTurnStart(
                  ThreadId.makeUnsafe("thread-purge"),
                  TurnId.makeUnsafe("turn-purge-2"),
                ),
              ),
              String(
                checkpointRefForThreadMessageStart(
                  ThreadId.makeUnsafe("thread-purge"),
                  MessageId.makeUnsafe("message-purge-1"),
                ),
              ),
              String(
                checkpointRefForThreadMessageStart(
                  ThreadId.makeUnsafe("thread-purge"),
                  MessageId.makeUnsafe("message-purge-2"),
                ),
              ),
            ],
          },
        ]);
        const remainingEvents = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count FROM orchestration_events WHERE stream_id = 'thread-purge'
        `;
        expect(remainingEvents[0]?.count).toBe(0);
        const remainingReceipts = yield* sql<{ readonly commandId: string }>`
          SELECT command_id AS commandId
          FROM orchestration_command_receipts
          WHERE command_id IN (
            'cmd-keep-turn',
            'cmd-purge-create',
            'cmd-purge-turn',
            'cmd-purge-delete'
          )
          ORDER BY command_id ASC
        `;
        expect(remainingReceipts.map((row) => row.commandId)).toEqual([
          "cmd-keep-turn",
          "cmd-purge-create",
          "cmd-purge-delete",
          "cmd-purge-turn",
        ]);
        const remainingActivities = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count
          FROM projection_thread_activities
          WHERE thread_id = 'thread-purge'
        `;
        expect(remainingActivities[0]?.count).toBe(0);

        // The Profile numbers do not move: the archive snapshot replaces the rows.
        const statsAfter = yield* statsQuery.getProfileStats({ utcOffsetMinutes: 0 });
        const tokenStatsAfter = yield* statsQuery.getProfileTokenStats({ utcOffsetMinutes: 0 });
        expect(statsAfter.activity).toEqual(statsBefore.activity);
        expect(statsAfter.activeHours).toEqual(statsBefore.activeHours);
        expect(statsAfter.insights).toEqual(statsBefore.insights);
        expect(statsAfter.providerModels).toEqual(statsBefore.providerModels);
        expect(statsAfter.skills).toEqual(statsBefore.skills);
        expect(statsAfter.mostWorkedProject).toEqual(statsBefore.mostWorkedProject);
        expect(tokenStatsAfter).toEqual(tokenStatsBefore);

        const statsAfterIst = yield* statsQuery.getProfileStats({ utcOffsetMinutes: 330 });
        const tokenStatsAfterIst = yield* statsQuery.getProfileTokenStats({
          utcOffsetMinutes: 330,
        });
        expect(statsAfterIst.activity).toEqual(statsBeforeIst.activity);
        expect(statsAfterIst.activeHours).toEqual(statsBeforeIst.activeHours);
        expect(tokenStatsAfterIst).toEqual(tokenStatsBeforeIst);

        // Re-purging an already purged thread is a no-op.
        const purgedAgain = yield* archive.purgeThreadWithStatsSnapshot({
          threadId: "thread-purge",
        });
        expect(purgedAgain).toBe(false);
        const statsAfterRepurge = yield* statsQuery.getProfileStats({ utcOffsetMinutes: 0 });
        expect(statsAfterRepurge.activity).toEqual(statsBefore.activity);
      }),
    );
  });

  it("retains only live gateway recovery evidence for a purged caller", async () => {
    await runArchiveTest(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const archive = yield* ProfileStatsArchive;
        yield* seedTwoThreadsWithActivity;
        yield* acknowledgeProviderCommandJournal(sql);

        const livePlan = JSON.stringify([
          {
            index: 0,
            spec: { prompt: "private live prompt", branchName: "agent/private" },
            projectId: "project-archive",
            workspaceRoot: "/work/archive",
            environment: "worktree",
            runtimeMode: "full-access",
            baseBranch: "main",
            newBranch: "agent/private",
            plannedWorktreePath: "/worktrees/private",
            ownershipPreflightPassed: true,
            worktreeOwnership: {
              operationId: "operation-live",
              path: "/worktrees/private",
              branch: "agent/private",
              token: "private-owner-token",
              gitDir: "/repo/.git/worktrees/private",
              head: "0123456789abcdef",
              recordedAt: "2026-06-14T10:06:00.000Z",
            },
            ids: {
              threadId: "agent-private-child",
              compensateCommandId: "delete-agent-private-child",
            },
          },
        ]);
        yield* sql`
          INSERT INTO agent_gateway_operations (
            operation_id, caller_thread_id, caller_turn_id, operation_kind,
            request_id, fingerprint, requested_count, plan_json, status,
            result_json, error_json, resume_context_json, created_at, updated_at
          ) VALUES
            (
              'operation-terminal', 'thread-purge', 'turn-purge-terminal', 'create_threads',
              'terminal-request', 'terminal-fingerprint', 1,
              '[{"spec":{"prompt":"private terminal prompt"}}]', 'completed',
              '{"workspaceRoot":"/private/result"}', NULL, NULL,
              '2026-06-14T10:05:00.000Z', '2026-06-14T10:05:00.000Z'
            ),
            (
              'operation-live', 'thread-purge', 'turn-purge-live', 'create_threads',
              'private-request-id', 'private-fingerprint', 1,
              ${livePlan}, 'dispatching', NULL, '{"path":"/private/error"}',
              '{"provider":"codex","instanceId":"private-profile","runtimeMode":"full-access","latestUserMessageAt":"2026-06-14T10:06:00.000Z"}',
              '2026-06-14T10:06:00.000Z', '2026-06-14T10:06:00.000Z'
            )
        `;

        expect(yield* archive.purgeThreadWithStatsSnapshot({ threadId: "thread-purge" })).toBe(
          true,
        );
        const rows = yield* sql<{
          readonly operationId: string;
          readonly callerThreadId: string;
          readonly callerTurnId: string;
          readonly requestId: string;
          readonly fingerprint: string;
          readonly planJson: string;
          readonly status: string;
          readonly resultJson: string | null;
          readonly errorJson: string | null;
          readonly resumeContextJson: string | null;
          readonly callerPurgedAt: string | null;
        }>`
          SELECT
            operation_id AS "operationId", caller_thread_id AS "callerThreadId",
            caller_turn_id AS "callerTurnId", request_id AS "requestId", fingerprint,
            plan_json AS "planJson", status, result_json AS "resultJson",
            error_json AS "errorJson", resume_context_json AS "resumeContextJson",
            caller_purged_at AS "callerPurgedAt"
          FROM agent_gateway_operations
          WHERE operation_id = 'operation-live'
        `;
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({
          operationId: "operation-live",
          callerThreadId: "purged-thread:operation-live",
          callerTurnId: "purged-turn:operation-live",
          requestId: "operation-live",
          fingerprint: "operation-live",
          status: "dispatching",
          resultJson: null,
          errorJson: null,
          resumeContextJson: null,
          callerPurgedAt: expect.any(String),
        });
        const retainedCallerIds = yield* sql<{ readonly count: number }>`
          SELECT COUNT(*) AS count
          FROM agent_gateway_operations
          WHERE caller_thread_id = 'thread-purge'
             OR caller_turn_id IN ('turn-purge-terminal', 'turn-purge-live')
        `;
        expect(retainedCallerIds[0]?.count).toBe(0);
        expect(rows[0]!.planJson).not.toContain("private live prompt");
        expect(rows[0]!.planJson).not.toContain("project-archive");
        expect(JSON.parse(rows[0]!.planJson)[0]).toEqual({
          workspaceRoot: "/work/archive",
          environment: "worktree",
          newBranch: "agent/private",
          plannedWorktreePath: "/worktrees/private",
          ownershipPreflightPassed: true,
          worktreeOwnership: {
            operationId: "operation-live",
            path: "/worktrees/private",
            branch: "agent/private",
            token: "private-owner-token",
            gitDir: "/repo/.git/worktrees/private",
            head: "0123456789abcdef",
            recordedAt: "2026-06-14T10:06:00.000Z",
          },
          ids: {
            threadId: "agent-private-child",
            compensateCommandId: "delete-agent-private-child",
          },
        });
      }),
    );
  });

  it("retains unresolved delivery evidence and purges only after explicit settlement", async () => {
    await runArchiveTest(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const archive = yield* ProfileStatsArchive;

        yield* seedTwoThreadsWithActivity;
        yield* acknowledgeProviderCommandJournal(sql);
        const sourceRows = yield* sql<{ readonly sequence: number }>`
          SELECT sequence
          FROM orchestration_events
          WHERE stream_id = 'thread-purge'
          ORDER BY sequence ASC
          LIMIT 1
        `;
        const sourceSequence = sourceRows[0]!.sequence;
        yield* sql`
          INSERT INTO orchestration_event_deliveries (
            consumer_name, event_sequence, thread_id, state,
            claim_owner, claimed_at, claim_expires_at, attempt_count,
            last_error, completed_at, updated_at
          ) VALUES (
            ${PROVIDER_COMMAND_REACTOR_CONSUMER}, ${sourceSequence}, 'thread-purge', 'uncertain',
            NULL, NULL, NULL, 1,
            'Provider outcome requires reconciliation.', NULL, '2026-07-14T00:00:00.000Z'
          )
        `;

        expect(yield* archive.hasThreadPurgeFence({ threadId: "thread-purge" })).toBe(true);
        expect(yield* archive.purgeThreadWithStatsSnapshot({ threadId: "thread-purge" })).toBe(
          false,
        );
        const retained = yield* sql<{ readonly threads: number; readonly deliveries: number }>`
          SELECT
            (SELECT COUNT(*) FROM projection_threads WHERE thread_id = 'thread-purge') AS threads,
            (
              SELECT COUNT(*) FROM orchestration_event_deliveries
              WHERE thread_id = 'thread-purge' AND state = 'uncertain'
            ) AS deliveries
        `;
        expect(retained[0]).toEqual({ threads: 1, deliveries: 1 });

        // The fence's literal state sets must match the lifecycles: any delivery that can
        // still change is recovery evidence and keeps the thread.
        for (const state of Object.keys(
          ORCHESTRATION_EVENT_DELIVERY_TRANSITIONS,
        ) as OrchestrationEventDeliveryState[]) {
          yield* sql`
            UPDATE orchestration_event_deliveries SET state = ${state}
            WHERE consumer_name = ${PROVIDER_COMMAND_REACTOR_CONSUMER}
              AND event_sequence = ${sourceSequence}
          `;
          expect(yield* archive.hasThreadPurgeFence({ threadId: "thread-purge" }), state).toBe(
            ORCHESTRATION_EVENT_DELIVERY_TRANSITIONS[state].length > 0,
          );
        }

        yield* sql`
          UPDATE orchestration_event_deliveries
          SET state = 'succeeded', completed_at = '2026-07-14T00:00:01.000Z',
              updated_at = '2026-07-14T00:00:01.000Z'
          WHERE consumer_name = ${PROVIDER_COMMAND_REACTOR_CONSUMER}
            AND event_sequence = ${sourceSequence}
        `;
        yield* sql`
          INSERT INTO queued_turn_promotions (
            queued_event_sequence, thread_id, message_id, dispatch_mode, state,
            claim_owner, claimed_at, claim_expires_at, attempt_count,
            created_at, updated_at, promoted_at
          ) VALUES (
            ${sourceSequence}, 'thread-purge', 'message-settled-promotion', 'queue', 'promoted',
            NULL, NULL, NULL, 1,
            '2026-07-14T00:00:00.000Z', '2026-07-14T00:00:01.000Z',
            '2026-07-14T00:00:01.000Z'
          )
        `;

        for (const state of Object.keys(
          QUEUED_TURN_PROMOTION_TRANSITIONS,
        ) as QueuedTurnPromotionState[]) {
          yield* sql`
            UPDATE queued_turn_promotions SET state = ${state}
            WHERE queued_event_sequence = ${sourceSequence}
          `;
          expect(yield* archive.hasThreadPurgeFence({ threadId: "thread-purge" }), state).toBe(
            QUEUED_TURN_PROMOTION_TRANSITIONS[state].length > 0,
          );
        }
        yield* sql`
          UPDATE queued_turn_promotions SET state = 'promoted'
          WHERE queued_event_sequence = ${sourceSequence}
        `;

        expect(yield* archive.hasThreadPurgeFence({ threadId: "thread-purge" })).toBe(false);
        expect(yield* archive.purgeThreadWithStatsSnapshot({ threadId: "thread-purge" })).toBe(
          true,
        );
        const purgedEvidence = yield* sql<{
          readonly deliveries: number;
          readonly promotions: number;
        }>`
          SELECT
            (
              SELECT COUNT(*) FROM orchestration_event_deliveries
              WHERE thread_id = 'thread-purge'
            ) AS deliveries,
            (
              SELECT COUNT(*) FROM queued_turn_promotions
              WHERE thread_id = 'thread-purge'
            ) AS promotions
        `;
        expect(purgedEvidence[0]).toEqual({ deliveries: 0, promotions: 0 });
      }),
    );
  });

  it("hard-deletes empty cleanup threads without archiving a lifetime tombstone", async () => {
    await runArchiveTest(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const statsQuery = yield* ProfileStatsQuery;
        const archive = yield* ProfileStatsArchive;

        yield* sql`
          INSERT INTO projection_projects (
            project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at
          )
          VALUES (
            'project-empty-cleanup',
            'Empty Cleanup',
            '/work/empty-cleanup',
            '{}',
            '2026-06-12T09:00:00.000Z',
            '2026-06-12T09:00:00.000Z',
            NULL
          )
        `;
        yield* sql`
          INSERT INTO projection_threads (
            thread_id, project_id, title, model_selection_json, runtime_mode,
            interaction_mode, env_mode, created_at, updated_at, deleted_at
          )
          VALUES (
            'thread-empty-cleanup',
            'project-empty-cleanup',
            'Empty Cleanup',
            '{"provider":"codex","model":"gpt-5-codex"}',
            'full-access', 'default', 'local',
            '2026-06-13T09:00:00.000Z',
            '2026-06-13T09:00:00.000Z',
            '2026-06-13T09:05:00.000Z'
          )
        `;
        yield* sql`
          INSERT INTO profile_stats_deleted_threads (thread_id, project_id, deleted_at)
          VALUES (
            'thread-empty-cleanup',
            'project-empty-cleanup',
            '2026-06-13T09:05:00.000Z'
          )
        `;

        const statsBefore = yield* statsQuery.getProfileStats({ utcOffsetMinutes: 0 });
        expect(statsBefore.activity.totalThreads).toBe(2);

        const purged = yield* archive.purgeThreadWithStatsSnapshot({
          threadId: "thread-empty-cleanup",
        });
        expect(purged).toBe(true);

        const rows = yield* sql<{ readonly threads: number; readonly tombstones: number }>`
          SELECT
            (
              SELECT COUNT(*)
              FROM projection_threads
              WHERE thread_id = 'thread-empty-cleanup'
            ) AS threads,
            (
              SELECT COUNT(*)
              FROM profile_stats_deleted_threads
              WHERE thread_id = 'thread-empty-cleanup'
            ) AS tombstones
        `;
        expect(rows[0]).toEqual({ threads: 0, tombstones: 0 });

        const statsAfter = yield* statsQuery.getProfileStats({ utcOffsetMinutes: 0 });
        expect(statsAfter.activity.totalThreads).toBe(0);
        expect(deletedCheckpointRefCalls).toEqual([]);
      }),
    );
  });

  it("deletes message-start checkpoint refs when no turn checkpoint row exists yet", async () => {
    await runArchiveTest(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const archive = yield* ProfileStatsArchive;

        yield* sql`
          INSERT INTO projection_projects (
            project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at
          )
          VALUES (
            'project-message-checkpoint',
            'Message Checkpoint',
            '/work/message-checkpoint',
            '{}',
            '2026-06-12T09:00:00.000Z',
            '2026-06-12T09:00:00.000Z',
            NULL
          )
        `;
        yield* sql`
          INSERT INTO projection_threads (
            thread_id, project_id, title, model_selection_json, runtime_mode,
            interaction_mode, env_mode, created_at, updated_at, deleted_at
          )
          VALUES (
            'thread-message-checkpoint',
            'project-message-checkpoint',
            'Message Checkpoint',
            '{"provider":"codex","model":"gpt-5-codex"}',
            'full-access', 'default', 'local',
            '2026-06-13T09:00:00.000Z',
            '2026-06-13T09:00:00.000Z',
            '2026-06-13T09:05:00.000Z'
          )
        `;
        yield* sql`
          INSERT INTO projection_thread_messages (
            message_id, thread_id, turn_id, role, text, is_streaming, source,
            created_at, updated_at
          )
          VALUES (
            'message-pending-checkpoint',
            'thread-message-checkpoint',
            NULL,
            'user',
            'pending turn',
            0,
            'native',
            '2026-06-13T09:01:00.000Z',
            '2026-06-13T09:01:00.000Z'
          )
        `;
        yield* sql`
          INSERT INTO projection_turns (
            thread_id, turn_id, pending_message_id, assistant_message_id, state,
            requested_at, started_at, completed_at, checkpoint_turn_count,
            checkpoint_ref, checkpoint_status, checkpoint_files_json
          )
          VALUES (
            'thread-message-checkpoint', NULL, 'message-pending-checkpoint', NULL, 'pending',
            '2026-06-13T09:01:00.000Z', NULL, NULL, NULL,
            NULL, NULL, '[]'
          )
        `;

        const purged = yield* archive.purgeThreadWithStatsSnapshot({
          threadId: "thread-message-checkpoint",
        });

        expect(purged).toBe(true);
        expect(deletedCheckpointRefCalls).toEqual([
          {
            cwd: "/work/message-checkpoint",
            liveThreadId: "thread-message-checkpoint",
            checkpointRefs: [
              String(
                checkpointRefForThreadMessageStart(
                  ThreadId.makeUnsafe("thread-message-checkpoint"),
                  MessageId.makeUnsafe("message-pending-checkpoint"),
                ),
              ),
            ],
          },
        ]);
        const remainingRows = yield* sql<{ readonly messages: number; readonly turns: number }>`
          SELECT
            (
              SELECT COUNT(*)
              FROM projection_thread_messages
              WHERE thread_id = 'thread-message-checkpoint'
            ) AS messages,
            (
              SELECT COUNT(*)
              FROM projection_turns
              WHERE thread_id = 'thread-message-checkpoint'
            ) AS turns
        `;
        expect(remainingRows[0]).toEqual({ messages: 0, turns: 0 });
      }),
    );
  });

  it("purges thread rows when checkpoint cleanup workspace is stale", async () => {
    await runArchiveTest(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const archive = yield* ProfileStatsArchive;
        isGitRepositoryImpl = () => Effect.succeed(false);

        yield* sql`
          INSERT INTO projection_projects (
            project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at
          )
          VALUES (
            'project-stale-checkpoint',
            'Stale Checkpoint',
            '/work/missing-checkpoint',
            '{}',
            '2026-06-12T09:00:00.000Z',
            '2026-06-12T09:00:00.000Z',
            NULL
          )
        `;
        yield* sql`
          INSERT INTO projection_threads (
            thread_id, project_id, title, model_selection_json, runtime_mode,
            interaction_mode, env_mode, created_at, updated_at, deleted_at
          )
          VALUES (
            'thread-stale-checkpoint',
            'project-stale-checkpoint',
            'Stale Checkpoint',
            '{"provider":"codex","model":"gpt-5-codex"}',
            'full-access', 'default', 'local',
            '2026-06-13T09:00:00.000Z',
            '2026-06-13T09:00:00.000Z',
            '2026-06-13T09:05:00.000Z'
          )
        `;
        yield* sql`
          INSERT INTO projection_thread_messages (
            message_id, thread_id, turn_id, role, text, is_streaming, source,
            created_at, updated_at
          )
          VALUES (
            'message-stale-checkpoint',
            'thread-stale-checkpoint',
            'turn-stale-checkpoint',
            'user',
            'stale checkpoint purge',
            0,
            'native',
            '2026-06-13T09:01:00.000Z',
            '2026-06-13T09:01:00.000Z'
          )
        `;
        yield* sql`
          INSERT INTO projection_turns (
            thread_id, turn_id, pending_message_id, assistant_message_id, state,
            requested_at, started_at, completed_at, checkpoint_turn_count,
            checkpoint_ref, checkpoint_status, checkpoint_files_json
          )
          VALUES (
            'thread-stale-checkpoint',
            'turn-stale-checkpoint',
            NULL,
            NULL,
            'completed',
            '2026-06-13T09:01:00.000Z',
            '2026-06-13T09:01:10.000Z',
            '2026-06-13T09:02:00.000Z',
            1,
            'refs/historical/checkpoints/dGhyZWFkLXN0YWxlLWNoZWNrcG9pbnQ/turn/1',
            'captured',
            '[]'
          )
        `;
        yield* sql`
          INSERT INTO checkpoint_diff_blobs (
            thread_id, from_turn_count, to_turn_count, diff, created_at
          )
          VALUES (
            'thread-stale-checkpoint',
            0,
            1,
            'diff --git a/file b/file',
            '2026-06-13T09:02:00.000Z'
          )
        `;

        const purged = yield* archive.purgeThreadWithStatsSnapshot({
          threadId: "thread-stale-checkpoint",
        });

        expect(purged).toBe(true);
        expect(deletedCheckpointRefCalls).toEqual([]);
        const rows = yield* sql<{
          readonly threads: number;
          readonly messages: number;
          readonly turns: number;
          readonly diffBlobs: number;
        }>`
          SELECT
            (
              SELECT COUNT(*)
              FROM projection_threads
              WHERE thread_id = 'thread-stale-checkpoint'
            ) AS threads,
            (
              SELECT COUNT(*)
              FROM projection_thread_messages
              WHERE thread_id = 'thread-stale-checkpoint'
            ) AS messages,
            (
              SELECT COUNT(*)
              FROM projection_turns
              WHERE thread_id = 'thread-stale-checkpoint'
            ) AS turns,
            (
              SELECT COUNT(*)
              FROM checkpoint_diff_blobs
              WHERE thread_id = 'thread-stale-checkpoint'
            ) AS diffBlobs
        `;
        expect(rows[0]).toEqual({ threads: 0, messages: 0, turns: 0, diffBlobs: 0 });
      }),
    );
  });

  it("keeps checkpoint refs when the database purge transaction fails", async () => {
    await runArchiveTest(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const archive = yield* ProfileStatsArchive;

        yield* sql`
          INSERT INTO projection_projects (
            project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at
          )
          VALUES (
            'project-failed-purge',
            'Failed Purge',
            '/work/failed-purge',
            '{}',
            '2026-06-12T09:00:00.000Z',
            '2026-06-12T09:00:00.000Z',
            NULL
          )
        `;
        yield* sql`
          INSERT INTO projection_threads (
            thread_id, project_id, title, model_selection_json, runtime_mode,
            interaction_mode, env_mode, created_at, updated_at, deleted_at
          )
          VALUES (
            'thread-failed-purge',
            'project-failed-purge',
            'Failed Purge',
            '{"provider":"codex","model":"gpt-5-codex"}',
            'full-access', 'default', 'local',
            '2026-06-13T09:00:00.000Z',
            '2026-06-13T09:00:00.000Z',
            '2026-06-13T09:05:00.000Z'
          )
        `;
        yield* sql`
          INSERT INTO projection_turns (
            thread_id, turn_id, pending_message_id, assistant_message_id, state,
            requested_at, started_at, completed_at, checkpoint_turn_count,
            checkpoint_ref, checkpoint_status, checkpoint_files_json
          )
          VALUES (
            'thread-failed-purge',
            'turn-failed-purge',
            NULL,
            NULL,
            'completed',
            '2026-06-13T09:01:00.000Z',
            '2026-06-13T09:01:10.000Z',
            '2026-06-13T09:02:00.000Z',
            1,
            'refs/historical/checkpoints/dGhyZWFkLWZhaWxlZC1wdXJnZQ/turn/1',
            'captured',
            '[]'
          )
        `;

        yield* sql`DROP TABLE profile_stats_deleted_threads`;
        const exit = yield* Effect.exit(
          archive.purgeThreadWithStatsSnapshot({ threadId: "thread-failed-purge" }),
        );

        expect(exit._tag).toBe("Failure");
        expect(deletedCheckpointRefCalls).toEqual([]);
        const rows = yield* sql<{ readonly threads: number; readonly turns: number }>`
          SELECT
            (
              SELECT COUNT(*)
              FROM projection_threads
              WHERE thread_id = 'thread-failed-purge'
            ) AS threads,
            (
              SELECT COUNT(*)
              FROM projection_turns
              WHERE thread_id = 'thread-failed-purge'
            ) AS turns
        `;
        expect(rows[0]).toEqual({ threads: 1, turns: 1 });
      }),
    );
  });

  it("interrupts active automation runs before deleting the thread shell", async () => {
    await runArchiveTest(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const archive = yield* ProfileStatsArchive;

        yield* sql`
          INSERT INTO projection_projects (
            project_id, title, workspace_root, scripts_json, created_at, updated_at, deleted_at
          )
          VALUES (
            'project-automation-purge',
            'Automation Purge',
            '/work/automation-purge',
            '{}',
            '2026-06-12T09:00:00.000Z',
            '2026-06-12T09:00:00.000Z',
            NULL
          )
        `;
        yield* sql`
          INSERT INTO projection_threads (
            thread_id, project_id, title, model_selection_json, runtime_mode,
            interaction_mode, env_mode, created_at, updated_at, deleted_at
          )
          VALUES (
            'thread-automation-purge',
            'project-automation-purge',
            'Automation Purge',
            '{"provider":"codex","model":"gpt-5-codex"}',
            'full-access', 'default', 'local',
            '2026-06-13T09:00:00.000Z',
            '2026-06-13T09:00:00.000Z',
            '2026-06-13T09:05:00.000Z'
          )
        `;
        yield* sql`
          INSERT INTO automation_definitions (
            automation_id, project_id, source_thread_id, name, prompt, schedule_json,
            enabled, next_run_at, model_selection_json, provider_options_json, runtime_mode,
            interaction_mode, worktree_mode, mode, target_thread_id, max_iterations,
            stop_on_error, completion_policy_json, completion_policy_version,
            completion_policy_updated_at, minimum_interval_seconds, max_runtime_seconds,
            retry_policy_json, misfire_policy, acknowledged_risks_json, iteration_count,
            created_at, updated_at, archived_at
          )
          VALUES (
            'automation-purge',
            'project-automation-purge',
            NULL,
            'Automation Purge',
            'run it',
            '{"type":"manual"}',
            1,
            NULL,
            '{"provider":"codex","model":"gpt-5-codex"}',
            NULL,
            'full-access',
            'default',
            'reuse',
            'heartbeat',
            'thread-automation-purge',
            NULL,
            1,
            '{"type":"none"}',
            0,
            NULL,
            60,
            NULL,
            '{"type":"none"}',
            'skip',
            '[]',
            1,
            '2026-06-13T09:00:00.000Z',
            '2026-06-13T09:00:00.000Z',
            NULL
          )
        `;
        yield* sql`
          INSERT INTO automation_runs (
            run_id, automation_id, project_id, thread_id, turn_id, trigger_type, status,
            scheduled_for, claimed_by, claimed_at, lease_expires_at, started_at, finished_at,
            thread_create_command_id, turn_start_command_id, message_id, error, result_json,
            permission_snapshot_json, created_at, updated_at
          )
          VALUES (
            'run-automation-purge',
            'automation-purge',
            'project-automation-purge',
            'thread-automation-purge',
            NULL,
            'scheduled',
            'running',
            '2026-06-13T09:00:00.000Z',
            'worker-1',
            '2026-06-13T09:00:05.000Z',
            '2026-06-13T09:10:00.000Z',
            '2026-06-13T09:00:10.000Z',
            NULL,
            NULL,
            'cmd-turn',
            'message-run',
            NULL,
            NULL,
            '{}',
            '2026-06-13T09:00:00.000Z',
            '2026-06-13T09:00:10.000Z'
          )
        `;
        // One extra run per status pins the purge's literal terminal set to the shared
        // automation run lifecycle: active runs are interrupted, settled runs are left alone.
        const sweptStatuses = Object.keys(AUTOMATION_RUN_TRANSITIONS) as AutomationRunStatus[];
        for (const status of sweptStatuses) {
          yield* sql`
            INSERT INTO automation_runs (
              run_id, automation_id, project_id, thread_id, turn_id, trigger_type, status,
              scheduled_for, permission_snapshot_json, created_at, updated_at
            )
            VALUES (
              ${`run-automation-purge-${status}`}, 'automation-purge', 'project-automation-purge',
              'thread-automation-purge', NULL, 'manual', ${status},
              '2026-06-13T09:00:00.000Z', '{}',
              '2026-06-13T09:00:00.000Z', '2026-06-13T09:00:10.000Z'
            )
          `;
        }

        const purged = yield* archive.purgeThreadWithStatsSnapshot({
          threadId: "thread-automation-purge",
        });

        expect(purged).toBe(true);
        const rows = yield* sql<{
          readonly threads: number;
          readonly runStatus: string;
          readonly error: string | null;
          readonly resultJson: string | null;
          readonly finishedAt: string | null;
          readonly claimedBy: string | null;
          readonly leaseExpiresAt: string | null;
        }>`
          SELECT
            (
              SELECT COUNT(*)
              FROM projection_threads
              WHERE thread_id = 'thread-automation-purge'
            ) AS threads,
            status AS runStatus,
            error,
            result_json AS resultJson,
            finished_at AS finishedAt,
            claimed_by AS claimedBy,
            lease_expires_at AS leaseExpiresAt
          FROM automation_runs
          WHERE run_id = 'run-automation-purge'
        `;
        const result = JSON.parse(rows[0]?.resultJson ?? "null") as {
          readonly outcome?: string;
          readonly severity?: string;
          readonly summary?: string;
        } | null;
        expect(rows[0]).toMatchObject({
          threads: 0,
          runStatus: "interrupted",
          error: "Automation run was interrupted because its thread was deleted.",
          finishedAt: "2026-06-13T09:05:00.000Z",
          claimedBy: null,
          leaseExpiresAt: null,
        });
        expect(result).toMatchObject({
          outcome: "needs-attention",
          severity: "warning",
          summary: "Automation run was interrupted because its thread was deleted.",
        });
        for (const status of sweptStatuses) {
          const swept = yield* sql<{ readonly status: string }>`
            SELECT status FROM automation_runs WHERE run_id = ${`run-automation-purge-${status}`}
          `;
          expect(swept[0]?.status, status).toBe(
            isTerminalAutomationRunStatus(status) ? status : "interrupted",
          );
        }
      }),
    );
  });

  it("sweeps manually soft-deleted threads but leaves retention-hidden ones in place", async () => {
    await runArchiveTest(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const statsQuery = yield* ProfileStatsQuery;
        const archive = yield* ProfileStatsArchive;

        yield* sql`
          INSERT INTO projection_threads (
            thread_id, project_id, title, model_selection_json, runtime_mode,
            interaction_mode, env_mode, created_at, updated_at, deleted_at
          )
          VALUES
            (
              'thread-live', 'project-sweep', 'Live', '{"provider":"codex","model":"gpt-5-codex"}',
              'full-access', 'default', 'local',
              '2026-06-13T09:00:00.000Z', '2026-06-13T09:00:00.000Z', NULL
            ),
            (
              'thread-manual', 'project-sweep', 'Manual',
              '{"provider":"codex","model":"gpt-5-codex"}',
              'full-access', 'default', 'local',
              '2026-06-13T09:00:00.000Z', '2026-06-13T09:00:00.000Z', '2026-06-15T10:00:00.000Z'
            ),
            (
              'thread-retention', 'project-sweep', 'Retention',
              '{"provider":"codex","model":"gpt-5-codex"}',
              'full-access', 'default', 'local',
              '2026-06-08T09:00:00.000Z', '2026-06-08T09:00:00.000Z', '2026-06-15T09:00:00.000Z'
            )
        `;

        yield* sql`
          INSERT INTO projection_thread_messages (
            message_id, thread_id, turn_id, role, text, is_streaming, source,
            created_at, updated_at
          )
          VALUES
            (
              'message-manual-1', 'thread-manual', 'turn-manual-1', 'user', 'manual work',
              0, 'native', '2026-06-13T09:05:00.000Z', '2026-06-13T09:05:00.000Z'
            ),
            (
              'message-retention-1', 'thread-retention', 'turn-retention-1', 'user',
              'retention work',
              0, 'native', '2026-06-08T09:05:00.000Z', '2026-06-08T09:05:00.000Z'
            )
        `;

        yield* sql`
          INSERT INTO orchestration_events (
            event_id, aggregate_kind, stream_id, stream_version, event_type,
            occurred_at, command_id, actor_kind, payload_json, metadata_json
          )
          VALUES
            (
              'event-manual-delete', 'thread', 'thread-manual', 1, 'thread.deleted',
              '2026-06-15T10:00:00.000Z', 'manual-delete:sweep-test', 'user',
              '{"threadId":"thread-manual","deletedAt":"2026-06-15T10:00:00.000Z"}', '{}'
            ),
            (
              'event-retention-delete', 'thread', 'thread-retention', 1, 'thread.deleted',
              '2026-06-15T09:00:00.000Z', 'thread-retention:sweep-test', 'system',
              '{"threadId":"thread-retention","deletedAt":"2026-06-15T09:00:00.000Z"}', '{}'
            )
        `;
        // The purge fence blocks while provider-intent events (thread.deleted
        // included) are still unconsumed; a real sweep only runs after the
        // reactor has acked them.
        yield* acknowledgeProviderCommandJournal(sql);

        const statsBefore = yield* statsQuery.getProfileStats({ utcOffsetMinutes: 0 });
        expect(statsBefore.activity.totalPromptsSent).toBe(2);
        expect(statsBefore.activity.totalThreads).toBe(3);

        const candidates = yield* archive.listSoftDeletedManualThreadIds();
        expect(candidates).toEqual(["thread-manual"]);
        const manualCandidate = candidates[0]!;
        expect(yield* archive.isSoftDeletedManualThread("thread-live")).toBe(false);
        expect(yield* archive.isSoftDeletedManualThread("thread-retention")).toBe(false);
        expect(yield* archive.isSoftDeletedManualThread(manualCandidate)).toBe(true);

        const threadsAfterDeferred = yield* sql<{ readonly threadId: string }>`
          SELECT thread_id AS threadId FROM projection_threads ORDER BY thread_id ASC
        `;
        expect(threadsAfterDeferred.map((row) => row.threadId)).toEqual([
          "thread-live",
          "thread-manual",
          "thread-retention",
        ]);

        const appendDelete = (version: number, commandId: string) => sql`
          INSERT INTO orchestration_events (
            event_id, aggregate_kind, stream_id, stream_version, event_type,
            occurred_at, command_id, actor_kind, payload_json, metadata_json
          ) VALUES (
            ${`event-sweep-delete-${version}`}, 'thread', 'thread-manual', ${version}, 'thread.deleted',
            '2026-06-15T10:00:00.000Z', ${commandId}, 'system',
            '{"threadId":"thread-manual","deletedAt":"2026-06-15T10:00:00.000Z"}', '{}'
          )
        `;
        const purgeManualCandidate = archive.purgeThreadWithStatsSnapshot({
          threadId: manualCandidate,
          requireManualDelete: true,
        });
        yield* appendDelete(2, "thread-retention:sweep-later");
        yield* acknowledgeProviderCommandJournal(sql);
        expect(yield* archive.isSoftDeletedManualThread(manualCandidate)).toBe(false);
        expect(yield* archive.hasThreadPurgeFence({ threadId: manualCandidate })).toBe(false);
        expect(yield* purgeManualCandidate).toBe(false);

        yield* appendDelete(3, "manual-delete:sweep-latest");
        yield* acknowledgeProviderCommandJournal(sql);
        expect(yield* purgeManualCandidate).toBe(true);

        const threadRows = yield* sql<{ readonly threadId: string }>`
          SELECT thread_id AS threadId FROM projection_threads ORDER BY thread_id ASC
        `;
        expect(threadRows.map((row) => row.threadId)).toEqual(["thread-live", "thread-retention"]);
        const tombstones = yield* sql<{ readonly threadId: string }>`
          SELECT thread_id AS threadId FROM profile_stats_deleted_threads
        `;
        expect(tombstones.map((row) => row.threadId)).toEqual(["thread-manual"]);

        // Lifetime totals survive: retention rows stay live, manual work is archived.
        const statsAfter = yield* statsQuery.getProfileStats({ utcOffsetMinutes: 0 });
        expect(statsAfter.activity.totalPromptsSent).toBe(2);
        expect(statsAfter.activity.totalThreads).toBe(3);
      }),
    );
  });
});
