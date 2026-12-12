import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  ProjectId,
  ThreadId,
  ModelSelection,
  type OrchestrationStartParallelRunInput,
  type OrchestrationCommand,
} from "@synara/contracts";
import { Effect, Layer, ManagedRuntime, Schema } from "effect";
import { afterEach, expect, it } from "vitest";
import { ServerConfig } from "./config";
import { GitCoreLive } from "./git/Layers/GitCore";
import { GitCore } from "./git/Services/GitCore";
import { OrchestrationEngineLive } from "./orchestration/Layers/OrchestrationEngine";
import { OrchestrationProjectionPipelineLive } from "./orchestration/Layers/ProjectionPipeline";
import { OrchestrationProjectionSnapshotQueryLive } from "./orchestration/Layers/ProjectionSnapshotQuery";
import { OrchestrationEngineService } from "./orchestration/Services/OrchestrationEngine";
import { ProjectionSnapshotQuery } from "./orchestration/Services/ProjectionSnapshotQuery";
import { OrchestrationEventStoreLive } from "./persistence/Layers/OrchestrationEventStore";
import { OrchestrationCommandReceiptRepositoryLive } from "./persistence/Layers/OrchestrationCommandReceipts";
import { ProviderRuntimeEventRepositoryLive } from "./persistence/Layers/ProviderRuntimeEvents";
import { OrchestrationCommandReceiptRepository } from "./persistence/Services/OrchestrationCommandReceipts";
import { makeSqlitePersistenceLive } from "./persistence/Layers/Sqlite";
import { ServerSettingsService } from "./serverSettings";
import { startParallelRun } from "./parallelRuns";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const selection = Schema.decodeUnknownSync(ModelSelection)({
  provider: "codex",
  instanceId: "codex",
  model: "gpt-5",
});

