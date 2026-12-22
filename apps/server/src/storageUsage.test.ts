import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import type { ServerStorageUsage } from "@synara/contracts";
import { Effect, Layer, ManagedRuntime } from "effect";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { ServerConfig } from "./config.ts";
import { GitCoreLive } from "./git/Layers/GitCore.ts";
import { GitCore, type GitCoreShape } from "./git/Services/GitCore.ts";
import { listManagedWorktrees } from "./managedWorktrees.ts";
import { runProcess } from "./processRunner.ts";
import { measureWorktreeBytes, SHARED_DEPENDENCIES_EXCLUDED } from "./storageSize.ts";
import { makeStorageUsage, type StorageOwners, type StorageUsageService } from "./storageUsage.ts";

const runtime = ManagedRuntime.make(
  GitCoreLive.pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "synara-storage-git-" })),
    Layer.provide(NodeServices.layer),
  ),
);
let git: GitCoreShape;
let root: string;
let repo: string;
let worktreesDir: string;
let owners: StorageOwners;

const DAY_MS = 24 * 60 * 60_000;
const OLD = new Date(Date.now() - 3 * DAY_MS);

const runGit = async (cwd: string, ...args: string[]) =>
  (
    await runProcess(
      "git",
      ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-C", cwd, ...args],
      {},
    )
  ).stdout.trim();

async function addWorktree(name: string, options: { detached?: boolean; fresh?: boolean } = {}) {
  const target = path.join(worktreesDir, name, "app");
  await fs.mkdir(path.dirname(target), { recursive: true });
  await runGit(
    repo,
    "worktree",
    "add",
    ...(options.detached ? ["--detach"] : ["-b", `task/${name}`]),
    target,
  );
  if (!options.fresh) await fs.utimes(path.join(target, ".git"), OLD, OLD);
  return fs.realpath(target);
}

const exists = (target: string) =>
  fs.lstat(target).then(
    () => true,
    () => false,
  );

async function withStorage<A>(
  run: (storage: StorageUsageService) => Promise<A>,
  stopWorktreeSetup: (worktreePath: string) => Promise<void> = async () => {},
): Promise<A> {
  const stateDir = path.join(root, "userdata");
  return Effect.runPromise(
    Effect.scoped(
      makeStorageUsage({
        config: {
          baseDir: root,
          homeDir: path.join(root, "home"),
          stateDir,
          dbPath: path.join(stateDir, "state.sqlite"),
          attachmentsDir: path.join(stateDir, "attachments"),
          logsDir: path.join(stateDir, "logs"),
          providerLogsDir: path.join(stateDir, "logs", "provider"),
          worktreesDir,
        },
        git,
        listWorktrees: Effect.suspend(() => listManagedWorktrees({ worktreesDir, git })),
        readOwners: Effect.sync(() => owners),
        stopWorktreeSetup,
      }).pipe(Effect.flatMap((storage) => Effect.promise(() => run(storage)))),
    ),
  );
}

async function settled(storage: StorageUsageService): Promise<ServerStorageUsage> {
  return vi.waitFor(
    async () => {
      const usage = await Effect.runPromise(storage.read({}));
      expect(usage.scan).toBeNull();
      expect(usage.cleanup?.running ?? false).toBe(false);
      return usage;
    },
    { timeout: 20_000, interval: 25 },
  );
}

const statusOf = (usage: ServerStorageUsage, worktreePath: string) =>
  usage.worktrees.find((entry) => entry.path === worktreePath)?.status;

beforeAll(async () => {
  git = await runtime.runPromise(Effect.service(GitCore));
});

afterAll(() => runtime.dispose());

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), "synara-storage-")));
  repo = path.join(root, "repos", "app");
  worktreesDir = path.join(root, "worktrees");
  owners = { threads: [], activeDirectories: [] };
  await fs.mkdir(repo, { recursive: true });
  await fs.mkdir(path.join(root, "userdata", "logs", "terminals"), { recursive: true });
  await runGit(repo, "init", "-b", "main");
  await fs.writeFile(path.join(repo, "README.md"), "hello\n");
  await runGit(repo, "add", ".");
  await runGit(repo, "commit", "-m", "first");
});

afterEach(() => fs.rm(root, { recursive: true, force: true }));

