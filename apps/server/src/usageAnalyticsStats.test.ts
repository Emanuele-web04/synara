// FILE: usageAnalyticsStats.test.ts
// Purpose: Usage analytics SQL against the migrated SQLite schema: hourly token
// deltas, turns, provider-reported cost (per turn and running totals), and the
// API-price estimate for a provider that reports none.
// Layer: Server stats tests

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { describe, expect, it } from "vitest";

import { SqlitePersistenceMemory } from "./persistence/Layers/Sqlite";
import {
  buildTranscriptRows,
  makeUsageAnalyticsQuery,
  resolveUsageAnalyticsWindow,
  UsageAnalyticsQuery,
} from "./usageAnalyticsStats";
import type { TranscriptUsageReader } from "./transcriptUsage";
import {
  initialCodexTranscriptState,
  parseCodexTranscriptLine,
  type TranscriptRecord,
} from "./transcriptUsageParsers";
import type { StatsGetUsageAnalyticsResult } from "@synara/contracts";
import type { UsagePricingSource } from "./usagePricing";
import { antigravitySessionDigest } from "./provider/antigravityCli";

const NOW = Date.parse("2026-09-30T19:00:00.000Z");
const WINDOW = { from: "2026-09-30T00:00:00.000Z", to: "2026-10-01T00:00:00.000Z" };

// USD per token, as in LiteLLM's table.
const PRICING: UsagePricingSource = {
  load: async () => ({
    status: "fresh",
    fetchedAt: "2026-09-30T00:00:00.000Z",
    table: new Map([
      [
        "gpt-5-codex",
        {
          input: 1e-6,
          output: 1e-5,
          cacheRead: 1e-7,
          cacheWrite: 1e-6,
          cacheWrite1h: 1e-6,
          tiers: [
            {
              aboveTokens: 200_000,
              rates: {
                input: 2e-6,
                output: 2e-5,
                cacheRead: 2e-7,
                cacheWrite: 2e-6,
                cacheWrite1h: 2e-6,
              },
            },
          ],
          fastMultiplier: 1,
        },
      ],
      [
        "gemini-4-neon",
        {
          input: 3e-6,
          output: 1.5e-5,
          cacheRead: 1.5e-7,
          cacheWrite: 3e-6,
          cacheWrite1h: 3e-6,
          tiers: [],
          fastMultiplier: 1,
        },
      ],
    ]),
  }),
};

const usage = (
  overrides: Partial<Extract<TranscriptRecord, { kind: "usage" }>>,
): TranscriptRecord => ({
  kind: "usage",
  provider: "claudeAgent",
  timestampMs: Date.parse("2026-09-30T10:00:05.000Z"),
  model: "claude-sonnet-5-5",
  cwd: "/work/app/sub",
  tokens: {
    inputTokens: 1_000,
    cacheReadTokens: 0,
    cacheWrite5mTokens: 0,
    cacheWrite1hTokens: 0,
    outputTokens: 100,
  },
  reportedCostUsd: null,
  fast: false,
  failed: false,
  dedupeKey: null,
  ...overrides,
});

// Two Claude files (the second resumed the first and copied its response) and
// one Codex session in a folder Synara does not know.
const SESSION_FILES: TranscriptUsageReader = {
  scan: async () => ({
    files: [
      [
        {
          kind: "turn",
          provider: "claudeAgent",
          timestampMs: Date.parse("2026-09-30T10:00:00.000Z"),
          model: "",
          cwd: "/work/app/sub",
          dedupeKey: "prompt:u1",
        },
        usage({ dedupeKey: "m1:r1", reportedCostUsd: 0.3 }),
      ],
      [usage({ dedupeKey: "m1:r1", reportedCostUsd: 0.3 })],
      [usage({ provider: "codex", model: "gpt-5-codex", cwd: "/elsewhere/tool" })],
      // A Claude Code worktree of an unknown repo counts as that repo.
      [
        usage({
          dedupeKey: "m2:r2",
          reportedCostUsd: 0.1,
          cwd: "/elsewhere/tool/.claude/worktrees/feature-x",
        }),
      ],
    ],
  }),
};

function runTest<A, E>(effect: Effect.Effect<A, E, UsageAnalyticsQuery | SqlClient.SqlClient>) {
  const layer = Layer.effect(
    UsageAnalyticsQuery,
    makeUsageAnalyticsQuery({ now: () => NOW, pricing: PRICING, sessionFiles: SESSION_FILES }),
  ).pipe(Layer.provideMerge(SqlitePersistenceMemory), Layer.provide(NodeServices.layer));
  return effect.pipe(Effect.provide(layer), Effect.scoped, Effect.runPromise);
}

