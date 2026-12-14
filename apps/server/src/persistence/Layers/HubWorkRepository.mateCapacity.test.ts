/**
 * Mate admission capacity: a mate runs as many tasks at once as Settings → Mates → Parallel
 * tasks allows (8 by default, up to 12), shared across every mate. The rest stay queued and
 * start, in order, when a slot frees. Ordinary Hubs keep their own ceiling of 8. Each test
 * gets its own in-memory database because the mate cap counts every mate's held slots.
 */
import {
  MATE_MAX_CONCURRENT_WORKERS,
  ProjectId,
  ThreadId,
  type HubWorkRecord,
} from "@synara/contracts";
import { assert, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { HubWorkRepository } from "../Services/HubWorkRepository";
import { ProjectAgentRepository } from "../Services/ProjectAgentRepository";
import { HubWorkRepositoryLive } from "./HubWorkRepository";
import { ProjectAgentRepositoryLive } from "./ProjectAgentRepository";
import { SqlitePersistenceMemory } from "./Sqlite";

const now = "2026-12-12T10:00:00.000Z";
const freshDatabase = () =>
  Layer.mergeAll(HubWorkRepositoryLive, ProjectAgentRepositoryLive).pipe(
    Layer.provideMerge(SqlitePersistenceMemory),
  );

const work = (hub: ProjectId, index: number): HubWorkRecord => ({
  id: `${hub}:task-${index}`,
  projectId: hub,
  targetProjectId: hub,
  sourceThreadId: ThreadId.makeUnsafe(`coordinator:${hub}`),
  sourceMessageId: null,
  title: `Task ${index}`,
  workerThreadId: null,
  state: "queued",
  queueReason: "Waiting for capacity",
  resultSummary: null,
  progress: null,
  requestId: "request",
  scopeKey: "source",
  fingerprint: "plan",
  taskIndex: index,
  creationSpec: { prompt: `Task ${index}`, target: { provider: "codex", model: "gpt-5" } },
  sourceMessages: [],
  slotHeld: false,
  admittedAt: null,
  admissionCommandId: null,
  admissionMessageId: null,
  admissionPreviousState: null,
  admissionPreviousSlotHeld: false,
  revision: 0,
  createdAt: now,
  updatedAt: now,
});

const setUpHub = (
  name: string,
  options: {
    readonly mate: boolean;
    readonly maxConcurrentWorkers: number;
    readonly tasks: number;
  },
) =>
  Effect.gen(function* () {
    const hub = ProjectId.makeUnsafe(name);
    const sql = yield* SqlClient.SqlClient;
    yield* (yield* ProjectAgentRepository).saveConfig(
      {
        projectId: hub,
        coordinatorThreadId: ThreadId.makeUnsafe(`coordinator:${hub}`),
        coordinatorName: name,
        coordinatorModelSelection: { provider: "codex", model: "gpt-5" },
        limits: {
          maxConcurrentWorkers: options.maxConcurrentWorkers,
          maxNewWorkersPerTurn: 8,
          maxWorkerCreationsPerGoal: 40,
          maxAutomaticContinuationsPerGoal: 20,
          maxRepairRoundsPerTask: 2,
        },
        captureEnabled: true,
        enabled: true,
        automationId: null,
        revision: 1,
        createdAt: now,
        updatedAt: now,
        disabledAt: null,
        pausedAt: null,
        archivedAt: null,
      },
      null,
    );
    if (options.mate) {
      yield* sql`
        INSERT INTO mate_profiles
          (project_id, kind, role, mascot_shape, mascot_color, scope_json, autonomy,
           pinned_skills_json, pinned, created_at, updated_at)
        VALUES (${hub}, 'mate', 'Role', 'round', 'teal', '{}', 'auto', '[]', 0, ${now}, ${now})
      `;
    }
    const records = Array.from({ length: options.tasks }, (_, index) => work(hub, index));
    yield* (yield* HubWorkRepository).submit({
      projectId: hub,
      requestId: "request",
      scopeKey: "source",
      fingerprint: "plan",
      records,
    });
    return hub;
  });

const setParallelTasks = (maxParallelTasks: number) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const settings = JSON.stringify({
      recapMode: "request",
      controlWithoutAsking: true,
      mergeProofEnabled: false,
      maxParallelTasks,
    });
    yield* sql`
      INSERT INTO mate_settings (id, settings_json, updated_at) VALUES (1, ${settings}, ${now})
      ON CONFLICT (id) DO UPDATE SET settings_json = excluded.settings_json
    `;
  });

/** Many schedulers race for every slot at once, as concurrent queue scans would. */
const claimRace = (hubs: readonly ProjectId[], attempts: number) =>
  Effect.gen(function* () {
    const repository = yield* HubWorkRepository;
    const claims = yield* Effect.forEach(
      Array.from({ length: attempts }, (_, index) => hubs[index % hubs.length]!),
      (hub) => repository.claimNext(hub),
      { concurrency: "unbounded" },
    );
    return claims.filter((claim): claim is HubWorkRecord => claim !== null);
  });

const finish = (record: HubWorkRecord) =>
  Effect.gen(function* () {
    yield* (yield* HubWorkRepository).save({
      record: { ...record, state: "completed", slotHeld: false, revision: record.revision + 1 },
      expectedRevision: record.revision,
    });
  });

