import { ThreadId, type SwarmRecord } from "@synara/contracts";
import { assert, it } from "@effect/vitest";
import { Effect, Layer } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { CODEX, swarmFixture, swarmTaskFixtures } from "../../swarm/swarmTestFixtures";
import { SwarmRepository } from "../Services/SwarmRepository";
import { SqlitePersistenceMemory } from "./Sqlite";
import { SwarmRepositoryLive } from "./SwarmRepository";

const withRepository = <A, E>(use: Effect.Effect<A, E, SwarmRepository | SqlClient.SqlClient>) =>
  use.pipe(Effect.provide(SwarmRepositoryLive.pipe(Layer.provideMerge(SqlitePersistenceMemory))));

const approved = (id: string, count: number, overrides: Partial<SwarmRecord> = {}) =>
  Effect.gen(function* () {
    const repository = yield* SwarmRepository;
    yield* repository.propose({
      swarm: swarmFixture(id, overrides),
      tasks: swarmTaskFixtures(id, count),
    });
    yield* repository.resolve({ swarmId: id, resolution: "approved" });
    return repository;
  });

it.effect("replays an identical proposal and refuses a changed plan under the same request", () =>
  withRepository(
    Effect.gen(function* () {
      const repository = yield* SwarmRepository;
      const plan = { swarm: swarmFixture("a"), tasks: swarmTaskFixtures("a", 2) };
      yield* repository.propose(plan);
      assert.equal((yield* repository.propose(plan)).id, "a");
      const changed = yield* repository
        .propose({ ...plan, swarm: { ...plan.swarm, fingerprint: "other" } })
        .pipe(Effect.flip);
      assert.equal(changed.code, "conflict");
      assert.lengthOf(yield* repository.tasks("a"), 2);
    }),
  ),
);

it.effect("replaces an unapproved plan in the same chat but not a running swarm", () =>
  withRepository(
    Effect.gen(function* () {
      const repository = yield* SwarmRepository;
      const threadId = ThreadId.makeUnsafe("chat");
      const propose = (id: string) =>
        repository.propose({
          swarm: swarmFixture(id, { threadId }),
          tasks: swarmTaskFixtures(id, 1),
        });
      yield* propose("first");
      yield* propose("second");
      assert.equal((yield* repository.get("first"))?.status, "dismissed");
      const late = yield* repository
        .resolve({ swarmId: "first", resolution: "approved" })
        .pipe(Effect.flip);
      assert.equal(late.code, "conflict");
      yield* repository.resolve({ swarmId: "second", resolution: "approved" });
      assert.equal((yield* propose("third").pipe(Effect.flip)).code, "conflict");
      assert.isNull(yield* repository.get("third"));
    }),
  ),
);

it.effect("refuses a plan it could not read back and stores none of it", () =>
  withRepository(
    Effect.gen(function* () {
      const repository = yield* SwarmRepository;
      const target = { ...CODEX, options: "high" } as never;
      for (const plan of [
        { swarm: swarmFixture("a", { verifierTargets: [target] }), tasks: [] },
        { swarm: swarmFixture("a"), tasks: swarmTaskFixtures("a", 1, { target }) },
      ]) {
        const refused = yield* repository.propose(plan).pipe(Effect.flip);
        assert.equal(refused.code, "invalid");
        assert.include(refused.message, "options");
        assert.isNull(yield* repository.get("a"));
      }
    }),
  ),
);

it.effect("opens a saved plan whose targets carry null options", () =>
  withRepository(
    Effect.gen(function* () {
      const repository = yield* SwarmRepository;
      const sql = yield* SqlClient.SqlClient;
      yield* repository.propose({
        swarm: swarmFixture("a", { verifierTargets: [CODEX] }),
        tasks: swarmTaskFixtures("a", 1),
      });
      yield* sql`UPDATE swarms SET record_json = json_set(record_json, '$.verifierTargets[0].options', NULL)`;
      yield* sql`UPDATE swarm_tasks SET record_json = json_set(record_json, '$.target.options', NULL)`;
      const swarm = yield* repository.resolve({ swarmId: "a", resolution: "approved" });
      assert.equal(swarm.status, "running");
      assert.lengthOf(yield* repository.tasks("a"), 1);
    }),
  ),
);

