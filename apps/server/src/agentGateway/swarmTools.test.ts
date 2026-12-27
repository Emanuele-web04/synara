import {
  type ModelSelection,
  type OrchestrationThreadShell,
  ProjectId,
  type SwarmRecord,
  swarmView,
  ThreadId,
} from "@synara/contracts";
import { assert, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";

import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import { SwarmRepositoryLive } from "../persistence/Layers/SwarmRepository.ts";
import { SwarmRepository } from "../persistence/Services/SwarmRepository.ts";
import { CLAUDE, CODEX } from "../swarm/swarmTestFixtures.ts";
import { makeSwarmTools } from "./swarmTools.ts";
import type { ToolContext } from "./toolRuntime.ts";

const CHAT = "chat";
const contextFor = (threadId: string): ToolContext => ({
  principal: {
    kind: "provider-session",
    sessionKey: "session",
    threadId,
    provider: "claudeAgent",
    turnId: "turn",
  },
  callerThreadId: threadId,
  callerThreadLabel: null,
  callerSessionKey: "session",
  callerProvider: "claudeAgent",
  callerCapabilities: new Set(["thread:read", "thread:write"]),
  callerTurnId: "turn",
  assertCallerTurnActive: () => Effect.void,
  jsonRpcRequestId: 1,
});

const plan = (overrides: Record<string, unknown> = {}) => ({
  requestId: "plan-1",
  title: "Migrate routes",
  objective: "Move every route to v2",
  tasks: [
    { key: "users", title: "Users", prompt: "Migrate users" },
    { key: "teams", title: "Teams", team: "Move", prompt: "Migrate teams", target: CODEX },
  ],
  ...overrides,
});

const makeHarness = Effect.fn(function* (
  options: {
    readonly principal?: string;
    readonly projectKind?: string;
    readonly turnStartedBy?: "user" | "agent";
  } = {},
) {
  const repository = yield* SwarmRepository;
  const surfaced: SwarmRecord[] = [];
  const tools = makeSwarmTools({
    repository,
    runtime: {
      stop: (swarmId) =>
        repository.updateSwarm(swarmId, (swarm) => ({ ...swarm, status: "stopped" })),
      unmeteredProviders: () => Effect.succeed([]),
    },
    snapshotQuery: {
      getProjectShellById: () =>
        Effect.succeed(Option.some({ kind: options.projectKind ?? "project" } as never)),
    },
    projectAgentService: {
      resolvePrincipalForThread: () =>
        Effect.succeed({ kind: options.principal ?? "unmanaged" } as never),
    },
    requireThreadShell: (threadId) =>
      Effect.succeed({
        id: ThreadId.makeUnsafe(threadId),
        projectId: ProjectId.makeUnsafe("project"),
        runtimeMode: "approval-required",
        modelSelection: CLAUDE as ModelSelection,
        latestUserMessageAt: "2026-12-01T10:05:00.000Z",
        latestHumanMessageAt:
          options.turnStartedBy === "agent"
            ? "2026-12-01T10:00:00.000Z"
            : "2026-12-01T10:05:00.000Z",
        latestTurn: { requestedAt: "2026-12-01T10:05:00.000Z" },
      } as unknown as OrchestrationThreadShell),
    resolveTarget: ({ target }) => Effect.succeed(target),
    surface: (swarm) => Effect.sync(() => void surfaced.push(swarm)),
  });
  const call = (name: string, args: Record<string, unknown>, threadId = CHAT) =>
    tools
      .find((tool) => tool.definition.name === name)!
      .handler(args, contextFor(threadId))
      .pipe(
        Effect.map((result) => ({
          isError: result.isError === true,
          text: JSON.stringify(result.content),
        })),
      );
  return { repository, surfaced, call };
});

const isolated = <A, E>(use: Effect.Effect<A, E, SwarmRepository>) =>
  use.pipe(Effect.provide(SwarmRepositoryLive.pipe(Layer.provideMerge(SqlitePersistenceMemory))));

it.effect("proposing records an unapproved plan and gives the agent no way to approve it", () =>
  isolated(
    Effect.gen(function* () {
      const { repository, surfaced, call } = yield* makeHarness();
      const result = yield* call("synara_swarm_propose", plan());
      assert.isFalse(result.isError, result.text);
      const swarm = (yield* repository.latestForThread(ThreadId.makeUnsafe(CHAT)))!;
      assert.equal(swarm.status, "proposed");
      assert.deepEqual(swarm.limits, { maxConcurrentWorkers: 4, usageStopPercent: 80 });
      assert.deepEqual(
        (yield* repository.tasks(swarm.id)).map((task) => task.target.provider),
        ["claudeAgent", "codex"],
      );
      assert.deepEqual(
        swarmView(swarm, yield* repository.tasks(swarm.id)).tasks.map((task) => task.team),
        [undefined, "Move"],
      );
      assert.lengthOf(surfaced, 1);

      const resumed = yield* call("synara_swarm_control", { action: "resume" });
      assert.isTrue(resumed.isError);
      assert.equal((yield* repository.get(swarm.id))?.status, "proposed");
    }),
  ),
);

it.effect("accepts targets whose optional fields are null", () =>
  isolated(
    Effect.gen(function* () {
      const { repository, call } = yield* makeHarness();
      const omitted = { instanceId: null, options: null };
      const [first] = plan().tasks;
      const proposal = plan({
        tasks: [{ ...first, target: { ...CODEX, ...omitted } }],
        verifierTargets: [{ ...CLAUDE, ...omitted }],
      });
      const result = yield* call("synara_swarm_propose", proposal);
      assert.isFalse(result.isError, result.text);
      const swarm = (yield* repository.latestForThread(ThreadId.makeUnsafe(CHAT)))!;
      const [task] = yield* repository.tasks(swarm.id);
      assert.deepEqual(
        [task!.target, ...swarm.verifierTargets],
        [
          { ...CODEX, instanceId: "codex" },
          { ...CLAUDE, instanceId: "claudeAgent" },
        ],
      );
      const next = yield* call("synara_swarm_propose", { ...proposal, requestId: "plan-2" });
      assert.isFalse(next.isError, next.text);
    }),
  ),
);

it.effect("probes the first tasks by default only when the plan is large", () =>
  isolated(
    Effect.gen(function* () {
      const { repository, call } = yield* makeHarness();
      const tasks = (count: number) =>
        Array.from({ length: count }, (_, index) => ({
          key: `t${index}`,
          title: `T${index}`,
          prompt: "Do it",
        }));
      const probes = Effect.gen(function* () {
        const swarm = (yield* repository.latestForThread(ThreadId.makeUnsafe(CHAT)))!;
        return (yield* repository.tasks(swarm.id)).map((task) => task.probe).filter(Boolean).length;
      });
      yield* call("synara_swarm_propose", plan({ requestId: "small", tasks: tasks(5) }));
      assert.equal(yield* probes, 0);
      yield* call("synara_swarm_propose", plan({ requestId: "large", tasks: tasks(6) }));
      assert.equal(yield* probes, 3);
    }),
  ),
);

for (const [name, overrides, expected] of [
  ["duplicate task keys", { tasks: [plan().tasks[0], plan().tasks[0]] }, "distinct key"],
  ["more workers than allowed", { maxConcurrentWorkers: 9 }, "8"],
  ["a target without a model", { verifierTargets: [{ provider: "codex" }] }, "model"],
  ["a verifier from the worker's own provider", { verifierTargets: [CODEX] }, "different provider"],
] as const) {
  it.effect(`refuses ${name}`, () =>
    isolated(
      Effect.gen(function* () {
        const { repository, call } = yield* makeHarness();
        const result = yield* call("synara_swarm_propose", plan(overrides));
        assert.isTrue(result.isError);
        assert.include(result.text, expected);
        assert.isNull(yield* repository.latestForThread(ThreadId.makeUnsafe(CHAT)));
      }),
    ),
  );
}

for (const options of [{ principal: "coordinator" }, { projectKind: "chat" }]) {
  it.effect(`refuses a swarm from ${JSON.stringify(options)}`, () =>
    isolated(
      Effect.gen(function* () {
        const { call } = yield* makeHarness(options);
        assert.isTrue((yield* call("synara_swarm_propose", plan())).isError);
      }),
    ),
  );
}

it.effect("lets a worker report only its own open task and start no nested swarm", () =>
  isolated(
    Effect.gen(function* () {
      const { repository, call } = yield* makeHarness();
      yield* call("synara_swarm_propose", plan());
      const swarm = (yield* repository.latestForThread(ThreadId.makeUnsafe(CHAT)))!;
      const taskId = `${swarm.id}:0`;
      yield* repository.updateTask(taskId, (task) => ({
        ...task,
        state: "working",
        workerThreadId: ThreadId.makeUnsafe("worker"),
      }));

      assert.isTrue((yield* call("synara_swarm_propose", plan(), "worker")).isError);
      const report = { outcome: "passed", summary: "Done" };
      assert.isTrue((yield* call("synara_swarm_report", report, "stranger")).isError);
      assert.isFalse((yield* call("synara_swarm_report", report, "worker")).isError);
      assert.deepEqual((yield* repository.getTask(taskId))?.workerReport, report);

      yield* repository.updateTask(taskId, (task) => ({ ...task, state: "completed" }));
      assert.isTrue((yield* call("synara_swarm_report", report, "worker")).isError);
    }),
  ),
);

it.effect("keeps a swarm private to the chat that proposed it", () =>
  isolated(
    Effect.gen(function* () {
      const { repository, call } = yield* makeHarness();
      yield* call("synara_swarm_propose", plan());
      const { id: swarmId } = (yield* repository.latestForThread(ThreadId.makeUnsafe(CHAT)))!;
      assert.isTrue((yield* call("synara_swarm_status", { swarmId }, "other")).isError);
      const stop = { swarmId, action: "stop" };
      assert.isTrue((yield* call("synara_swarm_control", stop, "other")).isError);
      assert.equal((yield* repository.get(swarmId))?.status, "proposed");
    }),
  ),
);

for (const [turnStartedBy, status] of [
  ["user", "running"],
  ["agent", "paused"],
] as const) {
  it.effect(
    `leaves a paused swarm ${status} when resumed in a turn the ${turnStartedBy} started`,
    () =>
      isolated(
        Effect.gen(function* () {
          const { repository, call } = yield* makeHarness({ turnStartedBy });
          yield* call("synara_swarm_propose", plan());
          const { id: swarmId } = (yield* repository.latestForThread(ThreadId.makeUnsafe(CHAT)))!;
          yield* repository.updateSwarm(swarmId, (swarm) => ({ ...swarm, status: "paused" }));
          const resumed = yield* call("synara_swarm_control", { swarmId, action: "resume" });
          assert.equal(resumed.isError, status === "paused");
          assert.equal((yield* repository.get(swarmId))?.status, status);
        }),
      ),
  );
}
