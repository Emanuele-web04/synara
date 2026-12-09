import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  EventId,
  ThreadId,
  type GitRemoveWorktreeInput,
  type OrchestrationEvent,
  type OrchestrationThreadShell,
} from "@synara/contracts";
import { Deferred, Effect, Fiber, Layer, ManagedRuntime, Option, Stream } from "effect";
import { expect, it, vi } from "vitest";
import { ServerConfig } from "./config";
import { GitCoreLive } from "./git/Layers/GitCore";
import { GitCore } from "./git/Services/GitCore";
import type { ProjectionManagedWorktreeUsage } from "./orchestration/Services/ProjectionSnapshotQuery";
import { withWorktreeLifecycle } from "./worktreeLifecycle";
import { removeWorktreeForWsRequest } from "./wsRpc";
import { hasUnrecoverableWorktreeState } from "./unrecoverableWorktreeState";

const ARCHIVED_AT = "2026-12-09T10:00:00.000Z";
const THREAD_ID = ThreadId.makeUnsafe("archive-worktree");
const ARCHIVE_EVENT: OrchestrationEvent = {
  type: "thread.archived",
  eventId: EventId.makeUnsafe("archive-worktree-event"),
  sequence: 1,
  aggregateKind: "thread",
  aggregateId: THREAD_ID,
  occurredAt: ARCHIVED_AT,
  commandId: null,
  causationEventId: null,
  correlationId: null,
  metadata: {},
  payload: { threadId: THREAD_ID, archivedAt: ARCHIVED_AT, updatedAt: ARCHIVED_AT },
};

async function withFixture<T>(
  run: (fixture: {
    readonly remove: ReturnType<typeof removeWorktreeForWsRequest>;
    readonly removeExplicitly: ReturnType<typeof removeWorktreeForWsRequest>;
    readonly worktreePath: string;
    readonly runGit: (...args: string[]) => string;
    readonly homeDir: string;
    readonly close: ReturnType<typeof vi.fn<(input: unknown) => Effect.Effect<void>>>;
    readonly setUsage: (usage: ProjectionManagedWorktreeUsage) => void;
    readonly liveTerminal: () => void;
  }) => Promise<T>,
): Promise<T> {
  const root = await fs.mkdtemp(path.join(tmpdir(), "synara-archive-removal-"));
  const repo = path.join(root, "repo");
  const homeDir = path.join(root, "home");
  const worktreesDir = path.join(homeDir, "worktrees");
  const runtime = ManagedRuntime.make(
    GitCoreLive.pipe(
      Layer.provide(ServerConfig.layerTest(repo, homeDir)),
      Layer.provide(NodeServices.layer),
    ),
  );
  try {
    await fs.mkdir(repo);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
    git("init", "-b", "main");
    await fs.writeFile(path.join(repo, ".gitignore"), "*.local\n");
    await fs.mkdir(path.join(repo, "folder"));
    await fs.writeFile(path.join(repo, "folder", "tracked"), "original Git content\n");
    git("add", ".gitignore", "folder/tracked");
    git(
      "-c",
      "user.name=Synara Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      `core.hooksPath=${path.join(root, "no-hooks")}`,
      "commit",
      "-m",
      "Add ignored local files",
    );
    const core = await runtime.runPromise(Effect.service(GitCore));
    const { worktree } = await runtime.runPromise(
      core.createWorktree({ cwd: repo, branch: "HEAD", newBranch: "fixture-topic", path: null }),
    );
    const worktreePath = worktree.path;
    const owner = {
      id: THREAD_ID,
      archivedAt: ARCHIVED_AT,
      deletedAt: null,
      worktreePath,
      associatedWorktreePath: null,
      busy: false,
    };
    const shell = {
      id: THREAD_ID,
      archivedAt: ARCHIVED_AT,
      session: null,
    } as OrchestrationThreadShell;
    let usage: ProjectionManagedWorktreeUsage = { threads: [owner], projectRoots: [] };
    let executingTerminal = false;
    const close = vi.fn<(input: unknown) => Effect.Effect<void>>(() => Effect.void);
    const deps = {
      homeDir,
      worktreesDir,
      git: core,
      terminalManager: {
        closeSessionsOpenedAtOrBefore: close,
        hasLiveSessionInPath: () => Effect.sync(() => executingTerminal),
      },
      orchestrationEngine: { readThreadEventsThrough: () => Stream.make(ARCHIVE_EVENT) },
      projectionReadModelQuery: {
        getThreadShellById: () => Effect.succeed(Option.some(shell)),
        listManagedWorktreeThreads: () => Effect.sync(() => usage.threads),
        readManagedWorktreeUsage: () => Effect.sync(() => usage),
      },
    };
    const remove = (request: GitRemoveWorktreeInput) =>
      core.withMutation(repo, removeWorktreeForWsRequest(request, deps));
    return await run({
      homeDir,
      worktreePath,
      runGit: (...args) => execFileSync("git", args, { cwd: worktreePath, encoding: "utf8" }),
      remove: remove({
        cwd: repo,
        path: worktreePath,
        archiveCleanup: { threadId: THREAD_ID, archiveSequence: 1 },
      }),
      removeExplicitly: remove({ cwd: repo, path: worktreePath, force: true }),
      close,
      setUsage: (next) => {
        usage = next;
      },
      liveTerminal: () => {
        executingTerminal = true;
      },
    });
  } finally {
    await runtime.dispose();
    await fs.rm(root, { recursive: true, force: true });
  }
}

