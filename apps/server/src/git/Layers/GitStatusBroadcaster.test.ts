import type { GitStatusResult, GitStatusStreamEvent } from "@synara/contracts";
import { Deferred, Effect, Fiber, Layer, Scope, Stream } from "effect";
import { afterEach, describe, expect, it, vi } from "vitest";

import { GitCommandError, type GitManagerServiceError } from "../Errors";
import { GitCore, type GitCoreShape, type GitStatusDetails } from "../Services/GitCore";
import { GitManager, type GitManagerShape } from "../Services/GitManager";
import { GitStatusBroadcaster } from "../Services/GitStatusBroadcaster";
import { GIT_STATUS_CACHE_MAX_ENTRIES } from "../gitStatusCache";
import { GitStatusBroadcasterLive } from "./GitStatusBroadcaster";

const baseStatus: GitStatusResult = {
  branch: "feature/status-broadcast",
  hasWorkingTreeChanges: false,
  workingTree: { files: [], insertions: 0, deletions: 0 },
  hasUpstream: true,
  upstreamBranch: "feature/status-broadcast",
  aheadCount: 0,
  behindCount: 0,
  pr: null,
};

const baseDetails: GitStatusDetails = {
  isRepo: true,
  hasOriginRemote: true,
  isDefaultBranch: false,
  branch: baseStatus.branch,
  upstreamRef: "origin/feature/status-broadcast",
  upstreamBranch: baseStatus.upstreamBranch,
  hasWorkingTreeChanges: baseStatus.hasWorkingTreeChanges,
  workingTree: baseStatus.workingTree,
  hasUpstream: baseStatus.hasUpstream,
  aheadCount: baseStatus.aheadCount,
  behindCount: baseStatus.behindCount,
};

function makeTestLayer(state: {
  currentDetails: GitStatusDetails;
  currentStatus: GitStatusResult;
  detailsCalls: number;
  statusCalls: number;
  detailsImpl?: () => Effect.Effect<GitStatusDetails, GitCommandError>;
  statusImpl?: () => Effect.Effect<GitStatusResult, GitManagerServiceError>;
  statusGate?: Effect.Effect<void>;
}) {
  const gitCore = {
    statusDetails: () =>
      Effect.suspend(() => {
        state.detailsCalls += 1;
        return state.detailsImpl ? state.detailsImpl() : Effect.succeed(state.currentDetails);
      }),
  } as unknown as GitCoreShape;
  const gitManager: GitManagerShape = {
    status: () =>
      Effect.suspend(() => {
        state.statusCalls += 1;
        if (state.statusImpl) return state.statusImpl();
        const status = state.currentStatus;
        return state.statusGate ? Effect.as(state.statusGate, status) : Effect.succeed(status);
      }),
    pullRequestForBranch: () =>
      Effect.die("pullRequestForBranch should not be called in this test"),
    readWorkingTreeDiff: () => Effect.die("readWorkingTreeDiff should not be called in this test"),
    readWorkingTreeDiffStats: () =>
      Effect.die("readWorkingTreeDiffStats should not be called in this test"),
    blameLine: () => Effect.die("blameLine should not be called in this test"),
    readFileAtRev: () => Effect.die("readFileAtRev should not be called in this test"),
    summarizeDiff: () => Effect.die("summarizeDiff should not be called in this test"),
    resolvePullRequest: () => Effect.die("resolvePullRequest should not be called in this test"),
    pullRequestSnapshot: () => Effect.die("pullRequestSnapshot should not be called in this test"),
    preparePullRequestThread: () =>
      Effect.die("preparePullRequestThread should not be called in this test"),
    handoffThread: () => Effect.die("handoffThread should not be called in this test"),
    runStackedAction: () => Effect.die("runStackedAction should not be called in this test"),
  };

  return GitStatusBroadcasterLive.pipe(
    Layer.provide(
      Layer.mergeAll(Layer.succeed(GitCore, gitCore), Layer.succeed(GitManager, gitManager)),
    ),
  );
}

