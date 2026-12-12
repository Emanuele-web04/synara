import { withWorktreeLifecycle, withWorktreeRemoval } from "./worktreeLifecycle";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";

import type { OrchestrationThread } from "@synara/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer, ManagedRuntime, Option } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import { ServerConfig } from "./config";
import { GitCommandError } from "./git/Errors";
import { GitCoreLive } from "./git/Layers/GitCore";
import { GitCore, type GitCoreShape } from "./git/Services/GitCore.ts";
import type { ManagedWorktreeMergeCleanup, ManagedWorktreeThreadRef } from "./managedWorktrees.ts";
import type { ProjectionSnapshotQueryShape } from "./orchestration/Services/ProjectionSnapshotQuery.ts";
import {
  archivedWorktreeHasNoOtherOwners,
  classifyManagedWorktreeRemovalCandidates,
  discardManagedWorktreeResidue,
  hasUncapturedWorktreeUsage,
  isManagedWorktreePath,
  isManagedWorktreePathCanonical,
  listManagedWorktrees,
  managedWorktreeCleanupReport,
  MANAGED_WORKTREE_RETENTION_COUNT,
  MANAGED_WORKTREE_SNAPSHOT_RETENTION_MS,
  pruneArchivedManagedWorktrees,
  pruneExpiredManagedWorktreeSnapshots,
  pruneProjectedArchivedManagedWorktrees,
  reclaimDeletedManagedWorktree,
} from "./managedWorktrees.ts";

it("keeps an archived checkout when another task reaches it through a symlink", async () => {
  const root = await makeTemporaryRoot();
  const managed = path.join(root, "managed");
  const alias = path.join(root, "alias");
  const worktree = path.join(managed, "project", "task");
  await fs.mkdir(worktree, { recursive: true });
  await fs.symlink(managed, alias);

  expect(
    await Effect.runPromise(
      isManagedWorktreePathCanonical({ worktreesDir: alias, worktreePath: worktree }),
    ),
  ).toBe(true);
  expect(
    await Effect.runPromise(
      archivedWorktreeHasNoOtherOwners({
        worktreePath: worktree,
        threadId: "archived",
        threads: [
          { id: "archived", archivedAt: "2026-09-25T00:00:00.000Z", worktreePath: worktree },
          {
            id: "other",
            archivedAt: "2026-09-25T00:00:00.000Z",
            worktreePath: path.join(alias, "project", "task"),
          },
        ],
      }),
    ),
  ).toBe(false);
});

it("protects nested real and aliased working directories without promoting them to owners", async () => {
  const root = await makeTemporaryRoot();
  const worktreePath = path.join(root, "checkout");
  const nestedPath = path.join(worktreePath, "nested");
  const siblingPath = path.join(root, "checkout-older");
  const alias = path.join(root, "alias");
  await fs.mkdir(nestedPath, { recursive: true });
  await fs.mkdir(siblingPath);
  await fs.symlink(worktreePath, alias, "junction");

  const archivedOwner = {
    id: "owner",
    archivedAt: "2026-08-01T00:00:00Z",
    worktreePath,
    effectiveCwd: nestedPath,
    busy: false,
  };
  const deleted = {
    id: "deleted",
    deletedAt: "2026-08-01T00:00:00Z",
    effectiveCwd: nestedPath,
    busy: false,
  };
  const protects = (
    threads: ReadonlyArray<ManagedWorktreeThreadRef>,
    projectRoots: ReadonlyArray<string> = [],
  ) => Effect.runPromise(hasUncapturedWorktreeUsage({ threads, projectRoots, worktreePath }));

  expect(await protects([archivedOwner, deleted], [root, siblingPath])).toBe(false);
  expect(await protects([archivedOwner], [path.join(alias, "nested")])).toBe(true);
  expect(
    await protects([archivedOwner, { id: "active", effectiveCwd: path.join(alias, "nested") }]),
  ).toBe(true);
  expect(await protects([archivedOwner, { ...deleted, runtimeCwd: nestedPath }])).toBe(true);
  expect(
    await protects([
      archivedOwner,
      {
        id: "restorable",
        archivedAt: "2026-08-01T00:00:00Z",
        effectiveCwd: nestedPath,
        busy: false,
      },
    ]),
  ).toBe(true);
});

const temporaryRoots: string[] = [];

async function makeManagedRoot(count: number) {
  const root = await fs.mkdtemp(path.join(tmpdir(), "synara-managed-worktrees-"));
  temporaryRoots.push(root);
  const paths: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const worktreePath = path.join(root, `task-${index}`, "synara");
    await fs.mkdir(worktreePath, { recursive: true });
    await fs.writeFile(path.join(worktreePath, ".git"), "gitdir: /tmp/repo/.git/worktrees/test\n");
    paths.push(await fs.realpath(worktreePath));
  }
  return { root, paths };
}

function cleanStatusDetails() {
  return Effect.succeed({
    isRepo: true,
    hasOriginRemote: false,
    isDefaultBranch: false,
    upstreamRef: null,
    branch: "synara/test",
    hasWorkingTreeChanges: false,
    stagedCount: 0,
    unstagedCount: 0,
    untrackedCount: 0,
  });
}

function dirtyStatusDetails() {
  return Effect.succeed({
    isRepo: true,
    hasOriginRemote: false,
    isDefaultBranch: false,
    upstreamRef: null,
    branch: "synara/test",
    hasWorkingTreeChanges: true,
    stagedCount: 0,
    unstagedCount: 1,
    untrackedCount: 0,
  });
}

function makeGit(input: {
  readonly removals: string[];
  readonly snapshots?: string[];
  readonly dirtyPaths?: ReadonlySet<string>;
}) {
  return {
    execute: ({ cwd, args }: { cwd: string; args: ReadonlyArray<string> }) =>
      Effect.succeed(
        args[0] === "ls-files"
          ? { code: 0, stdout: "", stderr: "" }
          : {
              code: 0,
              stdout: `worktree /repo/project\nHEAD abc\nbranch refs/heads/main\n\nworktree ${cwd}\nHEAD abc\ndetached\n`,
              stderr: "",
            },
      ),
    withMutation: (_cwd: string, effect: Effect.Effect<unknown, unknown, unknown>) => effect,
    snapshotWorktree: ({ outputPath }: { outputPath: string }) =>
      Effect.sync(() => {
        input.snapshots?.push(outputPath);
      }),
    statusDetails: (cwd: string) =>
      input.dirtyPaths?.has(cwd) ? dirtyStatusDetails() : cleanStatusDetails(),
    removeWorktree: ({ path: worktreePath }: { path: string }) =>
      Effect.sync(() => input.removals.push(worktreePath)),
  } as unknown as GitCoreShape;
}

