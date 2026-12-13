/**
 * Verifies that the mate parallel tasks migration moves only the old defaults: a mate's own cap
 * of 1 and a stored Parallel tasks of 3. Ordinary Hubs, explicit values, damaged JSON and every
 * other field survive, and replaying it changes nothing.
 */
import { assert, it } from "@effect/vitest";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { runMigrations } from "../Migrations.ts";
import * as NodeSqliteClient from "../NodeSqliteClient.ts";
import migration from "./157_MateParallelTasks.ts";

const at = "2026-12-12T00:00:00.000Z";
const limits = (maxConcurrentWorkers: number | string) =>
  JSON.stringify({
    maxConcurrentWorkers,
    maxNewWorkersPerTurn: 8,
    maxWorkerCreationsPerGoal: 40,
    maxAutomaticContinuationsPerGoal: 20,
    maxRepairRoundsPerTask: 2,
  });

const seed = (settingsJson: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 156 });
    const config = (projectId: string, limitsJson: string) => sql`
      INSERT INTO project_agent_configs
        (project_id, coordinator_thread_id, coordinator_name, coordinator_model_selection_json,
         limits_json, capture_enabled, enabled, revision, created_at, updated_at)
      VALUES (${projectId}, ${`coordinator:${projectId}`}, 'Hub', '{"provider":"codex","model":"m"}',
        ${limitsJson}, 1, 1, 3, ${at}, ${at})
    `;
    const mate = (projectId: string, kind: "main" | "mate") => sql`
      INSERT INTO mate_profiles
        (project_id, kind, role, mascot_shape, mascot_color, scope_json, autonomy,
         pinned_skills_json, pinned, created_at, updated_at)
      VALUES (${projectId}, ${kind}, 'Role', 'round', 'teal', '{}', 'auto', '[]', 0, ${at}, ${at})
    `;
    yield* config("mate-legacy", limits(1));
    yield* mate("mate-legacy", "main");
    yield* config("mate-explicit", limits(4));
    yield* mate("mate-explicit", "mate");
    yield* config("mate-damaged", "{not json");
    yield* mate("mate-damaged", "mate");
    yield* config("mate-text", limits("1"));
    yield* mate("mate-text", "mate");
    yield* config("hub-one", limits(1));
    yield* sql`
      INSERT INTO mate_settings (id, settings_json, updated_at) VALUES (1, ${settingsJson}, ${at})
    `;
  });

const readState = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const configs = yield* sql<{
    readonly projectId: string;
    readonly limitsJson: string;
    readonly revision: number;
    readonly updatedAt: string;
  }>`
    SELECT project_id AS "projectId", limits_json AS "limitsJson", revision, updated_at AS "updatedAt"
    FROM project_agent_configs ORDER BY project_id
  `;
  const settings = yield* sql<{ readonly settingsJson: string; readonly updatedAt: string }>`
    SELECT settings_json AS "settingsJson", updated_at AS "updatedAt" FROM mate_settings`;
  return { configs, settings };
});

it.effect("lifts only the old mate defaults and keeps every other value", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* seed(
      JSON.stringify({
        recapMode: "task",
        controlWithoutAsking: false,
        mergeProofEnabled: true,
        maxParallelTasks: 3,
      }),
    );
    const before = yield* readState;

    assert.deepEqual(yield* runMigrations({ toMigrationInclusive: 157 }), [
      [157, "MateParallelTasks"],
    ]);
    const after = yield* readState;

    const byId = new Map(after.configs.map((row) => [row.projectId, row]));
    const beforeById = new Map(before.configs.map((row) => [row.projectId, row]));
    assert.deepEqual(JSON.parse(byId.get("mate-legacy")!.limitsJson), {
      ...JSON.parse(beforeById.get("mate-legacy")!.limitsJson),
      maxConcurrentWorkers: 12,
    });
    for (const kept of ["mate-explicit", "mate-damaged", "mate-text", "hub-one"]) {
      assert.deepEqual(byId.get(kept), beforeById.get(kept), kept);
    }
    // A server-side normalization: no revision bump a stale client would trip on.
    assert.equal(byId.get("mate-legacy")!.revision, 3);
    assert.equal(byId.get("mate-legacy")!.updatedAt, at);

    assert.deepEqual(JSON.parse(after.settings[0]!.settingsJson), {
      recapMode: "task",
      controlWithoutAsking: false,
      mergeProofEnabled: true,
      maxParallelTasks: 8,
    });

    // Replaying changes nothing.
    yield* migration;
    assert.deepEqual(yield* readState, after);
    assert.deepEqual(yield* sql`PRAGMA integrity_check`, [{ integrity_check: "ok" }]);
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);

it.effect("keeps an explicit Parallel tasks value other than the old default", () =>
  Effect.gen(function* () {
    const settingsJson = JSON.stringify({
      recapMode: "request",
      controlWithoutAsking: true,
      mergeProofEnabled: false,
      maxParallelTasks: 5,
    });
    yield* seed(settingsJson);
    yield* runMigrations({ toMigrationInclusive: 157 });
    assert.equal((yield* readState).settings[0]!.settingsJson, settingsJson);
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);

it.effect("leaves damaged Mates settings for the repository's own fallback", () =>
  Effect.gen(function* () {
    yield* seed("{damaged");
    yield* runMigrations({ toMigrationInclusive: 157 });
    assert.equal((yield* readState).settings[0]!.settingsJson, "{damaged");
  }).pipe(Effect.provide(NodeSqliteClient.layerMemory())),
);