const seed = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO projection_projects (
      project_id, title, workspace_root, scripts_json, kind, created_at, updated_at, deleted_at
    )
    VALUES
      ('project-app', 'App', '/work/app', '{}', 'project',
        '2026-09-01T09:00:00.000Z', '2026-09-01T09:00:00.000Z', NULL),
      ('project-chat', 'Busy chat', '/chats/busy', '{}', 'chat',
        '2026-09-01T09:00:00.000Z', '2026-09-01T09:00:00.000Z', NULL)
  `;
  yield* sql`
    INSERT INTO projection_threads (
      thread_id, project_id, title, model_selection_json, runtime_mode,
      interaction_mode, env_mode, created_at, updated_at, deleted_at
    )
    VALUES
      ('thread-codex', 'project-app', 'App work', '{"provider":"codex","model":"gpt-5-codex"}',
        'full-access', 'default', 'local',
        '2026-09-29T19:00:00.000Z', '2026-09-30T18:30:00.000Z', NULL),
      ('thread-cursor', 'project-chat', 'Chat', '{"provider":"cursor","model":"auto"}',
        'full-access', 'default', 'local',
        '2026-09-30T08:00:00.000Z', '2026-09-30T09:30:00.000Z', NULL)
  `;
  yield* sql`
    INSERT INTO projection_thread_messages (
      message_id, thread_id, turn_id, role, text, is_streaming, source, dispatch_origin,
      created_at, updated_at
    )
    VALUES
      ('m-c0', 'thread-codex', 'turn-c0', 'user', 'yesterday', 0, 'native', 'user',
        '2026-09-29T20:00:00.000Z', '2026-09-29T20:00:00.000Z'),
      ('m-c1', 'thread-codex', 'turn-c1', 'user', 'morning', 0, 'native', 'user',
        '2026-09-30T05:00:00.000Z', '2026-09-30T05:00:00.000Z'),
      ('m-c2', 'thread-codex', 'turn-c2', 'user', 'afternoon', 0, 'native', 'user',
        '2026-09-30T13:00:00.000Z', '2026-09-30T13:00:00.000Z'),
      ('m-u1', 'thread-cursor', 'turn-u1', 'user', 'one', 0, 'native', 'user',
        '2026-09-30T09:00:00.000Z', '2026-09-30T09:00:00.000Z'),
      ('m-u2', 'thread-cursor', 'turn-u2', 'user', 'two', 0, 'native', 'user',
        '2026-09-30T09:10:00.000Z', '2026-09-30T09:10:00.000Z')
  `;
  yield* sql`
    INSERT INTO orchestration_events (
      event_id, aggregate_kind, stream_id, stream_version, event_type,
      occurred_at, actor_kind, payload_json, metadata_json
    )
    VALUES
      ('e-c0', 'thread', 'thread-codex', 1, 'thread.turn-start-requested', '2026-09-29T20:00:00.000Z',
        'client', '{"threadId":"thread-codex","messageId":"m-c0","modelSelection":{"provider":"codex","model":"gpt-5-codex"}}', '{}'),
      ('e-c1', 'thread', 'thread-codex', 2, 'thread.turn-start-requested', '2026-09-30T05:00:00.000Z',
        'client', '{"threadId":"thread-codex","messageId":"m-c1","modelSelection":{"provider":"codex","model":"gpt-5-codex"}}', '{}'),
      ('e-c2', 'thread', 'thread-codex', 3, 'thread.turn-start-requested', '2026-09-30T13:00:00.000Z',
        'client', '{"threadId":"thread-codex","messageId":"m-c2","modelSelection":{"provider":"codex","model":"gpt-5-codex"}}', '{}'),
      ('e-u1', 'thread', 'thread-cursor', 1, 'thread.turn-start-requested', '2026-09-30T09:00:00.000Z',
        'client', '{"threadId":"thread-cursor","messageId":"m-u1","modelSelection":{"provider":"cursor","model":"auto"}}', '{}'),
      ('e-u2', 'thread', 'thread-cursor', 2, 'thread.turn-start-requested', '2026-09-30T09:10:00.000Z',
        'client', '{"threadId":"thread-cursor","messageId":"m-u2","modelSelection":{"provider":"cursor","model":"auto"}}', '{}')
  `;
  yield* sql`
    INSERT INTO projection_turns (
      thread_id, turn_id, pending_message_id, state, requested_at, started_at, completed_at,
      checkpoint_files_json
    )
    VALUES
      ('thread-codex', 'turn-c0', 'm-c0', 'completed', '2026-09-29T20:00:00.000Z',
        '2026-09-29T20:00:00.000Z', '2026-09-29T20:10:00.000Z', '[]'),
      ('thread-codex', 'turn-c1', 'm-c1', 'completed', '2026-09-30T05:00:00.000Z',
        '2026-09-30T05:00:00.000Z', '2026-09-30T05:10:00.000Z', '[]'),
      ('thread-codex', 'turn-c2', 'm-c2', 'error', '2026-09-30T13:00:00.000Z',
        '2026-09-30T13:00:00.000Z', '2026-09-30T13:30:00.000Z', '[]'),
      ('thread-cursor', 'turn-u1', 'm-u1', 'completed', '2026-09-30T09:00:00.000Z',
        '2026-09-30T09:00:00.000Z', '2026-09-30T09:05:00.000Z', '[]'),
      ('thread-cursor', 'turn-u2', 'm-u2', 'completed', '2026-09-30T09:10:00.000Z',
        '2026-09-30T09:10:00.000Z', '2026-09-30T09:15:00.000Z', '[]')
  `;
  // Codex's counter reached 50k yesterday, so today's first delta is 30k. Codex
  // reports per-turn cost; Cursor reports a running total and no tokens.
  yield* sql`
    INSERT INTO projection_thread_activities (
      activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at
    )
    VALUES
      ('x-c0', 'thread-codex', 'turn-c0', 'info', 'context-window.updated', 'tokens',
        '{"provider":"codex","totalProcessedTokens":50000}', 1, '2026-09-29T20:05:00.000Z'),
      ('x-c1', 'thread-codex', 'turn-c1', 'info', 'context-window.updated', 'tokens',
        '{"provider":"codex","totalProcessedTokens":80000}', 2, '2026-09-30T05:05:00.000Z'),
      ('d-c1', 'thread-codex', 'turn-c1', 'info', 'turn.completed', 'done',
        '{"state":"completed","totalCostUsd":0.25}', 3, '2026-09-30T05:10:00.000Z'),
      ('x-c2', 'thread-codex', 'turn-c2', 'info', 'context-window.updated', 'tokens',
        '{"provider":"codex","totalProcessedTokens":90000}', 4, '2026-09-30T13:10:00.000Z'),
      ('d-u1', 'thread-cursor', 'turn-u1', 'info', 'turn.completed', 'done',
        '{"state":"completed","cumulativeCostUsd":1.5}', 1, '2026-09-30T09:05:00.000Z'),
      ('d-u2', 'thread-cursor', 'turn-u2', 'info', 'turn.completed', 'done',
        '{"state":"completed","cumulativeCostUsd":2}', 2, '2026-09-30T09:15:00.000Z')
  `;
});

describe("resolveUsageAnalyticsWindow", () => {
  it("accepts a year and refuses longer or reversed windows", () => {
    const from = Date.parse(WINDOW.from);
    const day = 86_400_000;
    expect(
      resolveUsageAnalyticsWindow({
        from: WINDOW.from,
        to: new Date(from + 366 * day).toISOString(),
      }),
    ).not.toHaveProperty("error");
    expect(
      resolveUsageAnalyticsWindow({
        from: WINDOW.from,
        to: new Date(from + 400 * day).toISOString(),
      }),
    ).toHaveProperty("error");
    expect(resolveUsageAnalyticsWindow({ from: WINDOW.to, to: WINDOW.from })).toHaveProperty(
      "error",
    );
  });
});

describe("UsageAnalyticsQuery", () => {
  it("returns hourly token deltas, turns and reported cost for the window", async () => {
    const result = await runTest(
      Effect.gen(function* () {
        yield* seed;
        const query = yield* UsageAnalyticsQuery;
        return yield* query.getUsageAnalytics(WINDOW);
      }),
    );

    expect(result.tokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          hour: "2026-09-30T05:00:00.000Z",
          provider: "codex",
          projectId: "project-app",
          origin: "user",
          tokens: 30_000,
        }),
        expect.objectContaining({ hour: "2026-09-30T13:00:00.000Z", tokens: 10_000 }),
      ]),
    );
    expect(result.tokens.reduce((sum, row) => sum + row.tokens, 0)).toBe(40_000);

    expect(result.turns).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ hour: "2026-09-30T13:00:00.000Z", turns: 1, failedTurns: 1 }),
        // A chat container is not a project.
        expect.objectContaining({ provider: "cursor", projectId: null, turns: 2 }),
      ]),
    );

    const costByProvider: Record<string, number> = {};
    for (const row of result.costs) {
      costByProvider[row.provider] = (costByProvider[row.provider] ?? 0) + row.costUsd;
    }
    expect(costByProvider.codex).toBeCloseTo(0.25);
    // A running total of 1.5 then 2 is two turns costing 1.5 and 0.5.
    expect(costByProvider.cursor).toBeCloseTo(2);
    // Codex reported its own cost here, so its tokens are not priced again.
    expect(result.costs.every((row) => row.source === "reported")).toBe(true);
    // Nothing needed an estimate, so the price list was not loaded.
    expect(result.pricing).toEqual({ status: "unavailable", fetchedAt: null });

    expect(result.projects).toEqual([{ projectId: "project-app", title: "App" }]);
    expect(result.unavailableProviders).toEqual(["cursor"]);
  });
});

describe("UsageAnalyticsQuery estimates", () => {
  // Codex reports no cost. Its session totals split each step into cached
  // input, output and the rest, which are priced at the model's API rates.
  const seedCodexWithoutCost = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO projection_threads (
        thread_id, project_id, title, model_selection_json, runtime_mode,
        interaction_mode, env_mode, created_at, updated_at, deleted_at
      )
      VALUES
        ('thread-priced', 'project-none', 'Priced', '{"provider":"codex","model":"gpt-5-codex"}',
          'full-access', 'default', 'local',
          '2026-09-30T08:00:00.000Z', '2026-09-30T09:00:00.000Z', NULL),
        ('thread-unpriced', 'project-none', 'Unpriced', '{"provider":"codex","model":"gpt-9-mystery"}',
          'full-access', 'default', 'local',
          '2026-09-30T08:00:00.000Z', '2026-09-30T09:00:00.000Z', NULL)
    `;
    yield* sql`
      INSERT INTO projection_thread_activities (
        activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at
      )
      VALUES
        ('p-1', 'thread-priced', NULL, 'info', 'context-window.updated', 'tokens',
          '{"provider":"codex","usedTokens":1000,"totalProcessedTokens":1000,"cumulativeUsage":{"inputTokens":900,"outputTokens":100,"cachedInputTokens":600}}',
          1, '2026-09-30T08:10:00.000Z'),
        ('p-2', 'thread-priced', NULL, 'info', 'context-window.updated', 'tokens',
          '{"provider":"codex","usedTokens":2000,"totalProcessedTokens":3000,"cumulativeUsage":{"inputTokens":2700,"outputTokens":300,"cachedInputTokens":2000}}',
          2, '2026-09-30T08:20:00.000Z'),
        ('u-1', 'thread-unpriced', NULL, 'info', 'context-window.updated', 'tokens',
          '{"provider":"codex","usedTokens":500,"totalProcessedTokens":500,"cumulativeUsage":{"inputTokens":450,"outputTokens":50}}',
          1, '2026-09-30T08:30:00.000Z')
    `;
  });

  it("keeps Codex estimates when a Claude turn loses its start link before a handoff", async () => {
    const result = await runTest(
      Effect.gen(function* () {
        yield* seedCodexWithoutCost;
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
        INSERT INTO projection_turns (thread_id, turn_id, state, requested_at, checkpoint_files_json)
        VALUES ('thread-priced', 'old', 'completed', '2026-09-30T06:00:00.000Z', '[]')
      `;
        yield* sql`
        INSERT INTO projection_thread_activities
          (activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at)
        VALUES ('old', 'thread-priced', 'old', 'info', 'turn.completed', 'done',
          '{"provider":"claudeAgent","tokenAccountingVersion":1,"totalCostUsd":2,"modelUsage":{"claude-opus-5-5":{"totalTokens":100}}}',
          0, '2026-09-30T06:01:00.000Z')
      `;
        return yield* (yield* UsageAnalyticsQuery).getUsageAnalytics(WINDOW);
      }),
    );
    expect(result.turns).toMatchObject([
      { provider: "claudeAgent", model: "claude-opus-5-5", turns: 1 },
    ]);
    expect(result.costs.filter((row) => row.source === "reported")).toMatchObject([
      { provider: "claudeAgent", model: "claude-opus-5-5", costUsd: 2 },
    ]);
    expect(result.costs.filter((row) => row.provider === "codex").map((row) => row.source)).toEqual(
      ["estimated", "estimated"],
    );
  });

  it("leaves model attribution unknown for an unlinked, ambiguous completion from the same provider", async () => {
    const result = await runTest(
      Effect.gen(function* () {
        yield* seedCodexWithoutCost;
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          INSERT INTO projection_turns (thread_id, turn_id, state, requested_at, checkpoint_files_json)
          VALUES ('thread-priced', 'unlinked', 'completed', '2026-09-30T06:00:00.000Z', '[]')
        `;
        yield* sql`
          INSERT INTO projection_thread_activities
            (activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at)
          VALUES ('unlinked', 'thread-priced', 'unlinked', 'info', 'turn.completed', 'done',
            '{"provider":"codex","totalCostUsd":2,"modelUsage":{"gpt-6.3-astra":{"totalTokens":100},"gpt-6.2-sol":{"totalTokens":50}}}',
            0, '2026-09-30T06:01:00.000Z')
        `;
        yield* sql`
          INSERT INTO projection_thread_activities
            (activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at)
          VALUES ('unlinked-tokens', 'thread-priced', 'unlinked', 'info', 'context-window.updated', 'usage',
            '{"provider":"codex","usageSessionId":"historical","usedTokens":75,"cumulativeUsage":{"inputTokens":60,"outputTokens":15}}',
            1, '2026-09-30T06:00:30.000Z')
        `;
        return yield* (yield* UsageAnalyticsQuery).getUsageAnalytics(WINDOW);
      }),
    );
    expect(result.turns).toMatchObject([{ provider: "codex", model: "unknown", turns: 1 }]);
    expect(result.tokens.filter((row) => row.hour === "2026-09-30T06:00:00.000Z")).toMatchObject([
      { provider: "codex", model: "unknown", tokens: 75 },
    ]);
    expect(result.costs.filter((row) => row.source === "reported")).toMatchObject([
      { provider: "codex", model: "unknown", costUsd: 2 },
    ]);
  });

  it("only replaces the estimate of the reported turn, across quarter hours and model switches", async () => {
    const result = await runTest(
      Effect.gen(function* () {
        yield* seed;
        const sql = yield* SqlClient.SqlClient;
        yield* sql`UPDATE projection_thread_activities SET payload_json =
        '{"provider":"codex","usedTokens":50000,"cumulativeUsage":{"inputTokens":49000,"outputTokens":1000}}'
        WHERE activity_id = 'x-c0'`;
        yield* sql`UPDATE orchestration_events SET payload_json =
        json_set(payload_json, '$.modelSelection.model', 'gpt-6.3-astra') WHERE event_id = 'e-c0'`;
        yield* sql`UPDATE projection_thread_activities SET payload_json =
        json_set(payload_json,'$.cumulativeUsage.outputTokens', CASE activity_id WHEN 'x-c1' THEN 2000 ELSE 3000 END)
        WHERE activity_id IN ('x-c1','x-c2')`;
        yield* sql`UPDATE projection_thread_activities SET created_at='2026-09-30T05:30:00.000Z' WHERE activity_id='d-c1'`;
        return yield* (yield* UsageAnalyticsQuery).getUsageAnalytics({
          ...WINDOW,
          from: "2026-09-29T00:00:00.000Z",
        });
      }),
    );
    expect(result.tokens.map((row) => row.tokens).toSorted((a, b) => a - b)).toEqual([
      10000, 30000, 50000,
    ]);
    expect(result.costs.filter((row) => row.provider === "codex")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: "reported", costUsd: 0.25 }),
        expect.objectContaining({
          source: "estimated",
          costUsd: expect.closeTo(9000e-6 + 1000e-5, 10),
        }),
      ]),
    );
    expect(result.costs.filter((row) => row.provider === "codex")).toHaveLength(2);
  });

  it("uses a reconciled Claude model split exactly once and keeps incomplete totals intact", async () => {
    const result = await runTest(
      Effect.gen(function* () {
        yield* seedCodexWithoutCost;
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
        INSERT INTO projection_thread_activities
          (activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at)
        VALUES ('split', 'thread-priced', 'split', 'info', 'turn.completed', 'done',
          '{"provider":"claudeAgent","tokenAccountingVersion":1,"totalCostUsd":2,"modelUsage":{"claude-opus-5-5":{"totalTokens":100,"costUSD":1.5},"claude-sonnet-5-5":{"totalTokens":50,"costUSD":0.5}}}',
          3, '2026-09-30T11:01:00.000Z'),
          ('partial', 'thread-priced', 'partial', 'info', 'turn.completed', 'done',
          '{"provider":"claudeAgent","tokenAccountingVersion":1,"totalCostUsd":3,"modelUsage":{"claude-opus-5-5":{"totalTokens":100,"costUSD":1},"claude-sonnet-5-5":{"totalTokens":50}}}',
          4, '2026-09-30T11:02:00.000Z')
      `;
        return yield* (yield* UsageAnalyticsQuery).getUsageAnalytics(WINDOW);
      }),
    );
    const rows = result.costs.filter((row) => row.provider === "claudeAgent");
    expect(Object.fromEntries(rows.map((row) => [row.model, row.costUsd]))).toEqual({
      "claude-opus-5-5": 1.5,
      "claude-sonnet-5-5": 0.5,
      unknown: 3,
    });
    expect(rows.reduce((sum, row) => sum + row.turns, 0)).toBe(2);
  });

  it("prices tokens of a provider that reports no cost", async () => {
    const result = await runTest(
      Effect.gen(function* () {
        yield* seedCodexWithoutCost;
        const query = yield* UsageAnalyticsQuery;
        return yield* query.getUsageAnalytics(WINDOW);
      }),
    );

    // 3,000 tokens: 2,000 cached, 300 output, 700 other input, in two quarter hours.
    const estimated = result.costs.filter((row) => row.source === "estimated");
    expect(estimated.map((row) => row.hour).toSorted()).toEqual([
      "2026-09-30T08:00:00.000Z",
      "2026-09-30T08:15:00.000Z",
    ]);
    expect(estimated.every((row) => row.provider === "codex" && row.turns === 0)).toBe(true);
    expect(estimated.reduce((sum, row) => sum + row.costUsd, 0)).toBeCloseTo(
      700e-6 + 2000e-7 + 300e-5,
      10,
    );

    expect(result.pricing).toEqual({ status: "fresh", fetchedAt: "2026-09-30T00:00:00.000Z" });
    expect(result.tokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ model: "gpt-9-mystery", unpricedTokens: 500, unsplitTokens: 0 }),
        expect.objectContaining({ model: "gpt-5-codex", unpricedTokens: 0, unsplitTokens: 0 }),
      ]),
    );
  });

  it("applies the long-prompt rate per verified request, before aggregating a quarter hour", async () => {
    const result = await runTest(
      Effect.gen(function* () {
        yield* seedCodexWithoutCost;
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
        INSERT INTO projection_thread_activities
          (activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at)
        VALUES ('short-1', 'thread-priced', 'other', 'info', 'context-window.updated', 'tokens',
          '{"provider":"codex","totalProcessedTokens":153000,"usedTokens":150000,"cumulativeUsage":{"outputTokens":300,"cachedInputTokens":2000}}',
          3, '2026-09-30T09:00:00.000Z'),
          ('short-2', 'thread-priced', 'other', 'info', 'context-window.updated', 'tokens',
          '{"provider":"codex","totalProcessedTokens":303000,"usedTokens":150000,"cumulativeUsage":{"outputTokens":300,"cachedInputTokens":2000}}',
          4, '2026-09-30T09:01:00.000Z'),
          ('long', 'thread-priced', 'other', 'info', 'context-window.updated', 'tokens',
          '{"provider":"codex","totalProcessedTokens":553000,"usedTokens":250000,"cumulativeUsage":{"outputTokens":300,"cachedInputTokens":2000}}',
          5, '2026-09-30T09:02:00.000Z')
      `;
        return yield* (yield* UsageAnalyticsQuery).getUsageAnalytics(WINDOW);
      }),
    );
    expect(result.costs.filter((row) => row.hour === "2026-09-30T09:00:00.000Z")).toMatchObject([
      { costUsd: expect.closeTo(300000e-6 + 250000 * 2e-6, 10) },
    ]);
  });

  it("prices a single-request Codex session from its recorded session usage", async () => {
    const result = await runTest(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          INSERT INTO projection_threads (
            thread_id, project_id, title, model_selection_json, runtime_mode,
            interaction_mode, env_mode, created_at, updated_at, deleted_at
          )
          VALUES ('thread-one', 'project-none', 'One', '{"provider":"codex","model":"gpt-5-codex"}',
            'full-access', 'default', 'local',
            '2026-09-30T08:00:00.000Z', '2026-09-30T09:00:00.000Z', NULL)
        `;
        // Codex leaves out the running total while it equals this request's tokens.
        yield* sql`
          INSERT INTO projection_thread_activities (
            activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at
          )
          VALUES ('one-1', 'thread-one', NULL, 'info', 'context-window.updated', 'tokens',
            '{"provider":"codex","usedTokens":1000,"cumulativeUsage":{"inputTokens":900,"outputTokens":100,"cachedInputTokens":600}}',
            1, '2026-09-30T08:10:00.000Z')
        `;
        const query = yield* UsageAnalyticsQuery;
        return yield* query.getUsageAnalytics(WINDOW);
      }),
    );
    expect(result.tokens).toEqual([
      expect.objectContaining({ tokens: 1_000, unpricedTokens: 0, unsplitTokens: 0 }),
    ]);
    expect(result.costs).toEqual([
      expect.objectContaining({
        source: "estimated",
        costUsd: expect.closeTo(300e-6 + 600e-7 + 100e-5, 10),
      }),
    ]);
  });

  it("keeps each provider's running cost total apart within a thread", async () => {
    const result = await runTest(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          INSERT INTO projection_threads (
            thread_id, project_id, title, model_selection_json, runtime_mode,
            interaction_mode, env_mode, created_at, updated_at, deleted_at
          )
          VALUES ('thread-mixed', 'project-none', 'Mixed', '{"provider":"cursor","model":"auto"}',
            'full-access', 'default', 'local',
            '2026-09-30T08:00:00.000Z', '2026-09-30T09:00:00.000Z', NULL)
        `;
        // Cursor $2, then Grok's own total $3, then Cursor $4: $2 + $3 + $2.
        yield* sql`
          INSERT INTO projection_thread_activities (
            activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at
          )
          VALUES
            ('mix-1', 'thread-mixed', 'turn-1', 'info', 'turn.completed', 'done',
              '{"provider":"cursor","state":"completed","cumulativeCostUsd":2}', 1,
              '2026-09-30T08:10:00.000Z'),
            ('mix-2', 'thread-mixed', 'turn-2', 'info', 'turn.completed', 'done',
              '{"provider":"grok","state":"completed","cumulativeCostUsd":3}', 2,
              '2026-09-30T08:20:00.000Z'),
            ('mix-3', 'thread-mixed', 'turn-3', 'info', 'turn.completed', 'done',
              '{"provider":"cursor","state":"completed","cumulativeCostUsd":4}', 3,
              '2026-09-30T08:30:00.000Z')
        `;
        const query = yield* UsageAnalyticsQuery;
        return yield* query.getUsageAnalytics(WINDOW);
      }),
    );
    expect(result.costs.reduce((sum, row) => sum + row.costUsd, 0)).toBeCloseTo(7);
    expect(result.costs.find((row) => row.provider === "grok")).toMatchObject({
      model: "unknown",
      costUsd: 3,
    });
  });

  it("leaves out Claude costs stored before per-turn accounting", async () => {
    const result = await runTest(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`
          INSERT INTO projection_threads (
            thread_id, project_id, title, model_selection_json, runtime_mode,
            interaction_mode, env_mode, created_at, updated_at, deleted_at
          )
          VALUES ('thread-claude', 'project-none', 'Claude',
            '{"provider":"claudeAgent","model":"claude-opus-5-5"}', 'full-access', 'default',
            'local', '2026-09-30T08:00:00.000Z', '2026-09-30T09:00:00.000Z', NULL)
        `;
        // The legacy result holds the process's running total (1 + 2 = 3).
        yield* sql`
          INSERT INTO projection_thread_activities (
            activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at
          )
          VALUES
            ('c-legacy', 'thread-claude', 'turn-a', 'info', 'turn.completed', 'done',
              '{"provider":"claudeAgent","state":"completed","totalCostUsd":3}', 1,
              '2026-09-30T08:10:00.000Z'),
            ('c-v1', 'thread-claude', 'turn-b', 'info', 'turn.completed', 'done',
              '{"provider":"claudeAgent","state":"completed","tokenAccountingVersion":1,"totalCostUsd":0.5}',
              2, '2026-09-30T08:20:00.000Z')
        `;
        const query = yield* UsageAnalyticsQuery;
        return yield* query.getUsageAnalytics(WINDOW);
      }),
    );
    expect(result.costs).toEqual([
      expect.objectContaining({ provider: "claudeAgent", source: "reported", costUsd: 0.5 }),
    ]);
  });
});