async function makeTemporaryRoot(prefix = "synara-managed-worktree-residue-") {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), prefix)));
  temporaryRoots.push(root);
  return root;
}

async function writeSnapshot(
  snapshotsDir: string,
  name: string,
  manifest: Record<string, unknown> | null,
) {
  const snapshotPath = path.join(snapshotsDir, name);
  await fs.mkdir(path.join(snapshotPath, "files"), { recursive: true });
  await fs.writeFile(path.join(snapshotPath, "changes.patch"), "");
  if (manifest !== null) {
    await fs.writeFile(path.join(snapshotPath, "snapshot.json"), JSON.stringify(manifest));
  }
  return snapshotPath;
}

function snapshotDigest(worktreePath: string) {
  return createHash("sha256").update(worktreePath).digest("hex").slice(0, 12);
}

async function pathExists(target: string) {
  return fs.stat(target).then(
    () => true,
    () => false,
  );
}

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => fs.rm(root, { recursive: true })));
});

describe("managed worktrees", () => {
  it.each([
    "merged",
    "disabled",
    "active",
    "busy",
    "dirty",
    "follow-up",
    "closed",
    "lookup-failed",
    "shared-unmerged",
    "shared-busy-deleted",
    "protected",
    "detached",
    "restored-during-snapshot",
    "restored-after-final-check",
    "snapshot-failed",
  ])("verifies merge-aware removal safety: %s", async (scenario) => {
    const { root, paths } = await makeManagedRoot(1);
    const removals: string[] = [];
    const snapshots: string[] = [];
    const head = "a".repeat(40);
    const pr = {
      number: 1,
      title: "Change",
      url: "https://github.com/example/repo/pull/1",
      headBranch: "synara/test",
      baseBranch: "main",
      state: "merged" as const,
    };
    const thread: ManagedWorktreeThreadRef = {
      id: "owner",
      archivedAt: scenario === "active" ? null : "2026-10-10T00:00:00Z",
      worktreePath: paths[0]!,
      lastKnownPr: pr,
      busy: scenario === "busy",
    };
    const threads = [
      thread,
      ...(scenario === "shared-unmerged"
        ? [{ ...thread, id: "sibling", lastKnownPr: { ...pr, number: 12, url: pr.url + "2" } }]
        : []),
      ...(scenario === "shared-busy-deleted"
        ? [
            {
              ...thread,
              id: "deleted-sibling",
              archivedAt: null,
              deletedAt: "2026-10-09T00:00:00Z",
              lastKnownPr: null,
              busy: true,
            },
          ]
        : []),
    ];
    let restored = false;
    let restore: Promise<void> | undefined;
    const base = makeGit({
      removals,
      snapshots,
      ...(scenario === "dirty" ? { dirtyPaths: new Set(paths) } : {}),
    });
    const git: GitCoreShape = {
      ...base,
      removeWorktree: (input) =>
        scenario === "restored-after-final-check"
          ? Effect.gen(function* () {
              restore = Effect.runPromise(
                withWorktreeLifecycle(
                  root,
                  Effect.sync(() => {
                    restored = true;
                  }),
                ),
              );
              yield* Effect.sleep("30 millis");
              expect(restored).toBe(false);
              yield* base.removeWorktree(input);
            })
          : base.removeWorktree(input),
      execute: (input) => {
        if (input.operation === "ManagedWorktrees.verifyRepository") {
          return Effect.succeed({
            code: 0,
            stdout: "origin\thttps://github.com/example/repo.git (fetch)\n",
            stderr: "",
          });
        }
        if (input.operation === "ManagedWorktrees.verifyRegistration") {
          const stdout = `worktree ${input.cwd}\0HEAD abc\0\0worktree ${paths[0]!.split(path.sep).join("/")}\0HEAD ${head}\0branch refs/heads/synara/test\0\0`;
          return Effect.succeed({ code: 0, stdout, stderr: "" });
        }
        return input.args[0] === "rev-parse"
          ? Effect.succeed({ code: 0, stdout: head + "\n", stderr: "" })
          : base.execute(input);
      },
      statusDetails: (cwd) =>
        scenario === "detached"
          ? base.statusDetails(cwd).pipe(Effect.map((status) => ({ ...status, branch: null })))
          : base.statusDetails(cwd),
      snapshotWorktree: (input) =>
        scenario === "snapshot-failed"
          ? Effect.fail(new Error("No snapshot space") as never)
          : base.snapshotWorktree(input).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  restored = scenario === "restored-during-snapshot";
                }),
              ),
            ),
    };
    const policy: ManagedWorktreeMergeCleanup = {
      withOwnership: (effect) => withWorktreeRemoval(root, effect),
      isPathProtected: () => Effect.succeed(false),
      enabled: Effect.succeed(scenario !== "disabled"),
      isProtected: () => Effect.succeed(scenario === "protected"),
      github: {
        getPullRequestWithChecks: (input) =>
          scenario === "lookup-failed"
            ? Effect.fail(new Error("GitHub unavailable") as never)
            : Effect.succeed({
                summary: {
                  number: Number(input.reference),
                  title: "Change",
                  url: `https://github.com/example/repo/pull/${input.reference}`,
                  headRefName: "synara/test",
                  baseRefName: "main",
                  state:
                    scenario === "closed" || input.reference.endsWith("12") ? "closed" : "merged",
                },
                headSha: scenario === "follow-up" ? "b".repeat(40) : head,
                checks: [],
              }),
      },
    };
    await Effect.runPromise(
      pruneArchivedManagedWorktrees({
        worktreesDir: root,
        snapshotsDir: path.join(root, "snapshots"),
        threads,
        git,
        mergeCleanup: policy,
        readThreads: () => Effect.succeed(restored ? [{ ...thread, archivedAt: null }] : threads),
      }),
    );
    if (restore) await restore;
    expect(removals).toEqual(
      scenario === "merged" || scenario === "restored-after-final-check" ? paths : [],
    );
    if (scenario === "restored-after-final-check") expect(restored).toBe(true);
    if (scenario === "merged" || scenario === "restored-during-snapshot")
      expect(snapshots).toHaveLength(1);
  });

  it("prunes a real squash-merged checkout with a deleted sibling only for its exact head", async () => {
    const root = await makeTemporaryRoot("synara-native-merged-cleanup-");
    const repo = path.join(root, "repo");
    const home = path.join(root, "home");
    const worktreesDir = path.join(home, "worktrees");
    const snapshotsDir = path.join(home, "worktree-snapshots");
    await fs.mkdir(repo);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
    git("init", "-b", "main");
    git("config", "protocol.https.allow", "never");
    git("remote", "add", "origin", "https://github.com/example/repo.git");
    git("config", "user.name", "Synara Fixture");
    git("config", "user.email", "fixture@example.invalid");
    git("config", "commit.gpgsign", "false");
    git("config", "core.hooksPath", path.join(root, "no-hooks"));
    git("commit", "--allow-empty", "-m", "Start fixture");
    const runtime = ManagedRuntime.make(
      GitCoreLive.pipe(
        Layer.provide(ServerConfig.layerTest(repo, home)),
        Layer.provide(NodeServices.layer),
      ),
    );
    try {
      const core = await runtime.runPromise(Effect.service(GitCore));
      const branch = "synara/1a2b3c4d";
      const { worktree } = await runtime.runPromise(
        core.createWorktree({ cwd: repo, branch: "HEAD", newBranch: branch, path: null }),
      );
      await fs.writeFile(path.join(worktree.path, "fixture.txt"), "squashed\n");
      await fs.writeFile(path.join(worktree.path, ".gitignore"), "node_modules/\n.env\n");
      git("-C", worktree.path, "add", "fixture.txt", ".gitignore");
      git("-C", worktree.path, "commit", "-m", "Add fixture");
      const head = git("rev-parse", branch).trim();
      git("merge", "--squash", branch);
      git("commit", "-m", "Squash fixture");
      const main = git("rev-parse", "main").trim();
      expect(() => git("merge-base", "--is-ancestor", head, main)).toThrow();
      const url = "https://github.com/example/repo/pull/1";
      const sweep = (mergedHead: string) =>
        runtime.runPromise(
          pruneArchivedManagedWorktrees({
            worktreesDir,
            snapshotsDir,
            git: core,
            threads: [
              {
                id: "deleted-sibling",
                archivedAt: null,
                deletedAt: "2026-10-09T00:00:00Z",
                busy: false,
                worktreePath: worktree.path,
              },
              {
                id: "archived",
                archivedAt: "2026-10-10T00:00:00Z",
                worktreePath: worktree.path,
                busy: false,
                lastKnownPr: {
                  number: 1,
                  title: "Fixture",
                  url,
                  headBranch: branch,
                  baseBranch: "main",
                  state: "merged",
                },
              },
            ],
            mergeCleanup: {
              enabled: Effect.succeed(true),
              withOwnership: (effect) => withWorktreeRemoval(home, effect),
              isPathProtected: () => Effect.succeed(false),
              isProtected: () => Effect.succeed(false),
              github: {
                getPullRequestWithChecks: () =>
                  Effect.succeed({
                    summary: {
                      number: 1,
                      title: "Fixture",
                      url,
                      headRefName: branch,
                      baseRefName: "main",
                      state: "merged",
                    },
                    headSha: mergedHead,
                    checks: [],
                  }),
              },
            },
          }),
        );

      expect(await sweep(main)).toHaveLength(1);
      expect(await fs.readFile(path.join(worktree.path, "fixture.txt"), "utf8")).toBe("squashed\n");
      const deps = path.join(worktree.path, "packages", "app", "node_modules");
      await fs.mkdir(deps, { recursive: true });
      await fs.writeFile(path.join(deps, "package.js"), "installed");
      const secret = path.join(worktree.path, ".env");
      await fs.writeFile(secret, "private");
      expect(await sweep(head)).toHaveLength(1);
      expect(await fs.readFile(secret, "utf8")).toBe("private");
      const nestedSecret = path.join(deps, ".env");
      await fs.rename(secret, nestedSecret);
      expect(await sweep(head)).toHaveLength(1);
      await fs.unlink(nestedSecret);
      const nestedGit = path.join(deps, ".git");
      await fs.mkdir(nestedGit);
      expect(await sweep(head)).toHaveLength(1);
      await fs.rmdir(nestedGit);
      git("worktree", "lock", worktree.path);
      expect(await sweep(head)).toHaveLength(1);
      expect(await fs.readFile(path.join(deps, "package.js"), "utf8")).toBe("installed");
      git("worktree", "unlock", worktree.path);
      await fs.writeFile(path.join(deps, "package.js"), "local edit");
      expect(await sweep(head)).toEqual([]);
      await expect(fs.stat(worktree.path)).rejects.toHaveProperty("code", "ENOENT");
      expect(git("rev-parse", branch).trim()).toBe(head);
      const snapshots = await fs.readdir(snapshotsDir);
      const files = await Promise.all(
        snapshots.map((name) =>
          fs
            .readFile(
              path.join(
                snapshotsDir,
                name,
                "dependencies",
                "packages",
                "app",
                "node_modules",
                "package.js",
              ),
              "utf8",
            )
            .catch(() => null),
        ),
      );
      expect(files).toContain("local edit");
    } finally {
      await runtime.dispose();
    }
  });

  it("discovers linked worktrees and reports their primary checkout", async () => {
    const { root, paths } = await makeManagedRoot(2);
    const git = {
      execute: ({ cwd }: { cwd: string }) =>
        Effect.succeed({
          code: 0,
          stdout: `worktree /repo/project\nHEAD abc\nbranch refs/heads/main\n\nworktree ${cwd}\nHEAD abc\ndetached\n`,
          stderr: "",
        }),
    } as unknown as GitCoreShape;

    await expect(
      Effect.runPromise(listManagedWorktrees({ worktreesDir: root, git })),
    ).resolves.toEqual(
      paths.map((worktreePath) => ({ path: worktreePath, workspaceRoot: "/repo/project" })),
    );
  });

  it("retries a deleted owner's native checkout when Git inventory is temporarily unavailable", async () => {
    const root = await makeTemporaryRoot("synara-native-inventory-retry-");
    const repo = path.join(root, "repo");
    const homeDir = path.join(root, "home");
    const worktreesDir = path.join(homeDir, "worktrees");
    await fs.mkdir(repo);
    const runGit = (...args: string[]) =>
      execFileSync("git", args, { cwd: repo, encoding: "utf8" });
    runGit("init", "-b", "main");
    runGit(
      "-c",
      "user.name=Synara Fixture",
      "-c",
      "user.email=fixture@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "-c",
      `core.hooksPath=${path.join(root, "no-hooks")}`,
      "commit",
      "--allow-empty",
      "-m",
      "Initialize inventory fixture",
    );
    const runtime = ManagedRuntime.make(
      GitCoreLive.pipe(
        Layer.provide(ServerConfig.layerTest(repo, homeDir)),
        Layer.provide(NodeServices.layer),
      ),
    );
    try {
      const core = await runtime.runPromise(Effect.service(GitCore));
      const { worktree } = await runtime.runPromise(
        core.createWorktree({
          cwd: repo,
          branch: "HEAD",
          newBranch: "inventory-fixture",
          path: null,
        }),
      );
      const worktreePath = await fs.realpath(worktree.path);
      const deleted = {
        id: "deleted",
        deletedAt: "2026-08-01T00:00:00Z",
        worktreePath,
        busy: false,
      };
      const restorable = {
        id: "restorable",
        archivedAt: "2026-08-01T00:00:00Z",
        worktreePath,
        busy: false,
      };
      let failList = true;
      const git: GitCoreShape = {
        ...core,
        execute: (input) =>
          failList && input.operation === "ManagedWorktrees.list" && input.cwd === worktreePath
            ? Effect.fail(
                new GitCommandError({
                  cwd: input.cwd,
                  operation: input.operation,
                  command: "git worktree list --porcelain",
                  detail: "Timed out reading worktree inventory",
                }),
              )
            : core.execute(input),
      };
      const reclaim = (threads: ReadonlyArray<ManagedWorktreeThreadRef>) =>
        runtime.runPromise(
          reclaimDeletedManagedWorktree({
            baseDir: homeDir,
            worktreesDir,
            git,
            onlyDeletedThreadId: deleted.id,
            snapshotQuery: {
              readManagedWorktreeUsage: () => Effect.succeed({ threads, projectRoots: [] }),
            } as unknown as ProjectionSnapshotQueryShape,
          }),
        );

      expect(await runtime.runPromise(listManagedWorktrees({ worktreesDir, git }))).toEqual([]);
      expect(await reclaim([deleted])).toBe("retry");
      expect((await fs.stat(path.join(worktreePath, ".git"))).isFile()).toBe(true);
      expect(await reclaim([deleted, restorable])).toBe("keep");
      expect(
        await reclaim([{ ...deleted, worktreePath: path.join(worktreesDir, "missing") }]),
      ).toBe("keep");
      expect(await reclaim([{ ...deleted, worktreePath: repo }])).toBe("keep");

      failList = false;
      expect(await reclaim([deleted])).toBe("removed");
      await expect(fs.stat(worktreePath)).rejects.toMatchObject({ code: "ENOENT" });
    } finally {
      await runtime.dispose();
    }
  });

  it("snapshots and removes only archived worktrees beyond the retention limit", async () => {
    const count = MANAGED_WORKTREE_RETENTION_COUNT + 1;
    const { root, paths } = await makeManagedRoot(count);
    const snapshots: string[] = [];
    const removals: string[] = [];
    const git = makeGit({ removals, snapshots });
    const threads = paths.map(
      (worktreePath, index) =>
        ({
          id: `thread-${index}`,
          worktreePath,
          associatedWorktreePath: worktreePath,
          archivedAt: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
          deletedAt: null,
          busy: false,
        }) as unknown as OrchestrationThread,
    );
    const snapshotsDir = path.join(root, "snapshots");

    const remaining = await Effect.runPromise(
      pruneArchivedManagedWorktrees({
        worktreesDir: root,
        snapshotsDir,
        threads,
        git,
      }),
    );

    expect(removals).toEqual([paths[0]]);
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]).toContain(path.join(root, "snapshots", "thread-0-"));
    expect(remaining).toHaveLength(MANAGED_WORKTREE_RETENTION_COUNT);
  });

  it("matches threads whose recorded paths reach the worktree through a symlink", async () => {
    const count = MANAGED_WORKTREE_RETENTION_COUNT + 1;
    const { root, paths } = await makeManagedRoot(count);
    const canonicalRoot = await fs.realpath(root);
    const linkRoot = await fs.mkdtemp(path.join(tmpdir(), "synara-managed-worktrees-link-"));
    temporaryRoots.push(linkRoot);
    const symlinkedRoot = path.join(linkRoot, "worktrees");
    await fs.symlink(canonicalRoot, symlinkedRoot);
    const removals: string[] = [];
    const git = makeGit({ removals });
    // Threads recorded their worktrees through the symlinked directory, while
    // the inventory scan reports realpath-canonical entries.
    const threads = paths.map(
      (worktreePath, index) =>
        ({
          id: `thread-${index}`,
          worktreePath: path.join(symlinkedRoot, path.relative(canonicalRoot, worktreePath)),
          associatedWorktreePath: path.join(
            symlinkedRoot,
            path.relative(canonicalRoot, worktreePath),
          ),
          archivedAt: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
          deletedAt: null,
          busy: false,
        }) as unknown as OrchestrationThread,
    );

    await Effect.runPromise(
      pruneArchivedManagedWorktrees({
        worktreesDir: root,
        snapshotsDir: path.join(root, "snapshots"),
        threads,
        git,
      }),
    );

    expect(removals).toEqual([paths[0]]);
  });

  it("still prunes worktrees owned by retention-deleted threads", async () => {
    const count = MANAGED_WORKTREE_RETENTION_COUNT + 1;
    const { root, paths } = await makeManagedRoot(count);
    const removals: string[] = [];
    const git = makeGit({ removals });

    // The oldest archived thread was soft-deleted by retention. `getShellSnapshot`
    // would hide it and silently strand its worktree on disk forever, so the prune
    // path must read a projection query that keeps soft-deleted threads visible.
    const snapshotQuery = {
      readManagedWorktreeUsage: () =>
        Effect.succeed({
          threads: paths.map((worktreePath, index) => ({
            id: `thread-${index}`,
            archivedAt: new Date(Date.UTC(2026, 0, index + 1)).toISOString(),
            deletedAt: index === 0 ? new Date(Date.UTC(2026, 0, index + 2)).toISOString() : null,
            busy: false,
            worktreePath,
            associatedWorktreePath: worktreePath,
          })),
          projectRoots: [],
        }),
      getSnapshot: () => Effect.die(new Error("getSnapshot must not be used by worktree prune")),
    } as unknown as ProjectionSnapshotQueryShape;

    await Effect.runPromise(
      pruneProjectedArchivedManagedWorktrees({
        baseDir: root,
        worktreesDir: root,
        snapshotQuery,
        git,
      }),
    );

    // Deleted owners reclaim immediately (bypass archived retention). The
    // remaining archived set fits inside the keep window, so only the deleted
    // owner is removed here.
    expect(removals).toEqual([paths[0]]);
  });

  it("scopes deletion cleanup to the requested deleted owner", async () => {
    const { root, paths } = await makeManagedRoot(3);
    const removals: string[] = [];
    const git = makeGit({ removals });
    const threads = [
      {
        id: "deleted-a",
        worktreePath: paths[0],
        associatedWorktreePath: paths[0],
        archivedAt: null,
        deletedAt: "2026-08-01T00:00:00.000Z",
        busy: false,
      },
      {
        id: "deleted-b",
        worktreePath: paths[1],
        associatedWorktreePath: paths[1],
        archivedAt: null,
        deletedAt: "2026-08-02T00:00:00.000Z",
        busy: false,
      },
      {
        id: "archived",
        worktreePath: paths[2],
        associatedWorktreePath: paths[2],
        archivedAt: "2026-08-03T00:00:00.000Z",
        deletedAt: null,
        busy: false,
      },
    ] as unknown as OrchestrationThread[];

    await Effect.runPromise(
      pruneArchivedManagedWorktrees({
        worktreesDir: root,
        snapshotsDir: path.join(root, "snapshots"),
        threads,
        git,
        onlyDeletedThreadId: "deleted-a",
      }),
    );

    expect(removals).toEqual([paths[0]]);
  });

  it("refreshes the recovery snapshot when a removal is retried", async () => {
    const { root, paths } = await makeManagedRoot(1);
    const removals: string[] = [];
    const snapshots: string[] = [];
    let removalAttempts = 0;
    const base = makeGit({ removals, snapshots });
    const git = {
      ...base,
      removeWorktree: (input: { cwd: string; path: string }) => {
        removalAttempts += 1;
        return removalAttempts === 1
          ? Effect.fail(new Error("worktree locked") as never)
          : base.removeWorktree(input);
      },
    } as unknown as GitCoreShape;
    const threads = [
      {
        id: "deleted",
        worktreePath: paths[0],
        associatedWorktreePath: paths[0],
        archivedAt: null,
        deletedAt: "2026-08-01T00:00:00.000Z",
        busy: false,
      },
    ] as unknown as OrchestrationThread[];
    const prune = () =>
      Effect.runPromise(
        pruneArchivedManagedWorktrees({
          worktreesDir: root,
          snapshotsDir: path.join(root, "snapshots"),
          threads,
          git,
        }),
      );

    await prune();
    await prune();

    expect(snapshots).toHaveLength(2);
    expect(removals).toEqual(paths);
  });

  it("captures ignored file changes made before acquiring the removal fence", async () => {
    const { root, paths } = await makeManagedRoot(1);
    const [worktreePath] = paths as [string];
    const filename = "ignored.txt";
    const localFile = path.join(worktreePath, filename);
    await fs.writeFile(path.join(worktreePath, ".worktreeinclude"), `${filename}\n`);
    await fs.writeFile(localFile, "before");
    let snapshotted: string | undefined;
    const removals: string[] = [];
    const base = makeGit({ removals });
    const git: GitCoreShape = {
      ...base,
      execute: (input) =>
        input.args[0] === "ls-files" && input.args.includes("--ignored")
          ? Effect.succeed({ code: 0, stdout: `${filename}\0`, stderr: "" })
          : base.execute(input),
      snapshotWorktree: ({ outputPath }) =>
        Effect.promise(async () => {
          snapshotted = await fs.readFile(localFile, "utf8");
          const files = path.join(outputPath, "files");
          await fs.mkdir(files, { recursive: true });
          await fs.copyFile(localFile, path.join(files, filename));
        }),
    };
    await Effect.runPromise(
      pruneArchivedManagedWorktrees({
        worktreesDir: root,
        snapshotsDir: path.join(root, "snapshots"),
        threads: [{ id: "deleted", worktreePath, deletedAt: "2026-08-01T00:00:00Z", busy: false }],
        git,
        mergeCleanup: {
          withOwnership: (effect) =>
            withWorktreeLifecycle(
              root,
              Effect.promise(() => fs.writeFile(localFile, "changed")),
            ).pipe(Effect.andThen(withWorktreeRemoval(root, effect))),
          enabled: Effect.succeed(false),
          isPathProtected: () => Effect.succeed(false),
          isProtected: () => Effect.succeed(false),
          github: { getPullRequestWithChecks: () => Effect.die("Unexpected GitHub request") },
        },
      }),
    );

    expect(snapshotted).toBe("changed");
    expect(removals).toEqual(paths);
  });

  it.each([
    "rewritten",
    "created",
    "leading-bom",
    ...(process.platform === "linux" ? ["non-utf8" as const] : []),
  ] as const)(
    "keeps a native Git worktree until its %s ignored file is in the recovery snapshot",
    async (change) => {
      const root = await makeTemporaryRoot("synara-native-ignored-worktree-");
      const repo = path.join(root, "repo");
      const home = path.join(root, "home");
      const worktreesDir = path.join(home, "worktrees");
      const snapshotsDir = path.join(home, "snapshots");
      await fs.mkdir(repo);
      const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
      git("init", "-b", "main");
      await fs.writeFile(path.join(repo, ".gitignore"), "*.local\n");
      await fs.writeFile(path.join(repo, ".worktreeinclude"), "*.local\n");
      git("add", ".gitignore", ".worktreeinclude");
      if (change === "non-utf8") {
        await fs.writeFile(path.join(repo, "\uFFFD.local"), "tracked alias");
        git("add", "-f", "\uFFFD.local");
      }
      const commit = (cwd: string, ...args: string[]) =>
        git(
          "-C",
          cwd,
          "-c",
          "user.name=Synara Fixture",
          "-c",
          "user.email=fixture@example.invalid",
          "-c",
          "commit.gpgsign=false",
          "-c",
          `core.hooksPath=${path.join(root, "no-hooks")}`,
          "commit",
          ...args,
        );
      commit(repo, "-m", "Add local file patterns");
      const runtime = ManagedRuntime.make(
        GitCoreLive.pipe(
          Layer.provide(ServerConfig.layerTest(repo, home)),
          Layer.provide(NodeServices.layer),
        ),
      );
      try {
        const core = await runtime.runPromise(Effect.service(GitCore));
        const branch = "synara/1a2b3c4d";
        const { worktree } = await runtime.runPromise(
          core.createWorktree({
            cwd: repo,
            branch: "HEAD",
            newBranch: branch,
            path: null,
          }),
        );
        commit(worktree.path, "--allow-empty", "-m", "Preserve this local-only tip");
        const head = git("rev-parse", `refs/heads/${branch}`).trim();
        const filename = change === "leading-bom" ? "\uFEFFnotes.local" : "notes.local";
        const localFile =
          change === "non-utf8"
            ? Buffer.concat([
                Buffer.from(`${worktree.path}${path.sep}`),
                Buffer.from([0xff]),
                Buffer.from(".local"),
              ])
            : path.join(worktree.path, filename);
        const edited = Buffer.from([0x41, 0x00, 0xff]);
        if (change === "rewritten") await fs.writeFile(localFile, Buffer.from([0x21, 0x00, 0xff]));
        if (change === "non-utf8") await fs.writeFile(localFile, edited);
        let firstSnapshot = change !== "non-utf8";
        let snapshotPath: string | undefined;
        const sweep = () =>
          runtime.runPromise(
            pruneArchivedManagedWorktrees({
              worktreesDir,
              snapshotsDir,
              threads: [
                {
                  id: "deleted",
                  worktreePath: worktree.path,
                  deletedAt: "2026-08-01T00:00:00Z",
                  busy: false,
                },
              ],
              git: {
                ...core,
                snapshotWorktree: (input) =>
                  core.snapshotWorktree(input).pipe(
                    Effect.tap(() =>
                      Effect.promise(async () => {
                        snapshotPath = input.outputPath;
                        if (!firstSnapshot) return;
                        firstSnapshot = false;
                        await fs.writeFile(localFile, edited);
                      }),
                    ),
                  ),
              },
            }),
          );
        expect(await sweep()).toHaveLength(1);
        expect(await fs.readFile(localFile)).toEqual(edited);
        if (change === "non-utf8") return;
        expect(await sweep()).toEqual([]);
        await expect(fs.stat(worktree.path)).rejects.toHaveProperty("code", "ENOENT");
        expect(await fs.readFile(path.join(snapshotPath!, "files", filename))).toEqual(edited);
        expect(git("rev-parse", `refs/heads/${branch}`).trim()).toBe(head);
      } finally {
        await runtime.dispose();
      }
    },
  );

  it("keeps a deleted owner's worktree while its terminal or automation is protected", async () => {
    const { root, paths } = await makeManagedRoot(1);
    const removals: string[] = [];
    await Effect.runPromise(
      pruneArchivedManagedWorktrees({
        worktreesDir: root,
        snapshotsDir: path.join(root, "snapshots"),
        threads: [
          { id: "deleted", worktreePath: paths[0], deletedAt: "2026-08-01T00:00:00Z", busy: false },
        ],
        git: makeGit({ removals }),
        onlyDeletedThreadId: "deleted",
        mergeCleanup: {
          withOwnership: (effect) => effect.pipe(Effect.map(Option.some)),
          enabled: Effect.succeed(false),
          isPathProtected: () => Effect.succeed(false),
          isProtected: (threadId) => Effect.succeed(threadId === "deleted"),
          github: { getPullRequestWithChecks: () => Effect.die("Unexpected GitHub request") },
        },
      }),
    );

    expect(removals).toEqual([]);
  });

  it("removes the emptied per-worktree parent after an automatic removal", async () => {
    const { root, paths } = await makeManagedRoot(2);
    const [activePath, deletedPath] = paths as [string, string];
    const removals: string[] = [];
    // Retention removes through Git, which deletes the checkout directory itself.
    const git = {
      ...makeGit({ removals }),
      removeWorktree: ({ path: worktreePath }: { path: string }) =>
        Effect.promise(async () => {
          removals.push(worktreePath);
          await fs.rm(worktreePath, { recursive: true, force: true });
        }),
    } as unknown as GitCoreShape;
    const threads = [
      {
        id: "thread-active",
        worktreePath: paths[0],
        associatedWorktreePath: paths[0],
        archivedAt: null,
        deletedAt: null,
        busy: false,
      },
      {
        id: "thread-deleted",
        worktreePath: paths[1],
        associatedWorktreePath: paths[1],
        archivedAt: null,
        deletedAt: "2026-08-01T00:00:00.000Z",
        busy: false,
      },
    ] as unknown as OrchestrationThread[];

    await Effect.runPromise(
      pruneArchivedManagedWorktrees({
        worktreesDir: root,
        snapshotsDir: path.join(root, "snapshots"),
        threads,
        git,
      }),
    );

    expect(removals).toEqual([deletedPath]);
    await expect(fs.access(path.dirname(deletedPath))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.access(path.dirname(activePath))).resolves.toBeUndefined();
  });

  it("refuses to force-remove a dirty deleted worktree", async () => {
    const { root, paths } = await makeManagedRoot(1);
    const removals: string[] = [];
    const snapshots: string[] = [];
    const git = makeGit({
      removals,
      snapshots,
      dirtyPaths: new Set([paths[0]!]),
    });
    const threads = [
      {
        id: "thread-dirty-deleted",
        worktreePath: paths[0],
        associatedWorktreePath: paths[0],
        archivedAt: null,
        deletedAt: "2026-08-01T00:00:00.000Z",
        busy: false,
      },
    ] as unknown as OrchestrationThread[];

    const remaining = await Effect.runPromise(
      pruneArchivedManagedWorktrees({
        worktreesDir: root,
        snapshotsDir: path.join(root, "snapshots"),
        threads,
        git,
      }),
    );

    expect(removals).toEqual([]);
    expect(snapshots).toHaveLength(1);
    expect(remaining).toEqual([{ path: paths[0], workspaceRoot: "/repo/project" }]);
  });

  it("preserves managed worktrees with no projected thread owner", async () => {
    const { root, paths } = await makeManagedRoot(2);
    const removals: string[] = [];
    const git = makeGit({ removals });
    const threads = [
      {
        id: "thread-active",
        worktreePath: paths[0],
        associatedWorktreePath: paths[0],
        archivedAt: null,
        deletedAt: null,
        busy: false,
      },
    ] as unknown as OrchestrationThread[];

    await Effect.runPromise(
      pruneArchivedManagedWorktrees({
        worktreesDir: root,
        snapshotsDir: path.join(root, "snapshots"),
        threads,
        git,
      }),
    );

    expect(removals).toEqual([]);
  });

  it("classifies deleted candidates without touching active or unowned worktrees", () => {
    const inventory = [
      { path: "/wt/active", workspaceRoot: "/repo" },
      { path: "/wt/deleted", workspaceRoot: "/repo" },
      { path: "/wt/archived-old", workspaceRoot: "/repo" },
      { path: "/wt/archived-new", workspaceRoot: "/repo" },
      { path: "/wt/orphan", workspaceRoot: "/repo" },
    ];
    const canonicalByRecordedPath = new Map(inventory.map((entry) => [entry.path, entry.path]));
    // Force retention window to treat only the newest archived as kept by
    // providing MANAGED_WORKTREE_RETENTION_COUNT archived paths via the real
    // classifier against a synthetic set is awkward; assert the core buckets
    // with a small inventory instead.
    const candidates = classifyManagedWorktreeRemovalCandidates({
      inventory,
      canonicalByRecordedPath,
      threads: [
        {
          id: "active",
          worktreePath: "/wt/active",
          archivedAt: null,
          deletedAt: null,
        },
        {
          id: "deleted",
          worktreePath: "/wt/deleted",
          archivedAt: null,
          deletedAt: "2026-08-01T00:00:00.000Z",
        },
        {
          id: "archived-old",
          worktreePath: "/wt/archived-old",
          archivedAt: "2026-01-01T00:00:00.000Z",
          deletedAt: null,
        },
        {
          id: "archived-new",
          worktreePath: "/wt/archived-new",
          archivedAt: "2026-02-01T00:00:00.000Z",
          deletedAt: null,
        },
      ],
    });

    expect(candidates.map((candidate) => [candidate.entry.path, candidate.reason])).toEqual([
      ["/wt/deleted", "deleted"],
    ]);
  });

  it("protects archived parallel attempts without changing ordinary or deleted retention", () => {
    const recentlyArchived = Array.from(
      { length: MANAGED_WORKTREE_RETENTION_COUNT },
      (_, index) => ({
        id: `recent-${index}`,
        worktreePath: `/wt/recent-${index}`,
        archivedAt: "2026-10-12T00:00:00.000Z",
      }),
    );
    const parallelAttempt = {
      id: "parallel-attempt",
      worktreePath: "/wt/parallel-attempt",
      associatedWorktreePath: "/wt/parallel-attempt/nested/package",
      archivedAt: "2026-10-10T00:00:00.000Z",
      retainOnArchive: true,
    };
    const oldOrdinaryThread = {
      id: "older-ordinary-thread",
      worktreePath: "/wt/older-ordinary-thread",
      archivedAt: "2026-10-11T00:00:00.000Z",
    };
    const anotherParallelAttempt = {
      ...parallelAttempt,
      id: "another-parallel-attempt",
      worktreePath: "/wt/another-parallel-attempt",
      associatedWorktreePath: "/wt/another-parallel-attempt/nested",
    };
    const deletedAttempt = {
      ...parallelAttempt,
      id: "deleted-attempt",
      worktreePath: "/wt/deleted-attempt",
      associatedWorktreePath: "/wt/deleted-attempt/nested/package",
      deletedAt: "2026-10-11T00:00:00.000Z",
    };
    const deletedSharedOwner = {
      ...deletedAttempt,
      id: "deleted-shared-owner",
      worktreePath: parallelAttempt.worktreePath,
      associatedWorktreePath: parallelAttempt.worktreePath,
    };
    const threads = [
      ...recentlyArchived,
      parallelAttempt,
      anotherParallelAttempt,
      oldOrdinaryThread,
      deletedAttempt,
      deletedSharedOwner,
    ];
    const inventory = [...new Set(threads.map((thread) => thread.worktreePath))].map(
      (pathname) => ({
        path: pathname,
        workspaceRoot: "/repo",
      }),
    );

    const candidates = classifyManagedWorktreeRemovalCandidates({
      inventory,
      threads,
      canonicalByRecordedPath: new Map([
        ...inventory.map((entry) => [entry.path, entry.path] as const),
        ...[parallelAttempt, anotherParallelAttempt, deletedAttempt].map(
          (thread) => [thread.associatedWorktreePath, thread.associatedWorktreePath] as const,
        ),
      ]),
    });

    expect(candidates.map((candidate) => [candidate.entry.path, candidate.reason])).toEqual([
      [deletedAttempt.worktreePath, "deleted"],
      [oldOrdinaryThread.worktreePath, "archived-retention"],
    ]);
  });
});