const runBroadcasterTest = (
  state: {
    currentDetails: GitStatusDetails;
    currentStatus: GitStatusResult;
    detailsCalls: number;
    statusCalls: number;
    detailsImpl?: () => Effect.Effect<GitStatusDetails, GitCommandError>;
    statusImpl?: () => Effect.Effect<GitStatusResult, GitManagerServiceError>;
    statusGate?: Effect.Effect<void>;
  },
  effect: Effect.Effect<void, GitManagerServiceError, GitStatusBroadcaster | Scope.Scope>,
) => effect.pipe(Effect.provide(makeTestLayer(state)), Effect.scoped, Effect.runPromise);

afterEach(() => {
  vi.useRealTimers();
});

describe("GitStatusBroadcasterLive", () => {
  it("refreshes local git status on repeated reads without repeating PR lookup", async () => {
    const state = {
      currentDetails: baseDetails,
      currentStatus: baseStatus,
      detailsCalls: 0,
      statusCalls: 0,
    };

    await runBroadcasterTest(
      state,
      Effect.gen(function* () {
        const broadcaster = yield* GitStatusBroadcaster;

        const first = yield* broadcaster.getStatus({ cwd: "/repo" });
        state.currentDetails = {
          ...baseDetails,
          hasWorkingTreeChanges: true,
          workingTree: {
            files: [{ path: "src/app.ts", insertions: 5, deletions: 1 }],
            insertions: 5,
            deletions: 1,
          },
        };
        const second = yield* broadcaster.getStatus({ cwd: "/repo" });

        expect(first).toEqual(baseStatus);
        expect(second).toEqual({
          ...baseStatus,
          hasWorkingTreeChanges: true,
          workingTree: state.currentDetails.workingTree,
        });
        expect(state.statusCalls).toBe(1);
        expect(state.detailsCalls).toBe(1);
      }),
    );
  });

  it("refreshes the configured PR base while reusing cached remote metadata", async () => {
    const initialStatus = {
      ...baseStatus,
      configuredPrBaseBranch: "main",
    };
    const state = {
      currentDetails: {
        ...baseDetails,
        configuredPrBaseBranch: "main",
      },
      currentStatus: initialStatus,
      detailsCalls: 0,
      statusCalls: 0,
    };

    await runBroadcasterTest(
      state,
      Effect.gen(function* () {
        const broadcaster = yield* GitStatusBroadcaster;

        const first = yield* broadcaster.getStatus({ cwd: "/repo" });
        state.currentDetails = {
          ...baseDetails,
          configuredPrBaseBranch: "release",
        };
        const second = yield* broadcaster.getStatus({ cwd: "/repo" });

        expect(first.configuredPrBaseBranch).toBe("main");
        expect(second.configuredPrBaseBranch).toBe("release");
        expect(state.statusCalls).toBe(1);
        expect(state.detailsCalls).toBe(1);
      }),
    );
  });

  it("refreshes full status when cached remote metadata expires", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const state = {
      currentDetails: baseDetails,
      currentStatus: baseStatus,
      detailsCalls: 0,
      statusCalls: 0,
    };

    await runBroadcasterTest(
      state,
      Effect.gen(function* () {
        const broadcaster = yield* GitStatusBroadcaster;

        const first = yield* broadcaster.getStatus({ cwd: "/repo" });
        vi.setSystemTime(31_000);
        state.currentStatus = {
          ...baseStatus,
          pr: {
            number: 42,
            title: "Open PR",
            url: "https://github.com/acme/repo/pull/42",
            state: "open",
            baseBranch: "main",
            headBranch: "feature/status-refresh",
            isDraft: false,
            mergeability: "unknown",
            additions: null,
            deletions: null,
            changedFiles: null,
          },
        };
        const second = yield* broadcaster.getStatus({ cwd: "/repo" });

        expect(first.pr).toBeNull();
        expect(second.pr?.number).toBe(42);
        expect(state.statusCalls).toBe(2);
        expect(state.detailsCalls).toBe(0);
      }),
    );
  });

  it("does not extend the remote metadata TTL when reusing cached remote status", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const state = {
      currentDetails: baseDetails,
      currentStatus: baseStatus,
      detailsCalls: 0,
      statusCalls: 0,
    };

    await runBroadcasterTest(
      state,
      Effect.gen(function* () {
        const broadcaster = yield* GitStatusBroadcaster;

        yield* broadcaster.getStatus({ cwd: "/repo" });
        vi.setSystemTime(20_000);
        yield* broadcaster.getStatus({ cwd: "/repo" });

        vi.setSystemTime(31_000);
        state.currentStatus = {
          ...baseStatus,
          pr: {
            number: 43,
            title: "Fresh PR",
            url: "https://github.com/acme/repo/pull/43",
            state: "open",
            baseBranch: "main",
            headBranch: "feature/status-refresh",
            isDraft: false,
            mergeability: "unknown",
            additions: null,
            deletions: null,
            changedFiles: null,
          },
        };
        const third = yield* broadcaster.getStatus({ cwd: "/repo" });

        expect(third.pr?.number).toBe(43);
        expect(state.statusCalls).toBe(2);
        expect(state.detailsCalls).toBe(1);
      }),
    );
  });

  it("refreshes the cached snapshot after explicit invalidation", async () => {
    const state = {
      currentDetails: baseDetails,
      currentStatus: baseStatus,
      detailsCalls: 0,
      statusCalls: 0,
    };

    await runBroadcasterTest(
      state,
      Effect.gen(function* () {
        const broadcaster = yield* GitStatusBroadcaster;
        const initial = yield* broadcaster.getStatus({ cwd: "/repo" });

        state.currentStatus = {
          ...baseStatus,
          branch: "feature/updated-status",
          aheadCount: 2,
        };
        state.currentDetails = {
          ...baseDetails,
          branch: "feature/updated-status",
          aheadCount: 2,
        };
        const refreshed = yield* broadcaster.refreshStatus("/repo");
        const cached = yield* broadcaster.getStatus({ cwd: "/repo" });

        expect(initial).toEqual(baseStatus);
        expect(refreshed).toEqual(state.currentStatus);
        expect(cached).toEqual(state.currentStatus);
        expect(state.statusCalls).toBe(2);
        expect(state.detailsCalls).toBe(1);
      }),
    );
  });

  it("reads git status once per poll when the cache has expired", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const state = {
      currentDetails: baseDetails,
      currentStatus: baseStatus,
      detailsCalls: 0,
      statusCalls: 0,
    };

    await runBroadcasterTest(
      state,
      Effect.gen(function* () {
        const broadcaster = yield* GitStatusBroadcaster;

        yield* broadcaster.getStatus({ cwd: "/repo" });
        vi.setSystemTime(60_000);
        yield* broadcaster.getStatus({ cwd: "/repo" });
        vi.setSystemTime(120_000);
        yield* broadcaster.getStatus({ cwd: "/repo" });

        expect(state.statusCalls).toBe(3);
        expect(state.detailsCalls).toBe(0);
      }),
    );
  });

  it("evicts the coldest working directory once the cache is full", async () => {
    const state = {
      currentDetails: baseDetails,
      currentStatus: baseStatus,
      detailsCalls: 0,
      statusCalls: 0,
    };

    await runBroadcasterTest(
      state,
      Effect.gen(function* () {
        const broadcaster = yield* GitStatusBroadcaster;

        for (let index = 0; index <= GIT_STATUS_CACHE_MAX_ENTRIES; index += 1) {
          yield* broadcaster.getStatus({ cwd: `/worktrees/repo-${index}` });
        }
        expect(state.statusCalls).toBe(GIT_STATUS_CACHE_MAX_ENTRIES + 1);

        yield* broadcaster.getStatus({
          cwd: `/worktrees/repo-${GIT_STATUS_CACHE_MAX_ENTRIES}`,
        });
        expect(state.statusCalls).toBe(GIT_STATUS_CACHE_MAX_ENTRIES + 1);
        expect(state.detailsCalls).toBe(1);

        yield* broadcaster.getStatus({ cwd: "/worktrees/repo-0" });
        expect(state.statusCalls).toBe(GIT_STATUS_CACHE_MAX_ENTRIES + 2);
      }),
    );
  });

  it("streams a status snapshot first and later refresh updates", async () => {
    const state = {
      currentDetails: baseDetails,
      currentStatus: baseStatus,
      detailsCalls: 0,
      statusCalls: 0,
    };

    await runBroadcasterTest(
      state,
      Effect.gen(function* () {
        const broadcaster = yield* GitStatusBroadcaster;
        const snapshotDeferred = yield* Deferred.make<GitStatusStreamEvent>();
        const localUpdatedDeferred = yield* Deferred.make<GitStatusStreamEvent>();

        yield* Stream.runForEach(broadcaster.streamStatus({ cwd: "/repo" }), (event) => {
          if (event._tag === "snapshot") {
            return Deferred.succeed(snapshotDeferred, event).pipe(Effect.ignore);
          }
          if (event._tag === "localUpdated") {
            return Deferred.succeed(localUpdatedDeferred, event).pipe(Effect.ignore);
          }
          return Effect.void;
        }).pipe(Effect.forkScoped);

        const snapshot = yield* Deferred.await(snapshotDeferred);
        state.currentStatus = {
          ...baseStatus,
          branch: "feature/local-refresh",
        };
        yield* broadcaster.refreshStatus("/repo");
        const localUpdated = yield* Deferred.await(localUpdatedDeferred);

        expect(snapshot).toEqual({
          _tag: "snapshot",
          local: {
            branch: baseStatus.branch,
            hasWorkingTreeChanges: baseStatus.hasWorkingTreeChanges,
            workingTree: baseStatus.workingTree,
          },
          remote: {
            hasUpstream: baseStatus.hasUpstream,
            upstreamBranch: baseStatus.upstreamBranch,
            aheadCount: baseStatus.aheadCount,
            behindCount: baseStatus.behindCount,
            pr: baseStatus.pr,
          },
        });
        expect(localUpdated).toEqual({
          _tag: "localUpdated",
          local: {
            branch: "feature/local-refresh",
            hasWorkingTreeChanges: false,
            workingTree: baseStatus.workingTree,
          },
        });
      }),
    );
  });

  it("shares one git read between concurrent status loads", async () => {
    const gate = Effect.runSync(Deferred.make<void>());
    const state = {
      currentDetails: baseDetails,
      currentStatus: baseStatus,
      detailsCalls: 0,
      statusCalls: 0,
      statusGate: Deferred.await(gate),
    };

    await runBroadcasterTest(
      state,
      Effect.gen(function* () {
        const broadcaster = yield* GitStatusBroadcaster;
        const first = yield* broadcaster.getStatus({ cwd: "/repo" }).pipe(Effect.forkScoped);
        const second = yield* broadcaster.getStatus({ cwd: "/repo" }).pipe(Effect.forkScoped);
        yield* Effect.sleep("10 millis");
        yield* Deferred.succeed(gate, undefined);

        expect(yield* Fiber.join(first)).toEqual(baseStatus);
        expect(yield* Fiber.join(second)).toEqual(baseStatus);
        expect(state.statusCalls).toBe(1);
      }),
    );
  });

  it("releases waiting status loads when the leading load is interrupted", async () => {
    const gate = Effect.runSync(Deferred.make<void>());
    const state = {
      currentDetails: baseDetails,
      currentStatus: baseStatus,
      detailsCalls: 0,
      statusCalls: 0,
      statusGate: Deferred.await(gate),
    };

    await runBroadcasterTest(
      state,
      Effect.gen(function* () {
        const broadcaster = yield* GitStatusBroadcaster;
        const leader = yield* broadcaster.getStatus({ cwd: "/repo" }).pipe(Effect.forkScoped);
        yield* Effect.sleep("10 millis");
        const waiter = yield* broadcaster.getStatus({ cwd: "/repo" }).pipe(Effect.forkScoped);
        yield* Effect.sleep("10 millis");
        expect(state.statusCalls).toBe(1);

        yield* Fiber.interrupt(leader);
        yield* Deferred.succeed(gate, undefined);

        expect(yield* Fiber.join(waiter)).toEqual(baseStatus);
        expect(state.statusCalls).toBe(2);
      }),
    );
  });

  it("runs a new git read for a refresh requested during an in-flight refresh", async () => {
    const gate = Effect.runSync(Deferred.make<void>());
    const state = {
      currentDetails: baseDetails,
      currentStatus: baseStatus,
      detailsCalls: 0,
      statusCalls: 0,
      statusGate: Deferred.await(gate),
    };

    await runBroadcasterTest(
      state,
      Effect.gen(function* () {
        const broadcaster = yield* GitStatusBroadcaster;
        const beforeCommit = yield* broadcaster.refreshStatus("/repo").pipe(Effect.forkScoped);
        yield* Effect.sleep("10 millis");
        state.currentStatus = { ...baseStatus, aheadCount: 1 };
        const afterCommit = yield* broadcaster.refreshStatus("/repo").pipe(Effect.forkScoped);
        yield* Effect.sleep("10 millis");
        yield* Deferred.succeed(gate, undefined);

        expect(yield* Fiber.join(beforeCommit)).toEqual(baseStatus);
        expect(yield* Fiber.join(afterCommit)).toEqual({ ...baseStatus, aheadCount: 1 });
        expect(state.statusCalls).toBe(2);
      }),
    );
  });

  it("shares one statusDetails git read between concurrent warm-cache status loads", async () => {
    const gate = Effect.runSync(Deferred.make<void>());
    const state = {
      currentDetails: baseDetails,
      currentStatus: baseStatus,
      detailsCalls: 0,
      statusCalls: 0,
      detailsImpl: () => Effect.as(Deferred.await(gate), baseDetails),
    };

    await runBroadcasterTest(
      state,
      Effect.gen(function* () {
        const broadcaster = yield* GitStatusBroadcaster;
        yield* broadcaster.getStatus({ cwd: "/repo" });
        expect(state.statusCalls).toBe(1);

        const first = yield* broadcaster.getStatus({ cwd: "/repo" }).pipe(Effect.forkScoped);
        const second = yield* broadcaster.getStatus({ cwd: "/repo" }).pipe(Effect.forkScoped);
        yield* Effect.sleep("10 millis");
        yield* Deferred.succeed(gate, undefined);

        expect(yield* Fiber.join(first)).toEqual(baseStatus);
        expect(yield* Fiber.join(second)).toEqual(baseStatus);
        expect(state.detailsCalls).toBe(1);
        expect(state.statusCalls).toBe(1);
      }),
    );
  });

  it("does not return stale warm status after an explicit refresh completes", async () => {
    const staleGate = Effect.runSync(Deferred.make<void>());
    const oldDetails: GitStatusDetails = {
      ...baseDetails,
      branch: "old",
      upstreamBranch: "old",
    };
    const oldStatus: GitStatusResult = {
      ...baseStatus,
      branch: "old",
      upstreamBranch: "old",
    };
    const newDetails: GitStatusDetails = {
      ...baseDetails,
      branch: "new",
      upstreamBranch: "new",
    };
    const newStatus: GitStatusResult = {
      ...baseStatus,
      branch: "new",
      upstreamBranch: "new",
    };
    let detailsCall = 0;
    const state = {
      currentDetails: oldDetails,
      currentStatus: oldStatus,
      detailsCalls: 0,
      statusCalls: 0,
      detailsImpl: () => {
        detailsCall += 1;
        if (detailsCall === 1) {
          return Effect.as(Deferred.await(staleGate), oldDetails);
        }
        return Effect.succeed(state.currentDetails);
      },
    };

    await runBroadcasterTest(
      state,
      Effect.gen(function* () {
        const broadcaster = yield* GitStatusBroadcaster;
        yield* broadcaster.getStatus({ cwd: "/repo" });

        const pendingOldRead = yield* broadcaster
          .getStatus({ cwd: "/repo" })
          .pipe(Effect.forkScoped);
        yield* Effect.sleep("10 millis");

        state.currentStatus = newStatus;
        state.currentDetails = newDetails;
        const refreshed = yield* broadcaster.refreshStatus("/repo");
        expect(refreshed.branch).toBe("new");

        const postRefreshRead = yield* broadcaster.getStatus({ cwd: "/repo" });
        expect(postRefreshRead.branch).toBe("new");

        yield* Deferred.succeed(staleGate, undefined);
        expect((yield* Fiber.join(pendingOldRead)).branch).toBe("old");

        // Stale read completing later must not overwrite the newer branch cache.
        const finalRead = yield* broadcaster.getStatus({ cwd: "/repo" });
        expect(finalRead.branch).toBe("new");
        expect(state.detailsCalls).toBe(3);
      }),
    );
  });

  it.each([0, 256])("guards overlapping refreshes after %i other repositories", async (count) => {
    const firstGate = Effect.runSync(Deferred.make<void>());
    const firstStatus: GitStatusResult = { ...baseStatus, branch: "old", aheadCount: 0 };
    const secondStatus: GitStatusResult = { ...baseStatus, branch: "new", aheadCount: 3 };
    let statusCall = 0;
    const state = {
      currentDetails: { ...baseDetails, branch: "new", aheadCount: 3 },
      currentStatus: firstStatus,
      detailsCalls: 0,
      statusCalls: 0,
      statusImpl: () => {
        statusCall += 1;
        if (statusCall === 1) {
          return Effect.as(Deferred.await(firstGate), firstStatus);
        }
        return Effect.succeed(secondStatus);
      },
    };

    await runBroadcasterTest(
      state,
      Effect.gen(function* () {
        const broadcaster = yield* GitStatusBroadcaster;
        const olderRefresh = yield* broadcaster.refreshStatus("/repo").pipe(Effect.forkScoped);
        yield* Effect.sleep("10 millis");

        for (let i = 0; i < count; i++) yield* broadcaster.refreshStatus("/other-" + i);
        const newerRefresh = yield* broadcaster.refreshStatus("/repo");
        expect(newerRefresh.branch).toBe("new");

        yield* Deferred.succeed(firstGate, undefined);
        expect((yield* Fiber.join(olderRefresh)).branch).toBe("old");

        const after = yield* broadcaster.getStatus({ cwd: "/repo" });
        expect(after.branch).toBe("new");
        expect(after.aheadCount).toBe(3);
        expect(state.statusCalls).toBe(2 + count);
        expect(state.detailsCalls).toBe(1);
      }),
    );
  });

  it("recovers waiting warm readers on leader interruption and retries cleanly after failure", async () => {
    const gate = Effect.runSync(Deferred.make<void>());
    let detailsCall = 0;
    const state = {
      currentDetails: baseDetails,
      currentStatus: baseStatus,
      detailsCalls: 0,
      statusCalls: 0,
      detailsImpl: () => {
        detailsCall += 1;
        if (detailsCall === 1) {
          return Effect.as(Deferred.await(gate), baseDetails);
        }
        if (detailsCall === 2) {
          return Effect.succeed(baseDetails);
        }
        if (detailsCall === 3) {
          return Effect.fail(
            new GitCommandError({
              operation: "GitCore.statusDetails.status",
              command: "git status",
              cwd: "/repo",
              detail: "transient failure",
            }),
          );
        }
        return Effect.succeed({ ...baseDetails, aheadCount: 5 });
      },
    };

    await runBroadcasterTest(
      state,
      Effect.gen(function* () {
        const broadcaster = yield* GitStatusBroadcaster;
        yield* broadcaster.getStatus({ cwd: "/repo" });

        // Leader interrupted while waiter is attached
        const leader = yield* broadcaster.getStatus({ cwd: "/repo" }).pipe(Effect.forkScoped);
        yield* Effect.sleep("10 millis");
        const waiter = yield* broadcaster.getStatus({ cwd: "/repo" }).pipe(Effect.forkScoped);
        yield* Effect.sleep("10 millis");
        expect(state.detailsCalls).toBe(1);

        yield* Fiber.interrupt(leader);
        yield* Deferred.succeed(gate, undefined);
        expect(yield* Fiber.join(waiter)).toEqual(baseStatus);
        expect(state.detailsCalls).toBe(2);

        // Typed error propagates and next retry succeeds
        const failed = yield* Effect.result(broadcaster.getStatus({ cwd: "/repo" }));
        expect(failed._tag).toBe("Failure");
        const retried = yield* broadcaster.getStatus({ cwd: "/repo" });
        expect(retried.aheadCount).toBe(5);
      }),
    );
  });

  it("does not let post-refresh reads join a warm read started while the refresh was in flight", async () => {
    const refreshGate = Effect.runSync(Deferred.make<void>());
    const midRefreshWarmGate = Effect.runSync(Deferred.make<void>());
    const statusWithPr: GitStatusResult = {
      ...baseStatus,
      pr: {
        number: 42,
        title: "Open PR",
        url: "https://github.com/acme/repo/pull/42",
        state: "open",
        baseBranch: "main",
        headBranch: baseStatus.branch ?? "feature/status-broadcast",
        isDraft: false,
        mergeability: "unknown",
        additions: null,
        deletions: null,
        changedFiles: null,
      },
    };
    let statusCall = 0;
    let detailsCall = 0;
    const state = {
      currentDetails: baseDetails,
      currentStatus: baseStatus,
      detailsCalls: 0,
      statusCalls: 0,
      statusImpl: () => {
        statusCall += 1;
        if (statusCall === 1) return Effect.succeed(baseStatus);
        return Effect.as(Deferred.await(refreshGate), statusWithPr);
      },
      detailsImpl: () => {
        detailsCall += 1;
        if (detailsCall === 1) return Effect.as(Deferred.await(midRefreshWarmGate), baseDetails);
        return Effect.succeed(baseDetails);
      },
    };

    await runBroadcasterTest(
      state,
      Effect.gen(function* () {
        const broadcaster = yield* GitStatusBroadcaster;
        const initial = yield* broadcaster.getStatus({ cwd: "/repo" });
        expect(initial.pr).toBeNull();

        const refresh = yield* broadcaster.refreshStatus("/repo").pipe(Effect.forkScoped);
        yield* Effect.sleep("10 millis");

        const warmDuringRefresh = yield* broadcaster
          .getStatus({ cwd: "/repo" })
          .pipe(Effect.forkScoped);
        yield* Effect.sleep("10 millis");

        yield* Deferred.succeed(refreshGate, undefined);
        expect((yield* Fiber.join(refresh)).pr?.number).toBe(42);

        const afterRefresh = yield* broadcaster.getStatus({ cwd: "/repo" });
        expect(afterRefresh.pr?.number).toBe(42);

        yield* Deferred.succeed(midRefreshWarmGate, undefined);
        expect((yield* Fiber.join(warmDuringRefresh)).pr).toBeNull();
        expect(state.detailsCalls).toBe(2);
      }),
    );
  });

  it("commits an overlapping refresh when a newer refresh fails, and skips it when the newer refresh succeeds", async () => {
    for (const newerSucceeds of [false, true]) {
      const firstStarted = Effect.runSync(Deferred.make<void>());
      const firstGate = Effect.runSync(Deferred.make<void>());
      const firstStatus: GitStatusResult = { ...baseStatus, branch: "old", aheadCount: 0 };
      const secondStatus: GitStatusResult = { ...baseStatus, branch: "new", aheadCount: 3 };
      let statusCall = 0;
      const state = {
        currentDetails: newerSucceeds
          ? { ...baseDetails, branch: "new", aheadCount: 3 }
          : { ...baseDetails, branch: "old", aheadCount: 0 },
        currentStatus: baseStatus,
        detailsCalls: 0,
        statusCalls: 0,
        statusImpl: () => {
          statusCall += 1;
          if (statusCall === 1) return Effect.succeed(baseStatus);
          if (statusCall === 2) {
            return Deferred.succeed(firstStarted, undefined).pipe(
              Effect.andThen(Deferred.await(firstGate)),
              Effect.as(firstStatus),
            );
          }
          return newerSucceeds
            ? Effect.succeed(secondStatus)
            : Effect.fail(
                new GitCommandError({
                  operation: "GitManager.status",
                  command: "git status",
                  cwd: "/repo",
                  detail: "transient failure",
                }),
              );
        },
      };

      await runBroadcasterTest(
        state,
        Effect.gen(function* () {
          const broadcaster = yield* GitStatusBroadcaster;
          const subscribed = yield* Deferred.make<void>();
          const updated = yield* Deferred.make<GitStatusStreamEvent>();
          yield* Stream.runForEach(broadcaster.streamStatus({ cwd: "/repo" }), (event) => {
            if (event._tag === "snapshot") {
              return Deferred.succeed(subscribed, undefined).pipe(Effect.ignore);
            }
            if (event._tag === "localUpdated") {
              return Deferred.succeed(updated, event).pipe(Effect.ignore);
            }
            return Effect.void;
          }).pipe(Effect.forkScoped);
          yield* Deferred.await(subscribed);

          const olderRefresh = yield* broadcaster.refreshStatus("/repo").pipe(Effect.forkScoped);
          yield* Deferred.await(firstStarted);
          const newerRefresh = yield* Effect.result(broadcaster.refreshStatus("/repo"));
          expect(newerRefresh._tag).toBe(newerSucceeds ? "Success" : "Failure");

          yield* Deferred.succeed(firstGate, undefined);
          expect((yield* Fiber.join(olderRefresh)).branch).toBe("old");

          const event = yield* Deferred.await(updated).pipe(Effect.timeoutOption("1 second"));
          expect(
            event._tag === "Some" &&
              event.value._tag === "localUpdated" &&
              event.value.local.branch,
          ).toBe(newerSucceeds ? "new" : "old");
          const after = yield* broadcaster.getStatus({ cwd: "/repo" });
          expect(after.branch).toBe(newerSucceeds ? "new" : "old");
          expect(after.aheadCount).toBe(newerSucceeds ? 3 : 0);
        }),
      );
    }
  });

  it("commits an in-flight refresh after 256 other repositories refresh", async () => {
    const started = Effect.runSync(Deferred.make<void>());
    const gate = Effect.runSync(Deferred.make<void>());
    const refreshedStatus: GitStatusResult = { ...baseStatus, branch: "refreshed", aheadCount: 2 };
    let statusCall = 0;
    const state = {
      currentDetails: { ...baseDetails, branch: "refreshed", aheadCount: 2 },
      currentStatus: baseStatus,
      detailsCalls: 0,
      statusCalls: 0,
      statusImpl: () => {
        statusCall += 1;
        if (statusCall === 1) return Effect.succeed(baseStatus);
        if (statusCall === 2) {
          return Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(gate)),
            Effect.as(refreshedStatus),
          );
        }
        return Effect.succeed(baseStatus);
      },
    };

    await runBroadcasterTest(
      state,
      Effect.gen(function* () {
        const broadcaster = yield* GitStatusBroadcaster;
        const subscribed = yield* Deferred.make<void>();
        const updated = yield* Deferred.make<GitStatusStreamEvent>();
        yield* Stream.runForEach(broadcaster.streamStatus({ cwd: "/repo" }), (event) => {
          if (event._tag === "snapshot") {
            return Deferred.succeed(subscribed, undefined).pipe(Effect.ignore);
          }
          if (event._tag === "localUpdated") {
            return Deferred.succeed(updated, event).pipe(Effect.ignore);
          }
          return Effect.void;
        }).pipe(Effect.forkScoped);
        yield* Deferred.await(subscribed);

        const refresh = yield* broadcaster.refreshStatus("/repo").pipe(Effect.forkScoped);
        yield* Deferred.await(started);
        for (let index = 0; index < 256; index += 1) {
          yield* broadcaster.refreshStatus(`/other-${index}`);
        }

        yield* Deferred.succeed(gate, undefined);
        expect((yield* Fiber.join(refresh)).branch).toBe("refreshed");

        const event = yield* Deferred.await(updated).pipe(Effect.timeoutOption("1 second"));
        expect(
          event._tag === "Some" && event.value._tag === "localUpdated" && event.value.local.branch,
        ).toBe("refreshed");
        const after = yield* broadcaster.getStatus({ cwd: "/repo" });
        expect(after.branch).toBe("refreshed");
        expect(after.aheadCount).toBe(2);
      }),
    );
  });
});