describe("UsageAnalyticsQuery on this Mac", () => {
  it("reconciles an earlier Codex snapshot with the later request in the same turn", async () => {
    const state = initialCodexTranscriptState();
    const timestamp = "2026-09-30T10:00:00.000Z";
    const snapshot = (total_tokens: number) => ({
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          last_token_usage: { input_tokens: 100, output_tokens: 10 },
          total_token_usage: { total_tokens },
        },
      },
    });
    const context = (turn_id: string) => ({
      type: "turn_context",
      payload: { turn_id, model: "gpt-5-codex" },
    });
    const records = [
      context("ledger"),
      snapshot(110),
      {
        type: "token_usage_record",
        payload: {
          response_id: "one",
          session_id: "session",
          model: "gpt-5-codex",
          usage: { input_tokens: 100, output_tokens: 10 },
        },
      },
      context("legacy"),
      snapshot(220),
    ]
      .map((line) => parseCodexTranscriptLine(JSON.stringify({ timestamp, ...line }), state))
      .filter((record) => record !== null);
    const result = buildTranscriptRows({
      scan: { files: [records] },
      window: WINDOW,
      prices: await PRICING.load(),
      projectRoots: [],
    });
    expect(result.tokens).toMatchObject([{ provider: "codex", tokens: 220 }]);
    expect(result.turns).toMatchObject([{ provider: "codex", turns: 2 }]);
  });

  it("counts a Claude API failure after the turn's first assistant response exactly once", async () => {
    const prompt = SESSION_FILES.scan(0);
    const first = (await prompt).files[0]!;
    const result = buildTranscriptRows({
      scan: {
        files: [
          [
            ...first,
            usage({ model: "<synthetic>", failed: true, dedupeKey: "later-error-1" }),
            usage({ model: "<synthetic>", failed: true, dedupeKey: "later-error-2" }),
          ],
        ],
      },
      window: WINDOW,
      prices: await PRICING.load(),
      projectRoots: [],
    });
    expect(result.turns).toMatchObject([
      { provider: "claudeAgent", model: "claude-sonnet-5-5", turns: 1, failedTurns: 1 },
    ]);
    expect(result.tokens).toMatchObject([{ provider: "claudeAgent", tokens: 1100 }]);
  });

  it("combines partial Claude blocks across files without billing cache writes twice", async () => {
    const first = usage({
      dedupeKey: "one",
      tokens: {
        inputTokens: 10,
        cacheReadTokens: 100,
        cacheWrite5mTokens: 50,
        cacheWrite1hTokens: 0,
        outputTokens: 1,
      },
    });
    const last = usage({
      dedupeKey: "one",
      reportedCostUsd: 0.42,
      tokens: {
        inputTokens: 10,
        cacheReadTokens: 0,
        cacheWrite5mTokens: 20,
        cacheWrite1hTokens: 30,
        outputTokens: 25,
      },
    });
    const rows = buildTranscriptRows({
      scan: { files: [[first], [last, last]] },
      window: WINDOW,
      prices: await PRICING.load(),
      projectRoots: [],
    });
    expect(rows.tokens).toMatchObject([{ tokens: 185, cacheReadTokens: 100 }]);
    expect(rows.costs).toMatchObject([{ source: "reported", costUsd: 0.42 }]);
  });

  it("retains Synara totals when a provider has no session records in the period", async () => {
    const result = await runTest(
      Effect.gen(function* () {
        yield* seed;
        const query = yield* makeUsageAnalyticsQuery({
          sessionFiles: {
            scan: async () => ({
              files: [
                [
                  usage({
                    provider: "codex",
                    timestampMs: Date.parse("2026-08-30T10:00:00.000Z"),
                  }),
                  {
                    kind: "turn",
                    provider: "codex",
                    model: "gpt-6.3-astra",
                    cwd: "",
                    dedupeKey: "t",
                    timestampMs: NOW,
                  },
                ],
              ],
            }),
          },
        });
        return yield* query.getUsageAnalytics({ ...WINDOW, scope: "mac" });
      }),
    );

    expect(result.sessionFileProviders).toEqual([]);
    expect(
      result.tokens
        .filter((row) => row.provider === "codex")
        .reduce((sum, row) => sum + row.tokens, 0),
    ).toBe(40_000);
  });

  it("reads Claude and Codex from their session files instead of Synara's rows", async () => {
    const result = await runTest(
      Effect.gen(function* () {
        yield* seed;
        const query = yield* UsageAnalyticsQuery;
        return yield* query.getUsageAnalytics({ ...WINDOW, scope: "mac" });
      }),
    );

    expect(result.scope).toBe("mac");
    expect(result.sessionFileProviders).toEqual(["claudeAgent", "codex"]);
    // Synara's own Codex rows are replaced by the session files; Cursor stays.
    expect(result.tokens.every((row) => row.origin === null)).toBe(true);
    expect(result.tokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          provider: "claudeAgent",
          projectId: "project-app",
          tokens: 1_100,
        }),
        expect.objectContaining({
          provider: "codex",
          projectId: "folder:tool",
          tokens: 1_100,
        }),
      ]),
    );
    expect(result.turns).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ provider: "claudeAgent", model: "claude-sonnet-5-5", turns: 1 }),
      ]),
    );
    const costs: Record<string, number> = {};
    for (const row of result.costs) {
      const key = `${row.provider}:${row.source}`;
      costs[key] = (costs[key] ?? 0) + row.costUsd;
    }
    // The copied response counts once.
    expect(costs["claudeAgent:reported"]).toBeCloseTo(0.4);
    expect(costs["codex:estimated"]).toBeCloseTo(1_000 * 1e-6 + 100 * 1e-5, 10);
    expect(costs["cursor:reported"]).toBeCloseTo(2);
    expect(costs["codex:reported"]).toBeUndefined();
    expect(result.projects).toEqual(
      expect.arrayContaining([{ projectId: "folder:tool", title: "tool" }]),
    );
    expect(result.tokens.filter((row) => row.projectId === "folder:tool")).toHaveLength(2);
  });
});