describe("managed worktree cleanup report", () => {
  it("reports sorted removals with their snapshot directory, and nothing when empty", () => {
    expect(
      managedWorktreeCleanupReport({
        removedPaths: ["/w/repo/b", "/w/repo/a"],
        snapshotsDir: "/home/worktree-snapshots",
      }),
    ).toEqual({
      removedPaths: ["/w/repo/a", "/w/repo/b"],
      snapshotsDir: "/home/worktree-snapshots",
    });
    expect(managedWorktreeCleanupReport({ removedPaths: [], snapshotsDir: "/home" })).toBe(
      undefined,
    );
  });
});

describe("managed worktree residue", () => {
  it("recognizes only paths strictly inside the worktrees directory", () => {
    expect(isManagedWorktreePath({ worktreesDir: "/w", worktreePath: "/w/repo/branch" })).toBe(
      true,
    );
    expect(isManagedWorktreePath({ worktreesDir: "/w", worktreePath: "/w" })).toBe(false);
    expect(isManagedWorktreePath({ worktreesDir: "/w", worktreePath: "/elsewhere/repo" })).toBe(
      false,
    );
    expect(isManagedWorktreePath({ worktreesDir: "/w", worktreePath: "/w/../x/repo" })).toBe(false);
    expect(isManagedWorktreePath({ worktreesDir: "/w", worktreePath: "/w2/repo" })).toBe(false);
  });

  it("discards snapshots matched by path digest or recorded source worktree", async () => {
    const root = await makeTemporaryRoot();
    const worktreesDir = path.join(root, "worktrees");
    const snapshotsDir = path.join(root, "snapshots");
    const worktreePath = path.join(worktreesDir, "repo", "feature");
    const otherPath = path.join(worktreesDir, "repo", "other");
    await fs.mkdir(path.join(worktreesDir, "repo"), { recursive: true });

    const byDigest = await writeSnapshot(
      snapshotsDir,
      `thread-a-${snapshotDigest(worktreePath)}`,
      null,
    );
    const bySource = await writeSnapshot(snapshotsDir, "legacy-snapshot", {
      sourceWorktree: worktreePath,
      createdAt: new Date().toISOString(),
    });
    const unrelated = await writeSnapshot(snapshotsDir, `thread-b-${snapshotDigest(otherPath)}`, {
      sourceWorktree: otherPath,
      createdAt: new Date().toISOString(),
    });

    await Effect.runPromise(
      discardManagedWorktreeResidue({ worktreesDir, snapshotsDir, worktreePath }),
    );

    expect(await pathExists(byDigest)).toBe(false);
    expect(await pathExists(bySource)).toBe(false);
    expect(await pathExists(unrelated)).toBe(true);
  });

  it("matches snapshots when the removal path reaches the worktree through a symlink", async () => {
    const root = await makeTemporaryRoot();
    const worktreesDir = path.join(root, "worktrees");
    const snapshotsDir = path.join(root, "snapshots");
    const canonicalWorktreePath = path.join(worktreesDir, "repo", "feature");
    await fs.mkdir(path.join(worktreesDir, "repo"), { recursive: true });
    const linkRoot = await makeTemporaryRoot("synara-managed-worktree-residue-link-");
    const symlinkedWorktreesDir = path.join(linkRoot, "worktrees");
    await fs.symlink(worktreesDir, symlinkedWorktreesDir);
    const snapshot = await writeSnapshot(
      snapshotsDir,
      `thread-a-${snapshotDigest(canonicalWorktreePath)}`,
      null,
    );

    await Effect.runPromise(
      discardManagedWorktreeResidue({
        worktreesDir: symlinkedWorktreesDir,
        snapshotsDir,
        worktreePath: path.join(symlinkedWorktreesDir, "repo", "feature"),
      }),
    );

    expect(await pathExists(snapshot)).toBe(false);
    expect(await pathExists(path.join(worktreesDir, "repo"))).toBe(false);
  });

  it("removes an empty per-worktree parent directly under the worktrees directory", async () => {
    const root = await makeTemporaryRoot();
    const worktreesDir = path.join(root, "worktrees");
    const parent = path.join(worktreesDir, "ab12");
    await fs.mkdir(parent, { recursive: true });

    await Effect.runPromise(
      discardManagedWorktreeResidue({
        worktreesDir,
        snapshotsDir: path.join(root, "snapshots"),
        worktreePath: path.join(parent, "synara"),
      }),
    );

    expect(await pathExists(parent)).toBe(false);
    expect(await pathExists(worktreesDir)).toBe(true);
  });

  it("keeps a parent that still holds other worktrees", async () => {
    const root = await makeTemporaryRoot();
    const worktreesDir = path.join(root, "worktrees");
    const parent = path.join(worktreesDir, "repo");
    await fs.mkdir(path.join(parent, "sibling"), { recursive: true });

    await Effect.runPromise(
      discardManagedWorktreeResidue({
        worktreesDir,
        snapshotsDir: path.join(root, "snapshots"),
        worktreePath: path.join(parent, "feature"),
      }),
    );

    expect(await pathExists(path.join(parent, "sibling"))).toBe(true);
  });

  it("never removes the worktrees directory itself or folders nested deeper", async () => {
    const root = await makeTemporaryRoot();
    const worktreesDir = path.join(root, "worktrees");
    const nestedParent = path.join(worktreesDir, "repo", "group");
    await fs.mkdir(nestedParent, { recursive: true });

    await Effect.runPromise(
      discardManagedWorktreeResidue({
        worktreesDir,
        snapshotsDir: path.join(root, "snapshots"),
        worktreePath: path.join(worktreesDir, "direct-child"),
      }),
    );
    await Effect.runPromise(
      discardManagedWorktreeResidue({
        worktreesDir,
        snapshotsDir: path.join(root, "snapshots"),
        worktreePath: path.join(nestedParent, "feature"),
      }),
    );

    expect(await pathExists(worktreesDir)).toBe(true);
    expect(await pathExists(nestedParent)).toBe(true);
  });
});