describe("storage usage", () => {
  it("marks a worktree safe only when nothing would be lost", async () => {
    const archived = await addWorktree("archived");
    const active = await addWorktree("active");
    const project = await addWorktree("project");
    const edited = await addWorktree("edited");
    const stranded = await addWorktree("stranded", { detached: true });
    const fresh = await addWorktree("fresh", { fresh: true });
    const freshArchived = await addWorktree("fresh-archived", { fresh: true });
    await fs.writeFile(path.join(edited, "notes.txt"), "draft");
    await runGit(stranded, "commit", "--allow-empty", "-m", "only here");
    owners = {
      threads: [
        { id: "archived", archivedAt: OLD.toISOString(), worktreePath: archived },
        { id: "active", associatedWorktreePath: active },
        { id: "fresh", archivedAt: OLD.toISOString(), worktreePath: freshArchived },
      ],
      activeDirectories: [path.join(project, "packages", "web"), repo],
    };

    await withStorage(async (storage) => {
      const usage = await settled(storage);
      expect(usage.scanError).toBeNull();
      expect(
        Object.fromEntries(usage.worktrees.map((entry) => [entry.name, entry.status])),
      ).toEqual({
        active: "in-use",
        archived: "safe",
        edited: "uncommitted-changes",
        fresh: "recent",
        "fresh-archived": "safe",
        project: "in-use",
        stranded: "unreferenced-commits",
      });
      expect(usage.worktrees.every((entry) => (entry.bytes ?? 0) > 0)).toBe(true);
    });
  });

  it("deletes only worktrees that are still safe and keeps their branches", async () => {
    const removed = await addWorktree("removed");
    const reopened = await addWorktree("reopened");
    const edited = await addWorktree("edited");

    await withStorage(async (storage) => {
      const before = await settled(storage);
      expect(before.worktrees.map((entry) => entry.status)).toEqual(["safe", "safe", "safe"]);

      owners = { threads: [{ id: "reopened", worktreePath: reopened }], activeDirectories: [] };
      await fs.writeFile(path.join(edited, "late.txt"), "late edit");
      const started = await Effect.runPromise(
        storage.clean({
          target: "worktrees",
          paths: [removed, reopened, edited, path.join(root, "repos")],
        }),
      );
      expect(started.cleanup).toMatchObject({ running: true, total: 3 });
      await expect(Effect.runPromise(storage.clean({ target: "logs" }))).rejects.toThrow(
        "already running",
      );

      const during = await vi.waitFor(
        async () => {
          const { cleanup } = await Effect.runPromise(storage.read({}));
          expect(cleanup?.currentPath).toBeTruthy();
          return cleanup?.currentPath;
        },
        { interval: 1 },
      );
      expect([removed, reopened, edited]).toContain(during);

      const after = await settled(storage);
      expect(after.cleanup).toMatchObject({ removed: 1, completed: 3, currentPath: null });
      expect(after.cleanup?.freedBytes).toBeGreaterThan(0);
      expect(after.cleanup?.failures.map((failure) => failure.name).toSorted()).toEqual([
        "app / edited",
        "app / reopened",
      ]);
      expect(statusOf(after, reopened)).toBe("in-use");
      expect(statusOf(after, edited)).toBe("uncommitted-changes");
    });

    expect(await exists(path.dirname(removed))).toBe(false);
    expect(await exists(path.join(edited, "late.txt"))).toBe(true);
    expect(await exists(reopened)).toBe(true);
    expect(await exists(repo)).toBe(true);
    expect(await runGit(repo, "branch", "--list", "task/removed")).toContain("task/removed");
  });

  it("keeps a worktree whose chat is restored while Git is checking it", async () => {
    const restored = await addWorktree("restored");
    owners = {
      threads: [{ id: "chat", archivedAt: OLD.toISOString(), worktreePath: restored }],
      activeDirectories: [],
    };

    await withStorage(
      async (storage) => {
        expect(statusOf(await settled(storage), restored)).toBe("safe");
        await Effect.runPromise(storage.clean({ target: "worktrees", paths: [restored] }));
        const after = await settled(storage);
        expect(after.cleanup).toMatchObject({ removed: 0, completed: 1 });
        expect(statusOf(after, restored)).toBe("in-use");
      },
      async () => {
        owners = { threads: [{ id: "chat", worktreePath: restored }], activeDirectories: [] };
      },
    );
    expect(await exists(restored)).toBe(true);
  });

  it("shows the folders that make a listed worktree heavy and nothing outside it", async () => {
    const heavy = await addWorktree("heavy");
    const fill = async (kilobytes: number, ...segments: string[]) => {
      const file = path.join(heavy, ...segments);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, Buffer.alloc(kilobytes * 1024, 1));
    };
    await fill(900, "apps", "desktop", "dist", "bundle.js");
    await fill(400, "apps", "web", "src", "data.json");
    await fill(300, "docs", "video.mp4");
    await fill(200, "notes.bin");

    await withStorage(async (storage) => {
      await settled(storage);
      const { folders, otherBytes } = await Effect.runPromise(storage.readFolders(heavy));
      expect(folders.map((folder) => folder.path)).toEqual([
        path.join("apps", "desktop", "dist"),
        path.join("apps", "web", "src"),
        "docs",
      ]);
      expect(folders[0]!.bytes).toBeGreaterThanOrEqual(900 * 1024);
      expect(otherBytes).toBeGreaterThanOrEqual(200 * 1024);
      expect(otherBytes).toBeLessThan(300 * 1024);

      await expect(Effect.runPromise(storage.readFolders(repo))).rejects.toThrow(
        "no longer listed",
      );
    });
  });

  it("removes rotated logs and leaves live logs and terminal history", async () => {
    const logs = path.join(root, "userdata", "logs");
    const kept = ["server.log", "server-child.log", path.join("terminals", "pty.log.1")];
    const rotated = ["server-child.log.1", "server-child.log.2"];
    for (const name of [...kept, ...rotated]) {
      await fs.writeFile(path.join(logs, name), "x".repeat(8_192));
    }

    await withStorage(async (storage) => {
      expect((await settled(storage)).removableLogBytes).toBeGreaterThan(0);
      const usage = await Effect.runPromise(storage.clean({ target: "logs" }));
      expect(usage.removableLogBytes).toBe(0);
      expect(usage.cleanup).toMatchObject({ target: "logs", running: false, removed: 2 });
    });

    for (const name of kept) expect(await exists(path.join(logs, name))).toBe(true);
    for (const name of rotated) expect(await exists(path.join(logs, name))).toBe(false);
  });
});