/** Antigravity's totals in a result. */
const agyTotals = (result: StatsGetUsageAnalyticsResult) => ({
  tokens: result.tokens
    .filter((row) => row.provider === "antigravity")
    .reduce((sum, row) => sum + row.tokens, 0),
  turns: result.turns
    .filter((row) => row.provider === "antigravity")
    .reduce((sum, row) => sum + row.turns, 0),
  estimatedUsd: result.costs
    .filter((row) => row.provider === "antigravity" && row.source === "estimated")
    .reduce((sum, row) => sum + row.costUsd, 0),
});

describe("UsageAnalyticsQuery with agy's own records", () => {
  // Two Antigravity threads report their context size. agy recorded what the first
  // one processed; the second one's conversation is not on this machine.
  const seedAntigravity = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO projection_projects (
        project_id, title, workspace_root, scripts_json, kind, created_at, updated_at, deleted_at
      )
      VALUES ('project-app', 'App', '/work/app', '{}', 'project',
        '2026-09-01T09:00:00.000Z', '2026-09-01T09:00:00.000Z', NULL)
    `;
    yield* sql`
      INSERT INTO projection_threads (
        thread_id, project_id, title, model_selection_json, runtime_mode,
        interaction_mode, env_mode, created_at, updated_at, deleted_at
      )
      VALUES
        ('thread-agy', 'project-app', 'Agy', '{"provider":"antigravity","model":"gemini-4-neon"}',
          'full-access', 'default', 'local',
          '2026-09-30T09:00:00.000Z', '2026-09-30T11:00:00.000Z', NULL),
        ('thread-agy-elsewhere', 'project-app', 'Agy elsewhere',
          '{"provider":"antigravity","model":"gemini-4-neon"}', 'full-access', 'default', 'local',
          '2026-09-30T09:00:00.000Z', '2026-09-30T11:00:00.000Z', NULL)
    `;
    yield* sql`
      INSERT INTO provider_session_runtime (
        thread_id, provider_name, adapter_key, runtime_mode, status, last_seen_at,
        resume_cursor_json, runtime_payload_json
      )
      VALUES
        ('thread-agy', 'antigravity', 'antigravity', 'full-access', 'running',
          '2026-09-30T11:00:00.000Z', '"conv-1"', NULL),
        ('thread-agy-elsewhere', 'antigravity', 'antigravity', 'full-access', 'running',
          '2026-09-30T11:00:00.000Z', '{"sessionId":"conv-elsewhere"}', NULL)
    `;
    yield* sql`
      INSERT INTO orchestration_events (
        event_id, aggregate_kind, stream_id, stream_version, event_type,
        occurred_at, actor_kind, payload_json, metadata_json
      )
      VALUES ('e-a1', 'thread', 'thread-agy', 1, 'thread.turn-start-requested',
        '2026-09-30T10:00:00.000Z', 'client',
        '{"threadId":"thread-agy","messageId":"m-a1","modelSelection":{"provider":"antigravity","model":"gemini-4-neon"}}',
        '{}')
    `;
    yield* sql`
      INSERT INTO projection_turns (
        thread_id, turn_id, pending_message_id, state, requested_at, started_at, completed_at,
        checkpoint_files_json
      )
      VALUES ('thread-agy', 'turn-a1', 'm-a1', 'completed', '2026-09-30T10:00:00.000Z',
        '2026-09-30T10:00:00.000Z', '2026-09-30T10:01:00.000Z', '[]')
    `;
    yield* sql`
      INSERT INTO projection_thread_activities (
        activity_id, thread_id, turn_id, tone, kind, summary, payload_json, sequence, created_at
      )
      VALUES
        ('a-1', 'thread-agy', 'turn-a1', 'info', 'context-window.updated', 'tokens',
          '{"provider":"antigravity","usedTokens":800}', 1, '2026-09-30T10:00:30.000Z'),
        ('a-2', 'thread-agy', 'turn-a1', 'info', 'turn.completed', 'done',
          '{"state":"completed"}', 2, '2026-09-30T10:01:00.000Z'),
        ('b-1', 'thread-agy-elsewhere', NULL, 'info', 'context-window.updated', 'tokens',
          '{"provider":"antigravity","usedTokens":500}', 1, '2026-09-30T10:30:00.000Z')
    `;
  });

  const agyTurn: TranscriptRecord = {
    kind: "turn",
    provider: "antigravity",
    timestampMs: Date.parse("2026-09-30T10:00:00.000Z"),
    model: "gemini-4-neon",
    cwd: "/work/app",
    dedupeKey: "antigravity-turn:conv-1:0:0",
  };
  const agyUsage = (timestamp: string, dedupeKey: string) =>
    usage({
      provider: "antigravity",
      timestampMs: Date.parse(timestamp),
      model: "gemini-4-neon",
      priceModel: "gemini-4-neon",
      cwd: "/work/app",
      tokens: {
        inputTokens: 1_000,
        cacheReadTokens: 4_000,
        cacheWrite5mTokens: 0,
        cacheWrite1hTokens: 0,
        outputTokens: 100,
      },
      dedupeKey,
    });
  const CONVERSATION = [
    agyTurn,
    agyUsage("2026-09-29T23:00:00.000Z", "antigravity:before"),
    agyUsage("2026-09-30T10:00:05.000Z", "antigravity:r1"),
  ];
  const AGY_COST = 1_000 * 3e-6 + 4_000 * 1.5e-7 + 100 * 1.5e-5;

  it("counts an Antigravity thread's tokens from agy's record of its conversation", async () => {
    const requested: string[] = [];
    const result = await runTest(
      Effect.gen(function* () {
        yield* seedAntigravity;
        const query = yield* makeUsageAnalyticsQuery({
          pricing: PRICING,
          sessionFiles: {
            scan: async () => ({ files: [] }),
            readAntigravityConversations: async (ids) => {
              requested.push(...ids);
              return new Map(ids.has("conv-1") ? [["conv-1", CONVERSATION]] : []);
            },
          },
        });
        return yield* query.getUsageAnalytics(WINDOW);
      }),
    );

    expect(requested.toSorted()).toEqual(["conv-1", "conv-elsewhere"]);
    expect(result.sessionFileProviders).toEqual([]);
    expect(result.unavailableProviders).toEqual([]);
    // The first thread's 800 context tokens become agy's 5,100; the second keeps its 500.
    expect(result.tokens.filter((row) => row.provider === "antigravity")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          hour: "2026-09-30T10:00:00.000Z",
          model: "gemini-4-neon",
          projectId: "project-app",
          origin: "user",
          tokens: 5_100,
          cacheReadTokens: 4_000,
        }),
      ]),
    );
    expect(agyTotals(result)).toEqual({
      tokens: 5_600,
      turns: 1,
      estimatedUsd: expect.any(Number),
    });
    expect(agyTotals(result).estimatedUsd).toBeCloseTo(AGY_COST, 10);
  });

  it("keeps context counts when the only agy request predates the window", async () => {
    const result = await runTest(
      Effect.gen(function* () {
        yield* seedAntigravity;
        const query = yield* makeUsageAnalyticsQuery({
          pricing: PRICING,
          sessionFiles: {
            scan: async () => ({ files: [] }),
            readAntigravityConversations: async () =>
              new Map([["conv-1", CONVERSATION.slice(0, 2)]]),
          },
        });
        return yield* query.getUsageAnalytics(WINDOW);
      }),
    );
    expect(agyTotals(result)).toEqual({ tokens: 1300, turns: 1, estimatedUsd: 0 });
  });

  it("keeps Synara's rows when agy has no record of the conversation", async () => {
    const result = await runTest(
      Effect.gen(function* () {
        yield* seedAntigravity;
        const query = yield* makeUsageAnalyticsQuery({
          pricing: PRICING,
          sessionFiles: {
            scan: async () => ({ files: [] }),
            readAntigravityConversations: async () => new Map(),
          },
        });
        return yield* query.getUsageAnalytics(WINDOW);
      }),
    );

    expect(agyTotals(result)).toEqual({ tokens: 1_300, turns: 1, estimatedUsd: 0 });
  });

  it.each([antigravitySessionDigest("conv-1"), null])(
    "counts an archived Antigravity conversation only once on this Mac (archive digest %s)",
    async (digest) => {
      const result = await runTest(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          yield* sql`
          INSERT INTO profile_stats_deleted_tokens
            (thread_id, created_at, provider, model, tokens, antigravity_session_digest)
          VALUES (
            'purged-thread', '2026-09-30T10:00:00.000Z', 'antigravity', 'gemini-4-neon',
            800, ${digest}
          )
        `;
          const query = yield* makeUsageAnalyticsQuery({
            pricing: PRICING,
            sessionFiles: {
              scan: async () => ({ files: [CONVERSATION], sessionIds: ["conv-1"] }),
            },
          });
          return yield* query.getUsageAnalytics({ ...WINDOW, scope: "mac" });
        }),
      );

      expect(agyTotals(result).tokens).toBe(800);
    },
  );

  it("adds agy's own sessions on this Mac to Synara's Antigravity chats", async () => {
    const terminalTurn: TranscriptRecord = {
      ...agyTurn,
      cwd: "/elsewhere/tool",
      dedupeKey: "antigravity-turn:conv-terminal:0:0",
    };
    const TERMINAL = [
      terminalTurn,
      { ...agyUsage("2026-09-30T12:00:00.000Z", "antigravity:t1"), cwd: "/elsewhere/tool" },
    ];
    const onThisMac = (
      files: ReadonlyArray<ReadonlyArray<TranscriptRecord>>,
      sessionIds: ReadonlyArray<string>,
    ) =>
      runTest(
        Effect.gen(function* () {
          yield* seedAntigravity;
          const query = yield* makeUsageAnalyticsQuery({
            pricing: PRICING,
            sessionFiles: {
              scan: async () => ({ files, sessionIds }),
              readAntigravityConversations: async (ids) =>
                new Map(
                  files.flatMap((records, index) => {
                    const id = sessionIds[index]!;
                    return ids.has(id) && records.some((record) => record.kind === "usage")
                      ? [[id, records] as const]
                      : [];
                  }),
                ),
            },
          });
          return yield* query.getUsageAnalytics({ ...WINDOW, scope: "mac" });
        }),
      );

    // conv-1 is the first chat's; the second chat's conversation is not on this Mac, so
    // it keeps Synara's 500. The terminal session adds its tokens and its prompt.
    const read = await onThisMac([CONVERSATION, TERMINAL], ["conv-1", "conv-terminal"]);
    expect(read.sessionFileProviders).toEqual(["antigravity"]);
    expect(agyTotals(read)).toEqual({
      tokens: 5_100 + 500 + 5_100,
      turns: 2,
      estimatedUsd: expect.any(Number),
    });
    expect(agyTotals(read).estimatedUsd).toBeCloseTo(2 * AGY_COST, 10);
    expect(read.tokens).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          provider: "antigravity",
          projectId: "folder:tool",
          tokens: 5_100,
        }),
        expect.objectContaining({
          provider: "antigravity",
          projectId: "project-app",
          tokens: 5_100,
        }),
      ]),
    );

    // Prompts without usage: agy's format may have changed, so only Synara's rows count.
    const unread = await onThisMac([[agyTurn], [terminalTurn]], ["conv-1", "conv-terminal"]);
    expect(unread.sessionFileProviders).toEqual([]);
    expect(agyTotals(unread)).toEqual({ tokens: 1_300, turns: 1, estimatedUsd: 0 });
  });
});
