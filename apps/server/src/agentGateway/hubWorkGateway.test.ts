import { assert, it } from "@effect/vitest";
import {
  MessageId,
  ProjectId,
  ThreadId,
  TurnId,
  type OrchestrationThread,
  type RuntimeMode,
  type SynaraCreateThreadsInput,
} from "@synara/contracts";
import { Deferred, Effect, Layer, Option } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import {
  HubWorkRepositoryError,
  HubWorkRepository,
} from "../persistence/Services/HubWorkRepository";
import { ProjectAgentRepository } from "../persistence/Services/ProjectAgentRepository";
import { HubWorkRepositoryLive } from "../persistence/Layers/HubWorkRepository";
import { ProjectAgentRepositoryLive } from "../persistence/Layers/ProjectAgentRepository";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite";
import { registerProEntitlement } from "../proEntitlementRegistry";
import type { ProjectAgentServiceShape } from "../projectAgent/Services/ProjectAgentService";
import { makeHubWorkGateway } from "./hubWorkGateway";
import { mcpToolResultError, mcpToolResultJson } from "./protocol";
import type { ToolContext } from "./toolRuntime";

const tests = it.layer(
  Layer.mergeAll(HubWorkRepositoryLive, ProjectAgentRepositoryLive).pipe(
    Layer.provideMerge(SqlitePersistenceMemory),
  ),
);
const now = "2026-10-02T10:00:00.000Z";
const turn = TurnId.makeUnsafe("human-turn");
const toolText = (result: { readonly content: readonly { readonly type: string }[] }) =>
  result.content
    .filter((entry) => entry.type === "text")
    .map((entry) => (entry as unknown as { readonly text: string }).text)
    .join("\n");