const states = (hub: ProjectId) =>
  Effect.gen(function* () {
    const records = yield* (yield* HubWorkRepository).list(hub);
    return {
      held: records.filter((record) => record.slotHeld).length,
      queued: records.filter((record) => record.state === "queued").length,
    };
  });

it.effect("starts 8 mate tasks at once by default and queues the rest without duplicates", () =>
  Effect.gen(function* () {
    const hub = yield* setUpHub("mate-default", {
      mate: true,
      maxConcurrentWorkers: MATE_MAX_CONCURRENT_WORKERS,
      tasks: 11,
    });
    const claimed = yield* claimRace([hub], 30);
    assert.equal(claimed.length, 8);
    assert.equal(new Set(claimed.map((record) => record.id)).size, 8);
    assert.deepEqual(
      claimed.map((record) => record.taskIndex).toSorted((a, b) => a - b),
      [0, 1, 2, 3, 4, 5, 6, 7],
    );
    assert.deepEqual(yield* states(hub), { held: 8, queued: 3 });

    // A freed slot admits the next task in order, and only one.
    yield* finish(claimed[0]!);
    const next = yield* claimRace([hub], 10);
    assert.deepEqual(
      next.map((record) => record.taskIndex),
      [8],
    );
    assert.deepEqual(yield* states(hub), { held: 8, queued: 2 });
  }).pipe(Effect.provide(freshDatabase())),
);

it.effect("starts up to 12 mate tasks at once when Parallel tasks is set to 12", () =>
  Effect.gen(function* () {
    yield* setParallelTasks(12);
    const hub = yield* setUpHub("mate-twelve", {
      mate: true,
      maxConcurrentWorkers: MATE_MAX_CONCURRENT_WORKERS,
      tasks: 15,
    });
    const claimed = yield* claimRace([hub], 40);
    assert.equal(claimed.length, 12);
    assert.equal(new Set(claimed.map((record) => record.id)).size, 12);
    assert.deepEqual(yield* states(hub), { held: 12, queued: 3 });

    yield* Effect.forEach(claimed.slice(0, 2), finish);
    const next = yield* claimRace([hub], 10);
    assert.deepEqual(
      next.map((record) => record.taskIndex).toSorted((a, b) => a - b),
      [12, 13],
    );
    assert.deepEqual(yield* states(hub), { held: 12, queued: 1 });
  }).pipe(Effect.provide(freshDatabase())),
);

it.effect("shares the Parallel tasks cap across every mate", () =>
  Effect.gen(function* () {
    const first = yield* setUpHub("mate-a", {
      mate: true,
      maxConcurrentWorkers: MATE_MAX_CONCURRENT_WORKERS,
      tasks: 6,
    });
    const second = yield* setUpHub("mate-b", {
      mate: true,
      maxConcurrentWorkers: MATE_MAX_CONCURRENT_WORKERS,
      tasks: 6,
    });
    const claimed = yield* claimRace([first, second], 30);
    assert.equal(claimed.length, 8);
    const held = [yield* states(first), yield* states(second)];
    assert.equal(held[0]!.held + held[1]!.held, 8);
    assert.equal(held[0]!.queued + held[1]!.queued, 4);
  }).pipe(Effect.provide(freshDatabase())),
);

it.effect("clamps a forged Parallel tasks value to the ceiling of 12", () =>
  Effect.gen(function* () {
    yield* setParallelTasks(50);
    const hub = yield* setUpHub("mate-forged", {
      mate: true,
      maxConcurrentWorkers: 50,
      tasks: 20,
    });
    assert.equal((yield* claimRace([hub], 40)).length, 12);
  }).pipe(Effect.provide(freshDatabase())),
);

it.effect("keeps a mate's own lower cap, including the legacy cap of 1 before migration", () =>
  Effect.gen(function* () {
    const hub = yield* setUpHub("mate-legacy", { mate: true, maxConcurrentWorkers: 1, tasks: 3 });
    assert.equal((yield* claimRace([hub], 10)).length, 1);
    assert.deepEqual(yield* states(hub), { held: 1, queued: 2 });
  }).pipe(Effect.provide(freshDatabase())),
);

it.effect("keeps ordinary Hubs at their ceiling of 8 and outside the mate cap", () =>
  Effect.gen(function* () {
    yield* setParallelTasks(1);
    const hub = yield* setUpHub("ordinary-hub", {
      mate: false,
      maxConcurrentWorkers: 12,
      tasks: 10,
    });
    assert.equal((yield* claimRace([hub], 20)).length, 8);
    assert.deepEqual(yield* states(hub), { held: 8, queued: 2 });
  }).pipe(Effect.provide(freshDatabase())),
);

it.effect("falls back to the default of 8 when the Mates settings row is damaged", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO mate_settings (id, settings_json, updated_at) VALUES (1, '{damaged', ${now})
    `;
    const hub = yield* setUpHub("mate-damaged-settings", {
      mate: true,
      maxConcurrentWorkers: MATE_MAX_CONCURRENT_WORKERS,
      tasks: 10,
    });
    assert.equal((yield* claimRace([hub], 20)).length, 8);
    assert.deepEqual(yield* states(hub), { held: 8, queued: 2 });
  }).pipe(Effect.provide(freshDatabase())),
);