describe("managed worktree snapshot expiry", () => {
  const NOW = Date.UTC(2026, 8, 1);

  it("removes expired snapshots and keeps fresh or unreadable ones", async () => {
    const snapshotsDir = await makeTemporaryRoot();
    const expired = await writeSnapshot(snapshotsDir, "thread-old-aaaaaaaaaaaa", {
      createdAt: new Date(NOW - MANAGED_WORKTREE_SNAPSHOT_RETENTION_MS - 1_000).toISOString(),
    });
    const fresh = await writeSnapshot(snapshotsDir, "thread-new-bbbbbbbbbbbb", {
      createdAt: new Date(NOW - 1_000).toISOString(),
    });
    const unreadable = await writeSnapshot(snapshotsDir, "thread-odd-cccccccccccc", null);
    const unparsableDate = await writeSnapshot(snapshotsDir, "thread-bad-dddddddddddd", {
      createdAt: "not a date",
    });

    const removed = await Effect.runPromise(
      pruneExpiredManagedWorktreeSnapshots({ snapshotsDir, now: NOW }),
    );

    expect(removed).toEqual([expired]);
    expect(await pathExists(expired)).toBe(false);
    expect(await pathExists(fresh)).toBe(true);
    expect(await pathExists(unreadable)).toBe(true);
    expect(await pathExists(unparsableDate)).toBe(true);
  });

  it("removes stale staging directories left by an interrupted snapshot", async () => {
    const snapshotsDir = await makeTemporaryRoot();
    const staleStaging = await writeSnapshot(
      snapshotsDir,
      "thread-a-aaaaaaaaaaaa.tmp-Ab12Cd",
      null,
    );
    const freshStaging = await writeSnapshot(
      snapshotsDir,
      "thread-b-bbbbbbbbbbbb.tmp-Ef34Gh",
      null,
    );
    const staleTime = new Date(NOW - MANAGED_WORKTREE_SNAPSHOT_RETENTION_MS - 1_000);
    await fs.utimes(staleStaging, staleTime, staleTime);
    const freshTime = new Date(NOW - 1_000);
    await fs.utimes(freshStaging, freshTime, freshTime);

    const removed = await Effect.runPromise(
      pruneExpiredManagedWorktreeSnapshots({ snapshotsDir, now: NOW }),
    );

    expect(removed).toEqual([staleStaging]);
    expect(await pathExists(freshStaging)).toBe(true);
  });

  it("treats a missing snapshots directory as nothing to prune", async () => {
    const root = await makeTemporaryRoot();
    await expect(
      Effect.runPromise(
        pruneExpiredManagedWorktreeSnapshots({ snapshotsDir: path.join(root, "missing") }),
      ),
    ).resolves.toEqual([]);
  });

  it("expires old snapshots during a retention pass with no removal candidates", async () => {
    const { root } = await makeManagedRoot(0);
    const snapshotsDir = path.join(root, "snapshots");
    const expired = await writeSnapshot(snapshotsDir, "thread-old-aaaaaaaaaaaa", {
      createdAt: new Date(
        Date.now() - MANAGED_WORKTREE_SNAPSHOT_RETENTION_MS - 60_000,
      ).toISOString(),
    });

    await Effect.runPromise(
      pruneArchivedManagedWorktrees({
        worktreesDir: root,
        snapshotsDir,
        threads: [],
        git: makeGit({ removals: [] }),
      }),
    );

    expect(await pathExists(expired)).toBe(false);
  });
});