describe("log cleanup", () => {
  const rotatedLog = () => path.join(root, "userdata", "logs", "server-child.log.1");

  beforeEach(() => fs.writeFile(rotatedLog(), "x".repeat(8_192)));

  it("holds off a worktree cleanup that starts at the same time", async () => {
    const worktree = await addWorktree("waiting");
    await withStorage(async (storage) => {
      await settled(storage);
      const [logs, worktrees] = await Promise.allSettled([
        Effect.runPromise(storage.clean({ target: "logs" })),
        Effect.runPromise(storage.clean({ target: "worktrees", paths: [worktree] })),
      ]);
      expect(logs.status).toBe("fulfilled");
      expect(worktrees).toMatchObject({
        status: "rejected",
        reason: { message: "A cleanup is already running." },
      });
    });
    expect(await exists(worktree)).toBe(true);
  });

  it.runIf(process.platform !== "win32")("can be retried after it fails", async () => {
    const directory = path.dirname(rotatedLog());
    await withStorage(async (storage) => {
      await settled(storage);
      await fs.chmod(directory, 0o555);
      try {
        await expect(Effect.runPromise(storage.clean({ target: "logs" }))).rejects.toThrow();
      } finally {
        await fs.chmod(directory, 0o755);
      }
      const usage = await Effect.runPromise(storage.clean({ target: "logs" }));
      expect(usage.cleanup).toMatchObject({ running: false, removed: 1 });
    });
  });
});

describe("measureWorktreeBytes", () => {
  it.runIf(SHARED_DEPENDENCIES_EXCLUDED)(
    "leaves cloned dependencies out but counts the caches inside them",
    async () => {
      const worktree = path.join(root, "sized");
      const write = async (relativePath: string, bytes: number) => {
        await fs.mkdir(path.dirname(path.join(worktree, relativePath)), { recursive: true });
        await fs.writeFile(path.join(worktree, relativePath), Buffer.alloc(bytes, 1));
      };
      await write("src/index.ts", 200_000);
      await write("apps/web/node_modules/library/index.js", 4_000_000);
      await write("apps/web/node_modules/.vite/deps.js", 600_000);

      const bytes = await measureWorktreeBytes(worktree);
      expect(bytes).toBeGreaterThanOrEqual(800_000);
      expect(bytes).toBeLessThan(1_500_000);
    },
  );
});
