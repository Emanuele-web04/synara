import { NodeServices } from "@effect/platform-node";
import { ServerConfig } from "./config";
import { ThreadId } from "@synara/contracts";
import { dockTerminalScopeId } from "@synara/shared/terminalThreads";
import { Effect, Layer } from "effect";
import { expect, it } from "vitest";
import { GitHubCli, type GitHubCliShape } from "./git/Services/GitHubCli";
import { resolveManagedWorktreeMergeCleanup } from "./managedWorktreeMergeCleanup";
import {
  AutomationRepository,
  type AutomationRepositoryShape,
} from "./persistence/Services/AutomationRepository";
import { ProfileStatsArchive, type ProfileStatsArchiveShape } from "./profileStatsArchive";
import { ServerSettingsService } from "./serverSettings";
import { TerminalManager, type TerminalManagerShape } from "./terminal/Services/Manager";

it("disables merge pruning if a safety service is unavailable", async () => {
  expect(await Effect.runPromise(resolveManagedWorktreeMergeCleanup)).toBeUndefined();
});

it("checks current automation, terminal, and deleted-owner protection", async () => {
  let automationEnabled = true;
  let terminalRunning = false;
  let pathInUse = false;
  let purgeFenced = true;
  const threadId = ThreadId.makeUnsafe("thread");
  const layer = Layer.mergeAll(
    ServerConfig.layerTest(process.cwd(), { prefix: "worktree-fence-test-" }).pipe(
      Layer.provide(NodeServices.layer),
    ),
    ServerSettingsService.layerTest({ worktrees: { pruneAfterMerge: true } }),
    Layer.succeed(GitHubCli, {} as GitHubCliShape),
    Layer.succeed(AutomationRepository, {
      list: () =>
        Effect.succeed({
          definitions: [
            { enabled: automationEnabled, mode: "heartbeat", targetThreadId: threadId },
          ],
        }),
    } as unknown as AutomationRepositoryShape),
    Layer.succeed(TerminalManager, {
      hasLiveSessionsForThread: (id: string) =>
        Effect.succeed(terminalRunning && id === dockTerminalScopeId(threadId)),
      hasLiveSessionInPath: (worktreePath: string) =>
        Effect.succeed(pathInUse && worktreePath === "/worktree"),
    } as unknown as TerminalManagerShape),
  );
  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const policy = yield* resolveManagedWorktreeMergeCleanup;
        expect(policy).toBeDefined();
        expect(yield* policy!.enabled).toBe(true);
        expect(yield* policy!.isProtected(threadId)).toBe(true);
        automationEnabled = false;
        expect(yield* policy!.isProtected(threadId)).toBe(false);
        expect(yield* policy!.isProtected(threadId, true)).toBe(true);
        terminalRunning = true;
        expect(yield* policy!.isProtected(threadId)).toBe(true);
        expect(yield* policy!.isPathProtected("/worktree")).toBe(false);
        pathInUse = true;
        expect(yield* policy!.isPathProtected("/worktree")).toBe(true);
        expect(yield* policy!.isPathProtected("/other-worktree")).toBe(false);

        terminalRunning = false;
        const archive: ProfileStatsArchiveShape = {
          hasThreadPurgeFence: ({ threadId: id }) => Effect.succeed(purgeFenced && id === threadId),
          purgeThreadWithStatsSnapshot: () => Effect.succeed(false),
          listSoftDeletedManualThreadIds: () => Effect.succeed([]),
          isSoftDeletedManualThread: () => Effect.succeed(false),
        };
        const withArchive = yield* resolveManagedWorktreeMergeCleanup.pipe(
          Effect.provideService(ProfileStatsArchive, archive),
        );
        expect(yield* withArchive!.isProtected(threadId, true)).toBe(true);
        purgeFenced = false;
        expect(yield* withArchive!.isProtected(threadId, true)).toBe(false);
      }).pipe(Effect.provide(layer)),
    ),
  );
});
