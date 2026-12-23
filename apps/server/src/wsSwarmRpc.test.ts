import { ThreadId, WS_METHODS, WsRpcError } from "@synara/contracts";
import { assert, it } from "@effect/vitest";
import { Effect, Layer, Queue } from "effect";

import { SqlitePersistenceMemory } from "./persistence/Layers/Sqlite";
import { SwarmRepositoryLive } from "./persistence/Layers/SwarmRepository";
import { SwarmRepository } from "./persistence/Services/SwarmRepository";
import { swarmFixture, swarmTaskFixtures } from "./swarm/swarmTestFixtures";
import { makeSwarmRpcHandlers } from "./wsSwarmRpc";

const toRpcError = (_cause: unknown, message: string) => new WsRpcError({ message });

it.effect("stopping from the panel cancels open tasks and wakes the scheduler", () =>
  Effect.gen(function* () {
    const repository = yield* SwarmRepository;
    const handlers = makeSwarmRpcHandlers({ repository, toRpcError });
    yield* repository.propose({ swarm: swarmFixture("a"), tasks: swarmTaskFixtures("a", 2) });
    yield* handlers[WS_METHODS.swarmResolve]({ swarmId: "a", resolution: "approved" });
    yield* repository.claim("a:0");
    yield* repository.updateTask("a:0", (task) => ({
      ...task,
      state: "working",
      workerThreadId: ThreadId.makeUnsafe("worker"),
    }));
    yield* Queue.clear(repository.wake);

    const stopped = yield* handlers[WS_METHODS.swarmStop]({ swarmId: "a" });

    assert.equal(stopped.status, "stopped");
    assert.deepEqual(
      stopped.tasks.map((task) => task.state),
      ["cancelled", "cancelled"],
    );
    assert.equal(yield* Queue.size(repository.wake), 1);
    assert.deepEqual(
      (yield* repository.listLive()).map((swarm) => swarm.id),
      ["a"],
    );
  }).pipe(Effect.provide(SwarmRepositoryLive.pipe(Layer.provideMerge(SqlitePersistenceMemory)))),
);

it.effect("refuses to stop a swarm that does not exist", () =>
  Effect.gen(function* () {
    const repository = yield* SwarmRepository;
    const handlers = makeSwarmRpcHandlers({ repository, toRpcError });
    const error = yield* handlers[WS_METHODS.swarmStop]({ swarmId: "missing" }).pipe(Effect.flip);
    assert.equal(error.message, "Failed to stop the swarm");
  }).pipe(Effect.provide(SwarmRepositoryLive.pipe(Layer.provideMerge(SqlitePersistenceMemory)))),
);