it.effect("replaces an unapproved plan it cannot read", () =>
  withRepository(
    Effect.gen(function* () {
      const repository = yield* SwarmRepository;
      const sql = yield* SqlClient.SqlClient;
      const threadId = ThreadId.makeUnsafe("chat");
      yield* repository.propose({ swarm: swarmFixture("broken", { threadId }), tasks: [] });
      yield* sql`UPDATE swarms SET record_json = json_remove(record_json, '$.title')`;
      const unreadable = yield* repository.latestForThread(threadId).pipe(Effect.flip);
      assert.equal(unreadable.message, "Could not read the saved swarm.");
      yield* repository.propose({
        swarm: swarmFixture("next", { threadId }),
        tasks: swarmTaskFixtures("next", 1),
      });
      assert.equal((yield* repository.latestForThread(threadId))?.id, "next");
      assert.deepEqual(
        yield* sql`
          SELECT status, json_extract(record_json, '$.status') AS "recordStatus",
            json_extract(record_json, '$.revision') AS revision
          FROM swarms WHERE swarm_id = 'broken'
        `,
        [{ status: "dismissed", recordStatus: "dismissed", revision: 1 }],
      );
    }),
  ),
);

it.effect("claims nothing before approval and never exceeds the approved worker limit", () =>
  withRepository(
    Effect.gen(function* () {
      const repository = yield* SwarmRepository;
      yield* repository.propose({ swarm: swarmFixture("a"), tasks: swarmTaskFixtures("a", 3) });
      assert.isNull(yield* repository.claim("a:0"));
      yield* repository.resolve({ swarmId: "a", resolution: "approved" });
      assert.equal((yield* repository.claim("a:0"))?.state, "starting");
      assert.isNull(yield* repository.claim("a:0"));
      assert.isNotNull(yield* repository.claim("a:1"));
      assert.isNull(yield* repository.claim("a:2"));
      yield* repository.updateTask("a:0", (task) => ({
        ...task,
        state: "completed",
        slotHeld: false,
      }));
      assert.isNotNull(yield* repository.claim("a:2"));
    }),
  ),
);

it.effect("shares the host-wide worker limit between swarms", () =>
  withRepository(
    Effect.gen(function* () {
      const limits = { maxConcurrentWorkers: 8, usageStopPercent: 80 };
      const repository = yield* approved("a", 6, { limits });
      yield* approved("b", 6, { limits });
      for (let index = 0; index < 6; index += 1) yield* repository.claim(`a:${index}`);
      const claimed = yield* Effect.forEach([0, 1, 2, 3], (index) =>
        repository.claim(`b:${index}`),
      );
      assert.deepEqual(
        claimed.map((task) => task !== null),
        [true, true, false, false],
      );
    }),
  ),
);

it.effect("lists only running swarms and those that still owe the chat a report", () =>
  withRepository(
    Effect.gen(function* () {
      const repository = yield* approved("a", 1);
      yield* repository.propose({ swarm: swarmFixture("b"), tasks: swarmTaskFixtures("b", 1) });
      assert.deepEqual(
        (yield* repository.listLive()).map((swarm) => swarm.id),
        ["a"],
      );
      const createdAt = "2026-12-01T11:00:00.000Z";
      yield* repository.updateSwarm("a", (swarm) => ({
        ...swarm,
        status: "completed",
        pendingWake: { kind: "finished", attempt: 0, createdAt },
      }));
      assert.lengthOf(yield* repository.listLive(), 1);
      yield* repository.updateSwarm("a", (swarm) => ({ ...swarm, pendingWake: null }));
      assert.lengthOf(yield* repository.listLive(), 0);
    }),
  ),
);

it.effect("stops a swarm and its open tasks together, keeping only slots with a chat", () =>
  withRepository(
    Effect.gen(function* () {
      const repository = yield* approved("a", 3);
      yield* repository.claim("a:0");
      yield* repository.claim("a:1");
      yield* repository.updateTask("a:0", (task) => ({
        ...task,
        state: "working",
        workerThreadId: ThreadId.makeUnsafe("worker"),
      }));
      yield* repository.stop("a");
      assert.deepEqual(
        (yield* repository.tasks("a")).map((task) => [task.state, task.slotHeld]),
        [
          ["cancelled", true],
          ["cancelled", false],
          ["cancelled", false],
        ],
      );
      assert.lengthOf(yield* repository.listLive(), 1);
      yield* repository.updateTask("a:0", (task) => ({ ...task, slotHeld: false }));
      assert.lengthOf(yield* repository.listLive(), 0);
      assert.isNull(yield* repository.claim("a:1"));
    }),
  ),
);