const followup = (threadId: ThreadId) => ({
  threadId,
  commandId: `${threadId}:followup`,
  messageId: `${threadId}:message`,
});
const source = {
  id: MessageId.makeUnsafe("human-message"),
  role: "user",
  text: "Keep the API compatible.\nUse the attached requirements exactly.",
  attachments: [],
  turnId: turn,
  dispatchOrigin: "user",
  createdAt: now,
  updatedAt: now,
} as const;
function harness(
  name: string,
  options?: {
    readonly maxConcurrentWorkers?: number;
    readonly mate?: boolean;
    /** Also stores a mate profile, so SQL admission applies the shared Parallel tasks cap. */
    readonly mateProfile?: boolean;
    readonly onCreateThreadStart?: () => Effect.Effect<void>;
    readonly ownerNote?: Parameters<typeof makeHubWorkGateway>[0]["ownerNote"];
  },
) {
  return Effect.gen(function* () {
    const repository = yield* HubWorkRepository;
    const projectAgentRepository = yield* ProjectAgentRepository;
    const projectId = ProjectId.makeUnsafe(name);
    const coordinator = ThreadId.makeUnsafe(`coordinator-${name}`);
    const context: ToolContext = {
      callerThreadId: coordinator,
      callerTurnId: turn,
      assertCallerTurnActive: () => Effect.void,
      callerThreadLabel: "Hub",
      callerSessionKey: "fixture",
      callerProvider: "codex",
      callerCapabilities: new Set(["thread:read", "thread:write"]),
      jsonRpcRequestId: 1,
      principal: {
        kind: "provider-session",
        sessionKey: "fixture",
        threadId: coordinator,
        provider: "codex",
        turnId: turn,
      },
    };
    yield* projectAgentRepository.saveConfig(
      {
        projectId,
        coordinatorThreadId: coordinator,
        coordinatorName: "Hub",
        coordinatorModelSelection: { provider: "codex", model: "fixture-model" },
        limits: {
          maxConcurrentWorkers: options?.maxConcurrentWorkers ?? 1,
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
    if (options?.mateProfile) {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        INSERT INTO mate_profiles
          (project_id, kind, role, mascot_shape, mascot_color, scope_json, autonomy,
           pinned_skills_json, pinned, created_at, updated_at)
        VALUES (${projectId}, 'mate', 'Role', 'round', 'teal', '{}', 'auto', '[]', 0, ${now}, ${now})
      `;
    }
    const calls: SynaraCreateThreadsInput[] = [];
    const inheritedModes: Array<RuntimeMode | undefined> = [];
    let runtimeMode: RuntimeMode = "approval-required";
    const messages = [source];
    let denyTarget = false;
    let failCreation = false;
    let cleanupPending = false;
    let failWithPendingCleanup = false;
    let brokenProject: string | null = null;
    let isRepo = true;
    type Dependencies = Parameters<typeof makeHubWorkGateway>[0];
    const dependencies = {
      repository: {
        ...repository,
        list: (id) =>
          id === brokenProject
            ? Effect.fail(
                new HubWorkRepositoryError({ code: "storage", message: "damaged work record" }),
              )
            : repository.list(id),
      },
      creationOperations: {
        getByScope: () => Effect.succeed(cleanupPending ? { status: "compensating" } : null),
      } as unknown as NonNullable<Dependencies["creationOperations"]>,
      projectAgentRepository,
      isMateProject: (id) => Effect.succeed(options?.mate === true && id === projectId),
      ...(options?.ownerNote ? { ownerNote: options.ownerNote } : {}),
      projectAgentService: {
        resolvePrincipalForThread: () =>
          Effect.succeed({ kind: "coordinator", threadId: coordinator, projectId }),
        assertCallerMayCreateThreadInProject: () =>
          denyTarget ? Effect.fail(new Error("Repository was unlinked")) : Effect.void,
        notifyWorkItemChanged: () => Effect.void,
      } as unknown as ProjectAgentServiceShape,
      snapshotQuery: {
        getThreadShellById: () => Effect.succeed(Option.some({ id: coordinator, runtimeMode })),
        getThreadDetailById: () =>
          Effect.succeed(
            Option.some({ id: coordinator, messages } as unknown as OrchestrationThread),
          ),
        getProjectShellById: () =>
          Effect.succeed(Option.some({ id: projectId, kind: "group", workspaceRoot: "/fixture" })),
      } as unknown as Dependencies["snapshotQuery"],
      attachments: {} as Dependencies["attachments"],
      serverConfig: { attachmentsDir: "/unused" } as Dependencies["serverConfig"],
      git: {
        readBranchContext: () =>
          Effect.sync(() => ({ isRepo, branch: isRepo ? "main" : null, upstreamRef: null })),
      },
      createThreads: (input, creationContext) =>
        Effect.gen(function* () {
          yield* creationContext.assertAuthority();
          calls.push(input);
          const workerIndex = calls.length;
          inheritedModes.push(
            creationContext.kind === "hub-work" ? creationContext.inheritedRuntimeMode : undefined,
          );
          if (failWithPendingCleanup) {
            cleanupPending = true;
            return mcpToolResultError("Cleanup remains pending");
          }
          if (failCreation) return mcpToolResultError("Provider preflight failed");
          if (creationContext.kind !== "hub-work")
            throw new Error("Expected durable Hub authority");
          if (options?.onCreateThreadStart && creationContext.callerThreadId === coordinator) {
            yield* options.onCreateThreadStart();
          }
          yield* creationContext.recordWorker(ThreadId.makeUnsafe(`worker-${name}-${workerIndex}`));
          return mcpToolResultJson({ threadIds: [`worker-${name}-${workerIndex}`] });
        }).pipe(Effect.catch((error) => Effect.succeed(mcpToolResultError(error.message)))),
    } satisfies Dependencies;
    const gateway = makeHubWorkGateway(dependencies);
    const input: SynaraCreateThreadsInput = {
      requestId: "first-request",
      threads: [1, 2].map((index) => ({
        prompt: `Task ${index}`,
        target: { provider: "codex", model: "fixture-model" },
      })),
    };
    return {
      gateway,
      messages,
      context,
      recreate: () => makeHubWorkGateway(dependencies),
      repository,
      projectAgentRepository,
      projectId,
      calls,
      inheritedModes,
      setRuntimeMode: (mode: RuntimeMode) => {
        runtimeMode = mode;
      },
      input,
      setRepository: (value: boolean) => {
        isRepo = value;
      },
      denyTarget: () => {
        denyTarget = true;
      },
      breakProject: (id: string) => {
        brokenProject = id;
      },
      failWithPendingCleanup: () => {
        failWithPendingCleanup = true;
      },
      setCleanupPending: (pending: boolean) => {
        cleanupPending = pending;
      },
      failCreation: () => {
        failCreation = true;
      },
    };
  });
}

tests("Hub work gateway integration", (it) => {
  it.effect("pauses Mate work during an Alto lapse and lets ordinary Hubs continue", () =>
    Effect.gen(function* () {
      let pro = false;
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          registerProEntitlement({
            current: () => ({ pro, reason: pro ? "pro" : "not-subscribed", validUntil: null }),
            refresh: async () => undefined,
            signedOut: () => undefined,
            observe: () => undefined,
          }),
        ),
        () => Effect.sync(() => registerProEntitlement(undefined)),
      );
      const mate = yield* harness("alto-mate", { mate: true });
      const hub = yield* harness("regular-hub");

      const denied = yield* mate.gateway.submit(mate.input, mate.context);
      assert.equal(denied?.isError, true);
      assert.match(toolText(denied!), /require an active Synara Alto/);
      assert.deepEqual(yield* mate.repository.list(mate.projectId), []);

      pro = true;
      assert.equal((yield* mate.gateway.submit(mate.input, mate.context))?.isError, undefined);
      assert.equal((yield* hub.gateway.submit(hub.input, hub.context))?.isError, undefined);
      assert.equal((yield* mate.gateway.service.claimNext(mate.projectId))?.state, "starting");
      pro = false;
      yield* mate.gateway.tick;
      assert.deepEqual(
        (yield* mate.repository.list(mate.projectId)).map((record) => record.state),
        ["starting", "queued"],
      );
      assert.equal((yield* hub.repository.list(hub.projectId))[0]?.state, "working");

      pro = true;
      yield* mate.gateway.tick;
      const mateWorker = (yield* mate.repository.list(mate.projectId))[0]!;
      const hubWorker = (yield* hub.repository.list(hub.projectId))[0]!;
      assert.equal(mateWorker.state, "working");
      const mateTurn = followup(mateWorker.workerThreadId!);
      yield* mate.gateway.service.setState({ workItemId: mateWorker.id, state: "completed" });
      yield* hub.gateway.service.setState({ workItemId: hubWorker.id, state: "completed" });

      pro = false;
      const deniedFollowup = yield* Effect.flip(mate.gateway.service.admitFollowup(mateTurn));
      assert.match(deniedFollowup.message, /require an active Synara Alto/);
      assert.equal((yield* mate.repository.get(mateWorker.id))?.state, "completed");
      assert.equal(
        (yield* hub.gateway.service.admitFollowup(followup(hubWorker.workerThreadId!)))?.state,
        "starting",
      );

      pro = true;
      assert.equal((yield* mate.gateway.service.admitFollowup(mateTurn))?.state, "starting");
      pro = false;
      // The same admission may finish dispatching after a lapse without taking a second slot.
      assert.equal(
        (yield* mate.gateway.service.admitFollowup(mateTurn))?.admissionCommandId,
        mateTurn.commandId,
      );
    }),
  );

  it.effect("tells SynMate who owns the projects of the tasks it started, once", () =>
    Effect.gen(function* () {
      yield* Effect.acquireRelease(
        Effect.sync(() =>
          registerProEntitlement({
            current: () => ({ pro: true, reason: "pro", validUntil: null }),
            refresh: async () => undefined,
            signedOut: () => undefined,
            observe: () => undefined,
          }),
        ),
        () => Effect.sync(() => registerProEntitlement(undefined)),
      );
      const asked: Array<readonly string[]> = [];
      const mate = yield* harness("owner-note", {
        mate: true,
        ownerNote: ({ projectIds }) =>
          Effect.sync(() => {
            asked.push(projectIds);
            return "Frontend owns app. Hand such work to that mate.";
          }),
      });
      const first = yield* mate.gateway.submit(mate.input, mate.context);
      assert.equal(first?.isError, undefined);
      assert.match(toolText(first!), /"note": "Frontend owns app\. Hand such work to that mate\."/);
      assert.deepEqual(asked, [[mate.projectId]]);
      // A replay started nothing new: no hint again.
      const replay = yield* mate.gateway.submit(mate.input, mate.context);
      assert.notMatch(toolText(replay!), /"note"/);
      assert.equal(asked.length, 1);
      // An ordinary Hub never asks.
      const hub = yield* harness("owner-note-hub", { ownerNote: () => Effect.succeed("never") });
      assert.notMatch(toolText((yield* hub.gateway.submit(hub.input, hub.context))!), /"note"/);
      // Leave no queued work behind for the next test's scan.
      for (const h of [mate, hub]) {
        for (const record of yield* h.repository.list(h.projectId)) {
          yield* h.gateway.service.cancel({ workItemId: record.id }, { kind: "user" });
        }
      }
    }),
  );

  for (const count of [1, 2]) {
    it.effect(
      `snapshots Auto approval for ${count === 1 ? "single" : "batch and queued"} work`,
      () =>
        Effect.gen(function* () {
          const h = yield* harness(`approval-inheritance-${count}`);
          h.setRuntimeMode("auto");
          const result = yield* h.gateway.submit(
            { ...h.input, threads: h.input.threads.slice(0, count) },
            h.context,
          );
          assert.notEqual(result?.isError, true);
          const records = yield* h.repository.list(h.projectId);
          assert.equal(records.length, count);
          for (const record of records) {
            assert.equal(record.creationSpec.inheritedRuntimeMode, "auto");
            assert.equal(record.creationSpec.runtimeMode, undefined);
          }
          h.setRuntimeMode("full-access");
          yield* h.recreate().tick;
          assert.deepEqual(h.inheritedModes, ["auto"]);
          if (count === 2) {
            const first = (yield* h.repository.list(h.projectId)).find(
              (record) => record.workerThreadId !== null,
            )!;
            yield* h.gateway.service.setState({ workItemId: first.id, state: "completed" });
            yield* h.recreate().tick;
            assert.deepEqual(h.inheritedModes, ["auto", "auto"]);
          }
        }),
    );
  }

  it.effect(
    "rejects a non-Git worktree before binding the source and accepts a corrected plan in the same turn",
    () =>
      Effect.gen(function* () {
        const h = yield* harness("non-git-worktree");
        h.setRepository(false);
        const invalid = {
          ...h.input,
          threads: [{ ...h.input.threads[0]!, environment: "worktree" as const }],
        };
        const result = yield* h.gateway.submit(invalid, h.context);
        assert.equal(result?.isError, true);
        assert.deepEqual(yield* h.repository.list(h.projectId), []);
        assert.deepEqual(h.calls, []);
        const corrected = yield* h.gateway.submit(
          { ...invalid, threads: [{ ...invalid.threads[0]!, environment: "local" }] },
          h.context,
        );
        assert.notEqual(corrected?.isError, true);
        yield* h.gateway.tick;
        assert.equal(h.calls.length, 1);
        assert.equal(h.calls[0]!.threads[0]!.environment, "local");
      }),
  );

  it.effect("preserves an explicit approval mode instead of inheriting Auto", () =>
    Effect.gen(function* () {
      const h = yield* harness("explicit-approval");
      h.setRuntimeMode("auto");
      yield* h.gateway.submit(
        { ...h.input, threads: [{ ...h.input.threads[0]!, runtimeMode: "approval-required" }] },
        h.context,
      );
      yield* h.gateway.tick;
      assert.equal(h.calls[0]!.threads[0]!.runtimeMode, "approval-required");
      assert.equal(h.inheritedModes[0], undefined);
    }),
  );

  it.effect(
    "queues above capacity, forwards canonical source, and replays across coordinator turns",
    () =>
      Effect.gen(function* () {
        const h = yield* harness("queue-integration");
        const accepted = yield* h.gateway.submit(h.input, h.context);
        assert.equal(accepted?.isError, undefined);
        yield* h.gateway.tick;
        assert.equal(h.calls.length, 1);
        assert.include(h.calls[0]!.threads[0]!.prompt, JSON.stringify(source.text));
        assert.include(h.calls[0]!.threads[0]!.prompt, "human-message");
        assert.equal(
          (yield* h.repository.list(h.projectId)).filter((record) => record.state === "queued")
            .length,
          1,
        );
        const replay = yield* h.recreate().submit(
          {
            ...h.input,
            requestId: "different-wake-id",
            threads: h.input.threads.map((spec) => ({ ...spec, contextMessageIds: [source.id] })),
          },
          { ...h.context, callerTurnId: "another-turn" },
        );
        assert.equal(replay?.isError, undefined);
        yield* h.gateway.tick;
        assert.equal(h.calls.length, 1);
        const first = (yield* h.repository.list(h.projectId))[0]!;
        yield* h.gateway.service.setState({ workItemId: first.id, state: "completed" });
        yield* h.gateway.tick;
        assert.equal(h.calls.length, 2);
      }),
  );

  it.effect(
    "resumes an admitted task after gateway reconstruction and releases failed starts",
    () =>
      Effect.gen(function* () {
        const h = yield* harness("restart-integration");
        yield* h.gateway.submit(h.input, h.context);
        const starting = yield* h.gateway.service.claimNext(h.projectId);
        assert.equal(starting?.state, "starting");
        h.failCreation();
        yield* h.recreate().tick;
        const records = yield* h.repository.list(h.projectId);
        assert.equal(
          records.every((record) => record.state === "failed" && !record.slotHeld),
          true,
        );
        assert.equal(h.calls.length, 2);
        yield* h.recreate().tick;
        assert.equal(h.calls.length, 2);
      }),
  );

  it.effect("continues admitting other Hubs when one Hub cannot be reconciled", () =>
    Effect.gen(function* () {
      const broken = yield* harness("aaa-broken");
      const healthy = yield* harness("zzz-healthy");
      yield* healthy.gateway.submit(healthy.input, healthy.context);
      healthy.breakProject(broken.projectId);
      yield* healthy.gateway.tick;
      assert.equal(healthy.calls.length, 1);
      assert.equal((yield* healthy.repository.list(healthy.projectId))[0]?.state, "working");
    }),
  );

  it.effect("does not release capacity when a failed creation leaves cleanup pending", () =>
    Effect.gen(function* () {
      const h = yield* harness("failed-cleanup-capacity");
      yield* h.gateway.submit(h.input, h.context);
      h.failWithPendingCleanup();
      yield* h.gateway.tick;
      const records = yield* h.repository.list(h.projectId);
      assert.equal(records[0]?.slotHeld, true);
      assert.equal(records[1]?.state, "queued");
      assert.equal(h.calls.length, 1);
      yield* h.recreate().tick;
      assert.equal(h.calls.length, 1);
    }),
  );

  it.effect(
    "holds capacity through incomplete compensation and releases only after durable cleanup",
    () =>
      Effect.gen(function* () {
        const h = yield* harness("pending-compensation");
        yield* h.gateway.submit(h.input, h.context);
        yield* h.gateway.service.claimNext(h.projectId);
        h.failCreation();
        h.setCleanupPending(true);
        yield* h.recreate().tick;
        const pending = yield* h.repository.list(h.projectId);
        assert.equal(pending[0]?.slotHeld, true);
        assert.equal(pending[1]?.state, "queued");
        assert.equal(h.calls.length, 0);
        h.setCleanupPending(false);
        yield* h.recreate().tick;
        assert.equal(
          (yield* h.repository.list(h.projectId)).every(
            (item) => item.state === "failed" && !item.slotHeld,
          ),
          true,
        );
      }),
  );

  it.effect("rechecks target authority before a queued task can dispatch", () =>
    Effect.gen(function* () {
      const h = yield* harness("target-revocation");
      yield* h.gateway.submit(h.input, h.context);
      h.denyTarget();
      yield* h.gateway.tick;
      assert.equal(h.calls.length, 0);
      assert.equal(
        (yield* h.repository.list(h.projectId)).every((record) => record.state === "failed"),
        true,
      );
    }),
  );
  it.effect(
    "creates one worker per task key across a retry and a restart, and adds new keys without forking",
    () =>
      Effect.gen(function* () {
        const h = yield* harness("keyed-workers");
        const keyed = {
          requestId: "keyed-request",
          threads: [
            {
              prompt: "Task 1",
              taskKey: "First-Task",
              routingReason: "Two independent fixes",
              target: { provider: "codex" as const, model: "fixture-model" },
            },
            {
              prompt: "Task 2",
              taskKey: "second-task",
              target: { provider: "codex" as const, model: "fixture-model" },
            },
          ],
        };
        const accepted = yield* h.gateway.submit(keyed, h.context);
        assert.equal(accepted?.isError, undefined);
        yield* h.gateway.tick;
        // One worker slot: the first task starts, the second stays queued.
        assert.equal(h.calls.length, 1);
        const records = yield* h.repository.list(h.projectId);
        assert.deepEqual(
          records.map((record) => record.taskKey),
          ["first-task", "second-task"],
        );
        assert.equal(records[0]!.routingReason, "Two independent fixes");

        // A retry of the same plan in a new wake, and again after a restart. The
        // retry cites the original message explicitly, as a later wake must.
        const retryInput = {
          requestId: "keyed-retry",
          threads: keyed.threads.map((thread) => ({
            ...thread,
            contextMessageIds: [source.id],
          })),
        };
        const retry = yield* h.recreate().submit(retryInput, {
          ...h.context,
          callerTurnId: "retry-turn",
        });
        assert.equal(retry?.isError, undefined);
        assert.equal(JSON.parse(toolText(retry!)).replayed, true);
        yield* h.recreate().tick;
        assert.equal(h.calls.length, 1);
        assert.equal(h.calls[0]!.threads[0]!.taskKey, "first-task");
        yield* h.recreate().tick;
        assert.equal(h.calls.length, 1);

        // A new key from the same original message adds a task instead of
        // reworking the frozen one.
        const extended = yield* h.recreate().submit(
          {
            ...retryInput,
            requestId: "keyed-extended",
            threads: [...retryInput.threads, { ...retryInput.threads[0]!, taskKey: "third-task" }],
          },
          { ...h.context, callerTurnId: "extended-turn" },
        );
        assert.equal(extended?.isError, undefined);
        yield* h.recreate().tick;
        // The frozen second task was admitted once the first one finished earlier.
        assert.equal((yield* h.repository.list(h.projectId)).length, 3);
      }),
  );

  it.effect("refuses a forged citation without creating any Hub work", () =>
    Effect.gen(function* () {
      const h = yield* harness("forged-citation");
      const forged = yield* h.gateway.submit(
        {
          ...h.input,
          threads: [
            {
              ...h.input.threads[0]!,
              contextMessageIds: [MessageId.makeUnsafe("human-message-the-user-never-sent")],
            },
          ],
        },
        h.context,
      );
      assert.equal(forged?.isError, true);
      assert.notInclude(toolText(forged!), source.text);
      assert.equal((yield* h.repository.list(h.projectId)).length, 0);
      yield* h.gateway.tick;
      assert.equal(h.calls.length, 0);
    }),
  );

  it.effect("keeps explicit old sources separate from implicit current sources in one batch", () =>
    Effect.gen(function* () {
      const h = yield* harness("mixed-context");
      const older = {
        ...source,
        id: MessageId.makeUnsafe("older-message"),
        turnId: TurnId.makeUnsafe("older-turn"),
      };
      h.messages.unshift(older);
      const input = {
        ...h.input,
        threads: [{ ...h.input.threads[0]!, contextMessageIds: [older.id] }, h.input.threads[1]!],
      };
      const accepted = yield* h.gateway.submit(input, h.context);
      assert.equal(accepted?.isError, undefined);
      const records = yield* h.repository.list(h.projectId);
      assert.deepEqual(
        records.map((record) => record.sourceMessages.map((message) => message.messageId)),
        [[older.id], [source.id]],
      );
    }),
  );

  it.effect("dispatches available worker slots concurrently in one wave", () =>
    Effect.gen(function* () {
      let inFlight = 0;
      let peakInFlight = 0;
      const allStarted = yield* Deferred.make<void>();
      const h = yield* harness("parallel-wave", {
        maxConcurrentWorkers: 4,
        onCreateThreadStart: () =>
          Effect.gen(function* () {
            inFlight += 1;
            peakInFlight = Math.max(peakInFlight, inFlight);
            if (inFlight === 4) {
              yield* Deferred.succeed(allStarted, undefined);
            }
            yield* Deferred.await(allStarted);
            inFlight -= 1;
          }),
      });
      const accepted = yield* h.gateway.submit(
        {
          requestId: "parallel-wave-req",
          threads: [1, 2, 3, 4].map((index) => ({
            prompt: `Parallel task ${index}`,
            target: { provider: "codex" as const, model: "fixture-model" },
          })),
        },
        h.context,
      );
      assert.equal(accepted?.isError, undefined);
      yield* h.gateway.tick;
      assert.equal(peakInFlight, 4);
      const records = yield* h.repository.list(h.projectId);
      assert.equal(records.filter((record) => record.state === "working").length, 4);
    }),
  );

  it.effect(
    "runs 12 mate tasks at once, queues the rest, and refills a freed slot without duplicates",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            registerProEntitlement({
              current: () => ({ pro: true, reason: "pro", validUntil: null }),
              refresh: async () => undefined,
              signedOut: () => undefined,
              observe: () => undefined,
            }),
          ),
          () => Effect.sync(() => registerProEntitlement(undefined)),
        );
        yield* Effect.acquireRelease(
          sql`
            INSERT INTO mate_settings (id, settings_json, updated_at)
            VALUES (1, '{"recapMode":"request","controlWithoutAsking":true,"mergeProofEnabled":false,"maxParallelTasks":12}', ${now})
          `,
          () => sql`DELETE FROM mate_settings WHERE id = 1`.pipe(Effect.orDie),
        );
        const started: string[] = [];
        const h = yield* harness("mate-parallel-12", {
          mate: true,
          mateProfile: true,
          maxConcurrentWorkers: 12,
          onCreateThreadStart: () => Effect.sync(() => started.push("start")),
        });
        // Creations per call stay capped at 8, so a 14-task plan arrives as two calls.
        const plan = (requestId: string, from: number, count: number) =>
          h.gateway.submit(
            {
              requestId,
              threads: Array.from({ length: count }, (_, index) => ({
                prompt: `Independent task ${from + index}`,
                taskKey: `independent-${from + index}`,
                target: { provider: "codex" as const, model: "fixture-model" },
                environment: "worktree" as const,
              })),
            },
            h.context,
          );
        // A retried call races its original: the frozen plan admits each task once.
        const submitted = yield* Effect.all(
          [plan("mate-plan-a", 0, 8), plan("mate-plan-a", 0, 8), plan("mate-plan-b", 8, 6)],
          { concurrency: "unbounded" },
        );
        for (const accepted of submitted) {
          assert.equal(accepted?.isError, undefined, toolText(accepted!));
        }
        assert.equal((yield* h.repository.list(h.projectId)).length, 14);

        // One scan starts every free slot in the same wave.
        yield* h.gateway.tick;
        const running = (yield* h.repository.list(h.projectId)).filter(
          (record) => record.state === "working" && record.slotHeld,
        );
        assert.equal(running.length, 12);
        assert.equal(new Set(running.map((record) => record.workerThreadId)).size, 12);
        assert.equal(started.length, 12);
        assert.equal(
          (yield* h.repository.list(h.projectId)).filter((record) => record.state === "queued")
            .length,
          2,
        );

        // A finished task frees exactly one slot for the next queued task, even while a replay
        // of the second call lands during the scan.
        yield* h.gateway.service.setState({ workItemId: running[0]!.id, state: "completed" });
        yield* Effect.all([h.gateway.tick, plan("mate-plan-b", 8, 6)], {
          concurrency: 2,
          discard: true,
        });
        const after = yield* h.repository.list(h.projectId);
        assert.equal(after.length, 14);
        assert.equal(after.filter((record) => record.state === "working").length, 12);
        assert.equal(after.filter((record) => record.state === "queued").length, 1);
        assert.equal(started.length, 13);

        // Leave nothing queued or held for the next test's scan.
        for (const record of after) {
          if (record.state === "working") {
            yield* h.gateway.service.setState({ workItemId: record.id, state: "completed" });
          } else if (record.state === "queued") {
            yield* h.gateway.service.cancel({ workItemId: record.id }, { kind: "user" });
          }
        }
      }),
  );
});
