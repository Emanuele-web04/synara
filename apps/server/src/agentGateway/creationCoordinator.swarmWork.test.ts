import { assert, it } from "@effect/vitest";
import {
  type OrchestrationCommand,
  type OrchestrationThreadShell,
  ProjectId,
  ThreadId,
} from "@synara/contracts";
import { Effect, Layer, Option } from "effect";

import type { ServerConfigShape } from "../config.ts";
import type { GitCoreShape } from "../git/Services/GitCore.ts";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import type { ProviderDiscoveryServiceShape } from "../provider/Services/ProviderDiscoveryService.ts";
import { makeCreateThreadsHandler } from "./creationCoordinator.ts";
import { AgentGatewayOperationRepositoryLive } from "./Layers/AgentGatewayOperationRepository.ts";
import { AgentGatewayOperationRepository } from "./Services/AgentGatewayOperationRepository.ts";

const NOW = "2026-12-01T10:00:00.000Z";
const PROJECT_ID = ProjectId.makeUnsafe("swarm-project");
const CHAT_ID = ThreadId.makeUnsafe("swarm-chat");
const TARGET = { provider: "codex", model: "gpt-5.5" } as const;

const layer = it.layer(
  AgentGatewayOperationRepositoryLive.pipe(Layer.provideMerge(SqlitePersistenceMemory)),
);

const create = (workItemId: string, sourceCheckout: string | undefined) =>
  Effect.gen(function* () {
    const operationRepository = yield* AgentGatewayOperationRepository;
    const commands: OrchestrationCommand[] = [];
    const heads: string[] = [];
    const seeds: Array<{ newBranch?: string; copyChangesFrom?: string }> = [];
    const recorded: Array<{ threadId: ThreadId; baseRef: string | null }> = [];
    const git = {
      execute: (input: { readonly cwd: string; readonly args: readonly string[] }) =>
        Effect.sync(() => {
          if (input.args[0] === "rev-parse") heads.push(input.cwd);
          return { code: 0, stdout: `commit-of-${input.cwd}`, stderr: "" };
        }),
      withMutation: <A, E>(_cwd: string, use: Effect.Effect<A, E>) => use,
      createDetachedWorktree: (input: { readonly path: string; readonly newBranch?: string }) =>
        Effect.sync(() => {
          seeds.push(input);
          return { worktree: { path: input.path, branch: input.newBranch ?? null, ref: "commit" } };
        }),
      recordWorktreeOwnership: (input: { readonly token: string }) =>
        Effect.succeed({ token: input.token, gitDir: "/repo/.git", head: "commit" }),
    } as unknown as GitCoreShape;
    const handler = yield* makeCreateThreadsHandler({
      operationRepository,
      orchestrationEngine: {
        dispatch: (command: OrchestrationCommand) =>
          Effect.sync(() => ({ sequence: commands.push(command) })),
      } as unknown as OrchestrationEngineShape,
      snapshotQuery: {
        getProjectShellById: () =>
          Effect.succeed(
            Option.some({ id: PROJECT_ID, kind: "project", workspaceRoot: "/repo", scripts: [] }),
          ),
      } as unknown as ProjectionSnapshotQueryShape,
      providerDiscovery: {
        listModels: () => Effect.succeed({ models: [{ slug: TARGET.model, name: TARGET.model }] }),
      } as unknown as ProviderDiscoveryServiceShape,
      git,
      serverConfig: { worktreesDir: "/tmp/swarm-worktrees" } as ServerConfigShape,
      loadProviderAvailabilities: Effect.succeed(new Map()),
      requireThreadShell: () =>
        Effect.succeed({
          id: CHAT_ID,
          projectId: PROJECT_ID,
          modelSelection: TARGET,
          runtimeMode: "approval-required",
          interactionMode: "default",
          envMode: "local",
          worktreePath: null,
          createdAt: NOW,
          updatedAt: NOW,
        } as unknown as OrchestrationThreadShell),
    });
    const result = yield* handler(
      {
        requestId: workItemId,
        threads: [{ prompt: "Verify", target: TARGET, environment: "worktree" }],
      },
      {
        kind: "swarm-work",
        callerThreadId: CHAT_ID,
        workItemId,
        sourceTurnId: null,
        inheritedRuntimeMode: "approval-required",
        sourceCheckout,
        assertAuthority: () => Effect.void,
        recordWorker: (threadId, baseRef) =>
          Effect.sync(() => void recorded.push({ threadId, baseRef })),
      },
    );
    const operation = yield* operationRepository.getByScope({
      callerThreadId: CHAT_ID,
      callerTurnId: `swarm-work:${workItemId}`,
      operationKind: "create_threads",
    });
    return { result, heads, seeds, recorded, commands, operation };
  });

layer("swarm work creation", (it) => {
  it.effect("seeds a verifier worktree from the worker's checkout and links one thread", () =>
    Effect.gen(function* () {
      const run = yield* create("task:verifier:0", "/worktrees/worker");
      assert.notEqual(run.result.isError, true, JSON.stringify(run.result));
      assert.deepEqual([...new Set(run.heads)], ["/worktrees/worker"]);
      assert.equal(run.seeds[0]?.copyChangesFrom, "/worktrees/worker");
      assert.isUndefined(run.seeds[0]?.newBranch, "a verifier branch would be published");
      const started = run.commands.find((command) => command.type === "thread.turn.start");
      assert.deepEqual(run.recorded, [
        { threadId: started!.threadId, baseRef: "commit-of-/worktrees/worker" },
      ]);
      assert.equal(run.operation?.status, "completed");
    }),
  );

  it.effect("seeds a worker worktree from the project when no checkout is given", () =>
    Effect.gen(function* () {
      const run = yield* create("task:worker:0", undefined);
      assert.notEqual(run.result.isError, true, JSON.stringify(run.result));
      assert.deepEqual([...new Set(run.heads)], ["/repo"]);
      assert.match(run.seeds[0]?.newBranch ?? "", /^synara\//);
      assert.equal(run.recorded[0]?.baseRef, "commit-of-/repo");
    }),
  );
});