it("persists the entire batch before a real Git lock failure and preserves a nested working directory on recovery", async () => {
  const h = await harness();
  try {
    const nested = path.join(h.repo, "packages", "app");
    await fs.mkdir(nested, { recursive: true });
    await fs.writeFile(path.join(nested, "package.txt"), "nested base");
    git(h.repo, "add", ".");
    git(h.repo, "commit", "-m", "nested project");
    await h.runtime.runPromise(
      h.engine.dispatch({
        type: "thread.meta.update",
        commandId: CommandId.makeUnsafe("nested-directory"),
        threadId: h.input.sourceThreadId,
        workingDirectory: nested,
      }),
    );
    const base = git(h.repo, "rev-parse", "HEAD");
    const lock = path.join(
      h.repo,
      ".git",
      "refs",
      "heads",
      "synara",
      "parallel",
      h.input.runId,
      "1.lock",
    );
    await fs.mkdir(path.dirname(lock), { recursive: true });
    await fs.writeFile(lock, "held by another Git operation");
    await expect(
      h.runtime.runPromise(startParallelRun(h.input, { ...h, git: h.core })),
    ).rejects.toThrow();
    const pending = (await h.runtime.runPromise(h.query.getShellSnapshot())).threads.filter(
      (thread) => thread.parallelRun?.runId === h.input.runId,
    );
    expect(pending).toHaveLength(3);
    expect(
      pending.every((thread) => !thread.worktreePath && !thread.latestTurn && !thread.session),
    ).toBe(true);
    expect(git(h.repo, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
    await fs.unlink(lock);
    await fs.writeFile(path.join(h.repo, "later.txt"), "new source commit");
    git(h.repo, "add", ".");
    git(h.repo, "commit", "-m", "source moved");
    const result = await h.runtime.runPromise(
      startParallelRun(pending[0]!.parallelRun!.request!, {
        ...h,
        git: h.core,
      }),
    );
    expect(result.baseCommit).toBe(base);
    const recovered = (await h.runtime.runPromise(h.query.getShellSnapshot())).threads.filter(
      (thread) => thread.parallelRun?.runId === h.input.runId,
    );
    for (const thread of recovered) {
      expect(thread.workingDirectory).toBe(path.join(thread.worktreePath!, "packages", "app"));
      expect(await fs.readFile(path.join(thread.workingDirectory!, "package.txt"), "utf8")).toBe(
        "nested base",
      );
      expect(git(thread.worktreePath!, "rev-parse", "HEAD")).toBe(base);
    }
  } finally {
    await h.runtime.dispose();
  }
}, 30_000);

async function openRuntime(root: string, repo: string) {
  const config = ServerConfig.layerTest(repo, path.join(root, "home"));
  const runtime = ManagedRuntime.make(
    Layer.mergeAll(
      OrchestrationEngineLive.pipe(
        Layer.provideMerge(OrchestrationProjectionPipelineLive),
        Layer.provideMerge(OrchestrationProjectionSnapshotQueryLive),
        Layer.provideMerge(OrchestrationEventStoreLive),
        Layer.provideMerge(OrchestrationCommandReceiptRepositoryLive),
        Layer.provideMerge(ProviderRuntimeEventRepositoryLive),
        Layer.provideMerge(makeSqlitePersistenceLive(path.join(root, "parallel.sqlite"))),
        Layer.provide(ServerSettingsService.layerTest()),
      ),
      GitCoreLive,
    ).pipe(Layer.provide(config), Layer.provide(NodeServices.layer)),
  );
  const engine = await runtime.runPromise(Effect.service(OrchestrationEngineService));
  const query = await runtime.runPromise(Effect.service(ProjectionSnapshotQuery));
  const core = await runtime.runPromise(Effect.service(GitCore));
  const { getByCommandId: getCommandReceipt } = await runtime.runPromise(
    Effect.service(OrchestrationCommandReceiptRepository),
  );
  const dispatch: Parameters<typeof startParallelRun>[1]["dispatch"] = (command) =>
    engine.dispatch(command as OrchestrationCommand);
  return { runtime, engine, query, core, dispatch, getCommandReceipt };
}

async function harness() {
  const root = await fs.mkdtemp(path.join(tmpdir(), "synara-parallel-test-"));
  roots.push(root);
  const repo = path.join(root, "repo");
  await fs.mkdir(repo);
  git(repo, "init", "-b", "main");
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "user.email", "test@example.com");
  await fs.writeFile(path.join(repo, "base.txt"), "base\n");
  git(repo, "add", ".");
  git(repo, "commit", "-m", "base");
  const opened = await openRuntime(root, repo);
  const { runtime, engine } = opened;
  const createdAt = "2026-10-11T17:00:00.000Z";
  const projectId = ProjectId.makeUnsafe("project");
  const sourceThreadId = ThreadId.makeUnsafe("source");
  await runtime.runPromise(
    engine.dispatch({
      type: "project.create",
      commandId: CommandId.makeUnsafe("project"),
      projectId,
      title: "Project",
      workspaceRoot: repo,
      defaultModelSelection: selection,
      createdAt,
    }),
  );
  await runtime.runPromise(
    engine.dispatch({
      type: "thread.create",
      commandId: CommandId.makeUnsafe("source"),
      threadId: sourceThreadId,
      projectId,
      title: "Source",
      modelSelection: selection,
      runtimeMode: "approval-required",
      interactionMode: "default",
      envMode: "local",
      branch: "main",
      worktreePath: null,
      createdAt,
    }),
  );
  const input: OrchestrationStartParallelRunInput = {
    runId: "11111111-1111-4111-8111-111111111111",
    sourceThreadId,
    prompt: "Implement the task",
    runtimeMode: "approval-required",
    interactionMode: "default",
    attempts: [selection, selection, selection],
    createdAt,
  };
  return {
    root,
    repo,
    ...opened,
    input,
  };
}

it("stages distinct real worktrees at one frozen commit and retries an acknowledged-but-lost turn only once", async () => {
  const h = await harness();
  try {
    const base = git(h.repo, "rev-parse", "HEAD");
    await fs.writeFile(path.join(h.repo, "uncommitted.txt"), "not part of the base");
    let loseReceipt = true;
    await expect(
      h.runtime.runPromise(
        startParallelRun(h.input, {
          ...h,
          git: h.core,
          dispatch: (command) =>
            h.dispatch(command).pipe(
              Effect.flatMap((receipt) => {
                if (
                  loseReceipt &&
                  command.type === "thread.turn.start" &&
                  command.threadId.endsWith("-1")
                ) {
                  loseReceipt = false;
                  return Effect.fail(new Error("lost response"));
                }
                return Effect.succeed(receipt);
              }),
            ),
        }),
      ),
    ).rejects.toThrow("lost response");
    const admittedAttempt = ThreadId.makeUnsafe(`parallel-${h.input.runId}-1`);
    const laterSelection = { ...selection, model: "gpt-5.5" };
    await h.runtime.runPromise(
      h.engine.dispatch({
        type: "thread.meta.update",
        commandId: CommandId.makeUnsafe("change-admitted-attempt-model"),
        threadId: admittedAttempt,
        modelSelection: laterSelection,
      }),
    );
    await h.runtime.runPromise(
      h.engine.dispatch({
        type: "thread.runtime-mode.set",
        commandId: CommandId.makeUnsafe("change-admitted-attempt-runtime"),
        threadId: admittedAttempt,
        runtimeMode: "full-access",
        createdAt: h.input.createdAt,
      }),
    );
    await h.runtime.runPromise(
      h.engine.dispatch({
        type: "thread.interaction-mode.set",
        commandId: CommandId.makeUnsafe("change-admitted-attempt-interaction"),
        threadId: admittedAttempt,
        interactionMode: "plan",
        createdAt: h.input.createdAt,
      }),
    );
    git(h.repo, "add", ".");
    git(h.repo, "commit", "-m", "source moved");
    const result = await h.runtime.runPromise(startParallelRun(h.input, { ...h, git: h.core }));
    expect(result.baseCommit).toBe(base);
    const snapshot = await h.runtime.runPromise(h.query.getSnapshot());
    const attempts = snapshot.threads.filter(
      (thread) => thread.parallelRun?.runId === h.input.runId,
    );
    expect(attempts).toHaveLength(3);
    expect(attempts.find((thread) => thread.id === admittedAttempt)).toMatchObject({
      modelSelection: laterSelection,
      runtimeMode: "full-access",
      interactionMode: "plan",
    });
    expect(new Set(attempts.map((thread) => thread.worktreePath)).size).toBe(3);
    for (const attempt of attempts) {
      expect(attempt.parentThreadId).toBeNull();
      expect(attempt.session?.threadId).toBe(attempt.id);
      expect(git(attempt.worktreePath!, "rev-parse", "HEAD")).toBe(base);
      expect(attempt.messages.filter((message) => message.role === "user")).toHaveLength(1);
      await expect(
        fs.stat(path.join(attempt.worktreePath!, "uncommitted.txt")),
      ).rejects.toMatchObject({ code: "ENOENT" });
    }
    await fs.writeFile(path.join(attempts[0]!.worktreePath!, "only-first.txt"), "independent");
    await expect(
      fs.stat(path.join(attempts[1]!.worktreePath!, "only-first.txt")),
    ).rejects.toMatchObject({ code: "ENOENT" });
    await expect(
      h.runtime.runPromise(
        startParallelRun({ ...h.input, prompt: "changed task" }, { ...h, git: h.core }),
      ),
    ).rejects.toThrow("already bound");
  } finally {
    await h.runtime.dispose();
  }
}, 30_000);

it("refuses an oversized batch before creating any attempt", async () => {
  const h = await harness();
  try {
    await expect(
      h.runtime.runPromise(
        startParallelRun({ ...h.input, attempts: Array(4).fill(selection) }, { ...h, git: h.core }),
      ),
    ).rejects.toThrow("two or three");
    expect(git(h.repo, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);
  } finally {
    await h.runtime.dispose();
  }
}, 30_000);

it("preserves a pending attempt's permission change at serialized turn admission", async () => {
  const h = await harness();
  try {
    const pendingAttempt = ThreadId.makeUnsafe(`parallel-${h.input.runId}-1`);
    await expect(
      h.runtime.runPromise(
        startParallelRun(
          { ...h.input, runtimeMode: "full-access" },
          {
            ...h,
            git: h.core,
            dispatch: (command) =>
              command.type === "thread.turn.start" && command.threadId === pendingAttempt
                ? h.engine
                    .dispatch({
                      type: "thread.runtime-mode.set",
                      commandId: CommandId.makeUnsafe("limit-unadmitted-attempt"),
                      threadId: pendingAttempt,
                      runtimeMode: "approval-required",
                      createdAt: h.input.createdAt,
                    })
                    .pipe(Effect.andThen(h.dispatch(command)))
                : h.dispatch(command),
          },
        ),
      ),
    ).rejects.toThrow("The unfinished parallel attempt changed");

    const attempts = (await h.runtime.runPromise(h.query.getSnapshot())).threads.filter(
      (thread) => thread.parallelRun?.runId === h.input.runId,
    );
    expect(attempts).toHaveLength(3);
    expect(attempts.find((thread) => thread.id === pendingAttempt)).toMatchObject({
      runtimeMode: "approval-required",
      session: null,
      messages: [],
    });
    expect(attempts.filter((thread) => thread.messages.length > 0)).toHaveLength(1);
  } finally {
    await h.runtime.dispose();
  }
}, 30_000);

it("stages and admits a shared run once when clients launch concurrently", async () => {
  const h = await harness();
  try {
    const [first, second] = await h.runtime.runPromise(
      Effect.all(
        [
          startParallelRun(h.input, { ...h, git: h.core }),
          startParallelRun(h.input, { ...h, git: h.core }),
        ],
        { concurrency: "unbounded" },
      ),
    );
    expect(second).toEqual(first);
    const attempts = (await h.runtime.runPromise(h.query.getSnapshot())).threads.filter(
      (thread) => thread.parallelRun?.runId === h.input.runId,
    );
    expect(attempts).toHaveLength(3);
    expect(new Set(attempts.map((thread) => thread.worktreePath)).size).toBe(3);
    expect(
      attempts.map((thread) => thread.messages.filter((message) => message.role === "user").length),
    ).toEqual([1, 1, 1]);
    expect(git(h.repo, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(4);
  } finally {
    await h.runtime.dispose();
  }
}, 30_000);

it("recovers a partially staged launch from persisted metadata before starting any provider work", async () => {
  const h = await harness();
  try {
    const base = git(h.repo, "rev-parse", "HEAD");
    let lost = true;
    await expect(
      h.runtime.runPromise(
        startParallelRun(h.input, {
          ...h,
          git: h.core,
          dispatch: (command) =>
            h.dispatch(command).pipe(
              Effect.flatMap((receipt) => {
                if (lost && command.type === "thread.create" && command.threadId.endsWith("-1")) {
                  lost = false;
                  return Effect.fail(new Error("lost staging receipt"));
                }
                return Effect.succeed(receipt);
              }),
            ),
        }),
      ),
    ).rejects.toThrow("lost staging receipt");
    const staged = (await h.runtime.runPromise(h.query.getShellSnapshot())).threads.filter(
      (thread) => thread.parallelRun?.runId === h.input.runId,
    );
    expect(staged).toHaveLength(2);
    expect(staged.every((thread) => thread.latestTurn === null && thread.session === null)).toBe(
      true,
    );
    const savedRequest = staged[0]!.parallelRun!.request!;
    expect(savedRequest).toEqual(h.input);
    await fs.writeFile(path.join(h.repo, "later.txt"), "later");
    git(h.repo, "add", ".");
    git(h.repo, "commit", "-m", "later");
    const recovered = await h.runtime.runPromise(
      startParallelRun(savedRequest, { ...h, git: h.core }),
    );
    expect(recovered.baseCommit).toBe(base);
    const attempts = (await h.runtime.runPromise(h.query.getShellSnapshot())).threads.filter(
      (thread) => thread.parallelRun?.runId === h.input.runId,
    );
    expect(attempts).toHaveLength(3);
    expect(
      attempts.every(
        (thread) =>
          thread.session?.status === "starting" && thread.runtimeMode === "approval-required",
      ),
    ).toBe(true);
  } finally {
    await h.runtime.dispose();
  }
}, 30_000);

it.each([
  { fixture: "a saved directory", legacy: false, firstUnattachedIndex: 0 },
  { fixture: "a legacy attached attempt", legacy: true, firstUnattachedIndex: 1 },
])(
  "reuses the working directory from $fixture after a runtime restart",
  async ({ legacy, firstUnattachedIndex }) => {
    const h = await harness();
    let ownedRuntime = h.runtime;
    try {
      const workingDirectory = path.join(h.repo, "packages", "app");
      await fs.mkdir(workingDirectory, { recursive: true });
      await fs.writeFile(path.join(workingDirectory, "app.txt"), "frozen working directory");
      git(h.repo, "add", ".");
      git(h.repo, "commit", "-m", "nested launch directory");
      const base = git(h.repo, "rev-parse", "HEAD");
      await h.runtime.runPromise(
        h.engine.dispatch({
          type: "thread.meta.update",
          commandId: CommandId.makeUnsafe("launch-directory"),
          threadId: h.input.sourceThreadId,
          workingDirectory,
        }),
      );

      await expect(
        h.runtime.runPromise(
          startParallelRun(h.input, {
            ...h,
            git: h.core,
            dispatch: (command) => {
              if (
                command.type === "thread.meta.update" &&
                command.commandId === `parallel:${h.input.runId}:attach:${firstUnattachedIndex}`
              ) {
                return Effect.fail(new Error("interrupted before worktree attachment"));
              }
              if (legacy && command.type === "thread.create" && command.parallelRun) {
                const { relativeWorkingDirectory: _directory, ...oldRecord } = command.parallelRun;
                return h.dispatch({ ...command, parallelRun: oldRecord });
              }
              return h.dispatch(command);
            },
          }),
        ),
      ).rejects.toThrow("interrupted before worktree attachment");
      const orphan = (
        await h.runtime.runPromise(h.core.listBranches({ cwd: h.repo }))
      ).branches.find(
        (branch) => branch.name === `synara/parallel/${h.input.runId}/${firstUnattachedIndex + 1}`,
      )?.worktreePath;
      expect(orphan).toBeDefined();
      await ownedRuntime.dispose();

      const reopened = await openRuntime(h.root, h.repo);
      ownedRuntime = reopened.runtime;
      const pending = (
        await reopened.runtime.runPromise(reopened.query.getShellSnapshot())
      ).threads.filter((thread) => thread.parallelRun?.runId === h.input.runId);
      expect(pending).toHaveLength(3);
      expect(pending.filter((thread) => thread.worktreePath)).toHaveLength(firstUnattachedIndex);
      expect(pending.every((thread) => !thread.latestTurn)).toBe(true);
      const savedRequest = pending[0]!.parallelRun!.request!;
      await reopened.runtime.runPromise(
        reopened.engine.dispatch({
          type: "thread.meta.update",
          commandId: CommandId.makeUnsafe("changed-source-directory"),
          threadId: h.input.sourceThreadId,
          workingDirectory: h.repo,
        }),
      );
      await fs.writeFile(path.join(h.repo, "later.txt"), "later");
      git(h.repo, "add", ".");
      git(h.repo, "commit", "-m", "advance source after restart");

      const recovered = await reopened.runtime.runPromise(
        startParallelRun(savedRequest, {
          ...reopened,
          git: reopened.core,
        }),
      );
      const attempts = await reopened.runtime.runPromise(
        reopened.query.getThreadShellsByIds(recovered.threadIds),
      );
      expect(recovered.baseCommit).toBe(base);
      expect(
        attempts.find((thread) => thread.id === recovered.threadIds[firstUnattachedIndex])
          ?.worktreePath,
      ).toBe(orphan);
      expect(attempts).toHaveLength(3);
      for (const thread of attempts) {
        expect(thread.workingDirectory).toBe(path.join(thread.worktreePath!, "packages", "app"));
        expect(git(thread.worktreePath!, "rev-parse", "HEAD")).toBe(base);
      }
    } finally {
      await ownedRuntime.dispose();
    }
  },
  30_000,
);

it("keeps a moved, unstarted worktree and refuses to launch the partial batch", async () => {
  const h = await harness();
  try {
    await expect(
      h.runtime.runPromise(
        startParallelRun(h.input, {
          ...h,
          git: h.core,
          dispatch: (command) =>
            h
              .dispatch(command)
              .pipe(
                Effect.flatMap((receipt) =>
                  command.type === "thread.meta.update"
                    ? Effect.fail(new Error("interrupted after worktree attachment"))
                    : Effect.succeed(receipt),
                ),
              ),
        }),
      ),
    ).rejects.toThrow("interrupted after worktree attachment");
    const pending = (await h.runtime.runPromise(h.query.getShellSnapshot())).threads.filter(
      (thread) => thread.parallelRun?.runId === h.input.runId,
    );
    const attached = pending.find((thread) => thread.parallelRun?.index === 0)!;
    const moved = path.join(h.root, "moved-attempt");
    git(h.repo, "worktree", "move", attached.worktreePath!, moved);
    await expect(fs.stat(attached.worktreePath!)).rejects.toMatchObject({ code: "ENOENT" });

    await expect(
      h.runtime.runPromise(startParallelRun(h.input, { ...h, git: h.core })),
    ).rejects.toThrow("An unfinished attempt has changed");

    const after = (await h.runtime.runPromise(h.query.getSnapshot())).threads.filter(
      (thread) => thread.parallelRun?.runId === h.input.runId,
    );
    expect(after).toHaveLength(3);
    expect(after.every((thread) => thread.session === null && thread.messages.length === 0)).toBe(
      true,
    );
    expect(git(h.repo, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(2);
    expect(await fs.readFile(path.join(moved, "base.txt"), "utf8")).toBe("base\n");
  } finally {
    await h.runtime.dispose();
  }
}, 30_000);

it("rejects a source directory outside the frozen commit before staging any attempt", async () => {
  const h = await harness();
  try {
    const workingDirectory = path.join(h.repo, "untracked-package");
    await fs.mkdir(workingDirectory);
    await fs.writeFile(path.join(workingDirectory, "package.json"), "{}");
    await h.runtime.runPromise(
      h.engine.dispatch({
        type: "thread.meta.update",
        commandId: CommandId.makeUnsafe("untracked-source-cwd"),
        threadId: h.input.sourceThreadId,
        workingDirectory,
      }),
    );

    await expect(
      h.runtime.runPromise(startParallelRun(h.input, { ...h, git: h.core })),
    ).rejects.toThrow("The source has no repository workspace");
    const staged = (await h.runtime.runPromise(h.query.getShellSnapshot())).threads.filter(
      (thread) => thread.parallelRun?.runId === h.input.runId,
    );
    expect(staged).toEqual([]);
    expect(git(h.repo, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(1);

    git(h.repo, "add", ".");
    git(h.repo, "commit", "-m", "track source directory");
    const result = await h.runtime.runPromise(startParallelRun(h.input, { ...h, git: h.core }));
    expect(result.threadIds).toHaveLength(3);
    expect(result.baseCommit).toBe(git(h.repo, "rev-parse", "HEAD"));
  } finally {
    await h.runtime.dispose();
  }
}, 30_000);

it.each([false, true])(
  "recovers through linked worktree storage with linked source checkout=%s",
  async (linkedSource) => {
    const h = await harness();
    try {
      const relativeCwd = path.join("packages", "app");
      await fs.mkdir(path.join(h.repo, relativeCwd), { recursive: true });
      await fs.writeFile(path.join(h.repo, relativeCwd, "package.txt"), "frozen linked directory");
      git(h.repo, "add", ".");
      git(h.repo, "commit", "-m", "nested source");
      const base = git(h.repo, "rev-parse", "HEAD");
      const linkedCheckout = path.join(h.root, "linked-source");
      await fs.symlink(h.repo, linkedCheckout, "junction");
      await h.runtime.runPromise(
        h.engine.dispatch({
          type: "thread.meta.update",
          commandId: CommandId.makeUnsafe("linked-source-cwd"),
          threadId: h.input.sourceThreadId,
          workingDirectory: path.join(linkedSource ? linkedCheckout : h.repo, relativeCwd),
        }),
      );
      const linkedWorktrees = path.join(h.root, "home", "worktrees");
      const physicalWorktrees = path.join(h.root, "physical-worktrees");
      await fs.mkdir(physicalWorktrees);
      await fs.symlink(physicalWorktrees, linkedWorktrees, "junction");

      await expect(
        h.runtime.runPromise(
          startParallelRun(h.input, {
            ...h,
            git: h.core,
            dispatch: (command) =>
              h
                .dispatch(command)
                .pipe(
                  Effect.flatMap((receipt) =>
                    command.type === "thread.meta.update"
                      ? Effect.fail(new Error("interrupted after linked attachment"))
                      : Effect.succeed(receipt),
                  ),
                ),
          }),
        ),
      ).rejects.toThrow("interrupted after linked attachment");

      const result = await h.runtime.runPromise(startParallelRun(h.input, { ...h, git: h.core }));
      const attempts = await h.runtime.runPromise(h.query.getThreadShellsByIds(result.threadIds));
      const physicalWorktreeRoot = await fs.realpath(physicalWorktrees);
      expect(result.baseCommit).toBe(base);
      expect(attempts).toHaveLength(3);
      for (const attempt of attempts) {
        expect(attempt.worktreePath).toContain(linkedWorktrees + path.sep);
        expect(await fs.realpath(attempt.worktreePath!)).toContain(physicalWorktreeRoot + path.sep);
        expect(attempt.workingDirectory).toBe(path.join(attempt.worktreePath!, relativeCwd));
        expect(git(attempt.workingDirectory!, "rev-parse", "HEAD")).toBe(base);
        expect(await fs.readFile(path.join(attempt.workingDirectory!, "package.txt"), "utf8")).toBe(
          "frozen linked directory",
        );
      }
    } finally {
      await h.runtime.dispose();
    }
  },
  30_000,
);

it("refuses to launch from a source subdirectory linked outside its checkout", async () => {
  const h = await harness();
  try {
    const otherCheckout = path.join(h.root, "other-checkout");
    git(h.repo, "worktree", "add", "--detach", otherCheckout, "HEAD");
    const escapedDirectory = path.join(h.repo, "escaped-directory");
    await fs.symlink(otherCheckout, escapedDirectory, "junction");
    await h.runtime.runPromise(
      h.engine.dispatch({
        type: "thread.meta.update",
        commandId: CommandId.makeUnsafe("escaped-source-cwd"),
        threadId: h.input.sourceThreadId,
        workingDirectory: escapedDirectory,
      }),
    );

    await expect(
      h.runtime.runPromise(startParallelRun(h.input, { ...h, git: h.core })),
    ).rejects.toThrow("The source directory is outside its repository");
    const attempts = (await h.runtime.runPromise(h.query.getShellSnapshot())).threads.filter(
      (thread) => thread.parallelRun?.runId === h.input.runId,
    );
    expect(attempts).toEqual([]);
    expect(git(h.repo, "worktree", "list", "--porcelain").match(/^worktree /gm)).toHaveLength(2);
  } finally {
    await h.runtime.dispose();
  }
}, 30_000);