it("keeps ignored files during archive cleanup and still allows explicit removal", async () =>
  withFixture(async ({ remove, removeExplicitly, worktreePath }) => {
    const ignored = path.join(worktreePath, "notes.local");
    await fs.writeFile(ignored, "local notes");
    const result = await Effect.runPromise(remove.pipe(Effect.exit));
    expect(await fs.readFile(ignored, "utf8")).toBe("local notes");
    expect(result._tag).toBe("Failure");
    await Effect.runPromise(removeExplicitly);
    await expect(fs.stat(worktreePath)).rejects.toMatchObject({ code: "ENOENT" });
  }));

it("preserves a checkout while another worktree lifecycle operation owns it", async () =>
  withFixture(async ({ remove, worktreePath, homeDir, close }) => {
    const outcome = await Effect.runPromise(
      Effect.gen(function* () {
        const entered = yield* Deferred.make<void>();
        const owner = yield* withWorktreeLifecycle(
          homeDir,
          Deferred.succeed(entered, undefined).pipe(Effect.andThen(Effect.never)),
        ).pipe(Effect.forkChild);
        yield* Deferred.await(entered);
        return yield* remove.pipe(Effect.exit, Effect.ensuring(Fiber.interrupt(owner)));
      }),
    );
    expect((await fs.stat(worktreePath)).isDirectory()).toBe(true);
    expect(close).not.toHaveBeenCalled();
    expect(outcome._tag).toBe("Failure");
  }));

it.each(["project cwd", "live terminal", "busy owner"] as const)(
  "rechecks %s after closing the intended archived terminal",
  async (evidence) =>
    withFixture(async ({ remove, worktreePath, close, setUsage, liveTerminal }) => {
      close.mockImplementation(() =>
        Effect.sync(() => {
          if (evidence === "live terminal") liveTerminal();
          setUsage({
            threads: [
              {
                id: THREAD_ID,
                archivedAt: ARCHIVED_AT,
                deletedAt: null,
                worktreePath,
                associatedWorktreePath: null,
                busy: evidence === "busy owner",
              },
            ],
            projectRoots: evidence === "project cwd" ? [worktreePath] : [],
          });
        }),
      );
      const outcome = await Effect.runPromise(remove.pipe(Effect.exit));
      expect((await fs.stat(worktreePath)).isDirectory()).toBe(true);
      expect(close).toHaveBeenCalledExactlyOnceWith({
        threadId: THREAD_ID,
        openedAtOrBefore: ARCHIVED_AT,
      });
      expect(outcome._tag).toBe("Failure");
    }),
);

it("removes an inactive clean archived checkout", async () =>
  withFixture(async ({ remove, worktreePath }) => {
    await Effect.runPromise(remove);
    await expect(fs.stat(worktreePath)).rejects.toMatchObject({ code: "ENOENT" });
  }));

it.each(["--assume-unchanged", "--skip-worktree"] as const)(
  "keeps local content hidden from Git by %s",
  async (indexFlag) =>
    withFixture(async ({ remove, runGit, worktreePath }) => {
      const tracked = path.join(worktreePath, "folder", "tracked");
      const edited = "local content that is absent from the Git commit\n";
      runGit("update-index", indexFlag, "folder/tracked");
      await fs.writeFile(tracked, edited);
      expect(runGit("status", "--porcelain=v1")).toBe("");
      expect(runGit("diff", "--binary", "HEAD", "--")).toBe("");

      const outcome = await Effect.runPromise(remove.pipe(Effect.exit));
      expect(await fs.readFile(tracked, "utf8")).toBe(edited);
      expect(outcome._tag).toBe("Failure");
    }),
);

it("keeps Git history hidden inside a tracked directory", async () =>
  withFixture(async ({ remove, runGit }) => {
    runGit("init", "-b", "main", "folder");
    runGit("-C", "folder", "add", "tracked");
    runGit(
      "-C",
      "folder",
      "-c",
      "user.name=Synara Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      "core.hooksPath=.git/no-hooks",
      "commit",
      "-m",
      "Keep the nested history",
    );
    const nestedHead = runGit("-C", "folder", "rev-parse", "HEAD");
    expect(runGit("status", "--porcelain=v1")).toBe("");
    expect(runGit("ls-files", "--others", "--ignored", "--exclude-standard", "-z")).toBe("");

    const outcome = await Effect.runPromise(remove.pipe(Effect.exit));
    expect(runGit("-C", "folder", "rev-parse", "HEAD")).toBe(nestedHead);
    expect(outcome._tag).toBe("Failure");
  }));

it("allows a clean sparse checkout whose skipped file was never materialized", async () =>
  withFixture(async ({ remove, runGit, worktreePath }) => {
    runGit("sparse-checkout", "set", "--no-cone", "/.gitignore");
    expect(runGit("ls-files", "-v", "folder/tracked")).toBe("S folder/tracked\n");
    await expect(fs.stat(path.join(worktreePath, "folder", "tracked"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    await Effect.runPromise(remove);
    await expect(fs.stat(worktreePath)).rejects.toMatchObject({ code: "ENOENT" });
  }));

it.each([
  ["truncated index", "H tracked\0", true],
  ["missing record delimiter", "H tracked", false],
  ["unrepresentable filename", "H file\ufffdname\0", false],
  ["path outside the worktree", "H ../outside\0", false],
])("refuses unreadable worktree state: %s", async (_reason, stdout, stdoutTruncated) => {
  const unsafe = await Effect.runPromise(
    hasUnrecoverableWorktreeState({
      cwd: tmpdir(),
      git: { execute: () => Effect.succeed({ code: 0, stdout, stderr: "", stdoutTruncated }) },
    }),
  );
  expect(unsafe).toBe(true);
});
