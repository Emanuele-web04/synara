import { execFileSync } from "node:child_process";
import * as fsSync from "node:fs";
import { existsSync } from "node:fs";
import os from "node:os";
import * as fs from "node:fs/promises";
import path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  Deferred,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  PlatformError,
  Schema,
  Scope,
  Stream,
} from "effect";
import { afterAll, describe, expect, vi } from "vitest";
import { TestClock } from "effect/testing";

import { MAX_GIT_COMMIT_HISTORY_REFS } from "@synara/contracts";

import { collectGitOutput, GitCoreLive, makeGitCore } from "./GitCore.ts";
import { gitSubcommand } from "./GitCommandAdmission.ts";
import { GitCore, type GitCoreShape } from "../Services/GitCore.ts";
import { GitCheckoutDirtyWorktreeError, GitCommandError } from "../Errors.ts";
import { ServerConfig } from "../../config.ts";
import { createDetachedWorktreeForSetup } from "../worktreeSetupStream.ts";

const ServerConfigLayer = ServerConfig.layerTest(process.cwd(), {
  prefix: "synara-git-core-test-",
});
const GitCoreTestLayer = GitCoreLive.pipe(
  Layer.provide(ServerConfigLayer),
  Layer.provide(NodeServices.layer),
);
const TestLayer = Layer.mergeAll(NodeServices.layer, GitCoreTestLayer);

function makeTmpDir(
  prefix = "git-test-",
): Effect.Effect<string, PlatformError.PlatformError, FileSystem.FileSystem | Scope.Scope> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    return yield* fileSystem.makeTempDirectoryScoped({ prefix });
  });
}

function writeTextFile(
  filePath: string,
  contents: string,
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem.writeFileString(filePath, contents);
  });
}

/** Writes raw bytes; a binary file is what makes git write a conflicted merge tree. */
function writeBinaryFile(
  filePath: string,
  contents: Uint8Array,
): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    yield* fileSystem.writeFile(filePath, contents);
  });
}

function readTextFile(
  filePath: string,
): Effect.Effect<string, PlatformError.PlatformError, FileSystem.FileSystem> {
  return Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    return yield* fileSystem.readFileString(filePath);
  });
}

function git(
  cwd: string,
  args: ReadonlyArray<string>,
  env?: NodeJS.ProcessEnv,
): Effect.Effect<string, GitCommandError, GitCore> {
  return Effect.gen(function* () {
    const gitCore = yield* GitCore;
    const result = yield* gitCore.execute({
      operation: "GitCore.test.git",
      cwd,
      args,
      ...(env ? { env } : {}),
      timeoutMs: 10_000,
    });
    return result.stdout.trim();
  });
}

const makeIsolatedGitCore = (executeOverride: GitCoreShape["execute"]) =>
  makeGitCore({ executeOverride }).pipe(
    Effect.provide(Layer.provideMerge(ServerConfigLayer, NodeServices.layer)),
  );

/**
 * Puts a `git` wrapper first on PATH that records each subcommand in `<shimDir>/calls` and
 * then runs the real Git. It is how a test observes which git commands a read spawned
 * without an `executeOverride`: an override that forwards to the real core deadlocks, because
 * the shared git admission permits are already held by the call under test.
 */
let recordedGitShim: { readonly dir: string; readonly originalPath: string | undefined } | null =
  null;

function recordGitSubcommands(
  _cwd: string,
): Effect.Effect<string, PlatformError.PlatformError, FileSystem.FileSystem | Scope.Scope> {
  return Effect.gen(function* () {
    const realGit = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
    const shimDir = yield* makeTmpDir("git-shim-");
    yield* Effect.promise(() =>
      fs.writeFile(
        path.join(shimDir, "git"),
        [
          "#!/bin/sh",
          `for arg in "$@"; do`,
          `  case "$arg" in`,
          `    -*) ;;`,
          `    *) echo "$arg" >> "${shimDir}/calls"; break ;;`,
          "  esac",
          "done",
          `exec "${realGit}" "$@"`,
          "",
        ].join("\n"),
        { mode: 0o755 },
      ),
    );
    recordedGitShim = { dir: shimDir, originalPath: process.env.PATH };
    process.env.PATH = [shimDir, process.env.PATH ?? ""].filter(Boolean).join(path.delimiter);
    return shimDir;
  });
}

/** Restores PATH after `recordGitSubcommands`, as a finalizer so a failure cannot leak it. */
function withRecordedGitRestored(): Effect.Effect<void> {
  return Effect.sync(() => {
    if (recordedGitShim === null) return;
    if (recordedGitShim.originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = recordedGitShim.originalPath;
    recordedGitShim = null;
  });
}

let committedRepoTemplate: { readonly dir: string; readonly initialBranch: string } | undefined;
afterAll(() => {
  if (committedRepoTemplate)
    fsSync.rmSync(committedRepoTemplate.dir, { recursive: true, force: true });
  committedRepoTemplate = undefined;
});

function initRepoWithCommit(
  cwd: string,
): Effect.Effect<
  { initialBranch: string },
  GitCommandError | PlatformError.PlatformError,
  GitCore | FileSystem.FileSystem
> {
  return Effect.gen(function* () {
    if (committedRepoTemplate) {
      fsSync.cpSync(committedRepoTemplate.dir, cwd, { recursive: true });
      yield* git(cwd, ["update-index", "--refresh"]);
      return { initialBranch: committedRepoTemplate.initialBranch };
    }
    const core = yield* GitCore;
    yield* core.initRepo({ cwd });
    yield* git(cwd, ["config", "user.email", "test@test.com"]);
    yield* git(cwd, ["config", "user.name", "Test"]);
    yield* writeTextFile(path.join(cwd, "README.md"), "# test\n");
    yield* git(cwd, ["add", "."]);
    yield* git(cwd, ["commit", "-m", "initial commit"]);
    const initialBranch = yield* git(cwd, ["branch", "--show-current"]);
    const dir = fsSync.mkdtempSync(path.join(os.tmpdir(), "git-core-template-"));
    fsSync.cpSync(cwd, dir, { recursive: true });
    committedRepoTemplate = { dir, initialBranch };
    return { initialBranch };
  });
}

function initRepoWithoutCommit(cwd: string): Effect.Effect<void, GitCommandError, GitCore> {
  return Effect.gen(function* () {
    const core = yield* GitCore;
    yield* core.initRepo({ cwd });
    yield* git(cwd, ["config", "user.email", "test@test.com"]);
    yield* git(cwd, ["config", "user.name", "Test"]);
  });
}

/**
 * Build a superproject whose committed submodule is pinned to the module's first
 * commit. The module keeps a second commit, so a test can move the checkout with
 * `git(module, ["checkout", nextCommit])` and then restore it.
 */
function initRepoWithSubmodule(
  superRepo: string,
  sub: string,
  modulePath = "sub",
): Effect.Effect<
  {
    superRepo: string;
    sub: string;
    recordedCommit: string;
    nextCommit: string;
    modulePath: string;
  },
  GitCommandError | PlatformError.PlatformError,
  GitCore | FileSystem.FileSystem
> {
  return Effect.gen(function* () {
    yield* initRepoWithCommit(superRepo);
    yield* initRepoWithCommit(sub);

    yield* writeTextFile(path.join(sub, "next.txt"), "next\n");
    yield* git(sub, ["add", "."]);
    yield* git(sub, ["commit", "-m", "next"]);
    const nextCommit = yield* git(sub, ["rev-parse", "HEAD"]);
    const recordedCommit = yield* git(sub, ["rev-parse", "HEAD~1"]);
    yield* git(sub, ["checkout", "--quiet", recordedCommit]);

    const added = yield* Effect.exit(
      git(superRepo, ["-c", "protocol.file.allow=always", "submodule", "add", sub, modulePath]),
    );
    // Local-path submodules depend on the environment's protocol policy; fail
    // here so the gitlink paths below are never silently skipped.
    expect(Exit.isSuccess(added)).toBe(true);
    yield* git(superRepo, ["commit", "-m", "add submodule"]);

    return { superRepo, sub, recordedCommit, nextCommit, modulePath };
  });
}

function commitWithDate(
  cwd: string,
  fileName: string,
  fileContents: string,
  dateIsoString: string,
  message: string,
): Effect.Effect<
  void,
  GitCommandError | PlatformError.PlatformError,
  GitCore | FileSystem.FileSystem
> {
  return Effect.gen(function* () {
    yield* writeTextFile(path.join(cwd, fileName), fileContents);
    yield* git(cwd, ["add", fileName]);
    yield* git(cwd, ["commit", "-m", message], {
      ...process.env,
      GIT_AUTHOR_DATE: dateIsoString,
      GIT_COMMITTER_DATE: dateIsoString,
    });
  });
}

const currentBranchName = (cwd: string) =>
  Effect.gen(function* () {
    const core = yield* GitCore;
    return (yield* core.listBranches({ cwd })).branches.find((branch) => branch.current)!.name;
  });

const quoteGitShellArgument = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

function configureTextconv(cwd: string) {
  return Effect.gen(function* () {
    const fixture = yield* makeTmpDir("git-textconv-test-");
    const converterPath = path.join(fixture, "converter.cjs");
    const markerPath = path.join(fixture, "invoked");
    yield* writeTextFile(
      converterPath,
      `require("node:fs").appendFileSync(${JSON.stringify(markerPath)}, "called\\n");
process.stdout.write("converted content\\n");
`,
    );
    yield* git(cwd, [
      "config",
      "diff.synara-test.textconv",
      `${quoteGitShellArgument(process.execPath.replaceAll("\\", "/"))} ${quoteGitShellArgument(converterPath.replaceAll("\\", "/"))}`,
    ]);
    yield* writeTextFile(
      path.join(cwd, ".gitattributes"),
      "*.md diff=synara-test\n*.txt diff=synara-test\n",
    );
    yield* git(cwd, ["add", ".gitattributes"]);
    yield* git(cwd, ["commit", "-m", "configure textconv attributes"]);

    yield* writeTextFile(path.join(cwd, "README.md"), "textconv fixture probe\n");
    expect(yield* git(cwd, ["diff", "--textconv", "--", "README.md"])).toBe("");
    expect(existsSync(markerPath)).toBe(true);
    yield* writeTextFile(path.join(cwd, "README.md"), "# test\n");
    yield* Effect.promise(() => fs.unlink(markerPath));
    return markerPath;
  });
}

it.layer(TestLayer)("git integration", (it) => {
  describe("raw patches with configured textconv", () => {
    it.effect("keeps review and generated-message patches raw without executing textconv", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(tmp);
        const markerPath = yield* configureTextconv(tmp);
        const core = yield* GitCore;
        yield* core.createBranch({ cwd: tmp, branch: "feature/raw-patches" });
        yield* core.checkoutBranch({ cwd: tmp, branch: "feature/raw-patches" });
        yield* writeTextFile(path.join(tmp, "branch.txt"), "raw branch change\n");
        yield* git(tmp, ["add", "branch.txt"]);
        yield* git(tmp, ["commit", "-m", "branch change"]);
        yield* writeTextFile(path.join(tmp, "staged.txt"), "raw staged change\n");
        yield* git(tmp, ["add", "staged.txt"]);
        yield* writeTextFile(path.join(tmp, "README.md"), "raw unstaged change\n");
        yield* writeTextFile(path.join(tmp, "untracked.txt"), "raw untracked change\n");

        const patches = yield* Effect.all({
          unstaged: core.readUnstagedPatch(tmp),
          staged: core.readStagedPatch(tmp),
          workingTree: core.readWorkingTreePatch(tmp),
          branch: core.readBranchPatch(tmp),
          ref: core.readRefPatch(tmp, initialBranch),
          range: core.readRangeContext(tmp, initialBranch),
        });
        expect(patches.unstaged.patch).toContain("+raw unstaged change");
        expect(patches.unstaged.patch).toContain("+raw untracked change");
        expect(patches.staged.patch).toContain("+raw staged change");
        expect(patches.workingTree.patch).toContain("+raw unstaged change");
        expect(patches.branch.patch).toContain("+raw branch change");
        expect(patches.ref.patch).toContain("+raw branch change");
        expect(patches.range.diffPatch).toContain("+raw branch change");
        const context = yield* core.prepareCommitContext(tmp);
        expect(context?.stagedPatch).toContain("+raw unstaged change");
        expect(context?.stagedPatch).toContain("+raw staged change");
        expect(existsSync(markerPath)).toBe(false);
      }),
    );

    it.effect("uses raw patches for worktree copies, snapshots, and ownership checks", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const markerPath = yield* configureTextconv(tmp);
        yield* writeTextFile(path.join(tmp, "README.md"), "raw staged change\n");
        yield* git(tmp, ["add", "README.md"]);
        yield* writeTextFile(path.join(tmp, "README.md"), "raw checkout change\n");
        const core = yield* GitCore;
        const wtPath = path.join(tmp, "wt-raw-copy");
        yield* core.createDetachedWorktree({
          cwd: tmp,
          ref: "HEAD",
          path: wtPath,
          copyChangesFrom: tmp,
        });
        expect(yield* readTextFile(path.join(wtPath, "README.md"))).toBe("raw checkout change\n");

        const snapshotRoot = yield* makeTmpDir("raw-worktree-snapshot-test-");
        const outputPath = path.join(snapshotRoot, "snapshot");
        yield* core.snapshotWorktree({ cwd: tmp, outputPath });
        expect(yield* readTextFile(path.join(outputPath, "changes.patch"))).toContain(
          "+raw checkout change",
        );

        yield* git(wtPath, ["add", "README.md"]);
        yield* writeTextFile(path.join(wtPath, "README.md"), "raw unstaged change\n");
        const proof = yield* core.recordWorktreeOwnership({
          path: wtPath,
          branch: null,
          token: "raw-patch-ownership-token",
        });
        expect(yield* core.verifyWorktreeOwnership({ path: wtPath, proof })).toEqual({
          verified: true,
          reason: null,
        });
        yield* writeTextFile(path.join(wtPath, "README.md"), "raw later change\n");
        expect(yield* core.verifyWorktreeOwnership({ path: wtPath, proof })).toEqual({
          verified: false,
          reason: "worktree state changed",
        });
        expect(existsSync(markerPath)).toBe(false);
        yield* core.removeWorktree({ cwd: tmp, path: wtPath, force: true });
      }),
    );
  });

  describe("raw patches with configured diff prefixes", () => {
    it.effect("keeps a/ and b/ prefixes on parsed, applied and stored patches", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(tmp);
        yield* git(tmp, ["config", "core.autocrlf", "false"]);
        yield* git(tmp, ["config", "diff.noprefix", "true"]);
        yield* git(tmp, ["config", "diff.mnemonicPrefix", "true"]);
        yield* git(tmp, ["config", "color.diff", "always"]);
        const core = yield* GitCore;
        yield* core.createBranch({ cwd: tmp, branch: "feature/prefixed-patches" });
        yield* core.checkoutBranch({ cwd: tmp, branch: "feature/prefixed-patches" });
        yield* writeTextFile(path.join(tmp, "branch.txt"), "branch change\n");
        yield* git(tmp, ["add", "branch.txt"]);
        yield* git(tmp, ["commit", "-m", "branch change"]);
        yield* writeTextFile(path.join(tmp, "staged.txt"), "staged change\n");
        yield* git(tmp, ["add", "staged.txt"]);
        yield* writeTextFile(path.join(tmp, "README.md"), "unstaged change\n");

        const patches = yield* Effect.all({
          unstaged: core.readUnstagedPatch(tmp),
          staged: core.readStagedPatch(tmp),
          workingTree: core.readWorkingTreePatch(tmp),
          branch: core.readBranchPatch(tmp),
          ref: core.readRefPatch(tmp, initialBranch),
        });
        expect(patches.unstaged.patch).toContain("diff --git a/README.md b/README.md");
        expect(patches.staged.patch).toContain("diff --git a/staged.txt b/staged.txt");
        expect(patches.workingTree.patch).toContain("diff --git a/README.md b/README.md");
        expect(patches.branch.patch).toContain("diff --git a/branch.txt b/branch.txt");
        expect(patches.ref.patch).toContain("diff --git a/branch.txt b/branch.txt");
        expect(patches.ref.patch).toContain("diff --git a/README.md b/README.md");

        const wtPath = path.join(tmp, "wt-prefixed-copy");
        yield* core.createDetachedWorktree({
          cwd: tmp,
          ref: "HEAD",
          path: wtPath,
          copyChangesFrom: tmp,
        });
        expect(yield* readTextFile(path.join(wtPath, "README.md"))).toBe("unstaged change\n");

        const snapshotRoot = yield* makeTmpDir("prefixed-worktree-snapshot-test-");
        const outputPath = path.join(snapshotRoot, "snapshot");
        yield* core.snapshotWorktree({ cwd: tmp, outputPath });
        expect(yield* readTextFile(path.join(outputPath, "changes.patch"))).toMatch(
          /^diff --git a\/README\.md b\/README\.md$/m,
        );
        yield* core.removeWorktree({ cwd: tmp, path: wtPath, force: true });
      }),
    );
  });

  describe("bounded working-tree and ref reads", () => {
    it.effect("streams rename metadata beyond the capture limit for a selected file", () =>
      Effect.gen(function* () {
        const realCore = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const names = Array.from({ length: 24 }, (_, index) => `file-${index}.txt`);
        for (const name of names) {
          yield* writeTextFile(path.join(tmp, name), `${name}\n`.repeat(10));
        }
        yield* git(tmp, ["add", "."]);
        yield* git(tmp, ["commit", "-m", "rename sources"]);
        for (const name of names) yield* git(tmp, ["mv", name, `moved-${name}`]);
        const metadata = yield* realCore.execute({
          operation: "test rename metadata",
          cwd: tmp,
          args: ["diff", "--name-status", "-z", "HEAD"],
        });
        expect(metadata.stdout.length).toBeGreaterThan(128);
        const core = yield* makeIsolatedGitCore((input) =>
          realCore.execute({
            ...input,
            ...(input.operation === "GitCore.readWorkingTreePatch.renamePaths"
              ? { maxOutputBytes: 128 }
              : {}),
          }),
        );
        const patch = (yield* core.readWorkingTreePatch(tmp, "moved-file-9.txt")).patch;
        expect(patch).toContain("rename from file-9.txt");
        expect(patch).toContain("rename to moved-file-9.txt");
        expect(patch).not.toContain("moved-file-8.txt");
        expect(patch).not.toContain("new file mode");
      }),
    );

    it.effect("preserves a regular-file to gitlink type change against the ref", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        const sub = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* initRepoWithCommit(sub);
        yield* writeTextFile(path.join(tmp, "vendor"), "old file\n");
        yield* git(tmp, ["add", "."]);
        yield* git(tmp, ["commit", "-m", "old file"]);
        yield* git(tmp, ["rm", "vendor"]);
        yield* git(tmp, ["-c", "protocol.file.allow=always", "submodule", "add", sub, "vendor"]);
        const patch = (yield* core.readRefPatch(tmp, "HEAD")).patch;
        expect(patch).toContain("new file mode 160000");
        expect(patch).toContain("+Subproject commit ");
        expect(yield* core.readDiffStats(tmp, "ref", "HEAD")).toEqual({
          additions: 4,
          deletions: 1,
          fileCount: 2,
        });
        yield* git(tmp, ["submodule", "deinit", "-f", "vendor"]);
        expect((yield* core.readRefPatch(tmp, "HEAD")).patch).toContain("new file mode 160000");
        expect(yield* core.readDiffStats(tmp, "ref", "HEAD")).toEqual({
          additions: 4,
          deletions: 1,
          fileCount: 2,
        });
      }),
    );

    it.effect("preserves an updated stage-zero gitlink when the module is uninitialized", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        const sub = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* initRepoWithCommit(sub);
        yield* git(tmp, ["-c", "protocol.file.allow=always", "submodule", "add", sub, "vendor"]);
        yield* git(tmp, ["commit", "-am", "initial module"]);
        const module = path.join(tmp, "vendor");
        yield* git(module, ["config", "user.email", "test@test.com"]);
        yield* git(module, ["config", "user.name", "Test"]);
        yield* writeTextFile(path.join(module, "next.txt"), "next commit\n");
        yield* git(module, ["add", "."]);
        yield* git(module, ["commit", "-m", "next"]);
        const nextCommit = yield* git(module, ["rev-parse", "HEAD"]);
        yield* git(tmp, ["add", "vendor"]);
        yield* git(tmp, ["submodule", "deinit", "-f", "vendor"]);
        const patch = (yield* core.readRefPatch(tmp, "HEAD")).patch;
        expect(patch).toContain(`+Subproject commit ${nextCommit}`);
        expect(yield* core.readDiffStats(tmp, "ref", "HEAD")).toEqual({
          additions: 1,
          deletions: 1,
          fileCount: 1,
        });
      }),
    );

    for (const edited of [false, true]) {
      it.effect(
        "preserves " + (edited ? "edited" : "pure") + " rename metadata in a destination-only read",
        () =>
          Effect.gen(function* () {
            const core = yield* GitCore;
            const tmp = yield* makeTmpDir();
            yield* initRepoWithCommit(tmp);
            yield* writeTextFile(path.join(tmp, "old.txt"), "unchanged\n".repeat(20));
            yield* git(tmp, ["add", "."]);
            yield* git(tmp, ["commit", "-m", "base"]);
            yield* git(tmp, ["mv", "old.txt", "new.txt"]);
            if (edited) {
              yield* writeTextFile(
                path.join(tmp, "new.txt"),
                "unchanged\n".repeat(19) + "edited\n",
              );
            }
            const fullPatch = (yield* core.readWorkingTreePatch(tmp)).patch;
            expect((yield* core.readWorkingTreePatch(tmp, "new.txt")).patch).toBe(fullPatch);
            expect(fullPatch).toContain("rename from old.txt");
            expect(fullPatch).toContain("rename to new.txt");
          }),
      );
    }

    it.effect("truncates an oversized unstaged patch instead of failing", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);

        const original = "x\n".repeat(400_000);
        const updated = "y\n".repeat(400_000);
        yield* writeTextFile(path.join(tmp, "generated.ts"), original);
        yield* git(tmp, ["add", "generated.ts"]);
        yield* git(tmp, ["commit", "-m", "add generated"]);
        yield* writeTextFile(path.join(tmp, "generated.ts"), updated);

        const result = yield* core.readUnstagedPatch(tmp);
        expect(Buffer.byteLength(result.patch, "utf8")).toBeLessThanOrEqual(1_000_000);
        expect(result.truncated).toBe(true);
        expect(result.patch).toContain("diff --git a/generated.ts b/generated.ts");
      }),
    );

    it.effect("shares one byte budget across tracked and untracked patch segments", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);

        yield* writeTextFile(path.join(tmp, "tracked.txt"), "x\n".repeat(150_000));
        yield* git(tmp, ["add", "tracked.txt"]);
        yield* git(tmp, ["commit", "-m", "add tracked fixture"]);
        yield* writeTextFile(path.join(tmp, "tracked.txt"), "y\n".repeat(150_000));
        yield* writeTextFile(path.join(tmp, "untracked.txt"), "z\n".repeat(300_000));

        const result = yield* core.readUnstagedPatch(tmp);
        expect(Buffer.byteLength(result.patch, "utf8")).toBeLessThanOrEqual(1_000_000);
        expect(result.truncated).toBe(true);
        expect(result.patch).toContain("diff --git a/tracked.txt b/tracked.txt");
        expect(result.patch).toContain("diff --git a/untracked.txt b/untracked.txt");
      }),
    );

    it.effect("stops deterministically after the first untracked patch exhausts the budget", () =>
      Effect.gen(function* () {
        const realCore = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, "a-first.txt"), "a\n".repeat(200));
        yield* writeTextFile(path.join(tmp, "b-second.txt"), "b\n".repeat(200));
        const diffedFiles: string[] = [];
        const core = yield* makeIsolatedGitCore((input) => {
          if (input.operation === "GitCore.readUnstagedPatch.untrackedPatch") {
            diffedFiles.push(input.args.at(-1) ?? "");
            return realCore.execute({ ...input, maxOutputBytes: 64 });
          }
          return realCore.execute(input);
        });

        const result = yield* core.readUnstagedPatch(tmp);
        expect(result.truncated).toBe(true);
        expect(diffedFiles).toEqual(["a-first.txt"]);
      }),
    );

    it.effect("surfaces an untracked patch read failure", () =>
      Effect.gen(function* () {
        const realCore = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, "vanished.txt"), "content\n");
        const core = yield* makeIsolatedGitCore((input) => {
          if (input.operation === "GitCore.readUnstagedPatch.untrackedPatch") {
            return Effect.succeed({
              code: 1,
              stdout: "",
              stderr: "error: Could not access 'vanished.txt'",
            });
          }
          return realCore.execute(input);
        });

        const result = yield* Effect.result(core.readUnstagedPatch(tmp));
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          expect(result.failure).toMatchObject({
            operation: "GitCore.readUnstagedPatch.untrackedPatch",
            detail: "error: Could not access 'vanished.txt'",
          });
        }
      }),
    );

    it.effect("accepts an untracked patch when Git emits a line-ending warning", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* git(tmp, ["config", "core.autocrlf", "true"]);
        yield* writeTextFile(path.join(tmp, "untracked.txt"), "first line\nsecond line\n");

        const stats = yield* core.readDiffStats(tmp, "unstaged");
        const result = yield* core.readUnstagedPatch(tmp);

        expect(stats).toEqual({ additions: 2, deletions: 0, fileCount: 1 });
        expect(result.truncated).toBe(false);
        expect(result.patch).toContain("diff --git a/untracked.txt b/untracked.txt");
        expect(result.patch).toContain("+first line");
      }),
    );

    it.effect("keeps an ignored renamed symbolic link as a link in ref comparisons", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, ".gitignore"), "new-link\n");
        yield* Effect.promise(() => fs.symlink("README.md", path.join(tmp, "old-link")));
        yield* git(tmp, ["add", "."]);
        yield* git(tmp, ["commit", "-m", "link"]);
        yield* Effect.promise(() =>
          fs.rename(path.join(tmp, "old-link"), path.join(tmp, "new-link")),
        );
        yield* git(tmp, ["add", "-u"]);
        yield* git(tmp, ["add", "-f", "new-link"]);
        const patch = (yield* core.readRefPatch(tmp, "HEAD")).patch;
        expect(patch).toContain("new file mode 120000");
        expect(patch).toContain("+README.md");
        expect(yield* core.readDiffStats(tmp, "ref", "HEAD")).toEqual({
          additions: 1,
          deletions: 1,
          fileCount: 2,
        });
      }),
    );

    it.effect("keeps progress lines after the retained prefix fills across chunks", () =>
      Effect.gen(function* () {
        const lines: string[] = [];
        const { text, truncated } = yield* collectGitOutput(
          { operation: "test output", cwd: process.cwd(), args: ["clone"] },
          Stream.fromIterable(
            ["first\nsecond\n", "third\nfourth\n"].map((text) => new TextEncoder().encode(text)),
          ),
          8,
          (line) =>
            Effect.sync(() => {
              lines.push(line);
            }),
          "truncate",
        );
        expect(text).toBe("first\nse");
        expect(truncated).toBe(true);
        expect(lines).toEqual(["first", "second", "third", "fourth"]);
      }),
    );

    it.effect("preserves NUL-delimited paths across byte chunks beyond the capture limit", () =>
      Effect.gen(function* () {
        const records = ["R100", "old\r\nname", "new é\tname"];
        const bytes = new TextEncoder().encode(records.join("\0") + "\0");
        const received: string[] = [];
        const { text, truncated } = yield* collectGitOutput(
          { operation: "test paths", cwd: process.cwd(), args: ["diff"] },
          Stream.fromIterable(Array.from(bytes, (byte) => Uint8Array.of(byte))),
          16,
          (record) =>
            Effect.sync(() => {
              received.push(record);
            }),
          "truncate",
          "\0",
        );
        expect(text).toBe(new TextDecoder().decode(bytes).slice(0, 16));
        expect(truncated).toBe(true);
        expect(received).toEqual(records);
      }),
    );

    it.effect("retains a byte-safe UTF-8 prefix without splitting multibyte text", () =>
      Effect.gen(function* () {
        const bytes = new TextEncoder().encode("🙂éx");
        const { text, truncated } = yield* collectGitOutput(
          { operation: "test utf8 output", cwd: process.cwd(), args: ["diff"] },
          Stream.fromIterable(Array.from(bytes, (byte) => Uint8Array.of(byte))),
          5,
          undefined,
          "truncate",
        );

        expect(text).toBe("🙂");
        expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(5);
        expect(text).not.toContain("�");
        expect(truncated).toBe(true);
      }),
    );

    it.effect("includes a force-added ignored rename destination with its file mode", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, ".gitignore"), "renamed.sh\n");
        yield* writeTextFile(path.join(tmp, "old.sh"), "echo unchanged\n".repeat(5));
        yield* Effect.promise(() => fs.chmod(path.join(tmp, "old.sh"), 0o755));
        yield* git(tmp, ["add", "."]);
        yield* git(tmp, ["commit", "-m", "base"]);
        yield* Effect.promise(() =>
          fs.rename(path.join(tmp, "old.sh"), path.join(tmp, "renamed.sh")),
        );
        yield* git(tmp, ["add", "-u"]);
        yield* git(tmp, ["add", "-f", "renamed.sh"]);
        const patch = (yield* core.readRefPatch(tmp, "HEAD")).patch;
        expect(patch).toContain("b/renamed.sh");
        expect(patch).toContain("new file mode 100755");
        expect(yield* core.readDiffStats(tmp, "ref", "HEAD")).toEqual({
          additions: 5,
          deletions: 5,
          fileCount: 2,
        });
      }),
    );

    for (const initialized of [true, false]) {
      it.effect(
        `includes a new ${initialized ? "initialized" : "uninitialized"} gitlink and preserves the real index`,
        () =>
          Effect.gen(function* () {
            const core = yield* GitCore;
            const tmp = yield* makeTmpDir();
            const sub = yield* makeTmpDir();
            yield* initRepoWithCommit(tmp);
            yield* initRepoWithCommit(sub);
            yield* git(tmp, [
              "-c",
              "protocol.file.allow=always",
              "submodule",
              "add",
              sub,
              "vendor",
            ]);
            if (!initialized) {
              yield* git(tmp, ["submodule", "deinit", "-f", "vendor"]);
            }
            const indexBefore = yield* Effect.promise(() =>
              fs.readFile(path.join(tmp, ".git", "index")),
            );
            const patch = (yield* core.readRefPatch(tmp, "HEAD")).patch;
            expect(patch).toContain("new file mode 160000");
            expect(patch).toContain("+Subproject commit ");
            expect(patch.match(/diff --git a\/vendor b\/vendor/g)).toHaveLength(1);
            expect(yield* core.readDiffStats(tmp, "ref", "HEAD")).toEqual({
              additions: 4,
              deletions: 0,
              fileCount: 2,
            });
            const indexAfter = yield* Effect.promise(() =>
              fs.readFile(path.join(tmp, ".git", "index")),
            );
            expect(indexAfter).toEqual(indexBefore);
          }),
      );
    }

    it.effect("reads literal numeric-colon filenames from index stage zero", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, "1:foo.txt"), "literal filename\n");
        yield* git(tmp, ["add", "--", "1:foo.txt"]);
        expect(
          yield* core.readFileAtRev({
            cwd: tmp,
            filePath: "1:foo.txt",
            base: "index",
          }),
        ).toMatchObject({ missing: false, contents: "literal filename\n" });
      }),
    );

    it.effect("bounds tracked and untracked patches to a literal requested file", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, "[a].txt"), "before\n");
        yield* writeTextFile(path.join(tmp, "a.txt"), "before\n");
        yield* git(tmp, ["add", "."]);
        yield* git(tmp, ["commit", "-m", "files"]);
        yield* writeTextFile(path.join(tmp, "[a].txt"), "selected\n");
        yield* writeTextFile(path.join(tmp, "a.txt"), "unrelated\n");
        yield* writeTextFile(path.join(tmp, "untracked.txt"), "new selected\n");
        const tracked = (yield* core.readWorkingTreePatch(tmp, "[a].txt")).patch;
        expect(tracked).toContain("+selected");
        expect(tracked).not.toContain("unrelated");
        expect(tracked).not.toContain("untracked.txt");
        const untracked = (yield* core.readWorkingTreePatch(tmp, "untracked.txt")).patch;
        expect(untracked).toContain("+new selected");
        expect(untracked).not.toContain("a.txt");
        expect((yield* core.readWorkingTreePatch(tmp, "missing.txt")).patch).toBe("");
      }),
    );

    it.effect("bounds unborn and ignored staged rename destinations without unrelated files", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithoutCommit(tmp);
        yield* writeTextFile(path.join(tmp, "selected.txt"), "selected\n");
        yield* writeTextFile(path.join(tmp, "other.txt"), "other\n");
        yield* git(tmp, ["add", "."]);
        expect((yield* core.readWorkingTreePatch(tmp, "selected.txt")).patch).not.toContain(
          "other.txt",
        );
        yield* writeTextFile(path.join(tmp, ".gitignore"), "renamed.txt\n");
        yield* git(tmp, ["add", "."]);
        yield* git(tmp, ["commit", "-m", "base"]);
        yield* Effect.promise(() =>
          fs.rename(path.join(tmp, "selected.txt"), path.join(tmp, "renamed.txt")),
        );
        yield* git(tmp, ["add", "-u"]);
        yield* git(tmp, ["add", "-f", "renamed.txt"]);
        yield* writeTextFile(path.join(tmp, "other.txt"), "unrelated change\n");
        const patch = (yield* core.readWorkingTreePatch(tmp, "renamed.txt")).patch;
        expect(patch).toContain("b/renamed.txt");
        expect(patch).not.toContain("other.txt");
      }),
    );

    it.effect("rejects traversal and directories instead of expanding a file request", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* Effect.promise(() => fs.mkdir(path.join(tmp, "folder")));
        yield* writeTextFile(path.join(tmp, "folder", "child.txt"), "child\n");
        for (const filePath of ["../outside.txt", "/tmp/outside.txt", "folder", "folder/", ""]) {
          const exit = yield* core.readWorkingTreePatch(tmp, filePath).pipe(Effect.exit);
          expect(Exit.isFailure(exit)).toBe(true);
        }
      }),
    );
  });

  describe("blameLine", () => {
    it.effect("attributes a committed line at a resolved revision", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const sha = yield* git(tmp, ["rev-parse", "HEAD"]);

        const result = yield* core.blameLine({
          cwd: tmp,
          filePath: "README.md",
          line: 1,
          rev: "HEAD",
        });

        expect(result.sha).toBe(sha);
        expect(result.uncommitted).toBe(false);
      }),
    );

    it.effect("blames a deleted line at the branch diff's merge base", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(tmp);
        const baseSha = yield* git(tmp, ["rev-parse", "HEAD"]);
        yield* git(tmp, ["checkout", "-b", "feature"]);
        yield* git(tmp, ["branch", `--set-upstream-to=${initialBranch}`]);
        yield* writeTextFile(path.join(tmp, "README.md"), "# rewritten\n");
        yield* git(tmp, ["add", "README.md"]);
        yield* git(tmp, ["commit", "-m", "rewrite readme"]);

        const result = yield* core.blameLine({
          cwd: tmp,
          filePath: "README.md",
          line: 1,
          base: "branch",
        });

        expect(result.sha).toBe(baseSha);
      }),
    );

    it.effect("rejects an option-like revision before invoking blame", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);

        const error = yield* core
          .blameLine({
            cwd: tmp,
            filePath: "README.md",
            line: 1,
            rev: "--contents=/etc/passwd",
          })
          .pipe(Effect.flip);

        expect(error.message).toContain("not a valid revision");
      }),
    );

    it.effect("reports lines in a repository without commits as uncommitted", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* core.initRepo({ cwd: tmp });
        yield* writeTextFile(path.join(tmp, "first.ts"), "fresh\n");

        const result = yield* core.blameLine({ cwd: tmp, filePath: "first.ts", line: 1 });

        expect(result.uncommitted).toBe(true);
      }),
    );

    it.effect("reports working-tree lines of a file HEAD does not know as uncommitted", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, "untracked.ts"), "fresh\n");

        const result = yield* core.blameLine({ cwd: tmp, filePath: "untracked.ts", line: 1 });

        expect(result.uncommitted).toBe(true);
        expect(result.shortSha).toBe("");
      }),
    );
  });

  describe("readFileAtRev", () => {
    it.effect("reads the committed blob, not the working tree copy", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, "src.ts"), "committed\n");
        yield* git(tmp, ["add", "."]);
        yield* git(tmp, ["commit", "-m", "add src"]);
        yield* writeTextFile(path.join(tmp, "src.ts"), "working tree\n");

        const result = yield* core.readFileAtRev({ cwd: tmp, filePath: "src.ts" });

        expect(result.contents).toBe("committed\n");
        expect(result.missing).toBe(false);
        expect(result.truncated).toBe(false);
        expect(result.resolvedRev).toMatch(/^[0-9a-f]{40}$/);
      }),
    );

    it.effect("reports a path that does not exist at the revision as missing", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, "added.ts"), "brand new\n");

        const result = yield* core.readFileAtRev({ cwd: tmp, filePath: "added.ts" });

        expect(result).toMatchObject({ contents: "", missing: true, truncated: false });
      }),
    );

    it.effect("reads the branch base from the upstream merge base", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, "src.ts"), "base\n");
        yield* git(tmp, ["add", "."]);
        yield* git(tmp, ["commit", "-m", "base"]);
        const mergeBase = yield* git(tmp, ["rev-parse", "HEAD"]);
        yield* git(tmp, ["checkout", "-b", "feature"]);
        yield* git(tmp, ["branch", `--set-upstream-to=${initialBranch}`]);
        yield* writeTextFile(path.join(tmp, "src.ts"), "feature\n");
        yield* git(tmp, ["add", "."]);
        yield* git(tmp, ["commit", "-m", "feature"]);

        const result = yield* core.readFileAtRev({
          cwd: tmp,
          filePath: "src.ts",
          base: "branch",
        });

        expect(result.resolvedRev).toBe(mergeBase);
        expect(result.contents).toBe("base\n");
      }),
    );

    it.effect("fails when the requested revision does not resolve", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);

        const error = yield* core
          .readFileAtRev({ cwd: tmp, filePath: "README.md", rev: "deleted-branch" })
          .pipe(Effect.flip);

        expect(error.message).toContain("Cannot resolve");
      }),
    );

    it.effect("reads the staged blob when the base is the index", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, "src.ts"), "committed\n");
        yield* git(tmp, ["add", "."]);
        yield* git(tmp, ["commit", "-m", "add src"]);
        yield* writeTextFile(path.join(tmp, "src.ts"), "staged\n");
        yield* git(tmp, ["add", "src.ts"]);
        yield* writeTextFile(path.join(tmp, "src.ts"), "working tree\n");

        const result = yield* core.readFileAtRev({ cwd: tmp, filePath: "src.ts", base: "index" });

        expect(result.contents).toBe("staged\n");
        expect(result.resolvedRev).toBe("index");
        expect(result.missing).toBe(false);
      }),
    );

    it.effect("reads the branch base from the fallback base when there is no upstream", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, "src.ts"), "base\n");
        yield* git(tmp, ["add", "."]);
        yield* git(tmp, ["commit", "-m", "base"]);
        const mergeBase = yield* git(tmp, ["rev-parse", "HEAD"]);
        yield* git(tmp, ["checkout", "-b", "feature"]);
        yield* git(tmp, ["branch", "-f", "main", mergeBase]);
        yield* writeTextFile(path.join(tmp, "src.ts"), "feature\n");
        yield* git(tmp, ["add", "."]);
        yield* git(tmp, ["commit", "-m", "feature"]);

        const result = yield* core.readFileAtRev({
          cwd: tmp,
          filePath: "src.ts",
          base: "branch",
        });

        expect(result.resolvedRev).toBe(mergeBase);
        expect(result.contents).toBe("base\n");
      }),
    );

    it.effect("marks a blob larger than the byte budget as truncated", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, "big.txt"), "x".repeat(500));
        yield* git(tmp, ["add", "."]);
        yield* git(tmp, ["commit", "-m", "big"]);

        const result = yield* core.readFileAtRev({
          cwd: tmp,
          filePath: "big.txt",
          maxBytes: 100,
        });

        expect(result.truncated).toBe(true);
        expect(result.contents.length).toBeLessThanOrEqual(100);
      }),
    );

    it.effect("rejects paths that escape the workspace", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);

        const error = yield* core
          .readFileAtRev({ cwd: tmp, filePath: "../outside.ts" })
          .pipe(Effect.flip);

        expect(error.message).toContain("workspace-relative");
      }),
    );
  });

  describe("listGitBranches", () => {
    it.effect("returns isRepo: false for non-git directory", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const result = yield* (yield* GitCore).listBranches({ cwd: tmp });
        expect(result.isRepo).toBe(false);
        expect(result.hasOriginRemote).toBe(false);
        expect(result.branches).toEqual([]);
      }),
    );

    it.effect("does not include detached HEAD pseudo-refs as branches", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* git(tmp, ["checkout", "--detach", "HEAD"]);

        const result = yield* (yield* GitCore).listBranches({ cwd: tmp });
        expect(result.branches.some((branch) => branch.name.startsWith("("))).toBe(false);
        expect(result.branches.some((branch) => branch.current)).toBe(false);
      }),
    );

    it.effect("keeps current branch first and sorts the remaining branches by recency", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const initialBranch = yield* currentBranchName(tmp);

        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "older-branch" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "older-branch" });
        yield* commitWithDate(
          tmp,
          "older.txt",
          "older branch change\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "older branch change",
        );

        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: initialBranch });
        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "newer-branch" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "newer-branch" });
        yield* commitWithDate(
          tmp,
          "newer.txt",
          "newer branch change\n",
          "Fri, 1 Jan 2038 00:00:00 +0000",
          "newer branch change",
        );

        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "older-branch" });

        const result = yield* (yield* GitCore).listBranches({ cwd: tmp });
        expect(result.branches[0]!.name).toBe("older-branch");
        expect(result.branches[1]!.name).toBe("newer-branch");
      }),
    );

    it.effect("keeps default branch right after current branch", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const remote = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);

        yield* git(remote, ["init", "--bare"]);
        yield* git(tmp, ["remote", "add", "origin", remote]);
        yield* git(tmp, ["push", "-u", "origin", defaultBranch]);
        yield* git(tmp, ["remote", "set-head", "origin", defaultBranch]);

        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "current-branch" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "current-branch" });
        yield* commitWithDate(
          tmp,
          "current.txt",
          "current change\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "current change",
        );

        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: defaultBranch });
        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "newer-branch" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "newer-branch" });
        yield* commitWithDate(
          tmp,
          "newer.txt",
          "newer change\n",
          "Fri, 1 Jan 2038 00:00:00 +0000",
          "newer change",
        );

        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "current-branch" });

        const result = yield* (yield* GitCore).listBranches({ cwd: tmp });
        expect(result.branches[0]!.name).toBe("current-branch");
        expect(result.branches[1]!.name).toBe(defaultBranch);
        expect(result.branches[2]!.name).toBe("newer-branch");
      }),
    );

    it.effect("reads the default branch from a remote that is not named origin", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const remote = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* git(tmp, ["branch", "-m", "develop"]);

        yield* git(remote, ["init", "--bare"]);
        yield* git(tmp, ["remote", "add", "upstream", remote]);
        yield* git(tmp, ["push", "-u", "upstream", "develop"]);
        yield* git(tmp, ["remote", "set-head", "upstream", "develop"]);

        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/x" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "feature/x" });

        const result = yield* (yield* GitCore).listBranches({ cwd: tmp });
        const localBranches = result.branches.filter((branch) => !branch.isRemote);
        expect(localBranches.map((branch) => [branch.name, branch.isDefault])).toEqual([
          ["feature/x", false],
          ["develop", true],
        ]);
        expect(result.hasOriginRemote).toBe(false);
      }),
    );

    it.effect("isDefault is false when no remote exists", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const result = yield* (yield* GitCore).listBranches({ cwd: tmp });
        expect(result.branches.every((b) => b.isDefault === false)).toBe(true);
      }),
    );

    it.effect("lists local branches first and remote branches last", () =>
      Effect.gen(function* () {
        const remote = yield* makeTmpDir();
        const tmp = yield* makeTmpDir();

        yield* git(remote, ["init", "--bare"]);
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);

        yield* git(tmp, ["remote", "add", "origin", remote]);
        yield* git(tmp, ["push", "-u", "origin", defaultBranch]);

        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/local-only" });

        const remoteOnlyBranch = "feature/remote-only";
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: defaultBranch });
        yield* git(tmp, ["checkout", "-b", remoteOnlyBranch]);
        yield* git(tmp, ["push", "-u", "origin", remoteOnlyBranch]);
        yield* git(tmp, ["checkout", defaultBranch]);
        yield* git(tmp, ["branch", "-D", remoteOnlyBranch]);

        const result = yield* (yield* GitCore).listBranches({ cwd: tmp });
        const firstRemoteIndex = result.branches.findIndex((branch) => branch.isRemote);

        expect(result.hasOriginRemote).toBe(true);
        expect(firstRemoteIndex).toBeGreaterThan(0);
        expect(result.branches.slice(0, firstRemoteIndex).every((branch) => !branch.isRemote)).toBe(
          true,
        );
        expect(result.branches.slice(firstRemoteIndex).every((branch) => branch.isRemote)).toBe(
          true,
        );
        expect(
          result.branches.some(
            (branch) => branch.name === "feature/local-only" && !branch.isRemote,
          ),
        ).toBe(true);
        expect(
          result.branches.some(
            (branch) => branch.name === "origin/feature/remote-only" && branch.isRemote,
          ),
        ).toBe(true);
      }),
    );

    it.effect("includes remoteName metadata for remotes with slash in the name", () =>
      Effect.gen(function* () {
        const remote = yield* makeTmpDir();
        const tmp = yield* makeTmpDir();
        const remoteName = "my-org/upstream";

        yield* git(remote, ["init", "--bare"]);
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);

        yield* git(tmp, ["remote", "add", remoteName, remote]);
        yield* git(tmp, ["push", "-u", remoteName, defaultBranch]);

        const remoteOnlyBranch = "feature/remote-with-remote-name";
        yield* git(tmp, ["checkout", "-b", remoteOnlyBranch]);
        yield* git(tmp, ["push", "-u", remoteName, remoteOnlyBranch]);
        yield* git(tmp, ["checkout", defaultBranch]);
        yield* git(tmp, ["branch", "-D", remoteOnlyBranch]);

        const result = yield* (yield* GitCore).listBranches({ cwd: tmp });
        const remoteBranch = result.branches.find(
          (branch) => branch.name === `${remoteName}/${remoteOnlyBranch}`,
        );

        expect(remoteBranch).toBeDefined();
        expect(remoteBranch?.isRemote).toBe(true);
        expect(remoteBranch?.remoteName).toBe(remoteName);
      }),
    );

    it.effect("reports lastCommitAt ISO dates for local and remote branches", () =>
      Effect.gen(function* () {
        const remote = yield* makeTmpDir();
        const tmp = yield* makeTmpDir();

        yield* git(remote, ["init", "--bare"]);
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);

        yield* git(tmp, ["remote", "add", "origin", remote]);
        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/local-only" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "feature/local-only" });
        yield* commitWithDate(
          tmp,
          "local.txt",
          "local change\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "local change",
        );

        const remoteOnlyBranch = "feature/remote-only";
        yield* git(tmp, ["checkout", "-b", remoteOnlyBranch]);
        yield* commitWithDate(
          tmp,
          "remote.txt",
          "remote change\n",
          "Fri, 1 Jan 2038 00:00:00 +0000",
          "remote change",
        );
        yield* git(tmp, ["push", "-u", "origin", remoteOnlyBranch]);
        yield* git(tmp, ["checkout", defaultBranch]);
        yield* git(tmp, ["branch", "-D", remoteOnlyBranch]);

        const result = yield* (yield* GitCore).listBranches({ cwd: tmp });
        const localBranch = result.branches.find((branch) => branch.name === "feature/local-only");
        const remoteBranch = result.branches.find(
          (branch) => branch.name === `origin/${remoteOnlyBranch}`,
        );

        // ISO-8601 strict form: `Z` for a UTC commit, `+05:30` for a local-tz one.
        expect(localBranch?.lastCommitAt).toBe("2037-01-01T00:00:00Z");
        expect(remoteBranch?.lastCommitAt).toBe("2038-01-01T00:00:00Z");
        // Different dates prove each branch reads its own row, not one shared value.
        expect(localBranch?.lastCommitAt).not.toBe(remoteBranch?.lastCommitAt);
      }),
    );

    it.effect("returns ancestry states and ahead counts without proving anything", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);

        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/merged" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "feature/merged" });
        yield* commitWithDate(
          tmp,
          "merged.txt",
          "merged change\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "merged work",
        );
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: defaultBranch });
        yield* git(tmp, ["merge", "--no-ff", "-m", "merge feature", "feature/merged"]);

        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/rebased" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "feature/rebased" });
        yield* commitWithDate(
          tmp,
          "rebased.txt",
          "rebased change\n",
          "Fri, 1 Jan 2037 00:00:00 +0000",
          "rebased work",
        );
        const rebasedSha = yield* git(tmp, ["rev-parse", "HEAD"]);
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: defaultBranch });
        // A cherry-pick puts the branch's patch on the default branch without making the
        // branch tip an ancestor, which is the rebase-merged shape.
        yield* git(tmp, ["cherry-pick", rebasedSha]);

        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/unmerged" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "feature/unmerged" });
        yield* commitWithDate(
          tmp,
          "unmerged.txt",
          "unmerged change\n",
          "Sat, 1 Jan 2037 00:00:00 +0000",
          "unmerged work",
        );

        const withoutHints = yield* (yield* GitCore).listBranches({ cwd: tmp });
        expect(withoutHints.branches.every((branch) => branch.mergeState === undefined)).toBe(true);
        // The tip is what the pane keys its refinement read by, so it is always reported.
        expect(
          withoutHints.branches.every((branch) => /^[0-9a-f]{40,64}$/.test(branch.tipSha ?? "")),
        ).toBe(true);

        // The opening read must not prove anything: no `git cherry` and no `merge-tree` may
        // run, because the pane's first paint waits on this answer. A PATH shim records
        // every subcommand git is asked for; an `executeOverride` would deadlock here,
        // because the shared admission permits are already held by the request under test.
        const shimDir = yield* recordGitSubcommands(tmp);
        const result = yield* (yield* GitCore)
          .listBranches({ cwd: tmp, includeMergeState: true })
          .pipe(Effect.ensuring(withRecordedGitRestored()));
        const branchOf = (name: string) => result.branches.find((branch) => branch.name === name);
        const calls = yield* Effect.promise(() =>
          fs.readFile(path.join(shimDir, "calls"), "utf8").catch(() => ""),
        );

        expect(result.branches.every((branch) => branch.mergeState !== undefined)).toBe(true);
        expect(calls.split("\n")).toContain("for-each-ref");
        expect(calls.split("\n")).not.toContain("cherry");
        expect(calls.split("\n")).not.toContain("merge-tree");

        expect(branchOf(defaultBranch)?.mergeState).toBe("merged");
        expect(branchOf("feature/merged")?.mergeState).toBe("merged");
        // Ancestry alone cannot see a cherry-pick or a squash, so both stay `unmerged`;
        // refinement proves them afterwards.
        expect(branchOf("feature/rebased")?.mergeState).toBe("unmerged");
        expect(branchOf("feature/unmerged")?.mergeState).toBe("unmerged");
        // The tips differ per branch, so the refinement query keys on the row's own commit.
        expect(branchOf("feature/rebased")?.tipSha).toBe(rebasedSha);
      }),
    );

    it.effect("refines a rebase and a squash merge with one merge-tree batch", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);

        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/rebased" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "feature/rebased" });
        yield* commitWithDate(
          tmp,
          "rebased.txt",
          "rebased change\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "rebased work",
        );
        const rebasedSha = yield* git(tmp, ["rev-parse", "HEAD"]);
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: defaultBranch });
        yield* git(tmp, ["cherry-pick", rebasedSha]);

        // Two commits, so no single commit's patch matches the squash commit.
        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/squashed" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "feature/squashed" });
        yield* commitWithDate(
          tmp,
          "squashed-a.txt",
          "a\n",
          "Fri, 1 Jan 2037 00:00:00 +0000",
          "squash a",
        );
        yield* commitWithDate(
          tmp,
          "squashed-b.txt",
          "b\n",
          "Fri, 1 Jan 2037 00:00:00 +0000",
          "squash b",
        );
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: defaultBranch });
        yield* git(tmp, ["merge", "--squash", "feature/squashed"]);
        yield* git(tmp, ["commit", "-m", "squash feature/squashed"]);
        const squashSha = yield* git(tmp, ["rev-parse", "HEAD"]);

        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/still-open" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "feature/still-open" });
        yield* commitWithDate(
          tmp,
          "still-open.txt",
          "still open\n",
          "Sat, 1 Jan 2037 00:00:00 +0000",
          "still open work",
        );

        const readLooseObjects = () =>
          git(tmp, ["count-objects", "-v"]).pipe(
            Effect.map(
              (stdout) =>
                stdout.split("\n").find((line) => line.startsWith("count: ")) ?? "count: unknown",
            ),
          );
        const before = yield* readLooseObjects();

        const realCore = yield* GitCore;
        const mergeTreeRuns: string[] = [];
        const core = yield* makeIsolatedGitCore((input) => {
          if ((input.args[0] ?? "") === "merge-tree") mergeTreeRuns.push(input.args.join(" "));
          return realCore.execute(input);
        });
        const result = yield* core.refineBranchMergeStates({
          cwd: tmp,
          refs: ["feature/rebased", "feature/squashed", "feature/still-open", defaultBranch],
        });
        const stateOf = (name: string) =>
          result.entries.find((entry) => entry.ref === name)?.mergeState;

        expect(stateOf("feature/rebased")).toBe("rebase-merged");
        expect(stateOf("feature/squashed")).toBe("squash-merged");
        expect(stateOf("feature/still-open")).toBe("unmerged");
        expect(stateOf(defaultBranch)).toBe("merged");
        // One batched process for the whole list, not one per ref; the squash target lookup
        // is opt-in and stays off this path.
        expect(mergeTreeRuns).toHaveLength(1);
        expect(mergeTreeRuns[0]).toContain("--stdin");
        expect(result.entries.every((entry) => entry.mergeTargetSha === undefined)).toBe(true);
        // The merge check writes into a scratch object directory, so a badge read adds
        // nothing to the repository's object database.
        expect(yield* readLooseObjects()).toBe(before);
        // The squash target is a second read, only when the caller asks for it.
        const withTargets = yield* core.refineBranchMergeStates({
          cwd: tmp,
          refs: ["feature/squashed"],
          includeSquashTargets: true,
        });
        expect(withTargets.entries[0]?.mergeState).toBe("squash-merged");
        expect(withTargets.entries[0]?.mergeTargetSha).toBe(squashSha);
      }),
    );

    it.effect.skipIf(process.platform === "win32")(
      "falls back to one merge probe per ref when --stdin is unavailable",
      () =>
        Effect.gen(function* () {
          const tmp = yield* makeTmpDir();
          yield* initRepoWithCommit(tmp);
          const defaultBranch = yield* currentBranchName(tmp);

          yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/squashed" });
          yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "feature/squashed" });
          yield* commitWithDate(
            tmp,
            "squashed-a.txt",
            "a\n",
            "Thu, 1 Jan 2037 00:00:00 +0000",
            "squash a",
          );
          yield* commitWithDate(
            tmp,
            "squashed-b.txt",
            "b\n",
            "Fri, 1 Jan 2037 00:00:00 +0000",
            "squash b",
          );
          yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: defaultBranch });
          yield* git(tmp, ["merge", "--squash", "feature/squashed"]);
          yield* git(tmp, ["commit", "-m", "squash feature/squashed"]);

          const realCore = yield* GitCore;
          const perRefRuns: string[] = [];
          const core = yield* makeIsolatedGitCore((input) => {
            if ((input.args[0] ?? "") !== "merge-tree") return realCore.execute(input);
            // Git 2.38 is where `--write-tree --stdin` arrived; older Git answers 129.
            if (input.args.includes("--stdin")) {
              return Effect.succeed({ code: 129, stdout: "", stderr: "fatal: unknown option" });
            }
            perRefRuns.push(input.args.join(" "));
            return realCore.execute(input);
          });

          const result = yield* core.refineBranchMergeStates({
            cwd: tmp,
            refs: ["feature/squashed"],
          });

          expect(result.entries[0]?.mergeState).toBe("squash-merged");
          // The fallback ran the pre-batch form, one process for the one ref.
          expect(perRefRuns).toHaveLength(1);
          expect(perRefRuns[0]).not.toContain("--stdin");
        }),
    );

    it.effect("rejects more refs than the contract caps", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);

        const refs = Array.from(
          { length: MAX_GIT_COMMIT_HISTORY_REFS + 1 },
          (_value, index) => `feature/ref-${String(index)}`,
        );
        // The service is reachable directly as well as through the contract, so the cap is
        // enforced here too rather than only by the schema.
        const error = yield* (yield* GitCore)
          .refineBranchMergeStates({ cwd: tmp, refs })
          .pipe(Effect.flip);
        expect(error).toBeInstanceOf(GitCommandError);
        expect(error.message).toContain(String(MAX_GIT_COMMIT_HISTORY_REFS));
      }),
    );

    it.effect("proves a cherry-pick with `git cherry` only and never merges a tree", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);

        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/rebased" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "feature/rebased" });
        yield* commitWithDate(
          tmp,
          "rebased.txt",
          "rebased change\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "rebased work",
        );
        const rebasedSha = yield* git(tmp, ["rev-parse", "HEAD"]);
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: defaultBranch });
        yield* git(tmp, ["cherry-pick", rebasedSha]);

        const realCore = yield* GitCore;
        const mergeTreeArgs: Array<ReadonlyArray<string>> = [];
        const core = yield* makeIsolatedGitCore((input) => {
          if (input.args[0] === "merge-tree") mergeTreeArgs.push(input.args);
          return realCore.execute(input);
        });

        const result = yield* core.refineBranchMergeStates({
          cwd: tmp,
          refs: ["feature/rebased"],
        });

        expect(result.entries[0]?.mergeState).toBe("rebase-merged");
        // The cheap check settles it, so the batched tree probe is never spawned: the squash
        // check only sees refs whose patches the base is missing.
        expect(mergeTreeArgs).toEqual([]);
      }),
    );

    it.effect("falls back to one probe per ref when the batch drops a ref", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);

        // One squash-merged branch and one that is still open: both stay candidates after
        // `git cherry`, so both reach the batch.
        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/squashed" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "feature/squashed" });
        yield* commitWithDate(
          tmp,
          "squashed-a.txt",
          "a\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "squash a",
        );
        yield* commitWithDate(
          tmp,
          "squashed-b.txt",
          "b\n",
          "Fri, 1 Jan 2037 00:00:00 +0000",
          "squash b",
        );
        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/still-open" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "feature/still-open" });
        yield* commitWithDate(
          tmp,
          "still-open.txt",
          "still open\n",
          "Sat, 1 Jan 2037 00:00:00 +0000",
          "still open work",
        );
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: defaultBranch });
        yield* git(tmp, ["merge", "--squash", "feature/squashed"]);
        yield* git(tmp, ["commit", "-m", "squash feature/squashed"]);

        const realCore = yield* GitCore;
        const perRefRuns: string[] = [];
        const core = yield* makeIsolatedGitCore((input) => {
          if (input.args[0] !== "merge-tree") return realCore.execute(input);
          if (input.args.includes("--stdin")) {
            // What a ref that vanished mid-batch looks like: the process fails after writing
            // only the first record. Positionally zipping that prefix would give the second
            // ref the first ref's tree.
            return Effect.succeed({ code: 1, stdout: "1\0abc\0", stderr: "" });
          }
          perRefRuns.push(input.args.join(" "));
          return realCore.execute(input);
        });

        const result = yield* core.refineBranchMergeStates({
          cwd: tmp,
          refs: ["feature/squashed", "feature/still-open"],
        });
        const stateOf = (name: string) =>
          result.entries.find((entry) => entry.ref === name)?.mergeState;

        expect(stateOf("feature/squashed")).toBe("squash-merged");
        expect(stateOf("feature/still-open")).toBe("unmerged");
        // One probe per candidate, never a partial batch zipped into the wrong refs.
        expect(perRefRuns).toHaveLength(2);
      }),
    );

    it.effect("never proves a squash from a conflicted merge", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);

        // A binary file changed on both sides cannot take conflict markers, so git writes a
        // conflict record whose tree equals the base tree. The reader must treat status 0 as
        // "nothing proven", because comparing that tree would call the branch a squash merge.
        yield* writeBinaryFile(path.join(tmp, "blob.bin"), Buffer.from([0, 1, 2, 3]));
        yield* git(tmp, ["add", "blob.bin"]);
        yield* git(tmp, ["commit", "-m", "add binary"]);

        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/binary" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "feature/binary" });
        yield* writeBinaryFile(path.join(tmp, "blob.bin"), Buffer.from([9, 9, 9, 9]));
        yield* git(tmp, ["commit", "-am", "feature binary"]);
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: defaultBranch });
        yield* writeBinaryFile(path.join(tmp, "blob.bin"), Buffer.from([5, 5, 5, 5]));
        yield* git(tmp, ["commit", "-am", "main binary"]);

        const realCore = yield* GitCore;
        const batched = { ran: false };
        const core = yield* makeIsolatedGitCore((input) => {
          if (input.args[0] === "merge-tree" && input.args.includes("--stdin")) {
            batched.ran = true;
          }
          return realCore.execute(input);
        });

        const result = yield* core.refineBranchMergeStates({
          cwd: tmp,
          refs: ["feature/binary"],
        });

        // The conflict stayed on the batched path, and it settled nothing.
        expect(batched.ran).toBe(true);
        expect(result.entries[0]?.mergeState).toBe("unmerged");
      }),
    );

    it.effect("keeps a ref unmerged when neither check could settle it", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);

        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/open" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "feature/open" });
        yield* commitWithDate(
          tmp,
          "open.txt",
          "open\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "open work",
        );
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: defaultBranch });

        // Every check fails, as it would on a checkout that disappeared mid-read. The badge
        // must keep what ancestry said (`unmerged`), not fall back to `unknown`.
        const realCore = yield* GitCore;
        const core = yield* makeIsolatedGitCore((input) => {
          if (input.args[0] === "cherry" || input.args[0] === "merge-tree") {
            return Effect.succeed({ code: 128, stdout: "", stderr: "fatal" });
          }
          return realCore.execute(input);
        });

        const result = yield* core.refineBranchMergeStates({
          cwd: tmp,
          refs: ["feature/open"],
        });

        expect(result.entries[0]?.mergeState).toBe("unmerged");
      }),
    );

    it.effect("answers a repeated refinement from its cache without spawning git", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);

        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/rebased" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "feature/rebased" });
        yield* commitWithDate(
          tmp,
          "rebased.txt",
          "rebased change\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "rebased work",
        );
        const rebasedSha = yield* git(tmp, ["rev-parse", "HEAD"]);
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: defaultBranch });
        yield* git(tmp, ["cherry-pick", rebasedSha]);

        const realCore = yield* GitCore;
        const runs = { mergeTree: 0, cherry: 0 };
        const core = yield* makeIsolatedGitCore((input) => {
          const subcommand = input.args[0] ?? "";
          if (subcommand === "merge-tree") runs.mergeTree += 1;
          if (subcommand === "cherry") runs.cherry += 1;
          return realCore.execute(input);
        });
        const input = { cwd: tmp, refs: ["feature/rebased"] };

        const first = yield* core.refineBranchMergeStates(input);
        const afterFirst = { ...runs };
        const second = yield* core.refineBranchMergeStates(input);

        expect(first).toEqual(second);
        expect(first.entries[0]?.mergeState).toBe("rebase-merged");
        // A cherry-pick is settled by `git cherry` alone, so the tree probe never runs.
        expect(afterFirst.cherry).toBeGreaterThan(0);
        expect(afterFirst.mergeTree).toBe(0);
        // Nothing ran for the second call: the (base tip, ref tip) pair is unchanged.
        expect(runs).toEqual(afterFirst);
      }),
    );

    it.effect("reads merge state for fetched remote branches", () =>
      Effect.gen(function* () {
        const remote = yield* makeTmpDir();
        const tmp = yield* makeTmpDir();

        yield* git(remote, ["init", "--bare"]);
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);
        yield* git(tmp, ["remote", "add", "origin", remote]);
        yield* git(tmp, ["push", "-u", "origin", defaultBranch]);

        yield* git(tmp, ["checkout", "-b", "feature/remote-merged"]);
        yield* commitWithDate(
          tmp,
          "remote-merged.txt",
          "remote merged\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "remote merged work",
        );
        yield* git(tmp, ["push", "-u", "origin", "feature/remote-merged"]);
        yield* git(tmp, ["checkout", defaultBranch]);
        yield* git(tmp, ["merge", "--no-ff", "-m", "merge remote", "feature/remote-merged"]);
        yield* git(tmp, ["push", "origin", defaultBranch]);

        yield* git(tmp, ["checkout", "-b", "feature/remote-unmerged"]);
        yield* commitWithDate(
          tmp,
          "remote-unmerged.txt",
          "remote unmerged\n",
          "Fri, 1 Jan 2037 00:00:00 +0000",
          "remote unmerged work",
        );
        yield* git(tmp, ["push", "-u", "origin", "feature/remote-unmerged"]);
        yield* git(tmp, ["checkout", defaultBranch]);
        yield* git(tmp, ["branch", "-D", "feature/remote-merged", "feature/remote-unmerged"]);

        const result = yield* (yield* GitCore).listBranches({
          cwd: tmp,
          includeMergeState: true,
        });
        const stateOf = (name: string) =>
          result.branches.find((branch) => branch.name === name)?.mergeState;

        expect(stateOf("origin/feature/remote-merged")).toBe("merged");
        expect(stateOf("origin/feature/remote-unmerged")).toBe("unmerged");
      }),
    );

    it.effect("labels unmerged branches past the legacy forty-branch bound", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);

        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/topic-base" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "feature/topic-base" });
        yield* commitWithDate(
          tmp,
          "topic.txt",
          "topic change\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "topic work",
        );
        // Forty-five more refs on the same unmerged commit: the previous fixed bound of
        // forty would have left the tail of this list unlabelled.
        const topicBranches = Array.from(
          { length: 45 },
          (_value, index) => `feature/topic-${String(index).padStart(2, "0")}`,
        );
        yield* Effect.forEach(topicBranches, (name) => git(tmp, ["branch", name]), {
          discard: true,
        });

        const result = yield* (yield* GitCore).listBranches({
          cwd: tmp,
          includeMergeState: true,
        });
        const stateOf = (name: string) =>
          result.branches.find((branch) => branch.name === name)?.mergeState;

        expect(stateOf(defaultBranch)).toBe("merged");
        for (const name of ["feature/topic-base", ...topicBranches]) {
          expect(stateOf(name)).toBe("unmerged");
        }
      }),
    );

    // README supports Git 2.29, which has neither the ahead-behind atom nor
    // `merge-tree --write-tree`, so a shim that rejects both runs one repository through the
    // older ancestry read. A cherry-pick still lands in the right state because `git cherry`
    // is enough for it; a squash the tree check cannot prove keeps its `unmerged` badge.
    it.effect.skipIf(process.platform === "win32")(
      "falls back when the Git in use lacks ahead-behind and merge-tree",
      () =>
        Effect.gen(function* () {
          const tmp = yield* makeTmpDir();
          yield* initRepoWithCommit(tmp);
          const defaultBranch = yield* currentBranchName(tmp);

          yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/merged-in" });
          yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "feature/merged-in" });
          yield* commitWithDate(
            tmp,
            "merged-in.txt",
            "merged in\n",
            "Thu, 1 Jan 2037 00:00:00 +0000",
            "merged in work",
          );
          yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: defaultBranch });
          yield* git(tmp, ["merge", "--no-ff", "-m", "merge feature", "feature/merged-in"]);

          yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/rebased" });
          yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "feature/rebased" });
          yield* commitWithDate(
            tmp,
            "rebased.txt",
            "rebased\n",
            "Fri, 1 Jan 2037 00:00:00 +0000",
            "rebased work",
          );
          const rebasedSha = yield* git(tmp, ["rev-parse", "HEAD"]);
          yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: defaultBranch });
          yield* git(tmp, ["cherry-pick", rebasedSha]);

          yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/still-open" });
          yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "feature/still-open" });
          yield* commitWithDate(
            tmp,
            "still-open.txt",
            "still open\n",
            "Sat, 1 Jan 2037 00:00:00 +0000",
            "still open work",
          );

          const realGit = execFileSync("sh", ["-c", "command -v git"], {
            encoding: "utf8",
          }).trim();
          const shimDir = yield* makeTmpDir();
          yield* Effect.promise(() =>
            fs.writeFile(
              path.join(shimDir, "git"),
              [
                "#!/bin/sh",
                'for arg in "$@"; do',
                '  case "$arg" in',
                `    *ahead-behind*) echo rejected >> "${shimDir}/ahead-behind"; echo "fatal: unknown field name: ahead-behind" >&2; exit 128 ;;`,
                `    merge-tree*) echo rejected >> "${shimDir}/merge-tree"; echo "fatal: unknown option" >&2; exit 129 ;;`,
                "  esac",
                "done",
                `exec "${realGit}" "$@"`,
                "",
              ].join("\n"),
              { mode: 0o755 },
            ),
          );
          const originalPath = process.env.PATH;
          process.env.PATH = [shimDir, originalPath ?? ""].filter(Boolean).join(path.delimiter);

          const listed = yield* (yield* GitCore)
            .listBranches({ cwd: tmp, includeMergeState: true })
            .pipe(
              Effect.ensuring(
                Effect.sync(() => {
                  if (originalPath === undefined) delete process.env.PATH;
                  else process.env.PATH = originalPath;
                }),
              ),
            );
          const listedStateOf = (name: string) =>
            listed.branches.find((branch) => branch.name === name)?.mergeState;
          expect(listedStateOf(defaultBranch)).toBe("merged");
          expect(listedStateOf("feature/merged-in")).toBe("merged");
          // No ahead-behind atom means no ahead count, and the ancestry read alone cannot
          // see the cherry-pick.
          expect(listedStateOf("feature/rebased")).toBe("unmerged");
          expect(listedStateOf("feature/still-open")).toBe("unmerged");
          // Proves the shim really answered: the ahead-behind atom was asked for and refused.
          expect(existsSync(path.join(shimDir, "ahead-behind"))).toBe(true);

          // Refinement runs with the real Git again, the same way a caller on a newer Git
          // would; only its `merge-tree` step is what the shim could not provide. The shim's
          // exit 129 is exercised by its own test above.
          const refined = yield* (yield* GitCore).refineBranchMergeStates({
            cwd: tmp,
            refs: ["feature/rebased", "feature/still-open", "feature/merged-in"],
          });
          const refinedStateOf = (ref: string) =>
            refined.entries.find((entry) => entry.ref === ref)?.mergeState;
          expect(refinedStateOf("feature/rebased")).toBe("rebase-merged");
          expect(refinedStateOf("feature/still-open")).toBe("unmerged");
          expect(refinedStateOf("feature/merged-in")).toBe("merged");
        }),
    );

    it.effect("compares a local branch with the remote default when the local one is behind", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);
        const lastLocalCommit = yield* git(tmp, ["rev-parse", "HEAD"]);

        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/upstream" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "feature/upstream" });
        yield* commitWithDate(
          tmp,
          "up.txt",
          "up\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "upstream work",
        );
        yield* commitWithDate(
          tmp,
          "up-b.txt",
          "up b\n",
          "Fri, 1 Jan 2037 00:00:00 +0000",
          "upstream work b",
        );
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: defaultBranch });
        yield* git(tmp, ["merge", "--squash", "feature/upstream"]);
        yield* git(tmp, ["commit", "-m", "squash feature/upstream"]);
        const squashSha = yield* git(tmp, ["rev-parse", "HEAD"]);

        // The remote already has the squash; the local default never pulled it, which is
        // the ordinary state of a checkout after a PR merges upstream.
        yield* git(tmp, ["remote", "add", "origin", "https://example.invalid/synara.git"]);
        yield* git(tmp, ["update-ref", `refs/remotes/origin/${defaultBranch}`, squashSha]);
        yield* git(tmp, [
          "symbolic-ref",
          "refs/remotes/origin/HEAD",
          `refs/remotes/origin/${defaultBranch}`,
        ]);
        yield* git(tmp, ["reset", "--hard", lastLocalCommit]);

        const listed = yield* (yield* GitCore).listBranches({
          cwd: tmp,
          includeMergeState: true,
        });
        // The local default lost the squash, so the ancestry read compares the branch with
        // the remote default and reports it as not merged.
        const localDefault = listed.branches.find((candidate) => candidate.name === defaultBranch);
        expect(localDefault?.mergeState).toBe("merged");

        const result = yield* (yield* GitCore).refineBranchMergeStates({
          cwd: tmp,
          refs: ["feature/upstream"],
          includeSquashTargets: true,
        });
        expect(result.entries[0]?.mergeState).toBe("squash-merged");
        expect(result.entries[0]?.mergeTargetSha).toBe(squashSha);
      }),
    );

    it.effect("compares a local branch with both defaults when they diverged", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);
        const lastLocalCommit = yield* git(tmp, ["rev-parse", "HEAD"]);

        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/diverged" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "feature/diverged" });
        yield* commitWithDate(
          tmp,
          "div.txt",
          "div\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "diverged work",
        );
        yield* commitWithDate(
          tmp,
          "div-b.txt",
          "div b\n",
          "Fri, 1 Jan 2037 00:00:00 +0000",
          "diverged work b",
        );
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: defaultBranch });
        yield* git(tmp, ["merge", "--squash", "feature/diverged"]);
        yield* git(tmp, ["commit", "-m", "squash feature/diverged"]);
        const squashSha = yield* git(tmp, ["rev-parse", "HEAD"]);

        // The remote carries the squash; the local default goes back to before it and adds
        // a commit of its own, so neither default is an ancestor of the other.
        yield* git(tmp, ["remote", "add", "origin", "https://example.invalid/synara.git"]);
        yield* git(tmp, ["update-ref", `refs/remotes/origin/${defaultBranch}`, squashSha]);
        yield* git(tmp, [
          "symbolic-ref",
          "refs/remotes/origin/HEAD",
          `refs/remotes/origin/${defaultBranch}`,
        ]);
        yield* git(tmp, ["reset", "--hard", lastLocalCommit]);
        yield* commitWithDate(
          tmp,
          "local-only.txt",
          "local\n",
          "Fri, 2 Jan 2037 00:00:00 +0000",
          "unpushed local work",
        );

        const listed = yield* (yield* GitCore).listBranches({
          cwd: tmp,
          includeMergeState: true,
        });
        const localDefault = listed.branches.find((candidate) => candidate.name === defaultBranch);
        expect(localDefault?.mergeState).toBe("merged");

        // The local default has no trace of the squash, so only the remote default proves it.
        const result = yield* (yield* GitCore).refineBranchMergeStates({
          cwd: tmp,
          refs: ["feature/diverged"],
          includeSquashTargets: true,
        });
        expect(result.entries[0]?.mergeState).toBe("squash-merged");
        expect(result.entries[0]?.mergeTargetSha).toBe(squashSha);
      }),
    );

    it.effect("leaves a branch too far ahead to prove without a hint", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);

        // Empty plumbing commits reach the ahead limit without paying for a checkout and
        // a file write per commit.
        const tree = yield* git(tmp, ["rev-parse", `${defaultBranch}^{tree}`]);
        let parent = yield* git(tmp, ["rev-parse", defaultBranch]);
        for (let index = 0; index < 205; index += 1) {
          parent = yield* git(tmp, ["commit-tree", tree, "-p", parent, "-m", `long ${index}`]);
        }
        yield* git(tmp, ["update-ref", "refs/heads/feature/diverged", parent]);

        // Proving a long unique history patch-equivalent costs seconds per branch, so the
        // ancestry read stops at the ahead limit instead of proving it.
        const result = yield* (yield* GitCore).listBranches({
          cwd: tmp,
          includeMergeState: true,
        });
        const stateOf = (name: string) =>
          result.branches.find((branch) => branch.name === name)?.mergeState;

        expect(stateOf(defaultBranch)).toBe("merged");
        expect(stateOf("feature/diverged")).toBe("unknown");
        expect(result.branches.find((branch) => branch.name === "feature/diverged")?.tipSha).toBe(
          parent,
        );
      }),
    );
  });

  // ── commit history ──

  describe("commit history", () => {
    const readHistory = (
      cwd: string,
      input: {
        limit?: number;
        skip?: number;
        ref?: string;
        refs?: readonly string[];
        includeRemoteBranches?: boolean;
      },
    ) =>
      Effect.gen(function* () {
        return yield* (yield* GitCore).listCommitHistory({ cwd, ...input });
      });

    it.effect("returns newest-first commits with parents and head refs", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* commitWithDate(
          tmp,
          "second.txt",
          "second\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "second commit",
        );

        const page = yield* readHistory(tmp, {});
        expect(page.commits).toHaveLength(2);
        expect(page.commits[0]?.subject).toBe("second commit");
        expect(page.commits[0]?.parents).toEqual([page.commits[1]?.sha]);
        expect(page.commits[1]?.parents).toEqual([]);
        expect(page.commits[0]?.refs).toContainEqual({
          name: "HEAD",
          kind: "head",
          checkedOut: false,
        });
        expect(page.commits[0]?.refs.some((ref) => ref.kind === "branch")).toBe(true);
        expect(page.commits[0]?.authorName).toBe("Test");
        expect(page.hasMore).toBe(false);
      }),
    );

    it.effect("drops remote-only commits when the remote branches switch is off", () =>
      Effect.gen(function* () {
        const remote = yield* makeTmpDir();
        const tmp = yield* makeTmpDir();
        yield* git(remote, ["init", "--bare"]);
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);
        yield* git(tmp, ["remote", "add", "origin", remote]);
        yield* git(tmp, ["push", "-u", "origin", defaultBranch]);

        // A commit that only exists on the remote, then removed locally: it is reachable
        // from `refs/remotes/origin/<branch>` and nowhere else.
        const remoteOnly = "only-remote";
        yield* git(tmp, ["checkout", "-b", remoteOnly]);
        yield* commitWithDate(
          tmp,
          "remote-only.txt",
          "remote\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "remote only commit",
        );
        yield* git(tmp, ["push", "-u", "origin", remoteOnly]);
        yield* git(tmp, ["fetch", "origin"]);
        yield* git(tmp, ["checkout", defaultBranch]);
        yield* git(tmp, ["branch", "-D", remoteOnly]);

        const withRemotes = yield* readHistory(tmp, {});
        const withoutRemotes = yield* readHistory(tmp, { includeRemoteBranches: false });

        expect(withRemotes.commits.map((commit) => commit.subject)).toContain("remote only commit");
        expect(withoutRemotes.commits.map((commit) => commit.subject)).not.toContain(
          "remote only commit",
        );
      }),
    );

    it.effect("pages with skip and reports hasMore without dropping commits", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* commitWithDate(
          tmp,
          "second.txt",
          "second\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "second commit",
        );

        const first = yield* readHistory(tmp, { limit: 1 });
        expect(first.commits).toHaveLength(1);
        expect(first.hasMore).toBe(true);

        const second = yield* readHistory(tmp, { limit: 1, skip: 1 });
        expect(second.commits).toHaveLength(1);
        expect(second.commits[0]?.sha).not.toBe(first.commits[0]?.sha);
        expect(second.hasMore).toBe(false);
      }),
    );

    it.effect("restricts the walk to a requested branch", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);
        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "side" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "side" });
        yield* commitWithDate(
          tmp,
          "side.txt",
          "side\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "side commit",
        );
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: defaultBranch });

        const defaultPage = yield* readHistory(tmp, { ref: defaultBranch });
        const sidePage = yield* readHistory(tmp, { ref: "side" });

        expect(defaultPage.commits.some((commit) => commit.subject === "side commit")).toBe(false);
        expect(sidePage.commits[0]?.subject).toBe("side commit");
      }),
    );

    it.effect("walks the union of selected refs, including a commit only one of them reaches", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);
        // `side` advances the initial commit; `default` gets its own commit on top of
        // the same root, so neither branch contains the other's commit.
        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "side" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "side" });
        yield* commitWithDate(
          tmp,
          "side.txt",
          "side\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "side only commit",
        );
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: defaultBranch });
        yield* commitWithDate(
          tmp,
          "main.txt",
          "main\n",
          "Fri, 1 Jan 2038 00:00:00 +0000",
          "default only commit",
        );

        const union = yield* readHistory(tmp, { refs: ["side", defaultBranch] });
        const subjects = union.commits.map((commit) => commit.subject);

        expect(subjects).toContain("initial commit");
        expect(subjects).toContain("side only commit");
        // Reachable from the second ref only: the union still walks it.
        expect(subjects).toContain("default only commit");
      }),
    );

    it.effect("rejects an unknown ref in a selected set with a clear message", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);

        const error = yield* readHistory(tmp, { refs: ["does-not-exist"] }).pipe(Effect.flip);

        expect(error).toBeInstanceOf(GitCommandError);
        expect(error.message).toContain("Cannot resolve");
      }),
    );

    it.effect("rejects an option-like ref in a selected set before touching git log", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);

        const error = yield* readHistory(tmp, { refs: ["--all"] }).pipe(Effect.flip);

        expect(error).toBeInstanceOf(GitCommandError);
        expect(error.message).toContain("not a valid revision");
      }),
    );

    it.effect("rejects an empty selected set with a clear message", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);

        const error = yield* readHistory(tmp, { refs: [] }).pipe(Effect.flip);

        expect(error).toBeInstanceOf(GitCommandError);
        expect(error.message).toContain("at least one ref");
      }),
    );

    it.effect("rejects a selected set larger than the cap with a clear message", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const tooMany = Array.from({ length: 33 }, (_value, index) => `ref-${index}`);

        const error = yield* readHistory(tmp, { refs: tooMany }).pipe(Effect.flip);

        expect(error).toBeInstanceOf(GitCommandError);
        expect(error.message).toContain("At most 32");
      }),
    );

    it.effect("keeps Synara checkpoint snapshots out of the history", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);
        yield* git(tmp, ["checkout", "-b", "snapshot-source"]);
        yield* commitWithDate(
          tmp,
          "snapshot.txt",
          "snapshot\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "checkpoint-only commit",
        );
        const snapshotSha = (yield* git(tmp, ["rev-parse", "HEAD"])).trim();
        // A managed checkpoint ref keeps this commit alive without any branch.
        yield* git(tmp, ["update-ref", "refs/synara/checkpoints/thread-token/turn/1", snapshotSha]);
        yield* git(tmp, ["checkout", defaultBranch]);
        yield* git(tmp, ["branch", "-D", "snapshot-source"]);

        // The commit is reachable through --all; only the history filter hides it.
        expect(yield* git(tmp, ["log", "--all", "--format=%s"])).toContain(
          "checkpoint-only commit",
        );

        const page = yield* readHistory(tmp, {});
        expect(page.commits.some((commit) => commit.subject === "checkpoint-only commit")).toBe(
          false,
        );
      }),
    );

    it.effect("returns an empty page for a repository without commits", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithoutCommit(tmp);
        const page = yield* readHistory(tmp, {});
        expect(page).toEqual({ commits: [], hasMore: false });
      }),
    );

    it.effect("keeps notes refs out of the history", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const head = (yield* git(tmp, ["rev-parse", "HEAD"])).trim();
        // `git notes add` creates a commit on refs/notes/commits, which `--all` walks
        // and would surface as an unrelated graph root.
        yield* git(tmp, ["notes", "add", "-m", "Notes added by 'git notes add'", head]);
        expect(yield* git(tmp, ["log", "--all", "--format=%s"])).toContain(
          "Notes added by 'git notes add'",
        );

        const page = yield* readHistory(tmp, {});
        expect(page.commits.some((commit) => commit.subject.includes("Notes added by"))).toBe(
          false,
        );
        expect(page.commits.some((commit) => commit.subject === "initial commit")).toBe(true);
      }),
    );

    it.effect("treats a directory that is not a repository as an empty page", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const page = yield* readHistory(tmp, {});
        expect(page).toEqual({ commits: [], hasMore: false });
      }),
    );

    it.effect("rejects an unknown ref instead of silently walking HEAD", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const error = yield* readHistory(tmp, { ref: "does-not-exist" }).pipe(Effect.flip);
        expect(error).toBeInstanceOf(GitCommandError);
      }),
    );

    it.effect("reads a commit patch and full message", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* commitWithDate(
          tmp,
          "second.txt",
          "second line\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "second commit",
        );
        const history = yield* readHistory(tmp, { limit: 1 });
        const sha = history.commits[0]!.sha;

        const detail = yield* (yield* GitCore).readCommitDiff({ cwd: tmp, sha });
        expect(detail.commit.sha).toBe(sha);
        expect(detail.message).toBe("second commit");
        expect(detail.patch).toContain("second.txt");
        expect(detail.patch).toContain("+second line");
        expect(detail.truncated).toBe(false);
      }),
    );

    it.effect("reads a commit whose message exceeds the default output budget", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        // The message goes through a file: a 1 MB argument would exceed the OS
        // argument-size limit before git ever runs.
        const messageFile = path.join(tmp, "commit-message.txt");
        yield* writeTextFile(messageFile, `big message commit\n\n${"x".repeat(1_200_000)}\n`);
        yield* writeTextFile(path.join(tmp, "big-message.txt"), "big\n");
        yield* git(tmp, ["add", "big-message.txt"]);
        yield* git(tmp, ["commit", "-F", messageFile]);
        const history = yield* readHistory(tmp, { limit: 1 });
        const sha = history.commits[0]!.sha;

        const detail = yield* (yield* GitCore).readCommitDiff({ cwd: tmp, sha });
        expect(detail.commit.sha).toBe(sha);
        expect(detail.commit.subject).toBe("big message commit");
        expect(detail.message).toContain("big message commit");
        expect(detail.patch).toContain("big-message.txt");
      }),
    );

    it.effect("diffs a root commit against the empty tree", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const history = yield* readHistory(tmp, {});
        const root = history.commits.at(-1)!;

        const detail = yield* (yield* GitCore).readCommitDiff({ cwd: tmp, sha: root.sha });
        expect(detail.patch).toContain("README.md");
        expect(detail.patch).toContain("+# test");
      }),
    );

    it.effect("diffs a merge commit against its first parent", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);
        yield* git(tmp, ["checkout", "-b", "feature"]);
        yield* commitWithDate(
          tmp,
          "feature.txt",
          "feature\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "feature commit",
        );
        yield* git(tmp, ["checkout", defaultBranch]);
        yield* commitWithDate(
          tmp,
          "main.txt",
          "main\n",
          "Fri, 1 Jan 2038 00:00:00 +0000",
          "main commit",
        );
        yield* git(tmp, ["merge", "--no-ff", "-m", "merge feature", "feature"]);

        const history = yield* readHistory(tmp, { limit: 1 });
        const merge = history.commits[0]!;
        expect(merge.parents).toHaveLength(2);

        const detail = yield* (yield* GitCore).readCommitDiff({ cwd: tmp, sha: merge.sha });
        expect(detail.patch).toContain("feature.txt");
        expect(detail.patch).not.toContain("main.txt");
      }),
    );

    it.effect("checks out a commit as a detached HEAD", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* commitWithDate(
          tmp,
          "second.txt",
          "second\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "second commit",
        );
        const history = yield* readHistory(tmp, {});
        const target = history.commits.at(-1)!;

        yield* (yield* GitCore).checkoutCommit({ cwd: tmp, sha: target.sha });

        expect((yield* git(tmp, ["rev-parse", "HEAD"])).trim()).toBe(target.sha);
        expect((yield* git(tmp, ["branch", "--show-current"])).trim()).toBe("");
      }),
    );

    it.effect("reports uncommitted changes that block checkout", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* commitWithDate(
          tmp,
          "tracked.txt",
          "one\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "tracked",
        );
        const history = yield* readHistory(tmp, {});
        const older = history.commits.at(-1)!;
        yield* writeTextFile(path.join(tmp, "tracked.txt"), "dirty\n");

        const error = yield* (yield* GitCore)
          .checkoutCommit({ cwd: tmp, sha: older.sha })
          .pipe(Effect.flip);
        expect(error).toBeInstanceOf(GitCheckoutDirtyWorktreeError);
      }),
    );

    it.effect("creates a branch at a commit and optionally checks it out", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* commitWithDate(
          tmp,
          "second.txt",
          "second\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "second commit",
        );
        const history = yield* readHistory(tmp, {});
        const older = history.commits.at(-1)!;

        const created = yield* (yield* GitCore).createBranch({
          cwd: tmp,
          branch: "release/old",
          startPoint: older.sha,
          checkout: true,
        });
        expect(created).toBeUndefined();
        expect((yield* git(tmp, ["branch", "--show-current"])).trim()).toBe("release/old");
        expect((yield* git(tmp, ["rev-parse", "HEAD"])).trim()).toBe(older.sha);
      }),
    );

    it.effect("rejects an invalid branch name", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const history = yield* readHistory(tmp, { limit: 1 });

        const error = yield* (yield* GitCore)
          .createBranch({
            cwd: tmp,
            startPoint: history.commits[0]!.sha,
            branch: "bad..name",
          })
          .pipe(Effect.flip);
        expect(error).toBeInstanceOf(GitCommandError);
      }),
    );

    it.effect("cherry-picks and reverts a commit on the current branch", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);
        yield* git(tmp, ["checkout", "-b", "feature"]);
        yield* commitWithDate(
          tmp,
          "feature.txt",
          "feature\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "feature commit",
        );
        const featureSha = yield* git(tmp, ["rev-parse", "HEAD"]);
        yield* git(tmp, ["checkout", defaultBranch]);

        const picked = yield* (yield* GitCore).cherryPickCommit({
          cwd: tmp,
          sha: featureSha.trim(),
        });
        expect(picked.subject).toBe("feature commit");
        expect(existsSync(path.join(tmp, "feature.txt"))).toBe(true);

        const reverted = yield* (yield* GitCore).revertCommit({ cwd: tmp, sha: picked.commitSha });
        expect(reverted.subject).toContain("Revert");
        expect(existsSync(path.join(tmp, "feature.txt"))).toBe(false);
      }),
    );

    it.effect("creates tags that show up as decorations in history", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const history = yield* readHistory(tmp, { limit: 1 });
        const sha = history.commits[0]!.sha;

        yield* (yield* GitCore).createTag({
          cwd: tmp,
          sha,
          name: "v1.0.0",
          message: "first release",
        });
        yield* (yield* GitCore).createTag({ cwd: tmp, sha, name: "lightweight" });

        const refreshed = yield* readHistory(tmp, { limit: 1 });
        expect(refreshed.commits[0]?.refs).toContainEqual({
          name: "v1.0.0",
          kind: "tag",
          checkedOut: false,
        });
        expect(refreshed.commits[0]?.refs).toContainEqual({
          name: "lightweight",
          kind: "tag",
          checkedOut: false,
        });
        expect((yield* git(tmp, ["cat-file", "-t", "v1.0.0"])).trim()).toBe("tag");
      }),
    );
  });

  describe("checkoutRemoteBranch", () => {
    const cloneRepo = (sourceCwd: string) =>
      Effect.gen(function* () {
        const remote = yield* makeTmpDir();
        const clone = yield* makeTmpDir();
        yield* git(remote, ["init", "--bare"]);
        yield* git(sourceCwd, ["remote", "add", "origin", remote]);
        yield* git(sourceCwd, ["push", "-u", "origin", "HEAD"]);
        yield* git(sourceCwd, ["push", "origin", "HEAD:refs/heads/main"]);
        yield* git(sourceCwd, ["fetch", "origin"]);
        // The bare remote's default HEAD is the source's initial branch name; point
        // it at the branch we pushed so the clone has a checked-out HEAD.
        yield* git(remote, ["symbolic-ref", "HEAD", "refs/heads/main"]);
        yield* git(clone, ["clone", remote, "."]);
        yield* git(clone, ["config", "user.email", "test@test.com"]);
        yield* git(clone, ["config", "user.name", "Test"]);
        const cloneDefaultBranch = yield* currentBranchName(clone);
        return { remote, clone, cloneDefaultBranch };
      });

    it.effect("creates and checks out a tracking branch when no local branch exists", () =>
      Effect.gen(function* () {
        const source = yield* makeTmpDir();
        yield* initRepoWithCommit(source);
        yield* git(source, ["checkout", "-b", "feature/remote-only"]);
        yield* commitWithDate(
          source,
          "remote-only.txt",
          "remote\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "remote-only commit",
        );
        const { clone } = yield* cloneRepo(source);

        const result = yield* (yield* GitCore)
          .checkoutRemoteBranch({ cwd: clone, remoteBranch: "origin/feature/remote-only" })
          .pipe(Effect.scoped);

        expect(result).toEqual({ branch: "feature/remote-only", created: true, updated: true });
        expect((yield* git(clone, ["branch", "--show-current"])).trim()).toBe(
          "feature/remote-only",
        );
      }),
    );

    it.effect("fast-forwards an existing local branch before checking it out", () =>
      Effect.gen(function* () {
        const source = yield* makeTmpDir();
        yield* initRepoWithCommit(source);
        yield* git(source, ["checkout", "-b", "feature/ff"]);
        yield* commitWithDate(
          source,
          "ff-1.txt",
          "one\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "first",
        );
        const { clone, cloneDefaultBranch } = yield* cloneRepo(source);
        yield* (yield* GitCore)
          .checkoutRemoteBranch({ cwd: clone, remoteBranch: "origin/feature/ff" })
          .pipe(Effect.scoped);
        yield* git(clone, ["checkout", cloneDefaultBranch]);

        yield* commitWithDate(
          source,
          "ff-2.txt",
          "two\n",
          "Fri, 1 Jan 2038 00:00:00 +0000",
          "second",
        );
        yield* git(source, ["push", "origin", "feature/ff"]);
        const remoteHead = (yield* git(source, ["rev-parse", "HEAD"])).trim();

        const result = yield* (yield* GitCore)
          .checkoutRemoteBranch({ cwd: clone, remoteBranch: "origin/feature/ff" })
          .pipe(Effect.scoped);

        expect(result).toEqual({ branch: "feature/ff", created: false, updated: true });
        expect((yield* git(clone, ["branch", "--show-current"])).trim()).toBe("feature/ff");
        expect((yield* git(clone, ["rev-parse", "HEAD"])).trim()).toBe(remoteHead);
      }),
    );

    it.effect("refuses a diverged local branch without changing the checkout", () =>
      Effect.gen(function* () {
        const source = yield* makeTmpDir();
        yield* initRepoWithCommit(source);
        yield* git(source, ["checkout", "-b", "feature/diverged"]);
        yield* commitWithDate(
          source,
          "diverged.txt",
          "remote\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "remote change",
        );
        const { clone } = yield* cloneRepo(source);
        yield* (yield* GitCore)
          .checkoutRemoteBranch({ cwd: clone, remoteBranch: "origin/feature/diverged" })
          .pipe(Effect.scoped);

        yield* commitWithDate(
          clone,
          "local.txt",
          "local\n",
          "Fri, 1 Jan 2038 00:00:00 +0000",
          "local change",
        );
        const localHead = (yield* git(clone, ["rev-parse", "HEAD"])).trim();
        yield* commitWithDate(
          source,
          "diverged-2.txt",
          "remote two\n",
          "Sat, 1 Jan 2039 00:00:00 +0000",
          "remote change two",
        );
        yield* git(source, ["push", "origin", "feature/diverged"]);

        const error = yield* (yield* GitCore)
          .checkoutRemoteBranch({ cwd: clone, remoteBranch: "origin/feature/diverged" })
          .pipe(Effect.scoped, Effect.flip);

        expect(error).toBeInstanceOf(GitCommandError);
        expect((yield* git(clone, ["branch", "--show-current"])).trim()).toBe("feature/diverged");
        expect((yield* git(clone, ["rev-parse", "HEAD"])).trim()).toBe(localHead);
      }),
    );

    it.effect("rejects a remote-tracking branch whose name starts with a dash", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);

        const error = yield* (yield* GitCore)
          .checkoutRemoteBranch({ cwd: tmp, remoteBranch: "-origin/main" })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(GitCommandError);
      }),
    );
  });

  describe("fetchPrimaryRemote", () => {
    it.effect("fetches the primary remote with pruning and tags", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const remote = yield* makeTmpDir();
        yield* git(remote, ["init", "--bare"]);
        yield* git(tmp, ["remote", "add", "origin", remote]);

        const realCore = yield* GitCore;
        let fetchArgs: ReadonlyArray<string> = [];
        const core = yield* makeIsolatedGitCore((input) =>
          Effect.gen(function* () {
            if (input.operation === "GitCore.fetchPrimaryRemote") fetchArgs = input.args;
            return yield* realCore.execute(input);
          }),
        );

        const result = yield* core.fetchPrimaryRemote(tmp);

        expect(result).toEqual({ remote: "origin" });
        expect(fetchArgs).toEqual(["fetch", "--prune", "--tags", "origin"]);
      }),
    );

    it.effect("fails when no remote is configured", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);

        const error = yield* (yield* GitCore).fetchPrimaryRemote(tmp).pipe(Effect.flip);

        expect(error).toBeInstanceOf(GitCommandError);
        expect(error.message).toContain("No git remote is configured");
      }),
    );
  });

  describe("delete refs", () => {
    it.effect("deletes a local branch and, on request, its remote counterpart", () =>
      Effect.gen(function* () {
        const remote = yield* makeTmpDir();
        const tmp = yield* makeTmpDir();
        yield* git(remote, ["init", "--bare"]);
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);
        yield* git(tmp, ["remote", "add", "origin", remote]);

        yield* git(tmp, ["checkout", "-b", "feature/doomed"]);
        yield* commitWithDate(
          tmp,
          "doomed.txt",
          "doomed\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "doomed commit",
        );
        yield* git(tmp, ["push", "-u", "origin", "feature/doomed"]);
        yield* git(tmp, ["checkout", defaultBranch]);

        const result = yield* (yield* GitCore).deleteBranchRef({
          cwd: tmp,
          branch: "feature/doomed",
          force: true,
          deleteRemote: true,
        });

        expect(result.remoteName).toBe("origin");
        expect(result.requiresForce).toBe(false);
        expect(yield* git(tmp, ["branch", "--list", "feature/doomed"])).toBe("");
        expect(yield* git(tmp, ["ls-remote", "--heads", "origin", "feature/doomed"])).toBe("");
      }),
    );

    it.effect(
      "explains a branch that a worktree has checked out, instead of dumping the command",
      () =>
        Effect.gen(function* () {
          const tmp = yield* makeTmpDir();
          yield* initRepoWithCommit(tmp);
          const defaultBranch = yield* currentBranchName(tmp);
          // A linked worktree holding the branch is exactly what git refuses to delete.
          const worktree = path.join(tmp, "..", `${path.basename(tmp)}-wt`);
          yield* git(tmp, ["worktree", "add", "-b", "feature/held", worktree]);
          yield* git(tmp, ["checkout", defaultBranch]);

          const failure = yield* Effect.flip(
            (yield* GitCore).deleteBranchRef({ cwd: tmp, branch: "feature/held" }),
          );

          // One sentence naming the branch and the worktree that holds it.
          expect(failure.message).toBe(
            `Branch "feature/held" is checked out in the worktree ${worktree}, so it cannot be deleted there. Remove that worktree first.`,
          );
          expect(failure.message).not.toContain("Git command failed");
          // The technical record survives for diagnostics.
          expect(failure.detail).toContain("used by worktree");
          expect(yield* git(tmp, ["branch", "--list", "feature/held"])).not.toBe("");
        }),
    );

    it.effect("plain-deletes a branch that is merged into HEAD", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);
        yield* git(tmp, ["checkout", "-b", "feature/merged"]);
        yield* writeTextFile(path.join(tmp, "merged.txt"), "merged\n");
        yield* git(tmp, ["add", "merged.txt"]);
        yield* git(tmp, ["commit", "-m", "merged commit"]);
        yield* git(tmp, ["checkout", defaultBranch]);
        yield* git(tmp, ["merge", "--ff-only", "feature/merged"]);

        const result = yield* (yield* GitCore).deleteBranchRef({
          cwd: tmp,
          branch: "feature/merged",
        });

        expect(result.requiresForce).toBe(false);
        expect(yield* git(tmp, ["branch", "--list", "feature/merged"])).toBe("");
      }),
    );

    it.effect("refuses a plain delete of an unmerged branch and finishes with force", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);
        yield* git(tmp, ["checkout", "-b", "feature/unmerged"]);
        yield* commitWithDate(
          tmp,
          "unmerged.txt",
          "unmerged\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "unmerged commit",
        );
        yield* git(tmp, ["checkout", defaultBranch]);

        // `git branch -d` refuses here. A plain delete must not drop the commits; it
        // reports that force is needed and leaves the branch in place.
        const refused = yield* (yield* GitCore).deleteBranchRef({
          cwd: tmp,
          branch: "feature/unmerged",
        });
        expect(refused.requiresForce).toBe(true);
        expect(yield* git(tmp, ["branch", "--list", "feature/unmerged"])).not.toBe("");

        const forced = yield* (yield* GitCore).deleteBranchRef({
          cwd: tmp,
          branch: "feature/unmerged",
          force: true,
        });
        expect(forced.requiresForce).toBe(false);
        expect(yield* git(tmp, ["branch", "--list", "feature/unmerged"])).toBe("");
      }),
    );

    it.effect("rejects a dash-prefixed branch name before any git command sees it", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);

        const error = yield* (yield* GitCore)
          .deleteBranchRef({ cwd: tmp, branch: "-delete-me" })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(GitCommandError);
      }),
    );

    it.effect("deletes an unmerged branch whose content already matches HEAD", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);
        // An empty commit makes the branch unmerged without changing its tree, which
        // is how a branch created at a snapshot commit of the same state looks.
        yield* git(tmp, ["checkout", "-b", "feature/duplicate"]);
        yield* git(tmp, ["commit", "--allow-empty", "-m", "duplicate state"]);
        yield* git(tmp, ["checkout", defaultBranch]);

        const result = yield* (yield* GitCore).deleteBranchRef({
          cwd: tmp,
          branch: "feature/duplicate",
        });
        expect(result.requiresForce).toBe(false);
        expect(yield* git(tmp, ["branch", "--list", "feature/duplicate"])).toBe("");
      }),
    );

    it.effect("honours an explicit force delete", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);
        yield* git(tmp, ["checkout", "-b", "feature/forced"]);
        yield* writeTextFile(path.join(tmp, "forced.txt"), "forced\n");
        yield* git(tmp, ["add", "forced.txt"]);
        yield* git(tmp, ["commit", "-m", "forced commit"]);
        yield* git(tmp, ["checkout", defaultBranch]);

        const result = yield* (yield* GitCore).deleteBranchRef({
          cwd: tmp,
          branch: "feature/forced",
          force: true,
        });
        expect(result.requiresForce).toBe(false);
        expect(yield* git(tmp, ["branch", "--list", "feature/forced"])).toBe("");
      }),
    );

    it.effect("names the half-done state when the remote deletion fails", () =>
      Effect.gen(function* () {
        const remote = yield* makeTmpDir();
        const tmp = yield* makeTmpDir();
        yield* git(remote, ["init", "--bare"]);
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);
        yield* git(tmp, ["remote", "add", "origin", remote]);
        yield* git(tmp, ["checkout", "-b", "feature/partial"]);
        yield* commitWithDate(
          tmp,
          "partial.txt",
          "partial\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "partial commit",
        );
        yield* git(tmp, ["push", "-u", "origin", "feature/partial"]);
        yield* git(tmp, ["checkout", defaultBranch]);

        // Point the remote at a path that is not a repository so the push fails after
        // the local branch is already gone. The path is never created, so test cleanup
        // has nothing to remove.
        yield* git(tmp, ["remote", "set-url", "origin", path.join(tmp, "missing-remote.git")]);

        const error = yield* (yield* GitCore)
          .deleteBranchRef({ cwd: tmp, branch: "feature/partial", force: true, deleteRemote: true })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(GitCommandError);
        expect(error.message).toContain("already deleted");
        expect(yield* git(tmp, ["branch", "--list", "feature/partial"])).toBe("");
      }),
    );

    it.effect("deletes a tag and, on request, the remote tag", () =>
      Effect.gen(function* () {
        const remote = yield* makeTmpDir();
        const tmp = yield* makeTmpDir();
        yield* git(remote, ["init", "--bare"]);
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);
        yield* git(tmp, ["remote", "add", "origin", remote]);
        yield* git(tmp, ["push", "-u", "origin", defaultBranch]);
        yield* git(tmp, ["tag", "v9.9.9"]);
        yield* git(tmp, ["push", "origin", "v9.9.9"]);

        const result = yield* (yield* GitCore).deleteTagRef({
          cwd: tmp,
          name: "v9.9.9",
          deleteRemote: true,
        });

        expect(result.remoteName).toBe("origin");
        expect(yield* git(tmp, ["tag", "--list", "v9.9.9"])).toBe("");
        expect(yield* git(tmp, ["ls-remote", "--tags", "origin", "v9.9.9"])).toBe("");
      }),
    );
  });

  // ── branch remote and history actions ──

  describe("branch remote and history actions", () => {
    /** A repo with `origin` added and the default branch pushed. */
    const initRepoWithRemote = () =>
      Effect.gen(function* () {
        const remote = yield* makeTmpDir();
        const tmp = yield* makeTmpDir();
        yield* git(remote, ["init", "--bare"]);
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);
        yield* git(tmp, ["remote", "add", "origin", remote]);
        yield* git(tmp, ["push", "-u", "origin", defaultBranch]);
        return { remote, tmp, defaultBranch };
      });

    it.effect("pushes a branch to a remote and sets its upstream", () =>
      Effect.gen(function* () {
        const { tmp } = yield* initRepoWithRemote();
        yield* git(tmp, ["checkout", "-b", "feature/push"]);
        yield* commitWithDate(
          tmp,
          "push.txt",
          "push\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "push commit",
        );

        const result = yield* (yield* GitCore).pushBranch({
          cwd: tmp,
          branch: "feature/push",
          remote: "origin",
          setUpstream: true,
        });

        expect(result.ok).toBe(true);
        expect(yield* git(tmp, ["ls-remote", "--heads", "origin", "feature/push"])).not.toBe("");
        expect(yield* git(tmp, ["config", "--get", "branch.feature/push.remote"])).toBe("origin");

        const listed = yield* (yield* GitCore).listBranches({ cwd: tmp });
        expect(listed.remoteNames).toEqual(["origin"]);
        expect(
          listed.branches.find((branch) => branch.name === "feature/push")?.upstreamRemote,
        ).toBe("origin");
      }),
    );

    it.effect("does not report a local branch upstream as a remote", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);
        yield* git(tmp, ["branch", "base"]);
        yield* git(tmp, ["branch", "--set-upstream-to", "base", defaultBranch]);

        const listed = yield* (yield* GitCore).listBranches({ cwd: tmp });

        expect(
          listed.branches.find((branch) => branch.name === defaultBranch)?.upstreamRemote,
        ).toBeUndefined();
      }),
    );

    it.effect(
      "force-with-lease rewrites a diverged branch only when the tracking ref matches",
      () =>
        Effect.gen(function* () {
          const { tmp } = yield* initRepoWithRemote();
          yield* git(tmp, ["checkout", "-b", "feature/rewrite"]);
          yield* commitWithDate(
            tmp,
            "rewrite.txt",
            "rewrite\n",
            "Thu, 1 Jan 2037 00:00:00 +0000",
            "rewrite one",
          );
          yield* git(tmp, ["push", "-u", "origin", "feature/rewrite"]);
          // Rewriting the pushed commit makes the local branch diverge from the remote.
          yield* git(tmp, ["commit", "--amend", "-m", "rewrite one (amended)"]);

          const plain = yield* (yield* GitCore)
            .pushBranch({ cwd: tmp, branch: "feature/rewrite", remote: "origin" })
            .pipe(Effect.flip);
          expect(plain).toBeInstanceOf(GitCommandError);

          const forced = yield* (yield* GitCore).pushBranch({
            cwd: tmp,
            branch: "feature/rewrite",
            remote: "origin",
            forceWithLease: true,
          });
          expect(forced.ok).toBe(true);
        }),
    );

    it.effect("pulls a remote advance and reports an up-to-date second pull", () =>
      Effect.gen(function* () {
        const { remote, tmp, defaultBranch } = yield* initRepoWithRemote();
        const clone = yield* makeTmpDir();
        yield* git(clone, ["clone", remote, "."]);
        yield* git(clone, ["config", "user.email", "test@test.com"]);
        yield* git(clone, ["config", "user.name", "Test"]);
        yield* commitWithDate(
          clone,
          "remote-only.txt",
          "remote\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "remote commit",
        );
        yield* git(clone, ["push", "origin", defaultBranch]);

        const core = yield* GitCore;
        const pulled = yield* core.pullBranch({
          cwd: tmp,
          remote: "origin",
          branch: defaultBranch,
        });
        expect(pulled.status).toBe("pulled");
        expect(existsSync(path.join(tmp, "remote-only.txt"))).toBe(true);

        const again = yield* core.pullBranch({ cwd: tmp, remote: "origin", branch: defaultBranch });
        expect(again.status).toBe("skipped_up_to_date");
      }),
    );

    it.effect("pull --rebase keeps the history linear", () =>
      Effect.gen(function* () {
        const { remote, tmp, defaultBranch } = yield* initRepoWithRemote();
        const clone = yield* makeTmpDir();
        yield* git(clone, ["clone", remote, "."]);
        yield* git(clone, ["config", "user.email", "test@test.com"]);
        yield* git(clone, ["config", "user.name", "Test"]);
        yield* commitWithDate(
          clone,
          "remote.txt",
          "remote\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "remote commit",
        );
        yield* git(clone, ["push", "origin", defaultBranch]);
        // A local commit means a plain pull would merge; rebase replays it on top.
        yield* commitWithDate(
          tmp,
          "local.txt",
          "local\n",
          "Fri, 2 Jan 2037 00:00:00 +0000",
          "local commit",
        );

        const result = yield* (yield* GitCore).pullBranch({
          cwd: tmp,
          remote: "origin",
          branch: defaultBranch,
          rebase: true,
        });

        expect(result.status).toBe("pulled");
        expect(yield* git(tmp, ["log", "--merges", "--oneline"])).toBe("");
        expect(yield* git(tmp, ["log", "-1", "--format=%s"])).toBe("local commit");
      }),
    );

    it.effect("keeps an interrupted merge when pull refuses to run", () =>
      Effect.gen(function* () {
        const { remote, tmp, defaultBranch } = yield* initRepoWithRemote();
        const clone = yield* makeTmpDir();
        yield* git(clone, ["clone", remote, "."]);
        yield* git(clone, ["config", "user.email", "test@test.com"]);
        yield* git(clone, ["config", "user.name", "Test"]);

        yield* writeTextFile(path.join(tmp, "conflict.txt"), "base\n");
        yield* git(tmp, ["add", "conflict.txt"]);
        yield* git(tmp, ["commit", "-m", "add conflict file"]);
        yield* git(tmp, ["push", "origin", defaultBranch]);
        yield* git(clone, ["pull", "--ff-only", "origin", defaultBranch]);

        // Both sides change the same file, so the pull below stops on a conflict.
        yield* writeTextFile(path.join(clone, "conflict.txt"), "remote side\n");
        yield* git(clone, ["add", "conflict.txt"]);
        yield* git(clone, ["commit", "-m", "remote side"]);
        yield* git(clone, ["push", "origin", defaultBranch]);

        // Leave a real merge half done, as a reader would after resolving part of it.
        yield* writeTextFile(path.join(tmp, "conflict.txt"), "local side\n");
        yield* git(tmp, ["add", "conflict.txt"]);
        yield* git(tmp, ["commit", "-m", "local side"]);
        yield* git(tmp, ["pull", "--no-rebase", "origin", defaultBranch]).pipe(
          Effect.catch(() => Effect.succeed("")),
        );
        expect(existsSync(path.join(tmp, ".git", "MERGE_HEAD"))).toBe(true);

        // git refuses the second pull because the merge is open. Aborting it here would
        // throw away the reader's partial resolution, so the state must survive.
        const exit = yield* Effect.exit(
          (yield* GitCore).pullBranch({ cwd: tmp, remote: "origin", branch: defaultBranch }),
        );
        expect(Exit.isFailure(exit)).toBe(true);
        expect(existsSync(path.join(tmp, ".git", "MERGE_HEAD"))).toBe(true);
        expect(yield* git(tmp, ["diff", "--name-only", "--diff-filter=U"])).toBe("conflict.txt");
      }),
    );

    it.effect("merge --no-ff creates a merge commit", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);
        yield* git(tmp, ["checkout", "-b", "feature/merge"]);
        yield* commitWithDate(
          tmp,
          "feature.txt",
          "feature\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "feature commit",
        );
        yield* git(tmp, ["checkout", defaultBranch]);

        const result = yield* (yield* GitCore).mergeBranch({
          cwd: tmp,
          ref: "feature/merge",
          noFastForward: true,
        });

        expect(result.ok).toBe(true);
        expect(yield* git(tmp, ["log", "--merges", "--oneline"])).not.toBe("");
      }),
    );

    it.effect("merge --squash stages the changes without committing them", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);
        const headBefore = yield* git(tmp, ["rev-parse", "HEAD"]);
        yield* git(tmp, ["checkout", "-b", "feature/squash"]);
        yield* commitWithDate(
          tmp,
          "squash.txt",
          "squash\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "squash commit",
        );
        yield* git(tmp, ["checkout", defaultBranch]);

        const result = yield* (yield* GitCore).mergeBranch({
          cwd: tmp,
          ref: "feature/squash",
          squash: true,
        });

        expect(result.ok).toBe(true);
        expect(yield* git(tmp, ["rev-parse", "HEAD"])).toBe(headBefore);
        expect(yield* git(tmp, ["status", "--porcelain"])).not.toBe("");
      }),
    );

    it.effect("clears the conflicts a failed squash merge left behind", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);
        yield* git(tmp, ["checkout", "-b", "feature/squash-conflict"]);
        yield* commitWithDate(
          tmp,
          "shared.txt",
          "feature side\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "feature side",
        );
        yield* git(tmp, ["checkout", defaultBranch]);
        yield* commitWithDate(
          tmp,
          "shared.txt",
          "default side\n",
          "Fri, 2 Jan 2037 00:00:00 +0000",
          "default side",
        );

        const error = yield* (yield* GitCore)
          .mergeBranch({ cwd: tmp, ref: "feature/squash-conflict", squash: true })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(GitCommandError);
        // `merge --abort` cannot run without MERGE_HEAD, so a squash conflict must be
        // cleaned up another way; nothing conflicted may be left for the next action.
        expect(yield* git(tmp, ["status", "--porcelain"])).toBe("");
      }),
    );

    it.effect("blocks merge and rebase while the working tree is dirty", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);
        yield* git(tmp, ["checkout", "-b", "feature/target"]);
        yield* commitWithDate(
          tmp,
          "target.txt",
          "target\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "target commit",
        );
        yield* git(tmp, ["checkout", defaultBranch]);
        yield* writeTextFile(path.join(tmp, "dirty.txt"), "dirty\n");

        const core = yield* GitCore;
        const mergeError = yield* core
          .mergeBranch({ cwd: tmp, ref: "feature/target" })
          .pipe(Effect.flip);
        expect(mergeError.message).toContain("Commit or stash");

        const rebaseError = yield* core
          .rebaseBranch({ cwd: tmp, ref: "feature/target" })
          .pipe(Effect.flip);
        expect(rebaseError.message).toContain("Commit or stash");
      }),
    );

    it.effect("autosquash folds fixup commits during a rebase", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);
        yield* git(tmp, ["branch", "base"]);
        yield* commitWithDate(
          tmp,
          "thing.txt",
          "thing\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "feat: thing",
        );
        yield* commitWithDate(
          tmp,
          "thing-fix.txt",
          "thing fix\n",
          "Fri, 2 Jan 2037 00:00:00 +0000",
          "fixup! feat: thing",
        );

        const result = yield* (yield* GitCore).rebaseBranch({
          cwd: tmp,
          ref: "base",
          autosquash: true,
        });

        expect(result.ok).toBe(true);
        // Base commit plus the squashed feature commit; the fixup is gone.
        expect(yield* git(tmp, ["rev-list", "--count", "HEAD"])).toBe("2");
        expect(yield* git(tmp, ["log", "-1", "--format=%s"])).toBe("feat: thing");
        expect(yield* git(tmp, ["branch", "--show-current"])).toBe(defaultBranch);
      }),
    );

    it.effect("aborts a conflicting rebase and leaves the working tree clean", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const defaultBranch = yield* currentBranchName(tmp);
        yield* git(tmp, ["checkout", "-b", "feature/conflict"]);
        yield* commitWithDate(
          tmp,
          "conflict.txt",
          "feature side\n",
          "Thu, 1 Jan 2037 00:00:00 +0000",
          "feature side",
        );
        yield* git(tmp, ["checkout", defaultBranch]);
        yield* commitWithDate(
          tmp,
          "conflict.txt",
          "default side\n",
          "Fri, 2 Jan 2037 00:00:00 +0000",
          "default side",
        );

        const error = yield* (yield* GitCore)
          .rebaseBranch({ cwd: tmp, ref: "feature/conflict" })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(GitCommandError);
        expect(yield* git(tmp, ["status", "--porcelain"])).toBe("");
        expect(yield* git(tmp, ["branch", "--show-current"])).toBe(defaultBranch);
      }),
    );
  });

  // ── stashCreate ──

  describe("stash actions", () => {
    it.effect("stashes only the unstaged changes and keeps the index intact", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        // One file carries a staged hunk and a second, unstaged hunk on top.
        yield* writeTextFile(path.join(tmp, "mixed.txt"), "base\n");
        yield* git(tmp, ["add", "mixed.txt"]);
        yield* git(tmp, ["commit", "-m", "add mixed"]);
        yield* writeTextFile(path.join(tmp, "mixed.txt"), "staged\n");
        yield* git(tmp, ["add", "mixed.txt"]);
        yield* writeTextFile(path.join(tmp, "mixed.txt"), "staged and unstaged\n");
        yield* writeTextFile(path.join(tmp, "untracked.txt"), "untracked\n");

        const result = yield* (yield* GitCore).stashCreate({
          cwd: tmp,
          message: "wip unstaged",
          scope: "unstaged",
        });

        expect(result.message).toBe("wip unstaged");
        expect(yield* git(tmp, ["stash", "list", "--format=%s"])).toContain("wip unstaged");
        // Nothing unstaged or untracked is left; the staged hunk stays staged.
        expect(yield* git(tmp, ["diff", "--name-only"])).toBe("");
        expect(yield* git(tmp, ["ls-files", "--others", "--exclude-standard"])).toBe("");
        expect(yield* git(tmp, ["diff", "--cached", "--name-only"])).toBe("mixed.txt");
        expect(yield* readTextFile(path.join(tmp, "mixed.txt"))).toBe("staged\n");
      }),
    );

    it.effect("stashes only staged changes and leaves unstaged and untracked files", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, "staged.txt"), "staged\n");
        yield* git(tmp, ["add", "staged.txt"]);
        yield* writeTextFile(path.join(tmp, "README.md"), "# test\nunstaged\n");
        yield* writeTextFile(path.join(tmp, "untracked.txt"), "untracked\n");

        yield* (yield* GitCore).stashCreate({
          cwd: tmp,
          message: "wip staged",
          scope: "staged",
        });

        expect(yield* git(tmp, ["stash", "list", "--format=%s"])).toContain("wip staged");
        expect(yield* git(tmp, ["diff", "--cached", "--name-only"])).toBe("");
        expect(yield* git(tmp, ["diff", "--name-only"])).toBe("README.md");
        expect(yield* git(tmp, ["ls-files", "--others", "--exclude-standard"])).toBe(
          "untracked.txt",
        );
      }),
    );

    it.effect("includes unstaged and untracked changes when the staged stash asks for them", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, "staged.txt"), "staged\n");
        yield* git(tmp, ["add", "staged.txt"]);
        yield* writeTextFile(path.join(tmp, "README.md"), "# test\nunstaged\n");
        yield* writeTextFile(path.join(tmp, "untracked.txt"), "untracked\n");

        yield* (yield* GitCore).stashCreate({
          cwd: tmp,
          message: "wip everything",
          scope: "staged",
          includeUnstaged: true,
        });

        expect(yield* git(tmp, ["stash", "list", "--format=%s"])).toContain("wip everything");
        expect(yield* git(tmp, ["status", "--porcelain"])).toBe("");
      }),
    );

    it.effect("refuses a staged stash when nothing is staged", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, "README.md"), "# test\nunstaged only\n");

        const error = yield* (yield* GitCore)
          .stashCreate({ cwd: tmp, message: "wip", scope: "staged" })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(GitCommandError);
        expect(error.message).toContain("no staged changes");
        expect(yield* git(tmp, ["stash", "list"])).toBe("");
      }),
    );

    it.effect("explains why a staged-only stash cannot separate a mixed file", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, "mixed.txt"), "base\n");
        yield* git(tmp, ["add", "mixed.txt"]);
        yield* git(tmp, ["commit", "-m", "add mixed"]);
        yield* writeTextFile(path.join(tmp, "mixed.txt"), "staged\n");
        yield* git(tmp, ["add", "mixed.txt"]);
        yield* writeTextFile(path.join(tmp, "mixed.txt"), "staged and unstaged\n");

        const error = yield* (yield* GitCore)
          .stashCreate({ cwd: tmp, message: "wip", scope: "staged" })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(GitCommandError);
        expect(error.message).toContain("Include unstaged changes");
        // The failed stash leaves the working tree untouched.
        expect(yield* git(tmp, ["stash", "list"])).toBe("");
        expect(yield* readTextFile(path.join(tmp, "mixed.txt"))).toBe("staged and unstaged\n");
      }),
    );

    it.effect("keeps a concurrent stash when the staged-only push needs a rollback", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, "mixed.txt"), "base\n");
        yield* git(tmp, ["add", "mixed.txt"]);
        yield* git(tmp, ["commit", "-m", "add mixed"]);
        // A staged-only stash that git refuses after creating the entry: the rollback has to
        // drop that entry, but not one that landed in the meantime.
        yield* writeTextFile(path.join(tmp, "mixed.txt"), "staged\n");
        yield* git(tmp, ["add", "mixed.txt"]);

        const realCore = yield* GitCore;
        const commands: string[][] = [];
        const stashIds = ["stash-before", "stash-after", "stash-from-terminal"];
        let stashReads = 0;
        const core = yield* makeIsolatedGitCore((input) => {
          commands.push([...input.args]);
          if (gitSubcommand(input.args) === "stash" && input.args.includes("push")) {
            return Effect.succeed({
              code: 1,
              stdout: "",
              stderr: "Cannot remove worktree changes",
            });
          }
          if (input.args.join(" ") === "rev-parse --verify --quiet refs/stash") {
            const id = stashIds[Math.min(stashReads, stashIds.length - 1)]!;
            stashReads += 1;
            return Effect.succeed({ code: 0, stdout: `${id}\n`, stderr: "" });
          }
          return realCore.execute(input);
        });

        const exit = yield* Effect.exit(
          core.stashCreate({ cwd: tmp, message: "wip", scope: "staged" }),
        );

        expect(Exit.isFailure(exit)).toBe(true);
        expect(commands.some((args) => args[0] === "stash" && args[1] === "drop")).toBe(false);
        // The reader's own changes stay exactly where they were.
        expect(yield* readTextFile(path.join(tmp, "mixed.txt"))).toBe("staged\n");
      }),
    );

    it.effect("stashes staged changes too when the unstaged stash asks for them", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, "staged.txt"), "staged\n");
        yield* git(tmp, ["add", "staged.txt"]);
        yield* writeTextFile(path.join(tmp, "README.md"), "# test\nunstaged\n");

        yield* (yield* GitCore).stashCreate({
          cwd: tmp,
          message: "wip everything",
          scope: "unstaged",
          includeStaged: true,
        });

        expect(yield* git(tmp, ["stash", "list", "--format=%s"])).toContain("wip everything");
        expect(yield* git(tmp, ["status", "--porcelain"])).toBe("");
      }),
    );

    it.effect("stashes with includeStaged even when only the index has changes", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, "staged.txt"), "staged\n");
        yield* git(tmp, ["add", "staged.txt"]);

        yield* (yield* GitCore).stashCreate({
          cwd: tmp,
          message: "staged only",
          scope: "unstaged",
          includeStaged: true,
        });

        expect(yield* git(tmp, ["status", "--porcelain"])).toBe("");
        expect(yield* git(tmp, ["stash", "list", "--format=%s"])).toContain("staged only");
      }),
    );

    it.effect("lists every stash entry newest first with its ref, sha, and message", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;

        yield* writeTextFile(path.join(tmp, "one.txt"), "one\n");
        yield* core.stashCreate({ cwd: tmp, message: "first", scope: "unstaged" });
        yield* writeTextFile(path.join(tmp, "two.txt"), "two\n");
        yield* core.stashCreate({ cwd: tmp, message: "second", scope: "unstaged" });

        const result = yield* core.stashList({ cwd: tmp });

        expect(result.stashes.map((stash) => stash.stashRef)).toEqual(["stash@{0}", "stash@{1}"]);
        expect(result.stashes[0]!.message).toContain("second");
        expect(result.stashes[1]!.message).toContain("first");
        expect(result.stashes[0]!.sha).toMatch(/^[0-9a-f]{40}$/);
        expect(result.stashes[0]!.createdAt.length).toBeGreaterThan(0);
      }),
    );

    it.effect("applies a stash and keeps it, then pops a stash and drops it", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;
        yield* writeTextFile(path.join(tmp, "parked.txt"), "parked\n");
        yield* core.stashCreate({ cwd: tmp, message: "parked", scope: "unstaged" });
        expect(existsSync(path.join(tmp, "parked.txt"))).toBe(false);

        const applied = yield* core.stashApply({ cwd: tmp, stashRef: "stash@{0}", mode: "apply" });

        expect(applied.status).toBe("applied");
        expect(existsSync(path.join(tmp, "parked.txt"))).toBe(true);
        expect(yield* git(tmp, ["stash", "list"])).not.toBe("");

        // The restored file blocks the pop until it is removed again.
        fsSync.rmSync(path.join(tmp, "parked.txt"), { force: true });
        const popped = yield* core.stashApply({ cwd: tmp, stashRef: "stash@{0}", mode: "pop" });

        expect(popped.status).toBe("applied");
        expect(existsSync(path.join(tmp, "parked.txt"))).toBe(true);
        expect(yield* git(tmp, ["stash", "list"])).toBe("");
      }),
    );

    it.effect("reports a conflicted apply and keeps the stash entry", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;
        // The file is tracked before the stash so applying the stash onto a different
        // committed content is a real content conflict.
        yield* writeTextFile(path.join(tmp, "conflict.txt"), "base\n");
        yield* git(tmp, ["add", "conflict.txt"]);
        yield* git(tmp, ["commit", "-m", "add conflict file"]);
        yield* writeTextFile(path.join(tmp, "conflict.txt"), "stashed side\n");
        yield* core.stashCreate({ cwd: tmp, message: "conflict", scope: "unstaged" });
        yield* writeTextFile(path.join(tmp, "conflict.txt"), "current side\n");
        yield* git(tmp, ["add", "conflict.txt"]);
        yield* git(tmp, ["commit", "-m", "current side"]);

        const result = yield* core.stashApply({
          cwd: tmp,
          stashRef: "stash@{0}",
          mode: "apply",
        });

        expect(result.status).toBe("conflicted");
        expect(yield* git(tmp, ["diff", "--name-only", "--diff-filter=U"])).toBe("conflict.txt");
        expect(yield* git(tmp, ["stash", "list"])).not.toBe("");
      }),
    );
  });

  describe("checkoutGitBranch", () => {
    function setupTrackingBranch(branch: string) {
      return Effect.gen(function* () {
        const remote = yield* makeTmpDir();
        const source = yield* makeTmpDir();
        yield* git(remote, ["init", "--bare"]);
        const { initialBranch } = yield* initRepoWithCommit(source);
        yield* git(source, ["remote", "add", "origin", remote]);
        yield* git(source, ["push", "-u", "origin", initialBranch]);
        yield* git(source, ["checkout", "-b", branch]);
        yield* writeTextFile(path.join(source, "feature.txt"), "feature base\n");
        yield* git(source, ["add", "feature.txt"]);
        yield* git(source, ["commit", "-m", "feature base"]);
        yield* git(source, ["push", "-u", "origin", branch]);
        yield* git(source, ["checkout", initialBranch]);
        return { source, remote, initialBranch };
      });
    }

    function checkoutWithRefresh(cwd: string, branch: string, fetch?: GitCoreShape["execute"]) {
      return Effect.gen(function* () {
        const real = yield* GitCore;
        const refreshed = yield* Deferred.make<ReadonlyArray<string>, GitCommandError>();
        const core = yield* makeIsolatedGitCore((input) => {
          if (input.args[0] !== "fetch") return real.execute(input);
          return (fetch ?? real.execute)(input).pipe(
            Effect.onExit((exit) =>
              Deferred.done(
                refreshed,
                Exit.map(exit, () => input.args),
              ),
            ),
          );
        });
        yield* core.checkoutBranch({ cwd, branch });
        return { core, refresh: Deferred.await(refreshed) };
      });
    }

    it.effect("refreshes upstream behind count after checkout when remote branch advanced", () =>
      Effect.gen(function* () {
        const featureBranch = "feature-behind";
        const { source, remote } = yield* setupTrackingBranch(featureBranch);
        const clone = yield* makeTmpDir();
        yield* git(clone, ["clone", remote, "."]);
        yield* git(clone, ["config", "user.email", "test@test.com"]);
        yield* git(clone, ["config", "user.name", "Test"]);
        yield* git(clone, ["checkout", "-b", featureBranch, "--track", `origin/${featureBranch}`]);
        yield* writeTextFile(path.join(clone, "feature.txt"), "feature from remote\n");
        yield* git(clone, ["add", "feature.txt"]);
        yield* git(clone, ["commit", "-m", "remote feature update"]);
        yield* git(clone, ["push", "origin", featureBranch]);

        const { core, refresh } = yield* checkoutWithRefresh(source, featureBranch);
        yield* refresh;
        const details = yield* core.statusDetails(source);
        expect(details.branch).toBe(featureBranch);
        expect(details.aheadCount).toBe(0);
        expect(details.behindCount).toBe(1);
      }),
    );

    it.effect("keeps checkout successful when upstream refresh fails", () =>
      Effect.gen(function* () {
        const featureBranch = "feature-refresh-failure";
        const { source } = yield* setupTrackingBranch(featureBranch);
        const failure = new GitCommandError({
          operation: "git.test.refreshFailure",
          command: "git fetch",
          cwd: source,
          detail: "simulated fetch timeout",
        });
        const fetch = vi.fn(() => Effect.fail(failure));
        const { refresh } = yield* checkoutWithRefresh(source, featureBranch, fetch);
        expect(yield* Effect.flip(refresh)).toBe(failure);
        expect(fetch).toHaveBeenCalledTimes(1);
        expect(yield* git(source, ["branch", "--show-current"])).toBe(featureBranch);
      }),
    );

    it.effect("refreshes only the checked out upstream without changing FETCH_HEAD", () =>
      Effect.gen(function* () {
        const featureBranch = "feature/scoped-fetch";
        const { source, initialBranch } = yield* setupTrackingBranch(featureBranch);
        yield* git(source, ["fetch", "origin", initialBranch]);
        const userFetchHead = yield* git(source, ["rev-parse", "FETCH_HEAD"]);
        const { refresh } = yield* checkoutWithRefresh(source, featureBranch);
        const fetchArgs = yield* refresh;

        expect(yield* git(source, ["branch", "--show-current"])).toBe(featureBranch);
        expect(yield* git(source, ["rev-parse", "FETCH_HEAD"])).toBe(userFetchHead);
        expect(fetchArgs).toEqual([
          "fetch",
          "--quiet",
          "--no-tags",
          "--no-write-fetch-head",
          "origin",
          `+refs/heads/${featureBranch}:refs/remotes/origin/${featureBranch}`,
        ]);
      }),
    );

    it.effect("returns checkout result before background upstream refresh completes", () =>
      Effect.gen(function* () {
        const featureBranch = "feature/background-refresh";
        const { source } = yield* setupTrackingBranch(featureBranch);
        const started = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        const { refresh } = yield* checkoutWithRefresh(source, featureBranch, () =>
          Deferred.succeed(started, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.as({ code: 0, stdout: "", stderr: "" }),
          ),
        );
        yield* Deferred.await(started);
        expect(yield* git(source, ["branch", "--show-current"])).toBe(featureBranch);
        yield* Deferred.succeed(release, undefined);
        yield* refresh;
      }),
    );

    it.effect("does not silently checkout a local branch when a remote ref no longer exists", () =>
      Effect.gen(function* () {
        const remote = yield* makeTmpDir();
        const source = yield* makeTmpDir();
        yield* git(remote, ["init", "--bare"]);

        yield* initRepoWithCommit(source);
        const defaultBranch = yield* currentBranchName(source);
        yield* git(source, ["remote", "add", "origin", remote]);
        yield* git(source, ["push", "-u", "origin", defaultBranch]);

        yield* (yield* GitCore).createBranch({ cwd: source, branch: "feature" });

        const checkoutResult = yield* Effect.result(
          (yield* GitCore).checkoutBranch({ cwd: source, branch: "origin/feature" }),
        );
        expect(checkoutResult._tag).toBe("Failure");
        expect(yield* git(source, ["branch", "--show-current"])).toBe(defaultBranch);
      }),
    );

    it.effect("checks out a remote tracking branch when remote name contains slashes", () =>
      Effect.gen(function* () {
        const remote = yield* makeTmpDir();
        const source = yield* makeTmpDir();
        const remoteName = "my-org/upstream";
        const featureBranch = "feature";
        yield* git(remote, ["init", "--bare"]);

        yield* initRepoWithCommit(source);
        const defaultBranch = yield* currentBranchName(source);
        yield* git(source, ["remote", "add", remoteName, remote]);
        yield* git(source, ["push", "-u", remoteName, defaultBranch]);

        yield* git(source, ["checkout", "-b", featureBranch]);
        yield* writeTextFile(path.join(source, "feature.txt"), "feature content\n");
        yield* git(source, ["add", "feature.txt"]);
        yield* git(source, ["commit", "-m", "feature commit"]);
        yield* git(source, ["push", "-u", remoteName, featureBranch]);
        yield* git(source, ["checkout", defaultBranch]);
        yield* git(source, ["branch", "-D", featureBranch]);

        yield* (yield* GitCore).checkoutBranch({
          cwd: source,
          branch: `${remoteName}/${featureBranch}`,
        });

        expect(yield* git(source, ["branch", "--show-current"])).toBe("upstream/feature");
      }),
    );

    it.effect(
      "falls back to detached checkout when --track would conflict with an existing local branch",
      () =>
        Effect.gen(function* () {
          const remote = yield* makeTmpDir();
          const source = yield* makeTmpDir();
          yield* git(remote, ["init", "--bare"]);

          yield* initRepoWithCommit(source);
          const defaultBranch = yield* currentBranchName(source);
          yield* git(source, ["remote", "add", "origin", remote]);
          yield* git(source, ["push", "-u", "origin", defaultBranch]);

          yield* git(source, ["branch", "--unset-upstream"]);

          yield* (yield* GitCore).checkoutBranch({
            cwd: source,
            branch: `origin/${defaultBranch}`,
          });

          const core = yield* GitCore;
          const status = yield* core.statusDetails(source);
          expect(status.branch).toBeNull();
        }),
    );

    it.effect("throws when checkout would overwrite uncommitted changes", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "other" });

        yield* writeTextFile(path.join(tmp, "README.md"), "modified\n");
        yield* git(tmp, ["add", "README.md"]);

        yield* git(tmp, ["stash"]);
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "other" });
        yield* writeTextFile(path.join(tmp, "README.md"), "other content\n");
        yield* git(tmp, ["add", "."]);
        yield* git(tmp, ["commit", "-m", "other change"]);

        const defaultBranch = (yield* (yield* GitCore).listBranches({ cwd: tmp })).branches.find(
          (b) => !b.current,
        )!.name;
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: defaultBranch });

        yield* writeTextFile(path.join(tmp, "README.md"), "conflicting local\n");

        const result = yield* Effect.result(
          (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "other" }),
        );
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          const error = result.failure;
          expect(error).toBeInstanceOf(GitCheckoutDirtyWorktreeError);
          if (Schema.is(GitCheckoutDirtyWorktreeError)(error)) {
            expect(error.branch).toBe("other");
            expect(error.conflictingFiles).toContain("README.md");
            expect(error.message).toContain("Uncommitted changes block checkout to other:");
          }
        }
        expect(yield* git(tmp, ["branch", "--show-current"])).toBe(defaultBranch);
      }),
    );
  });

  describe("stashAndCheckout", () => {
    it.effect(
      "stashes dirty changes, switches branches, reapplies them, and drops only its own stash",
      () =>
        Effect.gen(function* () {
          const tmp = yield* makeTmpDir();
          const { initialBranch } = yield* initRepoWithCommit(tmp);
          const core = yield* GitCore;

          yield* core.createBranch({ cwd: tmp, branch: "feature" });
          yield* core.checkoutBranch({ cwd: tmp, branch: "feature" });
          yield* writeTextFile(path.join(tmp, "feature.txt"), "feature content\n");
          yield* git(tmp, ["add", "."]);
          yield* git(tmp, ["commit", "-m", "add feature file"]);
          yield* core.checkoutBranch({ cwd: tmp, branch: initialBranch });

          yield* writeTextFile(path.join(tmp, "kept.txt"), "existing stash\n");
          yield* git(tmp, ["stash", "push", "-u", "-m", "pre-existing stash"]);
          yield* writeTextFile(path.join(tmp, "README.md"), "dirty changes\n");

          yield* core.stashAndCheckout({ cwd: tmp, branch: "feature" });

          expect(yield* currentBranchName(tmp)).toBe("feature");
          const stashList = yield* git(tmp, ["stash", "list"]);
          expect(stashList).toContain("pre-existing stash");
          expect(stashList).not.toContain("synara: stash before switching to feature");
          expect(yield* readTextFile(path.join(tmp, "README.md"))).toBe("dirty changes\n");
        }),
    );

    it.effect("keeps the stash when reapplying dirty changes conflicts", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;

        yield* core.createBranch({ cwd: tmp, branch: "conflicting" });
        yield* core.checkoutBranch({ cwd: tmp, branch: "conflicting" });
        yield* writeTextFile(path.join(tmp, "README.md"), "conflicting content\n");
        yield* git(tmp, ["add", "."]);
        yield* git(tmp, ["commit", "-m", "conflicting change"]);
        yield* core.checkoutBranch({ cwd: tmp, branch: initialBranch });

        yield* writeTextFile(path.join(tmp, "README.md"), "local edits that will conflict\n");

        const result = yield* Effect.result(
          core.stashAndCheckout({ cwd: tmp, branch: "conflicting" }),
        );

        expect(result._tag).toBe("Failure");
        const branches = yield* core.listBranches({ cwd: tmp });
        expect(branches.branches.find((branch) => branch.current)?.name).toBe("conflicting");
        expect(yield* readTextFile(path.join(tmp, "README.md"))).toBe("conflicting content\n");
        expect((yield* git(tmp, ["status", "--short"])).trim()).toBe("");
        expect(yield* git(tmp, ["stash", "list"])).toContain(
          "synara: stash before switching to conflicting",
        );
      }),
    );
  });

  describe("stashDrop", () => {
    it.effect("reads the top stash details", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const core = yield* GitCore;
        const { initialBranch } = yield* initRepoWithCommit(tmp);

        yield* writeTextFile(path.join(tmp, "README.md"), "stashed changes\n");
        yield* writeTextFile(path.join(tmp, "new-file.txt"), "new file\n");
        yield* git(tmp, ["stash", "push", "-u", "-m", "test stash"]);

        const info = yield* core.stashInfo({ cwd: tmp });

        expect(info.cwd).toBe(tmp);
        expect(info.branch).toBe(initialBranch);
        expect(info.stashRef).toBe("stash@{0}");
        expect(info.message).toContain("test stash");
        expect(info.files).toContain("README.md");
        expect(info.files).toContain("new-file.txt");
      }),
    );

    it.effect("drops the top stash entry", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const core = yield* GitCore;
        yield* initRepoWithCommit(tmp);

        yield* writeTextFile(path.join(tmp, "README.md"), "stashed changes\n");
        yield* git(tmp, ["stash", "push", "-m", "test stash"]);
        expect(yield* git(tmp, ["stash", "list"])).toContain("test stash");

        yield* core.stashDrop({ cwd: tmp, stashRef: "stash@{0}" });

        expect((yield* git(tmp, ["stash", "list"])).trim()).toBe("");
      }),
    );
  });

  describe("removeIndexLock", () => {
    it.effect("removes the repository index lock path reported by git", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const core = yield* GitCore;
        yield* initRepoWithCommit(tmp);

        const lockPath = path.join(tmp, ".git", "index.lock");
        yield* writeTextFile(lockPath, "");
        expect(existsSync(lockPath)).toBe(true);

        yield* core.removeIndexLock({ cwd: tmp });

        expect(existsSync(lockPath)).toBe(false);
      }),
    );
  });

  describe("createGitBranch", () => {
    it.effect("publishes a new branch and sets upstream when requested", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const remote = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* git(remote, ["init", "--bare"]);
        yield* git(tmp, ["remote", "add", "origin", remote]);

        yield* (yield* GitCore).createBranch({
          cwd: tmp,
          branch: "feature/published-branch",
          publish: true,
        });

        expect(
          yield* git(tmp, ["rev-parse", "--abbrev-ref", "feature/published-branch@{upstream}"]),
        ).toBe("origin/feature/published-branch");
        expect(
          yield* git(remote, [
            "show-ref",
            "--verify",
            "--quiet",
            "refs/heads/feature/published-branch",
          ]).pipe(
            Effect.as(true),
            Effect.catch(() => Effect.succeed(false)),
          ),
        ).toBe(true);
      }),
    );

    it.effect("deletes an existing local branch", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const core = yield* GitCore;
        yield* initRepoWithCommit(tmp);
        yield* core.createBranch({ cwd: tmp, branch: "feature/delete-me" });

        yield* core.deleteBranch({ cwd: tmp, branch: "feature/delete-me", force: true });

        const branches = yield* core.listBranches({ cwd: tmp });
        expect(branches.branches.some((branch) => branch.name === "feature/delete-me")).toBe(false);
      }),
    );
  });

  describe("renameGitBranch", () => {
    it.effect("renames the current branch", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/old-name" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "feature/old-name" });

        const renamed = yield* (yield* GitCore).renameBranch({
          cwd: tmp,
          oldBranch: "feature/old-name",
          newBranch: "feature/new-name",
        });

        expect(renamed.branch).toBe("feature/new-name");

        const branches = yield* (yield* GitCore).listBranches({ cwd: tmp });
        expect(branches.branches.some((branch) => branch.name === "feature/old-name")).toBe(false);
        const current = branches.branches.find((branch) => branch.current);
        expect(current?.name).toBe("feature/new-name");
      }),
    );

    it.effect("increments suffix until it finds an available branch name", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "synara/feat/session" });
        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "synara/feat/session-1" });
        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "synara/tmp-working" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "synara/tmp-working" });

        const renamed = yield* (yield* GitCore).renameBranch({
          cwd: tmp,
          oldBranch: "synara/tmp-working",
          newBranch: "synara/feat/session",
        });

        expect(renamed.branch).toBe("synara/feat/session-2");
        const branches = yield* (yield* GitCore).listBranches({ cwd: tmp });
        expect(branches.branches.find((branch) => branch.current)?.name).toBe(
          "synara/feat/session-2",
        );
      }),
    );

    it.effect("uses '--' separator for branch rename arguments", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/old-name" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "feature/old-name" });

        const realGitCore = yield* GitCore;
        let renameArgs: ReadonlyArray<string> | null = null;
        const core = yield* makeIsolatedGitCore((input) => {
          if (input.args[0] === "branch" && input.args[1] === "-m") {
            renameArgs = [...input.args];
          }
          return realGitCore.execute(input);
        });

        const renamed = yield* core.renameBranch({
          cwd: tmp,
          oldBranch: "feature/old-name",
          newBranch: "feature/new-name",
        });

        expect(renamed.branch).toBe("feature/new-name");
        expect(renameArgs).toEqual(["branch", "-m", "--", "feature/old-name", "feature/new-name"]);
      }),
    );
  });

  describe("createGitWorktree", () => {
    it.effect("creates a worktree with a new branch from the base branch", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);

        const wtPath = path.join(tmp, "worktree-out");
        const currentBranch = yield* currentBranchName(tmp);

        const result = yield* (yield* GitCore).createWorktree({
          cwd: tmp,
          branch: currentBranch,
          newBranch: "wt-branch",
          path: wtPath,
        });

        expect(result.worktree.path).toBe(wtPath);
        expect(result.worktree.branch).toBe("wt-branch");
        expect(existsSync(wtPath)).toBe(true);
        expect(existsSync(path.join(wtPath, "README.md"))).toBe(true);

        yield* (yield* GitCore).removeWorktree({ cwd: tmp, path: wtPath });
        expect(existsSync(wtPath)).toBe(false);
      }),
    );

    it.effect("creates twelve worktrees of one repository at once without a collision", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;
        const indexes = Array.from({ length: 12 }, (_, index) => index);
        const created = yield* Effect.forEach(
          indexes,
          (index) =>
            core.createWorktree({
              cwd: tmp,
              branch: initialBranch,
              newBranch: `mate-task-${index}`,
              path: path.join(tmp, `wt-parallel-${index}`),
            }),
          { concurrency: "unbounded" },
        );
        expect(new Set(created.map((result) => result.worktree.path)).size).toBe(12);
        for (const index of indexes) {
          expect(existsSync(path.join(tmp, `wt-parallel-${index}`, "README.md"))).toBe(true);
        }
        const listed = yield* core.execute({
          operation: "test.worktreeList",
          cwd: tmp,
          args: ["worktree", "list", "--porcelain"],
        });
        expect(listed.stdout.match(/^branch refs\/heads\/mate-task-/gmu)?.length).toBe(12);
      }),
    );

    it.effect("verifies a clean unchanged worktree through its Git-admin ownership marker", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;
        const wtPath = path.join(tmp, "wt-owned");
        yield* core.createWorktree({
          cwd: tmp,
          branch: initialBranch,
          newBranch: "wt-owned",
          path: wtPath,
        });
        const proof = yield* core.recordWorktreeOwnership({
          path: wtPath,
          branch: "wt-owned",
          token: "operation-token",
        });
        expect(yield* core.verifyWorktreeOwnership({ path: wtPath, proof })).toEqual({
          verified: true,
          reason: null,
        });

        yield* writeTextFile(path.join(wtPath, "untracked.txt"), "do not remove\n");
        expect(yield* core.verifyWorktreeOwnership({ path: wtPath, proof })).toEqual({
          verified: false,
          reason: "worktree state changed",
        });
        yield* core.removeWorktree({ cwd: tmp, path: wtPath, force: true });
        yield* core.deleteBranchIfUnchanged({
          cwd: tmp,
          branch: "wt-owned",
          expectedHead: proof.head,
        });
      }),
    );

    it.effect("copies checkout changes and .worktreeinclude files into a detached worktree", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, ".gitignore"), ".env\n");
        yield* writeTextFile(path.join(tmp, ".worktreeinclude"), ".env\n");
        yield* git(tmp, ["add", ".gitignore", ".worktreeinclude"]);
        yield* git(tmp, ["commit", "-m", "configure worktree files"]);
        yield* writeTextFile(path.join(tmp, "README.md"), "# locally edited\n");
        yield* writeTextFile(path.join(tmp, "notes.txt"), "untracked note\n");
        yield* writeTextFile(path.join(tmp, ".env"), "LOCAL_ONLY=yes\n");
        yield* Effect.promise(() => fs.symlink("notes.txt", path.join(tmp, "note-link")));

        const core = yield* GitCore;
        const expectedHead = yield* git(tmp, ["rev-parse", "HEAD"]);
        const wtPath = path.join(tmp, "wt-copied-state");
        const result = yield* core.createDetachedWorktree({
          cwd: tmp,
          ref: "HEAD",
          path: wtPath,
          copyChangesFrom: tmp,
        });

        expect(result.worktree).toEqual({ path: wtPath, ref: expectedHead, branch: null });
        expect(yield* readTextFile(path.join(wtPath, "README.md"))).toBe("# locally edited\n");
        expect(yield* readTextFile(path.join(wtPath, "notes.txt"))).toBe("untracked note\n");
        expect(yield* readTextFile(path.join(wtPath, ".env"))).toBe("LOCAL_ONLY=yes\n");
        expect(yield* Effect.promise(() => fs.readlink(path.join(wtPath, "note-link")))).toBe(
          "notes.txt",
        );

        const proof = yield* core.recordWorktreeOwnership({
          path: wtPath,
          branch: null,
          token: "copied-state-token",
        });
        expect(yield* core.verifyWorktreeOwnership({ path: wtPath, proof })).toEqual({
          verified: true,
          reason: null,
        });
        yield* writeTextFile(path.join(wtPath, ".env"), "LOCAL_ONLY=changed\n");
        expect(yield* core.verifyWorktreeOwnership({ path: wtPath, proof })).toEqual({
          verified: false,
          reason: "worktree state changed",
        });
        yield* core.removeWorktree({ cwd: tmp, path: wtPath, force: true });
      }),
    );

    it.effect("retries a managed checkout copy without traversing a nested repository", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const hooks = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, ".gitignore"), "ignored.txt\n");
        yield* git(tmp, ["init", "nested"]);
        yield* writeTextFile(path.join(tmp, "nested", "ignored.txt"), "nested private data\n");
        yield* writeTextFile(path.join(tmp, "notes.txt"), "source note\n");

        const hook = path.join(hooks, "post-checkout");
        yield* writeTextFile(hook, "#!/bin/sh\nprintf 'hook note\\n' > notes.txt\n");
        yield* Effect.promise(() => fs.chmod(hook, 0o755));
        yield* git(tmp, ["config", "core.hooksPath", hooks]);

        const core = yield* GitCore;
        const wtPath = path.join(tmp, "wt-retry");
        const input = {
          cwd: tmp,
          ref: "HEAD",
          path: wtPath,
          newBranch: "synara/retry",
          copyChangesFrom: tmp,
        };
        const failed = yield* Effect.result(core.createDetachedWorktree(input));
        expect(failed._tag).toBe("Failure");
        if (failed._tag === "Failure") {
          expect(failed.failure.detail).toContain("could not copy notes.txt");
        }
        expect(existsSync(wtPath)).toBe(false);
        expect(yield* git(tmp, ["worktree", "list", "--porcelain"])).not.toContain("wt-retry");
        expect(yield* git(tmp, ["branch", "--list", input.newBranch])).toBe("");

        yield* Effect.promise(() => fs.unlink(hook));
        yield* core.createDetachedWorktree(input);
        expect(yield* readTextFile(path.join(wtPath, "notes.txt"))).toBe("source note\n");
        expect(existsSync(path.join(wtPath, "nested"))).toBe(false);
        expect(yield* readTextFile(path.join(tmp, "nested", "ignored.txt"))).toBe(
          "nested private data\n",
        );
        yield* core.removeWorktree({
          cwd: tmp,
          path: wtPath,
          force: true,
          reclaimTemporaryBranch: true,
        });
      }),
    );

    it.effect("creates worktrees on disks where checkout-sized Git work outlasts a deadline", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, "README.md"), "# slow disk edit\n");
        yield* writeTextFile(path.join(tmp, "notes.txt"), "slow disk note\n");
        const realCore = yield* GitCore;
        const checkoutSized = new Set(["worktree", "diff", "ls-files", "apply"]);
        const core = yield* makeIsolatedGitCore((input) =>
          checkoutSized.has(gitSubcommand(input.args) ?? "") && input.timeoutMs !== null
            ? Effect.succeed({ code: 124, stdout: "", stderr: "simulated slow disk timeout" })
            : realCore.execute(input),
        );

        const copiedPath = path.join(tmp, "wt-slow-disk-copy");
        yield* core.createDetachedWorktree({
          cwd: tmp,
          ref: "HEAD",
          path: copiedPath,
          newBranch: "synara/slow-disk",
          copyChangesFrom: tmp,
        });
        expect(yield* readTextFile(path.join(copiedPath, "README.md"))).toBe("# slow disk edit\n");
        expect(yield* readTextFile(path.join(copiedPath, "notes.txt"))).toBe("slow disk note\n");

        const namedPath = path.join(tmp, "wt-slow-disk-named");
        yield* core.createWorktree({
          cwd: tmp,
          branch: initialBranch,
          newBranch: "synara/slow-disk-named",
          path: namedPath,
        });
        expect(existsSync(path.join(namedPath, "README.md"))).toBe(true);

        yield* realCore.removeWorktree({ cwd: tmp, path: copiedPath, force: true });
        yield* realCore.removeWorktree({ cwd: tmp, path: namedPath, force: true });
      }),
    );

    it.effect("creates a branch-backed managed worktree when newBranch is provided", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;
        const expectedHead = yield* git(tmp, ["rev-parse", "HEAD"]);
        const wtPath = path.join(tmp, "wt-branch-backed");
        const result = yield* core.createDetachedWorktree({
          cwd: tmp,
          ref: "HEAD",
          path: wtPath,
          newBranch: "synara/abcd1234",
        });

        expect(result.worktree).toEqual({
          path: wtPath,
          ref: expectedHead,
          branch: "synara/abcd1234",
        });
        expect(yield* git(wtPath, ["symbolic-ref", "--short", "HEAD"])).toBe("synara/abcd1234");
        expect(yield* git(tmp, ["rev-parse", "refs/heads/synara/abcd1234"])).toBe(expectedHead);

        yield* core.removeWorktree({
          cwd: tmp,
          path: wtPath,
          force: true,
          reclaimTemporaryBranch: true,
        });
        const remainingBranches = yield* git(tmp, ["branch", "--list", "synara/abcd1234"]);
        expect(remainingBranches).toBe("");
      }),
    );

    describe("starting from the upstream branch", () => {
      // `source` tracks the remote, and a teammate pushed a commit it has not fetched.
      const setupStaleCheckout = () =>
        Effect.gen(function* () {
          const remote = yield* makeTmpDir();
          const source = yield* makeTmpDir();
          const teammate = yield* makeTmpDir();
          yield* git(remote, ["init", "--bare"]);
          const { initialBranch } = yield* initRepoWithCommit(source);
          yield* writeTextFile(path.join(source, ".gitignore"), ".env\n");
          yield* writeTextFile(path.join(source, ".worktreeinclude"), ".env\n");
          yield* git(source, ["add", "."]);
          yield* git(source, ["commit", "-m", "configure worktree files"]);
          yield* writeTextFile(path.join(source, ".env"), "LOCAL_ONLY=yes\n");
          yield* git(source, ["remote", "add", "origin", remote]);
          yield* git(source, ["push", "-u", "origin", initialBranch]);

          yield* git(teammate, ["clone", "--branch", initialBranch, remote, "."]);
          yield* git(teammate, ["config", "user.email", "teammate@test.com"]);
          yield* git(teammate, ["config", "user.name", "Teammate"]);
          const pushTeammateCommit = (name: string) =>
            Effect.gen(function* () {
              yield* writeTextFile(path.join(teammate, name), `${name}\n`);
              yield* git(teammate, ["add", name]);
              yield* git(teammate, ["commit", "-m", `teammate ${name}`]);
              yield* git(teammate, ["push", "origin", "HEAD"]);
              return yield* git(teammate, ["rev-parse", "HEAD"]);
            });
          const upstreamHead = yield* pushTeammateCommit("upstream.txt");
          const localHead = yield* git(source, ["rev-parse", "HEAD"]);
          const worktreePath = path.join(yield* makeTmpDir(), "wt");
          return {
            source,
            initialBranch,
            localHead,
            upstreamHead,
            worktreePath,
            pushTeammateCommit,
          };
        });

      const createForSetup = (input: Parameters<typeof createDetachedWorktreeForSetup>[1]) =>
        Effect.gen(function* () {
          const { worktree } = yield* createDetachedWorktreeForSetup(
            yield* GitCore,
            { newBranch: "synara/abcd1234", ...input },
            () => Effect.void,
            () => Effect.void,
          );
          return worktree.ref;
        });

      it.effect("fetches a stale base and compares the new branch with the same commit", () =>
        Effect.gen(function* () {
          const repo = yield* setupStaleCheckout();
          const { source, initialBranch, worktreePath } = repo;
          const core = yield* GitCore;

          const ref = yield* createForSetup({
            cwd: source,
            ref: initialBranch,
            path: worktreePath,
            startFromUpstream: true,
          });

          expect(ref).toBe(repo.upstreamHead);
          expect(yield* git(source, ["rev-parse", initialBranch])).toBe(repo.localHead);
          expect((yield* core.statusDetails(worktreePath)).aheadCount).toBe(0);

          yield* writeTextFile(path.join(worktreePath, "feature.txt"), "my change\n");
          yield* git(worktreePath, ["add", "feature.txt"]);
          yield* git(worktreePath, ["commit", "-m", "my commit"]);
          // The upstream moving on must not show up as changes made by this branch either.
          yield* repo.pushTeammateCommit("later.txt");
          yield* git(source, ["fetch", "origin"]);

          expect((yield* core.statusDetails(worktreePath)).aheadCount).toBe(1);
          const { patch } = yield* core.readBranchPatch(worktreePath);
          const range = yield* core.readRangeContext(worktreePath, initialBranch);
          expect(range.commitSummary).toContain("my commit");
          expect(range.commitSummary).not.toContain("teammate");
          for (const text of [patch, range.diffPatch, range.diffSummary]) {
            expect(text).toContain("feature.txt");
            expect(text).not.toContain("upstream.txt");
            expect(text).not.toContain("later.txt");
          }
        }),
      );

      it.effect("keeps the local branch when it has unpushed commits", () =>
        Effect.gen(function* () {
          const { source, initialBranch, worktreePath } = yield* setupStaleCheckout();
          yield* writeTextFile(path.join(source, "local.txt"), "unpushed\n");
          yield* git(source, ["add", "local.txt"]);
          yield* git(source, ["commit", "-m", "unpushed"]);

          const ref = yield* createForSetup({
            cwd: source,
            ref: initialBranch,
            path: worktreePath,
            startFromUpstream: true,
          });

          expect(ref).toBe(yield* git(source, ["rev-parse", initialBranch]));
          expect(existsSync(path.join(worktreePath, "local.txt"))).toBe(true);
        }),
      );

      it.effect("falls back to the last fetched upstream when the remote is unreachable", () =>
        Effect.gen(function* () {
          const repo = yield* setupStaleCheckout();
          yield* git(repo.source, ["fetch", "origin"]);
          yield* git(repo.source, [
            "remote",
            "set-url",
            "origin",
            path.join(repo.source, "missing-remote"),
          ]);

          const ref = yield* createForSetup({
            cwd: repo.source,
            ref: repo.initialBranch,
            path: repo.worktreePath,
            startFromUpstream: true,
          });

          expect(ref).toBe(repo.upstreamHead);
        }),
      );

      it.effect("fetches a remote branch that has no local copy", () =>
        Effect.gen(function* () {
          const repo = yield* setupStaleCheckout();
          yield* git(repo.source, ["checkout", "-b", "work"]);
          yield* git(repo.source, ["branch", "-D", repo.initialBranch]);

          const ref = yield* createForSetup({
            cwd: repo.source,
            ref: `origin/${repo.initialBranch}`,
            path: repo.worktreePath,
            startFromUpstream: true,
          });

          expect(ref).toBe(repo.upstreamHead);
        }),
      );

      it.effect("still copies included files when the copied checkout is clean", () =>
        Effect.gen(function* () {
          const repo = yield* setupStaleCheckout();

          const ref = yield* createForSetup({
            cwd: repo.source,
            ref: repo.initialBranch,
            path: repo.worktreePath,
            copyChangesFrom: repo.source,
            startFromUpstream: true,
          });

          expect(ref).toBe(repo.upstreamHead);
          expect(yield* readTextFile(path.join(repo.worktreePath, ".env"))).toBe(
            "LOCAL_ONLY=yes\n",
          );
        }),
      );

      for (const { label, file } of [
        { label: "uncommitted", file: "README.md" },
        { label: "untracked", file: "notes.txt" },
      ]) {
        it.effect(`keeps the local commit under copied ${label} changes`, () =>
          Effect.gen(function* () {
            const repo = yield* setupStaleCheckout();
            yield* writeTextFile(path.join(repo.source, file), "edited locally\n");

            const ref = yield* createForSetup({
              cwd: repo.source,
              ref: repo.initialBranch,
              path: repo.worktreePath,
              copyChangesFrom: repo.source,
              startFromUpstream: true,
            });

            expect(ref).toBe(repo.localHead);
            expect(yield* readTextFile(path.join(repo.worktreePath, file))).toBe(
              "edited locally\n",
            );
          }),
        );
      }

      it.effect("uses the local branch untouched unless the caller opts in", () =>
        Effect.gen(function* () {
          const repo = yield* setupStaleCheckout();
          yield* git(repo.source, ["fetch", "origin"]);

          const ref = yield* createForSetup({
            cwd: repo.source,
            ref: repo.initialBranch,
            path: repo.worktreePath,
          });

          expect(ref).toBe(repo.localHead);
        }),
      );
    });

    it.effect(
      "checks out managed worktrees in parallel unless checkout.workers is configured",
      () =>
        Effect.gen(function* () {
          const tmp = yield* makeTmpDir();
          yield* initRepoWithCommit(tmp);
          const realCore = yield* GitCore;
          const worktreeAddArgs: string[][] = [];
          let repoConfigured = false;
          const core = yield* makeIsolatedGitCore((input) => {
            if (gitSubcommand(input.args) === "worktree" && input.args.includes("add")) {
              worktreeAddArgs.push([...input.args]);
            }
            if (!repoConfigured && input.args.join(" ") === "config --get checkout.workers") {
              return Effect.succeed({ code: 1, stdout: "", stderr: "" });
            }
            return realCore.execute(input);
          });

          const detachedPath = path.join(tmp, "wt-parallel-detached");
          const branchPath = path.join(tmp, "wt-parallel-branch");
          yield* core.createDetachedWorktree({ cwd: tmp, ref: "HEAD", path: detachedPath });
          yield* core.createDetachedWorktree({
            cwd: tmp,
            ref: "HEAD",
            path: branchPath,
            newBranch: "synara/par12345",
          });
          expect(worktreeAddArgs[0]?.slice(0, 5)).toEqual([
            "-c",
            "checkout.workers=0",
            "worktree",
            "add",
            "--detach",
          ]);
          expect(worktreeAddArgs[1]?.slice(0, 4)).toEqual([
            "-c",
            "checkout.workers=0",
            "worktree",
            "add",
          ]);
          expect(existsSync(path.join(detachedPath, "README.md"))).toBe(true);
          expect(existsSync(path.join(branchPath, "README.md"))).toBe(true);

          yield* git(tmp, ["config", "checkout.workers", "2"]);
          repoConfigured = true;
          const configuredPath = path.join(tmp, "wt-configured-workers");
          yield* core.createDetachedWorktree({ cwd: tmp, ref: "HEAD", path: configuredPath });
          expect(worktreeAddArgs[2]?.[0]).toBe("worktree");
          expect(worktreeAddArgs[2]).not.toContain("checkout.workers=0");
          expect(existsSync(path.join(configuredPath, "README.md"))).toBe(true);

          for (const worktreePath of [detachedPath, branchPath, configuredPath]) {
            yield* realCore.removeWorktree({
              cwd: tmp,
              path: worktreePath,
              force: true,
              reclaimTemporaryBranch: true,
            });
          }
        }),
    );

    it.effect("reports setup phases at the real command boundaries", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, "notes.txt"), "untracked note\n");
        const core = yield* GitCore;
        const wtPath = path.join(tmp, "wt-phase-events");
        const phases: string[] = [];
        yield* core.createDetachedWorktree(
          {
            cwd: tmp,
            ref: "HEAD",
            path: wtPath,
            newBranch: "synara/ph123456",
            copyChangesFrom: tmp,
          },
          {
            onPhase: (phase) =>
              Effect.sync(() => {
                phases.push(phase);
              }),
          },
        );

        expect(phases).toEqual(["branch", "worktree", "copy-changes"]);
        yield* core.removeWorktree({
          cwd: tmp,
          path: wtPath,
          force: true,
          reclaimTemporaryBranch: true,
        });
      }),
    );

    it.effect("does not report branch creation before preliminary validation", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;
        const phases: string[] = [];

        const result = yield* Effect.exit(
          core.createDetachedWorktree(
            {
              cwd: tmp,
              ref: "refs/heads/missing",
              path: path.join(tmp, "wt-invalid-ref"),
              newBranch: "synara/notstarted",
            },
            {
              onPhase: (phase) =>
                Effect.sync(() => {
                  phases.push(phase);
                }),
            },
          ),
        );

        expect(Exit.isFailure(result)).toBe(true);
        expect(phases).toEqual([]);
        expect(yield* git(tmp, ["branch", "--list", "synara/notstarted"])).toBe("");
      }),
    );

    it.effect("deletes the pre-created branch when worktree add fails", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;
        const wtPath = path.join(tmp, "wt-rollback-branch");
        yield* writeTextFile(wtPath, "occupied\n");

        const result = yield* Effect.exit(
          core.createDetachedWorktree({
            cwd: tmp,
            ref: "HEAD",
            path: wtPath,
            newBranch: "synara/rollback1",
          }),
        );

        expect(Exit.isFailure(result)).toBe(true);
        expect(yield* git(tmp, ["branch", "--list", "synara/rollback1"])).toBe("");
      }),
    );

    it.effect("removeWorktree reclamation never deletes user-named branches", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;
        const wtPath = path.join(tmp, "wt-user-branch");
        yield* core.createDetachedWorktree({
          cwd: tmp,
          ref: "HEAD",
          path: wtPath,
          newBranch: "feature/user-owned",
        });

        yield* core.removeWorktree({
          cwd: tmp,
          path: wtPath,
          force: true,
          reclaimTemporaryBranch: true,
        });
        const remainingBranches = yield* git(tmp, ["branch", "--list", "feature/user-owned"]);
        expect(remainingBranches).toContain("feature/user-owned");
      }),
    );

    it.effect("removeWorktree prunes metadata of worktrees deleted out of band", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;
        const removedPath = path.join(tmp, "wt-explicit-remove");
        const vanishedPath = path.join(tmp, "wt-vanished");
        yield* core.createDetachedWorktree({ cwd: tmp, ref: "HEAD", path: removedPath });
        yield* core.createDetachedWorktree({ cwd: tmp, ref: "HEAD", path: vanishedPath });
        yield* Effect.promise(() => fs.rm(vanishedPath, { recursive: true, force: true }));
        expect(yield* git(tmp, ["worktree", "list", "--porcelain"])).toContain("wt-vanished");

        yield* core.removeWorktree({ cwd: tmp, path: removedPath });

        const listing = yield* git(tmp, ["worktree", "list", "--porcelain"]);
        expect(listing).not.toContain("wt-explicit-remove");
        expect(listing).not.toContain("wt-vanished");
      }),
    );

    it.effect("removeWorktree still succeeds and reclaims its branch when prune fails", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const realCore = yield* GitCore;
        const wtPath = path.join(tmp, "wt-prune-fails");
        yield* realCore.createDetachedWorktree({
          cwd: tmp,
          ref: "HEAD",
          path: wtPath,
          newBranch: "synara/ab12cd34",
        });
        const operations: string[] = [];
        const core = yield* makeIsolatedGitCore((input) => {
          operations.push(input.operation);
          if (input.operation === "GitCore.removeWorktree.prune") {
            return Effect.succeed({ code: 1, stdout: "", stderr: "fatal: prune exploded" });
          }
          return realCore.execute(input);
        });

        yield* core.removeWorktree({
          cwd: tmp,
          path: wtPath,
          reclaimTemporaryBranch: true,
        });

        expect(operations).toContain("GitCore.removeWorktree.prune");
        expect(operations.indexOf("GitCore.removeWorktree.prune")).toBeLessThan(
          operations.indexOf("GitCore.removeWorktree.reclaimBranch"),
        );
        expect(existsSync(wtPath)).toBe(false);
        expect(yield* git(tmp, ["branch", "--list", "synara/ab12cd34"])).toBe("");
      }),
    );

    it.effect("atomically replaces an incomplete worktree snapshot", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, "README.md"), "snapshot change\n");
        yield* writeTextFile(path.join(tmp, "untracked.txt"), "preserve me\n");

        const snapshotRoot = yield* makeTmpDir("worktree-snapshot-test-");
        const outputPath = path.join(snapshotRoot, "thread-1");
        yield* Effect.promise(() => fs.mkdir(outputPath, { recursive: true }));
        yield* writeTextFile(path.join(outputPath, "partial.tmp"), "incomplete\n");

        const core = yield* GitCore;
        yield* core.snapshotWorktree({ cwd: tmp, outputPath });

        expect(existsSync(path.join(outputPath, "snapshot.json"))).toBe(true);
        expect(existsSync(path.join(outputPath, "partial.tmp"))).toBe(false);
        expect(yield* readTextFile(path.join(outputPath, "files", "untracked.txt"))).toBe(
          "preserve me\n",
        );
        expect(yield* readTextFile(path.join(outputPath, "changes.patch"))).toContain(
          "snapshot change",
        );
      }),
    );

    it.effect("rejects a same-path same-branch replacement without the original marker", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;
        const wtPath = path.join(tmp, "wt-replaced");
        yield* core.createWorktree({
          cwd: tmp,
          branch: initialBranch,
          newBranch: "wt-replaced",
          path: wtPath,
        });
        const proof = yield* core.recordWorktreeOwnership({
          path: wtPath,
          branch: "wt-replaced",
          token: "original-operation-token",
        });
        yield* core.removeWorktree({ cwd: tmp, path: wtPath, force: true });
        yield* core.deleteBranchIfUnchanged({
          cwd: tmp,
          branch: "wt-replaced",
          expectedHead: proof.head,
        });
        yield* core.createWorktree({
          cwd: tmp,
          branch: initialBranch,
          newBranch: "wt-replaced",
          path: wtPath,
        });

        const verification = yield* core.verifyWorktreeOwnership({ path: wtPath, proof });
        expect(verification.verified).toBe(false);
        expect(verification.reason).toMatch(/Git directory changed|marker is missing/);
        yield* core.removeWorktree({ cwd: tmp, path: wtPath, force: true });
      }),
    );

    it.effect("rejects a moved HEAD and conditionally preserves the changed branch", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;
        const wtPath = path.join(tmp, "wt-head-moved");
        yield* core.createWorktree({
          cwd: tmp,
          branch: initialBranch,
          newBranch: "wt-head-moved",
          path: wtPath,
        });
        const proof = yield* core.recordWorktreeOwnership({
          path: wtPath,
          branch: "wt-head-moved",
          token: "head-moved-token",
        });
        yield* writeTextFile(path.join(wtPath, "new-commit.txt"), "preserve me\n");
        yield* git(wtPath, ["add", "new-commit.txt"]);
        yield* git(wtPath, ["commit", "-m", "advance owned branch"]);

        expect(yield* core.verifyWorktreeOwnership({ path: wtPath, proof })).toEqual({
          verified: false,
          reason: "worktree HEAD changed",
        });
        yield* core.removeWorktree({ cwd: tmp, path: wtPath, force: false });
        const deletion = yield* Effect.exit(
          core.deleteBranchIfUnchanged({
            cwd: tmp,
            branch: "wt-head-moved",
            expectedHead: proof.head,
          }),
        );
        expect(Exit.isFailure(deletion)).toBe(true);
        expect(
          (yield* core.listBranches({ cwd: tmp })).branches.some(
            (branch) => branch.name === "wt-head-moved",
          ),
        ).toBe(true);
        yield* core.deleteBranch({ cwd: tmp, branch: "wt-head-moved", force: true });
      }),
    );

    it.effect("creates a worktree for an existing branch when newBranch is omitted", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/existing-worktree" });

        const wtPath = path.join(tmp, "wt-existing");
        const result = yield* (yield* GitCore).createWorktree({
          cwd: tmp,
          branch: "feature/existing-worktree",
          path: wtPath,
        });

        expect(result.worktree.path).toBe(wtPath);
        expect(result.worktree.branch).toBe("feature/existing-worktree");
        const branchOutput = yield* git(wtPath, ["branch", "--show-current"]);
        expect(branchOutput).toBe("feature/existing-worktree");

        yield* (yield* GitCore).removeWorktree({ cwd: tmp, path: wtPath });
      }),
    );

    it.effect("listGitBranches from worktree cwd reports worktree branch as current", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);

        const wtPath = path.join(tmp, "wt-list-dir");
        const mainBranch = yield* currentBranchName(tmp);

        yield* (yield* GitCore).createWorktree({
          cwd: tmp,
          branch: mainBranch,
          newBranch: "wt-list",
          path: wtPath,
        });

        const wtBranches = yield* (yield* GitCore).listBranches({ cwd: wtPath });
        expect(wtBranches.isRepo).toBe(true);
        const wtCurrent = wtBranches.branches.find((b) => b.current);
        expect(wtCurrent!.name).toBe("wt-list");

        const mainBranches = yield* (yield* GitCore).listBranches({ cwd: tmp });
        const mainCurrent = mainBranches.branches.find((b) => b.current);
        expect(mainCurrent!.name).toBe(mainBranch);

        yield* (yield* GitCore).removeWorktree({ cwd: tmp, path: wtPath });
      }),
    );

    it.effect("removeGitWorktree force removes a dirty worktree", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);

        const wtPath = path.join(tmp, "wt-dirty-dir");
        const currentBranch = yield* currentBranchName(tmp);

        yield* (yield* GitCore).createWorktree({
          cwd: tmp,
          branch: currentBranch,
          newBranch: "wt-dirty",
          path: wtPath,
        });
        expect(existsSync(wtPath)).toBe(true);

        yield* writeTextFile(path.join(wtPath, "README.md"), "dirty change\n");

        const failedRemove = yield* Effect.result(
          (yield* GitCore).removeWorktree({ cwd: tmp, path: wtPath }),
        );
        expect(failedRemove._tag).toBe("Failure");
        expect(existsSync(wtPath)).toBe(true);

        yield* (yield* GitCore).removeWorktree({ cwd: tmp, path: wtPath, force: true });
        expect(existsSync(wtPath)).toBe(false);
      }),
    );
  });

  describe.runIf(process.platform === "darwin")("seedWorktreeDependencies", () => {
    const commitPackageManifest = (cwd: string) =>
      Effect.gen(function* () {
        yield* initRepoWithCommit(cwd);
        yield* writeTextFile(path.join(cwd, ".gitignore"), "node_modules/\n");
        yield* writeTextFile(path.join(cwd, "package.json"), '{ "name": "app" }\n');
        yield* writeTextFile(path.join(cwd, "bun.lock"), "lock v1\n");
        yield* git(cwd, ["add", ".gitignore", "package.json", "bun.lock"]);
        yield* git(cwd, ["commit", "-m", "add package manifest"]);
        yield* Effect.promise(() =>
          fs.mkdir(path.join(cwd, "node_modules/dep"), { recursive: true }),
        );
        yield* writeTextFile(path.join(cwd, "node_modules/dep/index.js"), "module.exports = 1;\n");
      });

    it.effect("releases the repository mutation guard when a seeded checkout is cancelled", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* commitPackageManifest(tmp);
        const core = yield* GitCore;
        const checkoutStarted = yield* Deferred.make<void>();
        const releaseCheckout = yield* Deferred.make<void>();
        const worktreePath = path.join(tmp, "cancelled-checkout");
        const creating = yield* createDetachedWorktreeForSetup(
          core,
          { cwd: tmp, ref: "HEAD", path: worktreePath, seedDependencies: true },
          (phase) =>
            phase === "worktree"
              ? Deferred.succeed(checkoutStarted, undefined).pipe(
                  Effect.andThen(Deferred.await(releaseCheckout)),
                )
              : Effect.void,
          () => Effect.die("Checkout did not complete"),
        ).pipe(Effect.forkChild);
        yield* Deferred.await(checkoutStarted);

        const stopping = yield* Fiber.interrupt(creating).pipe(Effect.forkChild);
        const interrupted = yield* Fiber.await(stopping).pipe(
          Effect.timeoutOption("1 second"),
          Effect.forkChild,
        );
        yield* TestClock.adjust("1 second");
        const result = yield* Fiber.join(interrupted);
        yield* Deferred.succeed(releaseCheckout, undefined);

        expect(Option.isSome(result)).toBe(true);
        expect(yield* core.withMutation(tmp, Effect.succeed("acquired"))).toBe("acquired");
        expect(existsSync(worktreePath)).toBe(false);
      }),
    );

    it.effect("seeds only when worktree include rules can be proven disjoint", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* commitPackageManifest(tmp);
        const core = yield* GitCore;
        const policies = [
          { pattern: "/deployment/local.env", shouldClone: true },
          { pattern: "/node_modules/dep/index.js", shouldClone: false },
          { pattern: "**/index.js", shouldClone: false },
        ];
        for (const [index, { pattern, shouldClone }] of policies.entries()) {
          const wtPath = path.join(tmp, `wt-policy-${index}`);
          yield* writeTextFile(path.join(tmp, ".worktreeinclude"), `${pattern}\n`);
          yield* git(tmp, ["add", ".worktreeinclude"]);
          yield* git(tmp, ["commit", "-m", "set worktree include policy"]);
          yield* core.createDetachedWorktree({ cwd: tmp, ref: "HEAD", path: wtPath });

          let started = 0;
          const result = yield* core.seedWorktreeDependencies({
            sourceCwd: tmp,
            worktreePath: wtPath,
            onCloneStart: Effect.sync(() => {
              started += 1;
            }),
          });

          expect(result).toEqual(
            shouldClone
              ? { kind: "cloned", cloned: 1, failed: 0 }
              : { kind: "skipped", reason: "worktree-inclusions" },
          );
          expect(started).toBe(shouldClone ? 1 : 0);
          expect(existsSync(path.join(wtPath, "node_modules/dep/index.js"))).toBe(shouldClone);
        }
      }),
    );

    it.effect("leaves a new worktree without dependencies until asked to seed it", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* commitPackageManifest(tmp);
        const wtPath = path.join(tmp, "wt-plain");

        yield* (yield* GitCore).createDetachedWorktree({ cwd: tmp, ref: "HEAD", path: wtPath });

        expect(existsSync(path.join(wtPath, "node_modules"))).toBe(false);
      }),
    );

    it.effect("clones node_modules and reports the start when the lockfile matches", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* commitPackageManifest(tmp);
        const wtPath = path.join(tmp, "wt-seeded");
        const core = yield* GitCore;
        yield* core.createDetachedWorktree({ cwd: tmp, ref: "HEAD", path: wtPath });
        let started = 0;

        const result = yield* core.seedWorktreeDependencies({
          sourceCwd: tmp,
          worktreePath: wtPath,
          onCloneStart: Effect.sync(() => {
            started += 1;
          }),
        });

        expect(result).toEqual({ kind: "cloned", cloned: 1, failed: 0 });
        expect(started).toBe(1);
        expect(yield* readTextFile(path.join(wtPath, "node_modules/dep/index.js"))).toBe(
          "module.exports = 1;\n",
        );
        expect(yield* git(wtPath, ["status", "--porcelain"])).toBe("");
      }),
    );

    it.effect("skips without reporting a start when the source lockfile has diverged", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* commitPackageManifest(tmp);
        yield* writeTextFile(path.join(tmp, "bun.lock"), "lock v2\n");
        const wtPath = path.join(tmp, "wt-unseeded");
        const core = yield* GitCore;
        yield* core.createDetachedWorktree({ cwd: tmp, ref: "HEAD", path: wtPath });
        let started = 0;

        const result = yield* core.seedWorktreeDependencies({
          sourceCwd: tmp,
          worktreePath: wtPath,
          onCloneStart: Effect.sync(() => {
            started += 1;
          }),
        });

        expect(result).toEqual({ kind: "skipped", reason: "lockfile-mismatch" });
        expect(started).toBe(0);
        expect(existsSync(path.join(wtPath, "node_modules"))).toBe(false);
      }),
    );
  });

  describe("fetchPullRequestBranch", () => {
    it.effect("fetches a GitHub pull request ref into a local branch without checkout", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(tmp);
        const remoteDir = yield* makeTmpDir("git-remote-");
        yield* git(remoteDir, ["init", "--bare"]);
        yield* git(tmp, ["remote", "add", "origin", remoteDir]);
        yield* git(tmp, ["push", "-u", "origin", initialBranch]);
        yield* git(tmp, ["checkout", "-b", "feature/pr-fetch"]);
        yield* writeTextFile(path.join(tmp, "pr-fetch.txt"), "fetch me\n");
        yield* git(tmp, ["add", "pr-fetch.txt"]);
        yield* git(tmp, ["commit", "-m", "Add PR fetch branch"]);
        yield* git(tmp, ["push", "-u", "origin", "feature/pr-fetch"]);
        yield* git(tmp, ["push", "origin", "HEAD:refs/pull/55/head"]);
        yield* git(tmp, ["checkout", initialBranch]);

        yield* (yield* GitCore).fetchPullRequestBranch({
          cwd: tmp,
          prNumber: 55,
          branch: "feature/pr-fetch",
        });

        const localBranches = yield* git(tmp, ["branch", "--list", "feature/pr-fetch"]);
        expect(localBranches).toContain("feature/pr-fetch");
        const currentBranch = yield* git(tmp, ["branch", "--show-current"]);
        expect(currentBranch).toBe(initialBranch);
      }),
    );
  });

  describe("fetchPullRequestCommit", () => {
    it.effect(
      "preserves the user PR FETCH_HEAD when a background status fetch finishes before resolve",
      () =>
        Effect.gen(function* () {
          const remote = yield* makeTmpDir();
          const source = yield* makeTmpDir();
          yield* git(remote, ["init", "--bare"]);
          const { initialBranch: rawBranch } = yield* initRepoWithCommit(source);
          const branch = rawBranch.trim();
          yield* git(source, ["remote", "add", "origin", remote]);
          yield* git(source, ["push", "-u", "origin", branch]);
          yield* git(source, ["checkout", "-b", "pr-fetch-head"]);
          yield* writeTextFile(path.join(source, "pr.txt"), "pull request change\n");
          yield* git(source, ["add", "pr.txt"]);
          yield* git(source, ["commit", "-m", "PR commit"]);
          const prOid = yield* git(source, ["rev-parse", "HEAD"]);
          yield* git(source, ["push", "origin", "HEAD:refs/pull/55/head"]);
          yield* git(source, ["checkout", branch]);
          const realCore = yield* GitCore;
          let backgroundCompleted = false;
          let backgroundArgs: ReadonlyArray<string> = [];
          let userArgs: ReadonlyArray<string> = [];
          const core: GitCoreShape = yield* makeIsolatedGitCore((input) =>
            Effect.gen(function* () {
              if (input.operation === "GitCore.fetchPullRequestCommit.resolve") {
                yield* core.status({ cwd: source });
                yield* Effect.promise(() =>
                  vi.waitFor(() => expect(backgroundCompleted).toBe(true), { timeout: 2000 }),
                );
              }
              if (input.operation === "GitCore.fetchPullRequestCommit") userArgs = input.args;
              const result = yield* realCore.execute(input);
              if (input.operation === "GitCore.fetchUpstreamRefForStatus") {
                backgroundArgs = input.args;
                backgroundCompleted = true;
              }
              return result;
            }),
          );
          const fetched = yield* core.withMutation(
            source,
            core.fetchPullRequestCommit({ cwd: source, prNumber: 55 }),
          );
          expect(fetched).toBe(prOid);
          expect(backgroundArgs).toContain("--no-write-fetch-head");
          expect(userArgs).not.toContain("--no-write-fetch-head");
        }),
    );

    it.effect("rejects a pull-request URL for a repository other than the fetch remote", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* git(tmp, ["remote", "add", "origin", "https://github.com/acme/current.git"]);

        const exit = yield* (yield* GitCore)
          .fetchPullRequestCommit({
            cwd: tmp,
            prNumber: 42,
            expectedRepositoryNameWithOwner: "acme/other",
          })
          .pipe(Effect.exit);

        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
          expect(String(exit.cause)).toContain(
            "Pull request URL targets acme/other, but remote origin targets acme/current.",
          );
        }
      }),
    );
  });

  describe("GitCore", () => {
    it.effect(
      "reuses an existing remote when the target URL only differs by a trailing slash after .git",
      () =>
        Effect.gen(function* () {
          const tmp = yield* makeTmpDir();
          yield* initRepoWithCommit(tmp);
          const core = yield* GitCore;

          yield* git(tmp, ["remote", "add", "origin", "git@github.com:example-org/synara.git"]);

          const remoteName = yield* core.ensureRemote({
            cwd: tmp,
            preferredName: "origin",
            url: "git@github.com:example-org/synara.git/",
          });

          expect(remoteName).toBe("origin");
          expect((yield* git(tmp, ["remote"])).split("\n").filter(Boolean)).toEqual(["origin"]);
        }),
    );

    it.effect("reads branch identity without requiring full status details", () =>
      Effect.gen(function* () {
        const remote = yield* makeTmpDir();
        const tmp = yield* makeTmpDir();
        const nonRepo = yield* makeTmpDir();
        yield* git(remote, ["init", "--bare"]);
        yield* initRepoWithCommit(tmp);
        yield* git(tmp, ["remote", "add", "origin", remote]);
        yield* git(tmp, ["checkout", "-b", "feature/branch-context"]);
        yield* git(tmp, ["push", "-u", "origin", "feature/branch-context"]);
        const core = yield* GitCore;

        expect(yield* core.readBranchContext(tmp)).toEqual({
          isRepo: true,
          branch: "feature/branch-context",
          upstreamRef: "origin/feature/branch-context",
        });

        yield* git(tmp, ["checkout", "--detach"]);
        expect(yield* core.readBranchContext(tmp)).toEqual({
          isRepo: true,
          branch: null,
          upstreamRef: null,
        });
        expect(yield* core.readBranchContext(nonRepo)).toEqual({
          isRepo: false,
          branch: null,
          upstreamRef: null,
        });
      }),
    );

    it.effect("preserves adversarial filenames in status details", () =>
      Effect.gen(function* () {
        if (process.platform === "win32") return;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const fileName = "line\nbreak\tname.txt";
        yield* writeTextFile(path.join(tmp, fileName), "before\n");
        yield* git(tmp, ["add", "--", fileName]);
        yield* git(tmp, ["commit", "-m", "add adversarial filename"]);
        yield* writeTextFile(path.join(tmp, fileName), "after\nsecond\n");

        const details = yield* (yield* GitCore).statusDetails(tmp);

        expect(details.workingTree.files).toEqual([
          { path: fileName, insertions: 2, deletions: 1 },
        ]);
      }),
    );

    it.effect("does not resolve upstream before rejecting non-repository directories", () =>
      Effect.gen(function* () {
        const operations: string[] = [];
        const core = yield* makeIsolatedGitCore((input) =>
          Effect.sync(() => {
            operations.push(input.operation);
            if (input.operation === "GitCore.statusDetails.isInsideWorkTree") {
              return {
                code: 128,
                stdout: "",
                stderr: "fatal: not a git repository",
              };
            }
            throw new Error(`Unexpected git command: ${input.operation}`);
          }),
        );

        const details = yield* core.statusDetails("C:\\Users\\Windows");

        expect(details.isRepo).toBe(false);
        expect(operations).toEqual(["GitCore.statusDetails.isInsideWorkTree"]);
      }),
    );

    it.effect("preserves failures from the repository precheck", () =>
      Effect.gen(function* () {
        const precheckError = new GitCommandError({
          operation: "GitCore.statusDetails.isInsideWorkTree",
          command: "git rev-parse --is-inside-work-tree",
          cwd: "C:\\repo",
          detail: "git rev-parse --is-inside-work-tree timed out.",
        });
        const core = yield* makeIsolatedGitCore(() => Effect.fail(precheckError));

        const result = yield* Effect.result(core.statusDetails("C:\\repo"));

        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          expect(result.failure).toMatchObject({
            _tag: "GitCommandError",
            operation: precheckError.operation,
            detail: precheckError.detail,
          });
        }
      }),
    );

    it.effect("rejects unrelated nonzero repository precheck results", () =>
      Effect.gen(function* () {
        const core = yield* makeIsolatedGitCore(() =>
          Effect.succeed({
            code: 128,
            stdout: "",
            stderr: "fatal: detected dubious ownership in repository at 'C:\\repo'",
          }),
        );

        const result = yield* Effect.result(core.statusDetails("C:\\repo"));

        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          expect(result.failure).toMatchObject({
            _tag: "GitCommandError",
            operation: "GitCore.statusDetails.isInsideWorkTree",
            detail: "fatal: detected dubious ownership in repository at 'C:\\repo'",
          });
        }
      }),
    );

    const localizedNotARepository: GitCoreShape["execute"] = (input) =>
      Effect.succeed({
        code: 128,
        stdout: "",
        stderr:
          input.env?.LC_ALL === "C"
            ? "fatal: not a git repository (or any of the parent directories): .git"
            : "fatal: kein Git-Repository (oder irgendein Elternverzeichnis): .git",
      });

    it.effect("probes the status repository check with Git's messages in English", () =>
      Effect.gen(function* () {
        const core = yield* makeIsolatedGitCore(localizedNotARepository);

        const details = yield* core.statusDetails("/plain");

        expect(details.isRepo).toBe(false);
      }),
    );

    it.effect("lists branches of a plain folder with Git's messages in English", () =>
      Effect.gen(function* () {
        const core = yield* makeIsolatedGitCore(localizedNotARepository);

        const result = yield* core.listBranches({ cwd: "/plain" });

        expect(result).toEqual({ branches: [], isRepo: false, hasOriginRemote: false });
      }),
    );

    it.effect("keeps missing repository directories on the non-repository fallback", () =>
      Effect.gen(function* () {
        const core = yield* makeIsolatedGitCore(() =>
          Effect.fail(
            new GitCommandError({
              operation: "GitCore.statusDetails.isInsideWorkTree",
              command: "git rev-parse --is-inside-work-tree",
              cwd: "C:\\missing",
              detail: "ENOENT: no such file or directory",
            }),
          ),
        );

        const details = yield* core.statusDetails("C:\\missing");

        expect(details.isRepo).toBe(false);
      }),
    );

    it.effect("reports the tracked branch name without the remote prefix", () =>
      Effect.gen(function* () {
        const remote = yield* makeTmpDir();
        const tmp = yield* makeTmpDir();
        const remoteName = "my-org/upstream";
        const branchName = "feature/status-upstream";

        yield* git(remote, ["init", "--bare"]);
        yield* initRepoWithCommit(tmp);
        yield* git(tmp, ["remote", "add", remoteName, remote]);
        yield* git(tmp, ["checkout", "-b", branchName]);
        yield* git(tmp, ["push", "-u", remoteName, branchName]);

        const details = yield* (yield* GitCore).statusDetails(tmp);
        expect(details.upstreamRef).toBe(`${remoteName}/${branchName}`);
        expect(details.upstreamBranch).toBe(branchName);
      }),
    );

    it.effect("counts untracked text files in working tree totals", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;

        yield* writeTextFile(path.join(tmp, "README.md"), "updated\n");
        yield* writeTextFile(path.join(tmp, "new-file.ts"), "alpha\nbeta\n");

        const details = yield* core.statusDetails(tmp);
        expect(details.workingTree.insertions).toBe(3);
        expect(details.workingTree.deletions).toBe(1);
        expect(details.workingTree.files).toEqual([
          { path: "new-file.ts", insertions: 2, deletions: 0 },
          { path: "README.md", insertions: 1, deletions: 1 },
        ]);
      }),
    );

    it.effect("uses rename-aware totals when deleted files move into untracked directories", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;
        const fileSystem = yield* FileSystem.FileSystem;

        const originalDir = path.join(tmp, "Views", "Turn");
        const movedDir = path.join(tmp, "Views", "Turn", "Core");
        const originalPath = path.join(originalDir, "TurnView.swift");
        const movedPath = path.join(movedDir, "TurnView.swift");
        const originalContents = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`).join(
          "\n",
        );

        yield* fileSystem.makeDirectory(originalDir, { recursive: true });
        yield* writeTextFile(originalPath, `${originalContents}\n`);
        yield* git(tmp, ["add", "."]);
        yield* git(tmp, ["commit", "-m", "add turn view"]);

        yield* fileSystem.makeDirectory(movedDir, { recursive: true });
        yield* fileSystem.rename(originalPath, movedPath);
        yield* writeTextFile(movedPath, `${originalContents}\nnew helper line\n`);

        const details = yield* core.statusDetails(tmp);
        expect(details.workingTree.insertions).toBe(1);
        expect(details.workingTree.deletions).toBe(0);
        expect(details.workingTree.files).toEqual([
          { path: "Views/Turn/Core/TurnView.swift", insertions: 1, deletions: 0 },
        ]);
      }),
    );

    it.effect("reads first-commit working tree patches including unstaged edits", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithoutCommit(tmp);
        const core = yield* GitCore;

        yield* writeTextFile(path.join(tmp, "draft.txt"), "alpha\n");
        yield* git(tmp, ["add", "draft.txt"]);
        yield* writeTextFile(path.join(tmp, "draft.txt"), "alpha\nbeta\n");

        const patch = (yield* core.readWorkingTreePatch(tmp)).patch;
        expect(patch).toContain("diff --git a/draft.txt b/draft.txt");
        expect(patch).toContain("@@ -0,0 +1,2 @@");
        expect(patch).toContain("+alpha");
        expect(patch).toContain("+beta");
      }),
    );

    it.effect("preserves trailing spaces and exact untracked paths in working tree patches", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;

        yield* writeTextFile(path.join(tmp, "README.md"), "keep\nlast line  ");
        yield* writeTextFile(path.join(tmp, " spaced file.txt "), "hello\n");

        const patch = (yield* core.readWorkingTreePatch(tmp)).patch;
        expect(patch).toContain("+last line  ");
        expect(patch).toContain("diff --git a/ spaced file.txt  b/ spaced file.txt ");
      }),
    );

    it.effect("reads branch as the aggregate diff while preserving focused scopes", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;
        const fileSystem = yield* FileSystem.FileSystem;

        yield* core.createBranch({ cwd: tmp, branch: "feature/diff-scopes" });
        yield* core.checkoutBranch({ cwd: tmp, branch: "feature/diff-scopes" });
        yield* writeTextFile(path.join(tmp, "branch.txt"), "branch change\n");
        yield* git(tmp, ["add", "branch.txt"]);
        yield* git(tmp, ["commit", "-m", "branch change"]);

        yield* writeTextFile(path.join(tmp, "staged.txt"), "staged change\n");
        yield* git(tmp, ["add", "staged.txt"]);
        yield* writeTextFile(path.join(tmp, "README.md"), "# test\nunstaged change\n");
        yield* writeTextFile(path.join(tmp, "untracked.txt"), "untracked change\n");
        yield* fileSystem.writeFile(path.join(tmp, "untracked.bin"), new Uint8Array([0, 1, 2, 3]));

        const branchPatch = (yield* core.readBranchPatch(tmp)).patch;
        expect(branchPatch).toContain("diff --git a/branch.txt b/branch.txt");
        expect(branchPatch).toContain("diff --git a/staged.txt b/staged.txt");
        expect(branchPatch).toContain("diff --git a/README.md b/README.md");
        expect(branchPatch).toContain("diff --git a/untracked.txt b/untracked.txt");

        const stagedPatch = (yield* core.readStagedPatch(tmp)).patch;
        expect(stagedPatch).toContain("diff --git a/staged.txt b/staged.txt");
        expect(stagedPatch).not.toContain("README.md");
        expect(stagedPatch).not.toContain("untracked.txt");

        const unstagedPatch = (yield* core.readUnstagedPatch(tmp)).patch;
        expect(unstagedPatch).toContain("diff --git a/README.md b/README.md");
        expect(unstagedPatch).toContain("diff --git a/untracked.txt b/untracked.txt");
        expect(unstagedPatch).not.toContain("staged.txt");

        const workingTreePatch = (yield* core.readWorkingTreePatch(tmp)).patch;
        expect(workingTreePatch).toContain("diff --git a/staged.txt b/staged.txt");
        expect(workingTreePatch).toContain("+staged change");
        expect(workingTreePatch).toContain("+unstaged change");
        expect(workingTreePatch).toContain("+untracked change");
        expect(workingTreePatch).toContain("diff --git a/untracked.bin b/untracked.bin");
        expect(workingTreePatch).not.toContain("branch.txt");

        const scopeTotals = [
          ["branch", { additions: 4, deletions: 0, fileCount: 5 }],
          ["staged", { additions: 1, deletions: 0, fileCount: 1 }],
          ["unstaged", { additions: 2, deletions: 0, fileCount: 3 }],
          ["workingTree", { additions: 3, deletions: 0, fileCount: 4 }],
        ] as const;
        for (const [scope, expected] of scopeTotals) {
          expect(yield* core.readDiffStats(tmp, scope)).toEqual(expected);
        }
      }),
    );

    it.effect("surfaces tracked numstat failures", () =>
      Effect.gen(function* () {
        const core = yield* makeIsolatedGitCore(() =>
          Effect.succeed({
            code: 128,
            stdout: "",
            stderr: "fatal: bad object",
          }),
        );

        const result = yield* Effect.result(core.readDiffStats("/repo", "staged"));

        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          expect(result.failure).toMatchObject({
            _tag: "GitCommandError",
            operation: "GitCore.readDiffStats.tracked",
            detail: "fatal: bad object",
          });
        }
      }),
    );

    for (const useGitFallback of [false, true]) {
      it.effect(
        `surfaces untracked numstat read failures (${useGitFallback ? "Git fallback" : "fast path"})`,
        () =>
          Effect.gen(function* () {
            const realCore = yield* GitCore;
            const tmp = yield* makeTmpDir();
            yield* initRepoWithCommit(tmp);
            if (useGitFallback) yield* git(tmp, ["config", "core.bigFileThreshold", "1024"]);
            yield* Effect.promise(() => fs.mkdir(path.join(tmp, "not-a-file")));
            const core = yield* makeIsolatedGitCore((input) =>
              input.operation.endsWith(".untrackedFiles")
                ? Effect.succeed({ code: 0, stdout: "not-a-file\0", stderr: "" })
                : realCore.execute(input),
            );

            const result = yield* Effect.result(core.readDiffStats(tmp, "unstaged"));

            expect(result._tag).toBe("Failure");
            if (result._tag === "Failure") {
              expect(result.failure).toMatchObject({
                _tag: "GitCommandError",
                operation: "GitCore.readDiffStats.untrackedNumstat",
              });
              expect(result.failure.detail).toContain("not-a-file");
            }
          }),
      );
    }

    for (const nested of ["cloned repository", "linked worktree"] as const) {
      it.effect(`leaves an untracked ${nested} out of working tree diffs`, () =>
        Effect.gen(function* () {
          const core = yield* GitCore;
          const tmp = yield* makeTmpDir();
          yield* initRepoWithCommit(tmp);
          let nestedPath: string;
          if (nested === "cloned repository") {
            const upstream = yield* makeTmpDir();
            yield* initRepoWithCommit(upstream);
            yield* git(tmp, ["clone", upstream, "vendor/lib"]);
            nestedPath = "vendor/lib/";
          } else {
            yield* git(tmp, ["worktree", "add", "-b", "feature", "worktrees/feature"]);
            nestedPath = "worktrees/feature/";
          }
          yield* writeTextFile(path.join(tmp, "README.md"), "# test\nchanged\n");
          yield* Effect.promise(() => fs.mkdir(path.join(tmp, "docs")));
          yield* writeTextFile(path.join(tmp, "docs", "new.txt"), "a\nb\n");
          const untracked = yield* git(tmp, ["ls-files", "--others", "--exclude-standard"]);
          expect(untracked.split("\n")).toContain(nestedPath);

          for (const scope of ["workingTree", "unstaged"] as const) {
            expect(yield* core.readDiffStats(tmp, scope)).toEqual({
              additions: 3,
              deletions: 0,
              fileCount: 2,
            });
          }
          expect(yield* core.readDiffStats(tmp, "ref", "HEAD")).toEqual({
            additions: 3,
            deletions: 0,
            fileCount: 2,
          });
          const patches = [
            (yield* core.readWorkingTreePatch(tmp)).patch,
            (yield* core.readUnstagedPatch(tmp)).patch,
            (yield* core.readRefPatch(tmp, "HEAD")).patch,
          ];
          for (const patch of patches) {
            expect(patch).toContain("diff --git a/README.md b/README.md");
            expect(patch).toContain("+changed");
            expect(patch).toContain("diff --git a/docs/new.txt b/docs/new.txt");
            expect(patch).not.toContain(nestedPath);
          }
        }),
      );
    }

    it.effect("counts untracked numstats in-process with Git's numstat semantics", () =>
      Effect.gen(function* () {
        const realCore = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const fileSystem = yield* FileSystem.FileSystem;
        yield* writeTextFile(path.join(tmp, "text.txt"), "one\ntwo\nthree\n");
        yield* writeTextFile(path.join(tmp, "no-trailing-newline.txt"), "one\ntwo");
        yield* writeTextFile(path.join(tmp, "empty.txt"), "");
        yield* fileSystem.writeFile(path.join(tmp, "binary.bin"), new Uint8Array([1, 0, 2, 10]));
        const lateNul = new Uint8Array(9000).fill(97);
        lateNul[8500] = 0;
        lateNul[8999] = 10;
        yield* fileSystem.writeFile(path.join(tmp, "late-nul.txt"), lateNul);
        yield* writeTextFile(path.join(tmp, "locked.lock"), "a\nb\n");
        yield* fileSystem.writeFile(
          path.join(tmp, "forced-text.txt"),
          new Uint8Array([97, 0, 10, 98, 10]),
        );
        yield* fileSystem.writeFile(path.join(tmp, "driver-text.txt"), new Uint8Array([97, 0, 10]));
        yield* writeTextFile(path.join(tmp, "driver-binary.txt"), "a\nb\n");
        yield* writeTextFile(
          path.join(tmp, ".gitattributes"),
          "*.lock -diff\nforced-text.txt diff\ndriver-text.txt diff=customtext\ndriver-binary.txt diff=custombinary\n",
        );
        yield* git(tmp, ["config", "diff.customtext.binary", "false"]);
        yield* git(tmp, ["config", "diff.custombinary.binary", "true"]);
        yield* git(tmp, ["add", ".gitattributes"]);
        yield* git(tmp, ["commit", "-m", "attributes"]);
        yield* Effect.promise(() => fs.symlink("text.txt", path.join(tmp, "link")));
        yield* writeTextFile(path.join(tmp, "vanished.txt"), "gone\n");

        const commands: string[][] = [];
        const core = yield* makeIsolatedGitCore((input) => {
          commands.push([...input.args]);
          return realCore
            .execute(input)
            .pipe(
              Effect.tap(() =>
                input.operation.endsWith(".untrackedFiles")
                  ? Effect.promise(() => fs.rm(path.join(tmp, "vanished.txt")))
                  : Effect.void,
              ),
            );
        });

        const expected = new Map([
          ["binary.bin", "-\t-"],
          ["empty.txt", "0\t0"],
          ["forced-text.txt", "2\t0"],
          ["driver-text.txt", "1\t0"],
          ["driver-binary.txt", "-\t-"],
          ["late-nul.txt", "1\t0"],
          ["link", "1\t0"],
          ["locked.lock", "-\t-"],
          ["no-trailing-newline.txt", "2\t0"],
          ["text.txt", "3\t0"],
        ]);
        for (const [filePath, counts] of expected) {
          const gitOutput = yield* realCore.execute({
            operation: "test.noIndexNumstat",
            cwd: tmp,
            args: ["diff", "--no-index", "--numstat", "-z", "--", "/dev/null", filePath],
            allowNonZeroExit: true,
          });
          expect(gitOutput.stdout).toBe(`${counts}\t\0/dev/null\0${filePath}\0`);
        }
        commands.length = 0;

        expect(yield* core.readDiffStats(tmp, "unstaged")).toEqual({
          additions: 0 + 1 + 1 + 2 + 3 + 2 + 1,
          deletions: 0,
          fileCount: expected.size,
        });
        expect(
          commands.filter((args) => args.includes("--no-index")).map((args) => args.at(-1)),
        ).toEqual(["driver-binary.txt", "driver-text.txt", "forced-text.txt", "locked.lock"]);
        expect(commands.filter((args) => args[0] === "check-attr")).toHaveLength(1);
      }),
    );

    for (const fallback of ["attribute", "threshold"] as const) {
      it.effect(`skips a vanished untracked file during the ${fallback} Git fallback`, () =>
        Effect.gen(function* () {
          const realCore = yield* GitCore;
          const tmp = yield* makeTmpDir();
          yield* initRepoWithCommit(tmp);
          if (fallback === "attribute") {
            yield* writeTextFile(path.join(tmp, ".gitattributes"), "vanished.txt diff\n");
            yield* git(tmp, ["add", ".gitattributes"]);
            yield* git(tmp, ["commit", "-m", "attributes"]);
          } else {
            yield* git(tmp, ["config", "core.bigFileThreshold", "1024"]);
          }
          yield* writeTextFile(path.join(tmp, "vanished.txt"), "gone\n");
          const core = yield* makeIsolatedGitCore((input) => {
            if (input.operation.endsWith(".untrackedNumstat")) {
              return Effect.promise(() => fs.rm(path.join(tmp, "vanished.txt"))).pipe(
                Effect.andThen(realCore.execute(input)),
              );
            }
            return realCore.execute(input);
          });
          expect(yield* core.readDiffStats(tmp, "unstaged")).toEqual({
            additions: 0,
            deletions: 0,
            fileCount: 0,
          });
        }),
      );
    }

    it.effect("honors a configured Git large-file threshold for untracked totals", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* git(tmp, ["config", "core.bigFileThreshold", "1"]);
        yield* writeTextFile(path.join(tmp, "large.txt"), "one\ntwo\n");
        const raw = yield* core.execute({
          operation: "test.noIndexNumstat",
          cwd: tmp,
          args: ["diff", "--no-index", "--numstat", "--", "/dev/null", "large.txt"],
          allowNonZeroExit: true,
        });
        expect(raw.stdout).toBe("-\t-\t/dev/null => large.txt\n");
        expect(yield* core.readDiffStats(tmp, "unstaged")).toEqual({
          additions: 0,
          deletions: 0,
          fileCount: 1,
        });
      }),
    );

    it.effect("truncates large untracked additions and still reads the committed ref patch", () =>
      Effect.gen(function* () {
        const core = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const baseSha = yield* git(tmp, ["rev-parse", "HEAD"]);
        const contents = "0123456789abcdef".repeat(75_000) + "\n";
        yield* writeTextFile(path.join(tmp, "large.txt"), contents);

        const unstaged = yield* core.readUnstagedPatch(tmp);
        expect(unstaged.truncated).toBe(true);
        expect(Buffer.byteLength(unstaged.patch, "utf8")).toBeLessThanOrEqual(1_000_000);

        yield* git(tmp, ["add", "large.txt"]);
        yield* git(tmp, ["commit", "-m", "add large tracked text"]);
        const indexBefore = yield* Effect.promise(() => fs.readFile(path.join(tmp, ".git/index")));
        const result = yield* core.readRefPatch(tmp, baseSha);
        expect(result.truncated).toBe(false);
        expect(result.patch).toContain("new file mode 100644");
        expect(result.patch).toContain(`+${contents}`);
        const indexAfter = yield* Effect.promise(() => fs.readFile(path.join(tmp, ".git/index")));
        expect(indexAfter).toEqual(indexBefore);
      }),
    );

    it.effect("keeps reference addition patch capture finite by truncating overflow", () =>
      Effect.gen(function* () {
        const realCore = yield* GitCore;
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const baseSha = yield* git(tmp, ["rev-parse", "HEAD"]);
        yield* writeTextFile(path.join(tmp, "addition.txt"), "bounded patch\n".repeat(50));
        yield* git(tmp, ["add", "addition.txt"]);
        yield* git(tmp, ["commit", "-m", "add text"]);
        let requestedLimit: number | undefined;
        let requestedMode: string | undefined;
        const core = yield* makeIsolatedGitCore((input) => {
          if (input.operation === "GitCore.readRefPatch.untrackedPatch") {
            requestedLimit = input.maxOutputBytes;
            requestedMode = input.outputMode;
            return realCore.execute({ ...input, maxOutputBytes: 128 });
          }
          return realCore.execute(input);
        });
        const result = yield* core.readRefPatch(tmp, baseSha);
        expect(requestedLimit).toBe(10_000_000);
        expect(requestedMode).toBe("truncate");
        expect(result.truncated).toBe(true);
        expect(result.patch.length).toBeLessThan(1_000_000);
      }),
    );

    it.effect("reads the working tree as a patch against an older commit", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;

        const baseSha = yield* git(tmp, ["rev-parse", "HEAD"]);

        yield* writeTextFile(path.join(tmp, "committed.txt"), "committed change\n");
        yield* git(tmp, ["add", "committed.txt"]);
        yield* git(tmp, ["commit", "-m", "committed change"]);

        yield* writeTextFile(path.join(tmp, "staged.txt"), "staged change\n");
        yield* git(tmp, ["add", "staged.txt"]);
        yield* writeTextFile(path.join(tmp, "README.md"), "# test\nunstaged change\n");
        yield* writeTextFile(path.join(tmp, "untracked.txt"), "untracked change\n");

        const refPatch = (yield* core.readRefPatch(tmp, baseSha)).patch;
        expect(refPatch).toContain("diff --git a/committed.txt b/committed.txt");
        expect(refPatch).toContain("diff --git a/staged.txt b/staged.txt");
        expect(refPatch).toContain("diff --git a/README.md b/README.md");
        expect(refPatch).toContain("diff --git a/untracked.txt b/untracked.txt");

        const headPatch = (yield* core.readRefPatch(tmp, "HEAD")).patch;
        expect(headPatch).not.toContain("diff --git a/committed.txt b/committed.txt");
        expect(headPatch).toContain("diff --git a/staged.txt b/staged.txt");
        expect(headPatch).toContain("diff --git a/untracked.txt b/untracked.txt");
      }),
    );

    it.effect("shows a ref-tracked path recreated untracked as one modification", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;
        yield* writeTextFile(path.join(tmp, "x.txt"), "one\n");
        yield* git(tmp, ["add", "x.txt"]);
        yield* git(tmp, ["commit", "-m", "add x"]);
        const baseSha = yield* git(tmp, ["rev-parse", "HEAD"]);
        yield* git(tmp, ["rm", "-q", "x.txt"]);
        yield* writeTextFile(path.join(tmp, "x.txt"), "two\nthree\n");

        const refPatch = (yield* core.readRefPatch(tmp, baseSha)).patch;
        expect(refPatch.match(/^diff --git a\/x\.txt b\/x\.txt$/gm)).toHaveLength(1);
        expect(refPatch).not.toContain("deleted file mode");
        expect(refPatch).toContain("-one");
        expect(refPatch).toContain("+two");
        expect(refPatch).not.toContain("synara-ref-blob-");

        const stats = yield* core.readDiffStats(tmp, "ref", baseSha);
        expect(stats).toEqual({ additions: 2, deletions: 1, fileCount: 1 });
      }),
    );

    it.effect("drops a ref-tracked path recreated untracked with identical contents", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;
        yield* writeTextFile(path.join(tmp, "x.txt"), "one\n");
        yield* git(tmp, ["add", "x.txt"]);
        yield* git(tmp, ["commit", "-m", "add x"]);
        const baseSha = yield* git(tmp, ["rev-parse", "HEAD"]);
        yield* git(tmp, ["rm", "-q", "x.txt"]);
        yield* writeTextFile(path.join(tmp, "x.txt"), "one\n");

        const refPatch = (yield* core.readRefPatch(tmp, baseSha)).patch;
        expect(refPatch).not.toContain("x.txt");

        const stats = yield* core.readDiffStats(tmp, "ref", baseSha);
        expect(stats).toEqual({ additions: 0, deletions: 0, fileCount: 0 });
      }),
    );

    it.effect("keeps a tracked but ignored addition in ref diffs", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;
        yield* writeTextFile(path.join(tmp, ".gitignore"), "built.js\n");
        yield* git(tmp, ["add", ".gitignore"]);
        yield* git(tmp, ["commit", "-m", "ignore build output"]);
        const baseSha = yield* git(tmp, ["rev-parse", "HEAD"]);
        yield* writeTextFile(path.join(tmp, "built.js"), "built\n");
        yield* git(tmp, ["add", "-f", "built.js"]);

        const refPatch = (yield* core.readRefPatch(tmp, baseSha)).patch;
        expect(refPatch).toContain("diff --git a/built.js b/built.js");

        const stats = yield* core.readDiffStats(tmp, "ref", baseSha);
        expect(stats).toEqual({ additions: 1, deletions: 0, fileCount: 1 });
      }),
    );

    it.effect("fails with a clear error when the compare ref does not resolve", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;

        const exit = yield* core.readRefPatch(tmp, "does/not/exist").pipe(Effect.exit);

        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
          const rendered = String(exit.cause);
          expect(rendered).toContain("GitCore.readRefPatch.verifyRef");
          expect(rendered).toContain("does/not/exist");
        }
      }),
    );

    it.effect("lists recent commits newest first and tolerates an empty repository", () =>
      Effect.gen(function* () {
        const empty = yield* makeTmpDir();
        yield* initRepoWithoutCommit(empty);
        const core = yield* GitCore;
        expect((yield* core.listRecentCommits({ cwd: empty, limit: 5 })).commits).toEqual([]);

        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, "second.txt"), "second\n");
        yield* git(tmp, ["add", "second.txt"]);
        yield* git(tmp, ["commit", "-m", "second commit"]);

        const result = yield* core.listRecentCommits({ cwd: tmp, limit: 5 });
        expect(result.commits).toHaveLength(2);
        expect(result.commits[0]?.subject).toBe("second commit");
        expect(result.commits[1]?.subject).toBe("initial commit");
        expect(result.commits[0]?.sha).toMatch(/^[0-9a-f]{40}$/);
        expect(result.commits[0]?.sha.startsWith(result.commits[0].shortSha)).toBe(true);
        expect(result.commits[0]?.committedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);

        const limited = yield* core.listRecentCommits({ cwd: tmp, limit: 1 });
        expect(limited.commits).toHaveLength(1);
        expect(limited.commits[0]?.subject).toBe("second commit");
      }),
    );

    it.effect("computes ahead count against base branch when no upstream is configured", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;

        yield* core.createBranch({ cwd: tmp, branch: "feature/no-upstream-ahead" });
        yield* core.checkoutBranch({ cwd: tmp, branch: "feature/no-upstream-ahead" });
        yield* writeTextFile(path.join(tmp, "feature.txt"), "ahead of base\n");
        yield* git(tmp, ["add", "feature.txt"]);
        yield* git(tmp, ["commit", "-m", "feature commit"]);

        const details = yield* core.statusDetails(tmp);
        expect(details.branch).toBe("feature/no-upstream-ahead");
        expect(details.hasUpstream).toBe(false);
        expect(details.aheadCount).toBe(1);
        expect(details.behindCount).toBe(0);
      }),
    );

    for (const { label, remoteName, mergeBaseConfig } of [
      {
        label: "origin/default when local default branch is missing",
        remoteName: "origin",
        mergeBaseConfig: false,
      },
      {
        label: "a non-origin remote-prefixed gh-merge-base candidate",
        remoteName: "fork-seed",
        mergeBaseConfig: true,
      },
    ]) {
      it.effect(`computes ahead count against ${label}`, () =>
        Effect.gen(function* () {
          const remote = yield* makeTmpDir();
          const source = yield* makeTmpDir();
          yield* git(remote, ["init", "--bare"]);

          yield* initRepoWithCommit(source);
          const initialBranch = yield* currentBranchName(source);
          yield* git(source, ["remote", "add", remoteName, remote]);
          yield* git(source, ["push", "-u", remoteName, initialBranch]);
          yield* git(source, ["checkout", "-b", "feature/remote-base-only"]);
          if (mergeBaseConfig) {
            yield* git(source, [
              "config",
              "branch.feature/remote-base-only.gh-merge-base",
              `${remoteName}/${initialBranch}`,
            ]);
          }
          yield* writeTextFile(
            path.join(source, "feature.txt"),
            `ahead of ${remoteName}/${initialBranch}\n`,
          );
          yield* git(source, ["add", "feature.txt"]);
          yield* git(source, ["commit", "-m", "feature commit"]);
          yield* git(source, ["branch", "-D", initialBranch]);

          const details = yield* (yield* GitCore).statusDetails(source);
          expect(details.branch).toBe("feature/remote-base-only");
          expect(details.hasUpstream).toBe(false);
          expect(details.aheadCount).toBe(1);
          expect(details.behindCount).toBe(0);
        }),
      );
    }

    it.effect("skips push when no upstream is configured and branch is not ahead of base", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;

        yield* core.createBranch({ cwd: tmp, branch: "feature/no-upstream-no-ahead" });
        yield* core.checkoutBranch({ cwd: tmp, branch: "feature/no-upstream-no-ahead" });

        const pushed = yield* core.pushCurrentBranch(tmp, null);
        expect(pushed.status).toBe("skipped_up_to_date");
        expect(pushed.branch).toBe("feature/no-upstream-no-ahead");
        expect(pushed.setUpstream).toBeUndefined();
      }),
    );

    for (const { label, initialBranch, remoteName, feature } of [
      {
        label: "no comparable base branch exists",
        initialBranch: "trunk",
        remoteName: "origin",
        feature: "feature/no-base",
      },
      {
        label: "the only configured remote is not origin",
        initialBranch: "main",
        remoteName: "fork",
        feature: "feature/fork-only",
      },
    ]) {
      it.effect(`pushes with upstream setup when ${label}`, () =>
        Effect.gen(function* () {
          const tmp = yield* makeTmpDir();
          const remote = yield* makeTmpDir();
          yield* git(tmp, ["init", `--initial-branch=${initialBranch}`]);
          yield* git(tmp, ["config", "user.email", "test@test.com"]);
          yield* git(tmp, ["config", "user.name", "Test"]);
          yield* writeTextFile(path.join(tmp, "README.md"), "hello\n");
          yield* git(tmp, ["add", "README.md"]);
          yield* git(tmp, ["commit", "-m", "initial"]);
          yield* git(remote, ["init", "--bare"]);
          yield* git(tmp, ["remote", "add", remoteName, remote]);
          yield* git(tmp, ["checkout", "-b", feature]);

          const pushed = yield* (yield* GitCore).pushCurrentBranch(tmp, null);
          expect(pushed.status).toBe("pushed");
          expect(pushed.setUpstream).toBe(true);
          expect(pushed.upstreamBranch).toBe(`${remoteName}/${feature}`);
          expect(yield* git(tmp, ["rev-parse", "--abbrev-ref", "@{upstream}"])).toBe(
            `${remoteName}/${feature}`,
          );
        }),
      );
    }

    it.effect(
      "pushes with upstream setup when comparable base exists but remote branch is missing",
      () =>
        Effect.gen(function* () {
          const tmp = yield* makeTmpDir();
          const remote = yield* makeTmpDir();
          yield* git(remote, ["init", "--bare"]);

          yield* initRepoWithCommit(tmp);
          const initialBranch = yield* currentBranchName(tmp);
          yield* git(tmp, ["remote", "add", "origin", remote]);
          yield* git(tmp, ["push", "-u", "origin", initialBranch]);

          yield* writeTextFile(path.join(tmp, "default-ahead.txt"), "ahead on default\n");
          yield* git(tmp, ["add", "default-ahead.txt"]);
          yield* git(tmp, ["commit", "-m", "default ahead"]);

          const featureBranch = "feature/publish-no-upstream";
          yield* git(tmp, ["checkout", "-b", featureBranch]);

          const core = yield* GitCore;
          const pushed = yield* core.pushCurrentBranch(tmp, null);
          expect(pushed.status).toBe("pushed");
          expect(pushed.setUpstream).toBe(true);
          expect(pushed.upstreamBranch).toBe(`origin/${featureBranch}`);
          expect(yield* git(tmp, ["rev-parse", "--abbrev-ref", "@{upstream}"])).toBe(
            `origin/${featureBranch}`,
          );
          expect(yield* git(tmp, ["ls-remote", "--heads", "origin", featureBranch])).toContain(
            featureBranch,
          );
        }),
    );

    it.effect("prefers branch pushRemote over origin when setting upstream", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const origin = yield* makeTmpDir();
        const fork = yield* makeTmpDir();
        yield* git(origin, ["init", "--bare"]);
        yield* git(fork, ["init", "--bare"]);

        yield* initRepoWithCommit(tmp);
        const initialBranch = yield* currentBranchName(tmp);
        yield* git(tmp, ["remote", "add", "origin", origin]);
        yield* git(tmp, ["remote", "add", "fork", fork]);
        yield* git(tmp, ["push", "-u", "origin", initialBranch]);

        const featureBranch = "feature/push-remote";
        yield* git(tmp, ["checkout", "-b", featureBranch]);
        yield* git(tmp, ["config", `branch.${featureBranch}.pushRemote`, "fork"]);
        yield* writeTextFile(path.join(tmp, "feature.txt"), "push to fork\n");
        yield* git(tmp, ["add", "feature.txt"]);
        yield* git(tmp, ["commit", "-m", "feature commit"]);

        const core = yield* GitCore;
        const pushed = yield* core.pushCurrentBranch(tmp, null);
        expect(pushed.status).toBe("pushed");
        expect(pushed.setUpstream).toBe(true);
        expect(pushed.upstreamBranch).toBe(`fork/${featureBranch}`);
        expect(yield* git(tmp, ["rev-parse", "--abbrev-ref", "@{upstream}"])).toBe(
          `fork/${featureBranch}`,
        );
        expect(yield* git(tmp, ["ls-remote", "--heads", "fork", featureBranch])).toContain(
          featureBranch,
        );
      }),
    );

    it.effect(
      "pushes renamed PR worktree branches to their tracked upstream branch even when push.default is current",
      () =>
        Effect.gen(function* () {
          const tmp = yield* makeTmpDir();
          const fork = yield* makeTmpDir();
          yield* git(fork, ["init", "--bare"]);

          const { initialBranch } = yield* initRepoWithCommit(tmp);
          yield* git(tmp, ["remote", "add", "jasonLaster", fork]);
          yield* git(tmp, ["checkout", "-b", "statemachine"]);
          yield* writeTextFile(path.join(tmp, "fork.txt"), "fork branch\n");
          yield* git(tmp, ["add", "fork.txt"]);
          yield* git(tmp, ["commit", "-m", "fork branch"]);
          yield* git(tmp, ["push", "-u", "jasonLaster", "statemachine"]);
          yield* git(tmp, ["checkout", initialBranch]);
          yield* git(tmp, ["branch", "-D", "statemachine"]);
          yield* git(tmp, [
            "checkout",
            "-b",
            "synara/pr-488/statemachine",
            "--track",
            "jasonLaster/statemachine",
          ]);
          yield* git(tmp, ["config", "push.default", "current"]);
          yield* writeTextFile(path.join(tmp, "fork.txt"), "updated fork branch\n");
          yield* git(tmp, ["add", "fork.txt"]);
          yield* git(tmp, ["commit", "-m", "update reviewed PR branch"]);

          const core = yield* GitCore;
          const pushed = yield* core.pushCurrentBranch(tmp, null);

          expect(pushed.status).toBe("pushed");
          expect(pushed.setUpstream).toBe(false);
          expect(pushed.upstreamBranch).toBe("jasonLaster/statemachine");
          expect(yield* git(tmp, ["rev-parse", "--abbrev-ref", "@{upstream}"])).toBe(
            "jasonLaster/statemachine",
          );
          expect(
            yield* git(tmp, ["ls-remote", "--heads", "jasonLaster", "statemachine"]),
          ).toContain("statemachine");
          expect(
            yield* git(tmp, ["ls-remote", "--heads", "jasonLaster", "synara/pr-488/statemachine"]),
          ).toBe("");
        }),
    );

    it.effect(
      "refreshes upstream in background so later statusDetails reflects remote updates",
      () =>
        Effect.gen(function* () {
          const remote = yield* makeTmpDir();
          const source = yield* makeTmpDir();
          const clone = yield* makeTmpDir();
          yield* git(remote, ["init", "--bare"]);

          yield* initRepoWithCommit(source);
          const initialBranch = yield* currentBranchName(source);
          yield* git(source, ["remote", "add", "origin", remote]);
          yield* git(source, ["push", "-u", "origin", initialBranch]);

          yield* git(clone, ["clone", remote, "."]);
          yield* git(clone, ["config", "user.email", "test@test.com"]);
          yield* git(clone, ["config", "user.name", "Test"]);
          yield* git(clone, [
            "checkout",
            "-B",
            initialBranch,
            "--track",
            `origin/${initialBranch}`,
          ]);
          yield* writeTextFile(path.join(clone, "CHANGELOG.md"), "remote change\n");
          yield* git(clone, ["add", "CHANGELOG.md"]);
          yield* git(clone, ["commit", "-m", "remote update"]);
          yield* git(clone, ["push", "origin", initialBranch]);

          const core = yield* GitCore;
          const first = yield* core.statusDetails(source);
          expect(first.branch).toBe(initialBranch);
          const updatedOid = (yield* git(clone, ["rev-parse", "HEAD"])).trim();
          yield* Effect.promise(() =>
            vi.waitFor(
              async () => {
                const remoteOid = (
                  await Effect.runPromise(
                    core.execute({
                      operation: "GitCore.test.waitForBackgroundRef",
                      cwd: source,
                      args: ["rev-parse", `origin/${initialBranch}`],
                    }),
                  )
                ).stdout.trim();
                expect(remoteOid).toBe(updatedOid);
              },
              { timeout: 5000 },
            ),
          );
          const details = yield* core.statusDetails(source);
          expect(details.branch).toBe(initialBranch);
          expect(details.aheadCount).toBe(0);
          expect(details.behindCount).toBe(1);
        }),
    );

    it.effect(
      "backs off failed upstream fetches and resumes the normal interval after recovery",
      () =>
        Effect.gen(function* () {
          const remote = yield* makeTmpDir();
          const source = yield* makeTmpDir();
          yield* git(remote, ["init", "--bare"]);
          yield* initRepoWithCommit(source);
          const realCore = yield* GitCore;
          const branch = (yield* realCore.listBranches({ cwd: source })).branches.find(
            (entry) => entry.current,
          )!.name;
          yield* git(source, ["remote", "add", "origin", remote]);
          yield* git(source, ["push", "-u", "origin", branch]);
          let fetches = 0;
          let recovered = false;
          const core = yield* makeIsolatedGitCore((input) => {
            if (input.operation === "GitCore.resolveCurrentUpstream")
              return Effect.succeed({ code: 0, stdout: `origin/${branch}\n`, stderr: "" });
            if (input.args[0] !== "fetch") return realCore.execute(input);
            fetches += 1;
            return Effect.succeed({
              code: recovered ? 0 : 1,
              stdout: "",
              stderr: recovered ? "" : "unreachable",
            });
          });
          yield* core.statusDetails(source);
          yield* core.statusDetails(source);
          expect(fetches).toBe(1);
          yield* TestClock.adjust("29 seconds");
          yield* core.statusDetails(source);
          expect(fetches).toBe(1);
          yield* TestClock.adjust("1 second");
          yield* core.statusDetails(source);
          expect(fetches).toBe(2);
          yield* TestClock.adjust("59 seconds");
          yield* core.statusDetails(source);
          expect(fetches).toBe(2);
          recovered = true;
          yield* TestClock.adjust("1 second");
          yield* core.statusDetails(source);
          expect(fetches).toBe(3);
          yield* TestClock.adjust("15 seconds");
          yield* core.statusDetails(source);
          expect(fetches).toBe(4);
          recovered = false;
          yield* TestClock.adjust("15 seconds");
          yield* core.statusDetails(source);
          expect(fetches).toBe(5);
          yield* TestClock.adjust("30 seconds");
          yield* core.statusDetails(source);
          expect(fetches).toBe(6);
        }),
    );

    it.effect("skips a background fetch if the upstream remote is no longer configured", () =>
      Effect.gen(function* () {
        const remote = yield* makeTmpDir();
        const source = yield* makeTmpDir();
        yield* git(remote, ["init", "--bare"]);
        yield* initRepoWithCommit(source);
        const branch = (yield* git(source, ["branch", "--show-current"])).trim();
        yield* git(source, ["remote", "add", "origin", remote]);
        yield* git(source, ["update-ref", `refs/remotes/origin/${branch}`, "HEAD"]);
        yield* git(source, ["branch", "--set-upstream-to", `origin/${branch}`, branch]);

        const realGitCore = yield* GitCore;
        let remoteChecks = 0;
        let fetchCount = 0;
        const core = yield* makeIsolatedGitCore((input) => {
          if (input.operation === "GitCore.resolveCurrentUpstream") {
            return Effect.succeed({ code: 0, stdout: `origin/${branch}`, stderr: "" });
          }
          if (input.operation === "GitCore.checkStatusUpstreamRemote") {
            remoteChecks += 1;
            return Effect.succeed({ code: 2, stdout: "", stderr: "No such remote" });
          }
          if (input.operation === "GitCore.fetchUpstreamRefForStatus") fetchCount += 1;
          return realGitCore.execute(input);
        });

        yield* Effect.promise(() =>
          vi.waitFor(
            async () => {
              await Effect.runPromise(core.readActionStatus(source));
              expect(remoteChecks).toBe(1);
            },
            { timeout: 3_000 },
          ),
        );
        yield* core.statusDetails(source);
        expect(fetchCount).toBe(0);
      }),
    );

    it.effect("keeps origin primary when its remote probe cannot answer", () =>
      Effect.gen(function* () {
        const remote = yield* makeTmpDir();
        const source = yield* makeTmpDir();
        yield* git(remote, ["init", "--bare"]);
        yield* initRepoWithCommit(source);
        const branch = (yield* git(source, ["branch", "--show-current"])).trim();
        yield* git(source, ["remote", "add", "origin", remote]);
        yield* git(source, ["remote", "add", "zeta", remote]);
        yield* git(source, ["update-ref", `refs/remotes/origin/${branch}`, "HEAD"]);

        const realGitCore = yield* GitCore;
        const core = yield* makeIsolatedGitCore((input) =>
          input.operation === "GitCore.originRemoteExists"
            ? Effect.succeed({ code: 128, stdout: "", stderr: "fatal: cannot read config" })
            : realGitCore.execute(input),
        );

        expect((yield* core.statusDetails(source)).hasOriginRemote).toBe(true);
      }),
    );

    it.effect("waits for a Git read slot before deciding that origin is missing", () =>
      Effect.gen(function* () {
        const remote = yield* makeTmpDir();
        const source = yield* makeTmpDir();
        yield* git(remote, ["init", "--bare"]);
        yield* initRepoWithCommit(source);
        yield* git(source, ["remote", "add", "zeta", remote]);

        const realGitCore = yield* GitCore;
        const releaseReadSlots = yield* Deferred.make<void>();
        let heldReadSlots = 0;
        const fetchedRemotes: string[] = [];
        const core = yield* makeIsolatedGitCore((input) => {
          if (input.operation === "test.holdReadSlot") {
            heldReadSlots += 1;
            return Deferred.await(releaseReadSlots).pipe(
              Effect.as({ code: 0, stdout: "", stderr: "" }),
            );
          }
          if (input.operation === "GitCore.fetchPullRequestBranch") {
            fetchedRemotes.push(input.args[3]!);
            return Effect.succeed({ code: 0, stdout: "", stderr: "" });
          }
          return realGitCore.execute(input);
        });

        yield* Effect.gen(function* () {
          const holders = yield* Effect.forkChild(
            Effect.all(
              Array.from({ length: 4 }, () =>
                core.execute({ operation: "test.holdReadSlot", cwd: source, args: ["status"] }),
              ),
              { concurrency: "unbounded" },
            ),
          );
          yield* Effect.promise(() => vi.waitFor(() => expect(heldReadSlots).toBe(4)));
          const fetch = yield* Effect.forkChild(
            core.fetchPullRequestBranch({ cwd: source, prNumber: 7, branch: "pr-7" }),
          );
          yield* Effect.promise(() => new Promise((resolve) => setTimeout(resolve, 100)));
          yield* Deferred.succeed(releaseReadSlots, undefined);
          yield* Fiber.join(fetch);
          yield* Fiber.join(holders);
        }).pipe(Effect.ensuring(Deferred.succeed(releaseReadSlots, undefined)));

        expect(fetchedRemotes).toEqual(["zeta"]);
      }),
    );

    it.effect("returns UI status before its background upstream refresh completes", () =>
      Effect.gen(function* () {
        const remote = yield* makeTmpDir();
        const source = yield* makeTmpDir();
        yield* git(remote, ["init", "--bare"]);
        yield* initRepoWithCommit(source);
        const initialBranch = yield* currentBranchName(source);
        yield* git(source, ["remote", "add", "origin", remote]);
        yield* git(source, ["push", "-u", "origin", initialBranch]);

        const realGitCore = yield* GitCore;
        let fetchStarted = false;
        let releaseFetch!: () => void;
        const waitForRelease = new Promise<void>((resolve) => {
          releaseFetch = resolve;
        });
        const core = yield* makeIsolatedGitCore((input) => {
          if (input.args[0] === "fetch") {
            fetchStarted = true;
            return Effect.promise(() =>
              waitForRelease.then(() => ({ code: 0, stdout: "", stderr: "" })),
            );
          }
          return realGitCore.execute(input);
        });
        const fallbackRelease = setTimeout(releaseFetch, 1_000);
        const startedAt = performance.now();
        const status = yield* core.status({ cwd: source });
        const elapsedMs = performance.now() - startedAt;
        yield* Effect.promise(() =>
          vi.waitFor(() => {
            expect(fetchStarted).toBe(true);
          }),
        );
        clearTimeout(fallbackRelease);

        expect(status.branch).toBe(initialBranch);
        expect(elapsedMs).toBeLessThan(500);
        releaseFetch();
      }),
    );

    for (const method of ["statusDetails", "readActionStatus"] as const) {
      it.effect(`bounds ${method} when a filesystem monitor stalls Git status`, () =>
        Effect.gen(function* () {
          const tmp = yield* makeTmpDir();
          yield* initRepoWithCommit(tmp);
          const hook = path.join(tmp, ".git/hooks/fsmonitor");
          const started = path.join(tmp, ".git/fsmonitor-started");
          yield* writeTextFile(
            hook,
            "#!/bin/sh\ntouch .git/fsmonitor-started\nwhile :; do sleep 0.05; done\n",
          );
          yield* Effect.promise(() => fs.chmod(hook, 0o755));
          yield* git(tmp, ["config", "core.fsmonitor", hook]);
          const core = yield* GitCore;
          const query = yield* core[method](tmp).pipe(
            Effect.result,
            Effect.timeoutOption("35 seconds"),
            Effect.forkChild,
          );
          yield* Effect.promise(async () => {
            const deadline = Date.now() + 5000;
            while (!existsSync(started)) {
              if (Date.now() > deadline) throw new Error("Filesystem monitor did not start");
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
          });
          yield* TestClock.adjust("30 seconds");
          yield* Effect.promise(async () => {
            const deadline = Date.now() + 2000;
            while (!query.pollUnsafe() && Date.now() < deadline) {
              await new Promise((resolve) => setTimeout(resolve, 10));
            }
          });
          yield* TestClock.adjust("5 seconds");
          const result = yield* Fiber.join(query);
          expect(result._tag).toBe("Some");
          if (result._tag === "Some") {
            expect(result.value._tag).toBe("Failure");
            if (result.value._tag === "Failure") {
              expect(result.value.failure.command).toContain("git status");
              expect(result.value.failure.detail).toContain("timed out");
            }
          }
        }),
      );
    }

    it.effect("prepareCommitContext stages only selected files when filePaths provided", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;

        yield* writeTextFile(path.join(tmp, "a.txt"), "file a\n");
        yield* writeTextFile(path.join(tmp, "b.txt"), "file b\n");

        const context = yield* core.prepareCommitContext(tmp, ["a.txt"]);
        expect(context).not.toBeNull();
        expect(context!.stagedSummary).toContain("a.txt");
        expect(context!.stagedSummary).not.toContain("b.txt");

        yield* core.commit(tmp, "Add only a.txt", "");
        expect(yield* git(tmp, ["log", "-1", "--pretty=%s"])).toBe("Add only a.txt");

        const statusAfter = yield* git(tmp, ["status", "--porcelain"]);
        expect(statusAfter).toContain("b.txt");
        expect(statusAfter).not.toContain("a.txt");
      }),
    );

    it.effect("rejects NUL in selected paths before modifying the index", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, "a.txt"), "a\n");
        yield* writeTextFile(path.join(tmp, "b.txt"), "b\n");
        yield* git(tmp, ["add", "a.txt"]);
        const result = yield* Effect.result(
          (yield* GitCore).prepareCommitContext(tmp, ["a.txt\0b.txt"]),
        );
        expect(result._tag).toBe("Failure");
        expect(yield* git(tmp, ["diff", "--cached", "--name-only"])).toBe("a.txt");
      }),
    );

    it.effect("unstages a staged rename from a bracketed path without touching glob matches", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* Effect.promise(() => fs.mkdir(path.join(tmp, "pages")));
        yield* writeTextFile(path.join(tmp, "pages", "[id].tsx"), "id\n");
        yield* writeTextFile(path.join(tmp, "pages", "i.tsx"), "i\n");
        yield* git(tmp, ["add", "."]);
        yield* git(tmp, ["commit", "-m", "add pages"]);
        yield* git(tmp, ["mv", "pages/[id].tsx", "pages/user.tsx"]);
        yield* writeTextFile(path.join(tmp, "pages", "i.tsx"), "i edited\n");
        yield* git(tmp, ["add", "pages/i.tsx"]);

        yield* (yield* GitCore).unstageFiles(tmp, ["pages/user.tsx", "pages/[id].tsx"]);

        expect(yield* git(tmp, ["diff", "--cached", "--name-status"])).toBe("M\tpages/i.tsx");
      }),
    );

    it.effect("unstages a bracketed path without touching glob matches before a commit", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithoutCommit(tmp);
        yield* Effect.promise(() => fs.mkdir(path.join(tmp, "pages")));
        yield* writeTextFile(path.join(tmp, "pages", "[id].tsx"), "id\n");
        yield* writeTextFile(path.join(tmp, "pages", "i.tsx"), "i\n");
        yield* git(tmp, ["add", "."]);

        yield* (yield* GitCore).unstageFiles(tmp, ["pages/[id].tsx"]);

        expect(yield* git(tmp, ["ls-files", "--cached"])).toBe("pages/i.tsx");
      }),
    );

    it.effect("stages a bracketed path without staging glob matches", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* writeTextFile(path.join(tmp, "[id].tsx"), "id\n");
        yield* writeTextFile(path.join(tmp, "i.tsx"), "i\n");
        yield* writeTextFile(path.join(tmp, "d.tsx"), "d\n");

        yield* (yield* GitCore).stageFiles(tmp, ["[id].tsx"]);

        // As a glob, `[id].tsx` would also match `i.tsx` and `d.tsx`.
        expect(yield* git(tmp, ["diff", "--cached", "--name-only", "-z"])).toBe("[id].tsx\0");
      }),
    );

    it.effect("commits and pushes a large diff, then skips when up to date", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const remote = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* git(remote, ["init", "--bare"]);
        yield* git(tmp, ["remote", "add", "origin", remote]);
        yield* (yield* GitCore).createBranch({ cwd: tmp, branch: "feature/core-push" });
        yield* (yield* GitCore).checkoutBranch({ cwd: tmp, branch: "feature/core-push" });

        const contents = `${"large change ".repeat(8)}\n`.repeat(12_000);
        expect(Buffer.byteLength(contents)).toBeGreaterThan(1_000_000);
        yield* writeTextFile(path.join(tmp, "feature.txt"), contents);
        const expectedBlob = yield* git(tmp, ["hash-object", "feature.txt"]);
        const core = yield* GitCore;
        const context = yield* core.prepareCommitContext(tmp);
        expect(context).not.toBeNull();
        expect(context!.stagedSummary).toContain("feature.txt");
        expect(context!.stagedPatch).toContain("+large change");
        expect(Buffer.byteLength(context!.stagedPatch)).toBeLessThanOrEqual(1_000_000);
        yield* writeTextFile(
          path.join(tmp, ".git/hooks/pre-commit"),
          '#!/bin/sh\nhead -c 1100000 /dev/zero | tr "\\000" x\n',
        );
        yield* Effect.promise(() => fs.chmod(path.join(tmp, ".git/hooks/pre-commit"), 0o755));
        yield* core.commit(tmp, "Add feature file", "");

        const pushed = yield* core.pushCurrentBranch(tmp, null);
        expect(pushed.status).toBe("pushed");
        expect(pushed.setUpstream).toBe(true);
        expect(yield* git(tmp, ["rev-parse", "--abbrev-ref", "@{upstream}"])).toBe(
          "origin/feature/core-push",
        );
        expect(yield* git(remote, ["rev-parse", "feature/core-push:feature.txt"])).toBe(
          expectedBlob,
        );

        const skipped = yield* core.pushCurrentBranch(tmp, null);
        expect(skipped.status).toBe("skipped_up_to_date");
      }),
    );

    it.effect("lets a slow push finish beyond the default command deadline", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const remote = yield* makeTmpDir();
        const { initialBranch } = yield* initRepoWithCommit(tmp);
        yield* git(remote, ["init", "--bare"]);
        yield* git(tmp, ["remote", "add", "origin", remote]);
        yield* writeTextFile(
          path.join(tmp, ".git/hooks/pre-push"),
          [
            "#!/bin/sh",
            ": > .git/pre-push-entered",
            "attempt=0",
            "while [ ! -f .git/pre-push-release ]; do",
            '  [ "$attempt" -lt 200 ] || exit 1',
            "  attempt=$((attempt + 1))",
            "  sleep 0.05",
            "done",
            'head -c 1100000 /dev/zero | tr "\\000" x >&2',
            "",
          ].join("\n"),
        );
        yield* Effect.promise(() => fs.chmod(path.join(tmp, ".git/hooks/pre-push"), 0o755));
        const push = yield* Effect.forkChild((yield* GitCore).pushCurrentBranch(tmp, null));
        yield* Effect.promise(() =>
          vi.waitFor(() => expect(existsSync(path.join(tmp, ".git/pre-push-entered"))).toBe(true)),
        );
        yield* TestClock.adjust("31 seconds");
        yield* writeTextFile(path.join(tmp, ".git/pre-push-release"), "");
        const result = yield* Fiber.join(push);
        expect(result.status).toBe("pushed");
        expect(yield* git(remote, ["rev-parse", initialBranch])).toBe(
          yield* git(tmp, ["rev-parse", "HEAD"]),
        );
      }),
    );

    it.effect("pulls behind branch and then reports up-to-date", () =>
      Effect.gen(function* () {
        const remote = yield* makeTmpDir();
        const source = yield* makeTmpDir();
        const clone = yield* makeTmpDir();
        yield* git(remote, ["init", "--bare"]);

        yield* initRepoWithCommit(source);
        const initialBranch = yield* currentBranchName(source);
        yield* git(source, ["remote", "add", "origin", remote]);
        yield* git(source, ["push", "-u", "origin", initialBranch]);

        yield* git(clone, ["clone", remote, "."]);
        yield* git(clone, ["config", "user.email", "test@test.com"]);
        yield* git(clone, ["config", "user.name", "Test"]);
        yield* writeTextFile(path.join(clone, "CHANGELOG.md"), "remote change\n");
        yield* git(clone, ["add", "CHANGELOG.md"]);
        yield* git(clone, ["commit", "-m", "remote update"]);
        yield* git(clone, ["push", "origin", initialBranch]);

        const core = yield* GitCore;
        const pulled = yield* core.pullCurrentBranch(source);
        expect(pulled.status).toBe("pulled");
        expect((yield* core.statusDetails(source)).behindCount).toBe(0);

        const skipped = yield* core.pullCurrentBranch(source);
        expect(skipped.status).toBe("skipped_up_to_date");
      }),
    );

    it.effect("top-level pullGitBranch rejects when no upstream exists", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const result = yield* Effect.result((yield* GitCore).pullCurrentBranch(tmp));
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          expect(result.failure.message.toLowerCase()).toContain("no upstream");
        }
      }),
    );

    it.effect("explains local changes that block pull", () =>
      Effect.gen(function* () {
        const remote = yield* makeTmpDir();
        const source = yield* makeTmpDir();
        const clone = yield* makeTmpDir();
        yield* git(remote, ["init", "--bare"]);

        yield* initRepoWithCommit(source);
        yield* git(source, ["config", "pull.rebase", "false"]);
        const initialBranch = yield* currentBranchName(source);
        yield* git(source, ["remote", "add", "origin", remote]);
        yield* git(source, ["push", "-u", "origin", initialBranch]);

        yield* git(clone, ["clone", remote, "."]);
        yield* git(clone, ["config", "user.email", "test@test.com"]);
        yield* git(clone, ["config", "user.name", "Test"]);
        yield* writeTextFile(path.join(clone, "README.md"), "remote change\n");
        yield* git(clone, ["add", "README.md"]);
        yield* git(clone, ["commit", "-m", "remote update"]);
        yield* git(clone, ["push", "origin", initialBranch]);

        yield* writeTextFile(path.join(source, "README.md"), "local change\n");

        const result = yield* Effect.result((yield* GitCore).pullCurrentBranch(source));
        expect(result._tag).toBe("Failure");
        if (result._tag === "Failure") {
          expect(result.failure.detail).toContain("Local changes block pull");
          expect(result.failure.detail).toContain("README.md");
        }
      }),
    );

    it.effect("lists branches when recency lookup fails", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const realGitCore = yield* GitCore;
        let didFailRecency = false;
        const core = yield* makeIsolatedGitCore((input) => {
          if (!didFailRecency && input.args[0] === "for-each-ref") {
            didFailRecency = true;
            return Effect.fail(
              new GitCommandError({
                operation: "git.test.listBranchesRecency",
                command: `git ${input.args.join(" ")}`,
                cwd: input.cwd,
                detail: "timeout",
              }),
            );
          }
          return realGitCore.execute(input);
        });

        const result = yield* core.listBranches({ cwd: tmp });

        expect(result.isRepo).toBe(true);
        expect(result.branches.length).toBeGreaterThan(0);
        expect(result.branches[0]?.current).toBe(true);
        expect(didFailRecency).toBe(true);
      }),
    );

    it.effect(
      "streams untracked file line stats in bounded chunks across multi-chunk text, late NUL binaries, and symlinks",
      () =>
        Effect.gen(function* () {
          const tmp = yield* makeTmpDir();
          yield* initRepoWithCommit(tmp);

          const line = `${"a".repeat(99)}\n`;
          const multiChunkText = `${line.repeat(1_500)}final-unterminated-line`;
          yield* writeTextFile(path.join(tmp, "large-text.txt"), multiChunkText);

          const lateNulBuffer = Buffer.concat([
            Buffer.from(`${"b".repeat(99)}\n`.repeat(700), "utf8"),
            Buffer.from([0]),
            Buffer.from("trailing\n", "utf8"),
          ]);
          yield* Effect.promise(() => fs.writeFile(path.join(tmp, "late-nul.bin"), lateNulBuffer));

          yield* writeTextFile(path.join(tmp, "empty.txt"), "");

          if (process.platform !== "win32") {
            yield* Effect.promise(() => fs.symlink("large-text.txt", path.join(tmp, "link-ref")));
          }

          const details = yield* (yield* GitCore).statusDetails(tmp);
          const byPath = new Map(details.workingTree.files.map((file) => [file.path, file]));

          expect(byPath.get("large-text.txt")).toEqual({
            path: "large-text.txt",
            insertions: 1_501,
            deletions: 0,
          });
          expect(byPath.get("late-nul.bin")).toEqual({
            path: "late-nul.bin",
            insertions: 0,
            deletions: 0,
          });
          expect(byPath.get("empty.txt")).toEqual({
            path: "empty.txt",
            insertions: 0,
            deletions: 0,
          });
          if (process.platform !== "win32") {
            // Symlink is counted by its link target path (1 line), not by following large-text.txt.
            expect(byPath.get("link-ref")).toEqual({
              path: "link-ref",
              insertions: 1,
              deletions: 0,
            });
          }
        }),
    );

    it.effect("falls back to empty remote branch data when remote lookups fail", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const remote = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        yield* git(remote, ["init", "--bare"]);
        yield* git(tmp, ["remote", "add", "origin", remote]);

        const realGitCore = yield* GitCore;
        let didFailRemoteBranches = false;
        let didFailRemoteNames = false;
        const core = yield* makeIsolatedGitCore((input) => {
          if (input.args.join(" ") === "branch --no-color --remotes") {
            didFailRemoteBranches = true;
            return Effect.fail(
              new GitCommandError({
                operation: "git.test.listBranchesRemoteBranches",
                command: `git ${input.args.join(" ")}`,
                cwd: input.cwd,
                detail: "remote unavailable",
              }),
            );
          }
          if (input.args.join(" ") === "remote") {
            didFailRemoteNames = true;
            return Effect.fail(
              new GitCommandError({
                operation: "git.test.listBranchesRemoteNames",
                command: `git ${input.args.join(" ")}`,
                cwd: input.cwd,
                detail: "remote unavailable",
              }),
            );
          }
          return realGitCore.execute(input);
        });

        const result = yield* core.listBranches({ cwd: tmp });

        expect(result.isRepo).toBe(true);
        expect(result.branches.length).toBeGreaterThan(0);
        expect(result.branches.every((branch) => !branch.isRemote)).toBe(true);
        expect(didFailRemoteBranches).toBe(true);
        expect(didFailRemoteNames).toBe(true);
      }),
    );

    it.effect(
      "statusDetails skips remote and default-branch subprocesses when includeRemoteMetadata is false while keeping gh-merge-base",
      () =>
        Effect.gen(function* () {
          const tmp = yield* makeTmpDir();
          const remote = yield* makeTmpDir();
          yield* initRepoWithCommit(tmp);
          const branch = yield* currentBranchName(tmp);
          yield* git(remote, ["init", "--bare"]);
          yield* git(tmp, ["remote", "add", "origin", remote]);
          yield* git(tmp, ["push", "-u", "origin", branch]);
          yield* git(tmp, ["config", `branch.${branch}.gh-merge-base`, "release"]);

          const realGitCore = yield* GitCore;
          const commands: string[] = [];
          const core = yield* makeIsolatedGitCore((input) => {
            commands.push(`${input.operation}:${input.args.join(" ")}`);
            return realGitCore.execute(input);
          });

          const narrow = yield* core.statusDetails(tmp, { includeRemoteMetadata: false });
          const narrowCommands = [...commands];
          commands.length = 0;

          const full = yield* core.statusDetails(tmp);
          const fullCommands = [...commands];

          expect(narrow.isRepo).toBe(true);
          expect(narrow.branch).toBe(branch);
          expect(narrow.configuredPrBaseBranch).toBe("release");
          expect(narrow.upstreamBranch).toBe(branch);
          expect(narrow.hasUpstream).toBe(true);
          expect(narrow.hasOriginRemote).toBe(false);
          expect(narrow.isDefaultBranch).toBe(false);
          expect(full.hasOriginRemote).toBe(true);
          expect(full.configuredPrBaseBranch).toBe("release");

          expect(
            narrowCommands.some((entry) => entry.startsWith("GitCore.originRemoteExists:")),
          ).toBe(false);
          expect(narrowCommands.some((entry) => entry.includes("symbolic-ref"))).toBe(false);
          expect(
            fullCommands.some((entry) => entry.startsWith("GitCore.originRemoteExists:")),
          ).toBe(true);
          expect(fullCommands.some((entry) => entry.includes("symbolic-ref"))).toBe(true);
        }),
    );
  });

  describe("discard files", () => {
    it.effect("restores tracked files and removes staged and untracked files", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;

        yield* writeTextFile(path.join(tmp, "README.md"), "changed\n");
        yield* writeTextFile(path.join(tmp, "staged.txt"), "staged\n");
        yield* git(tmp, ["add", "staged.txt"]);
        yield* writeTextFile(path.join(tmp, "untracked.txt"), "untracked\n");

        yield* core.discardFiles(tmp, ["README.md", "staged.txt", "untracked.txt"]);

        expect(yield* readTextFile(path.join(tmp, "README.md"))).toBe("# test\n");
        expect(existsSync(path.join(tmp, "staged.txt"))).toBe(false);
        expect(existsSync(path.join(tmp, "untracked.txt"))).toBe(false);
        expect(yield* git(tmp, ["status", "--porcelain"])).toBe("");
      }),
    );

    it.effect("touches nothing when a later path would be refused", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;

        yield* writeTextFile(path.join(tmp, "README.md"), "changed\n");
        yield* Effect.promise(() => fs.mkdir(path.join(tmp, "nested")));
        yield* writeTextFile(path.join(tmp, "nested", "f"), "untracked\n");

        const failed = yield* Effect.exit(core.discardFiles(tmp, ["README.md", "nested"]));

        expect(Exit.isFailure(failed)).toBe(true);
        // The untracked-directory refusal happens while planning, before anything is
        // restored, so the earlier file keeps its change instead of being half-discarded.
        expect(yield* readTextFile(path.join(tmp, "README.md"))).toBe("changed\n");
      }),
    );

    it.effect("restores a file whose name looks like a glob", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;
        const globFile = path.join(tmp, "[id].tsx");

        yield* writeTextFile(globFile, "original\n");
        yield* git(tmp, ["add", "--", ":(literal)[id].tsx"]);
        yield* git(tmp, ["commit", "-m", "add glob file"]);
        yield* writeTextFile(globFile, "changed\n");

        yield* core.discardFiles(tmp, ["[id].tsx"]);

        expect(yield* readTextFile(globFile)).toBe("original\n");
        expect(yield* git(tmp, ["status", "--porcelain"])).toBe("");
      }),
    );

    it.effect("discards a path with a significant trailing space", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;
        const spacedPath = path.join(tmp, "notes ");

        yield* writeTextFile(spacedPath, "original\n");
        yield* git(tmp, ["add", "--", ":(literal)notes "]);
        yield* git(tmp, ["commit", "-m", "add spaced name"]);
        yield* writeTextFile(spacedPath, "changed\n");
        // A file whose name is the spaced one with the space trimmed must not be
        // touched by the discard request for `notes `.
        yield* writeTextFile(path.join(tmp, "notes"), "other\n");

        yield* core.discardFiles(tmp, ["notes "]);

        expect(yield* readTextFile(spacedPath)).toBe("original\n");
        expect(yield* readTextFile(path.join(tmp, "notes"))).toBe("other\n");
        expect(yield* git(tmp, ["status", "--porcelain"])).toBe("?? notes");
      }),
    );

    it.effect("discards a staged rename by both paths", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;

        yield* writeTextFile(path.join(tmp, "old.txt"), "old content\n");
        yield* git(tmp, ["add", "old.txt"]);
        yield* git(tmp, ["commit", "-m", "add old"]);
        yield* git(tmp, ["mv", "old.txt", "new.txt"]);

        yield* core.discardFiles(tmp, ["new.txt", "old.txt"]);

        expect(yield* readTextFile(path.join(tmp, "old.txt"))).toBe("old content\n");
        expect(existsSync(path.join(tmp, "new.txt"))).toBe(false);
        expect(yield* git(tmp, ["status", "--porcelain"])).toBe("");
      }),
    );

    it.effect("discards a staged rename target by restoring its source", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;

        yield* writeTextFile(path.join(tmp, "old.txt"), "old content\n");
        yield* git(tmp, ["add", "old.txt"]);
        yield* git(tmp, ["commit", "-m", "add old"]);
        yield* git(tmp, ["mv", "old.txt", "new.txt"]);
        yield* writeTextFile(path.join(tmp, "new.txt"), "old content\nedited\n");

        yield* core.discardFiles(tmp, ["new.txt"]);

        expect(yield* readTextFile(path.join(tmp, "old.txt"))).toBe("old content\n");
        expect(existsSync(path.join(tmp, "new.txt"))).toBe(false);
        expect(yield* git(tmp, ["status", "--porcelain"])).toBe("");
      }),
    );

    it.effect("refuses to discard a rename target that would overwrite a new source file", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;

        yield* writeTextFile(path.join(tmp, "a"), "original\n");
        yield* git(tmp, ["add", "a"]);
        yield* git(tmp, ["commit", "-m", "add a"]);
        yield* git(tmp, ["mv", "a", "b"]);
        yield* writeTextFile(path.join(tmp, "a"), "new content\n");

        const before = yield* git(tmp, ["status", "--porcelain"]);
        expect(before).toContain("R  a -> b");
        const failed = yield* Effect.exit(core.discardFiles(tmp, ["b"]));

        expect(Exit.isFailure(failed)).toBe(true);
        expect(yield* readTextFile(path.join(tmp, "a"))).toBe("new content\n");
        expect(yield* git(tmp, ["status", "--porcelain"])).toBe(before);
      }),
    );

    it.effect("restores a deleted tracked file", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;
        const readmePath = path.join(tmp, "README.md");

        yield* Effect.promise(() => fs.rm(readmePath));

        yield* core.discardFiles(tmp, ["README.md"]);

        expect(yield* readTextFile(readmePath)).toBe("# test\n");
        expect(yield* git(tmp, ["status", "--porcelain"])).toBe("");
      }),
    );

    it.effect("discards staged and untracked files in a repository without HEAD", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithoutCommit(tmp);
        const core = yield* GitCore;

        yield* writeTextFile(path.join(tmp, "staged.txt"), "staged\n");
        yield* git(tmp, ["add", "staged.txt"]);
        yield* writeTextFile(path.join(tmp, "untracked.txt"), "untracked\n");

        yield* core.discardFiles(tmp, ["staged.txt", "untracked.txt"]);

        expect(existsSync(path.join(tmp, "staged.txt"))).toBe(false);
        expect(existsSync(path.join(tmp, "untracked.txt"))).toBe(false);
        expect(yield* git(tmp, ["ls-files"])).toBe("");
        expect(yield* git(tmp, ["status", "--porcelain"])).toBe("");
      }),
    );

    it.effect("removes a force-added ignored file when discarding", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;
        const ignoredPath = path.join(tmp, "out", "build.bin");

        yield* writeTextFile(path.join(tmp, ".gitignore"), "out/\n");
        yield* git(tmp, ["add", ".gitignore"]);
        yield* git(tmp, ["commit", "-m", "ignore out"]);
        yield* Effect.promise(() => fs.mkdir(path.join(tmp, "out"), { recursive: true }));
        yield* writeTextFile(ignoredPath, "binary\n");
        yield* git(tmp, ["add", "-f", "out/build.bin"]);

        yield* core.discardFiles(tmp, ["out/build.bin"]);

        expect(existsSync(ignoredPath)).toBe(false);
        expect(yield* git(tmp, ["status", "--porcelain"])).toBe("");
      }),
    );

    it.effect("removes an untracked file that collides with a HEAD directory", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;

        yield* Effect.promise(() => fs.mkdir(path.join(tmp, "src"), { recursive: true }));
        yield* writeTextFile(path.join(tmp, "src", "a.ts"), "tracked\n");
        yield* git(tmp, ["add", "."]);
        yield* git(tmp, ["commit", "-m", "add src"]);
        yield* writeTextFile(path.join(tmp, "src", "a.ts"), "modified\n");
        yield* git(tmp, ["add", "src/a.ts"]);
        yield* Effect.promise(() => fs.rm(path.join(tmp, "src"), { recursive: true, force: true }));
        yield* writeTextFile(path.join(tmp, "src"), "untracked\n");

        yield* core.discardFiles(tmp, ["src"]);

        expect(existsSync(path.join(tmp, "src"))).toBe(false);
        expect(existsSync(path.join(tmp, "src", "a.ts"))).toBe(false);
        // Only the untracked file is removed; the staged change stays in the index
        // and its working-tree deletion is untouched.
        expect(yield* git(tmp, ["status", "--porcelain"])).toBe("MD src/a.ts");
      }),
    );

    it.effect("refuses to restore a file over a working-tree directory", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;
        const filePath = path.join(tmp, "src");

        yield* writeTextFile(filePath, "tracked file\n");
        yield* git(tmp, ["add", "src"]);
        yield* git(tmp, ["commit", "-m", "add src file"]);
        // `git restore` would delete the directory and write the file in its place.
        yield* Effect.promise(() => fs.rm(filePath));
        yield* Effect.promise(() => fs.mkdir(filePath, { recursive: true }));
        yield* writeTextFile(path.join(filePath, "inner.txt"), "inner\n");

        const failed = yield* Effect.exit(core.discardFiles(tmp, ["src"]));

        expect(Exit.isFailure(failed)).toBe(true);
        expect(yield* readTextFile(path.join(filePath, "inner.txt"))).toBe("inner\n");
      }),
    );

    it.effect("refuses to restore a nested file over a file at its parent", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;

        yield* Effect.promise(() => fs.mkdir(path.join(tmp, "a"), { recursive: true }));
        yield* writeTextFile(path.join(tmp, "a", "b"), "tracked\n");
        yield* git(tmp, ["add", "a/b"]);
        yield* git(tmp, ["commit", "-m", "add nested file"]);
        // A file at the parent makes `lstat("a/b")` fail with ENOTDIR; a restore
        // would replace the parent file with a directory.
        yield* Effect.promise(() => fs.rm(path.join(tmp, "a"), { recursive: true }));
        yield* writeTextFile(path.join(tmp, "a"), "untracked parent\n");

        const failed = yield* Effect.exit(core.discardFiles(tmp, ["a/b"]));

        expect(Exit.isFailure(failed)).toBe(true);
        expect(yield* readTextFile(path.join(tmp, "a"))).toBe("untracked parent\n");
      }),
    );

    it.effect("refuses to restore a file through a symlinked parent directory", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;
        const parent = path.join(tmp, "d");
        const target = yield* makeTmpDir();

        yield* Effect.promise(() => fs.mkdir(parent));
        yield* writeTextFile(path.join(parent, "f"), "tracked\n");
        yield* git(tmp, ["add", "d/f"]);
        yield* git(tmp, ["commit", "-m", "add nested file"]);
        yield* writeTextFile(path.join(target, "f"), "outside\n");
        // `lstat("d/f")` follows the parent symlink and reports a file; a
        // restore would delete the symlink and create a real directory.
        yield* Effect.promise(() => fs.rm(parent, { recursive: true }));
        yield* Effect.promise(() => fs.symlink(target, parent));

        const failed = yield* Effect.exit(core.discardFiles(tmp, ["d/f"]));

        expect(Exit.isFailure(failed)).toBe(true);
        expect((yield* Effect.promise(() => fs.lstat(parent))).isSymbolicLink()).toBe(true);
        expect(yield* readTextFile(path.join(target, "f"))).toBe("outside\n");
      }),
    );

    it.effect("keeps a directory when discarding an index-only file at its path", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;

        yield* writeTextFile(path.join(tmp, "docs"), "staged\n");
        yield* git(tmp, ["add", "docs"]);
        // Replace the staged file with a directory before discarding it.
        yield* Effect.promise(() => fs.rm(path.join(tmp, "docs")));
        yield* Effect.promise(() => fs.mkdir(path.join(tmp, "docs")));
        yield* writeTextFile(path.join(tmp, "docs", "notes.md"), "notes\n");

        yield* core.discardFiles(tmp, ["docs"]);

        expect(yield* git(tmp, ["ls-files", "--", "docs"])).toBe("");
        expect(yield* readTextFile(path.join(tmp, "docs", "notes.md"))).toBe("notes\n");
      }),
    );

    it.effect("refuses to discard a submodule whose path is a regular file", () =>
      Effect.gen(function* () {
        const superRepo = yield* makeTmpDir();
        const sub = yield* makeTmpDir();
        yield* initRepoWithCommit(superRepo);
        yield* initRepoWithCommit(sub);

        const added = yield* Effect.exit(
          git(superRepo, ["-c", "protocol.file.allow=always", "submodule", "add", sub, "sub"]),
        );
        expect(Exit.isSuccess(added)).toBe(true);
        yield* git(superRepo, ["commit", "-m", "add submodule"]);

        const module = path.join(superRepo, "sub");
        yield* Effect.promise(() => fs.rm(module, { recursive: true }));
        yield* writeTextFile(module, "not a submodule\n");

        const core = yield* GitCore;
        const failed = yield* Effect.exit(core.discardFiles(superRepo, ["sub"]));

        expect(Exit.isFailure(failed)).toBe(true);
        expect(yield* readTextFile(module)).toBe("not a submodule\n");
      }),
    );

    it.effect("restores a submodule checkout to the recorded commit", () =>
      Effect.gen(function* () {
        const superRepo = yield* makeTmpDir();
        const sub = yield* makeTmpDir();
        const { recordedCommit, nextCommit } = yield* initRepoWithSubmodule(superRepo, sub);

        const module = path.join(superRepo, "sub");
        yield* git(module, ["checkout", "--quiet", nextCommit]);
        expect(yield* git(superRepo, ["status", "--porcelain"])).toBe("M sub");
        expect(yield* git(superRepo, ["diff", "--name-only"])).toBe("sub");

        const core = yield* GitCore;
        yield* core.discardFiles(superRepo, ["sub"]);

        expect(yield* git(module, ["rev-parse", "HEAD"])).toBe(recordedCommit);
        expect(yield* git(superRepo, ["status", "--porcelain"])).toBe("");
      }),
    );

    it.effect("refuses to discard a submodule with a dirty checkout", () =>
      Effect.gen(function* () {
        const superRepo = yield* makeTmpDir();
        const sub = yield* makeTmpDir();
        const { recordedCommit, nextCommit } = yield* initRepoWithSubmodule(superRepo, sub);

        const module = path.join(superRepo, "sub");
        const tracked = path.join(module, "README.md");
        yield* writeTextFile(tracked, "dirty\n");
        // The test helper trims stdout, so the worktree-space column is gone.
        expect(yield* git(superRepo, ["status", "--porcelain"])).toBe("M sub");
        // The inner edit never enters the superproject diff; only the gitlink shows.
        expect(yield* git(superRepo, ["diff", "--name-only"])).toBe("sub");

        const core = yield* GitCore;
        const error = yield* core.discardFiles(superRepo, ["sub"]).pipe(Effect.flip);
        expect(error.message).toBe(
          `Submodule "sub" has uncommitted changes. Discard them inside the submodule first, then retry.`,
        );
        expect(yield* readTextFile(tracked)).toBe("dirty\n");

        // Clearing the inner edit lets the recursive restore move the checkout
        // again, so the clean path keeps working.
        yield* git(module, ["restore", "--", "README.md"]);
        yield* git(module, ["checkout", "--quiet", nextCommit]);
        yield* core.discardFiles(superRepo, ["sub"]);
        expect(yield* git(module, ["rev-parse", "HEAD"])).toBe(recordedCommit);
        expect(yield* git(superRepo, ["status", "--porcelain"])).toBe("");
      }),
    );

    it.effect("restores a submodule that has untracked files", () =>
      Effect.gen(function* () {
        const superRepo = yield* makeTmpDir();
        const sub = yield* makeTmpDir();
        const { recordedCommit, nextCommit } = yield* initRepoWithSubmodule(superRepo, sub);

        const module = path.join(superRepo, "sub");
        yield* git(module, ["checkout", "--quiet", nextCommit]);
        const scratch = path.join(module, "scratch.txt");
        yield* writeTextFile(scratch, "scratch\n");
        expect(yield* git(superRepo, ["status", "--porcelain"])).toBe("M sub");

        const core = yield* GitCore;
        yield* core.discardFiles(superRepo, ["sub"]);

        expect(yield* git(module, ["rev-parse", "HEAD"])).toBe(recordedCommit);
        expect(yield* readTextFile(scratch)).toBe("scratch\n");
      }),
    );

    it.effect("restores a submodule whose path contains the config marker", () =>
      Effect.gen(function* () {
        const superRepo = yield* makeTmpDir();
        const sub = yield* makeTmpDir();
        const { recordedCommit, nextCommit, modulePath } = yield* initRepoWithSubmodule(
          superRepo,
          sub,
          "a.path b",
        );

        const module = path.join(superRepo, modulePath);
        yield* git(module, ["checkout", "--quiet", nextCommit]);
        expect(yield* git(superRepo, ["status", "--porcelain"])).not.toBe("");

        const core = yield* GitCore;
        yield* core.discardFiles(superRepo, [modulePath]);

        expect(yield* git(module, ["rev-parse", "HEAD"])).toBe(recordedCommit);
        expect(yield* git(superRepo, ["status", "--porcelain"])).toBe("");
      }),
    );

    it.effect("restores a gitlink deleted from the index", () =>
      Effect.gen(function* () {
        const superRepo = yield* makeTmpDir();
        const sub = yield* makeTmpDir();
        const { recordedCommit } = yield* initRepoWithSubmodule(superRepo, sub);

        yield* git(superRepo, ["rm", "--cached", "sub"]);

        const stagedDeletion = yield* git(superRepo, ["status", "--porcelain"]);
        expect(stagedDeletion.split("\n")).toEqual(["D  sub", "?? sub/"]);

        const core = yield* GitCore;
        yield* core.discardFiles(superRepo, ["sub"]);

        expect(yield* git(superRepo, ["status", "--porcelain"])).toBe("");
        expect(yield* git(path.join(superRepo, "sub"), ["rev-parse", "HEAD"])).toBe(recordedCommit);
      }),
    );

    it.effect("unstages a staged gitlink in a repository without HEAD", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        const sub = yield* makeTmpDir();
        yield* initRepoWithoutCommit(tmp);
        yield* initRepoWithCommit(sub);
        const subCommit = yield* git(sub, ["rev-parse", "HEAD"]);

        yield* git(tmp, ["update-index", "--add", "--cacheinfo", `160000,${subCommit},sub`]);
        yield* Effect.promise(() => fs.mkdir(path.join(tmp, "sub"), { recursive: true }));
        yield* writeTextFile(path.join(tmp, "sub", "nested.txt"), "nested\n");

        const core = yield* GitCore;
        yield* core.discardFiles(tmp, ["sub"]);

        expect(yield* git(tmp, ["ls-files"])).toBe("");
        // The checkout is untracked after the unstage, so it stays in place.
        expect(existsSync(path.join(tmp, "sub", "nested.txt"))).toBe(true);
        expect(yield* git(tmp, ["status", "--porcelain"])).toBe("?? sub/");
      }),
    );

    it.effect("restores a partially staged file to HEAD content", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const core = yield* GitCore;
        const readmePath = path.join(tmp, "README.md");

        yield* writeTextFile(readmePath, "staged\n");
        yield* git(tmp, ["add", "README.md"]);
        yield* writeTextFile(readmePath, "working tree\n");

        yield* core.discardFiles(tmp, ["README.md"]);

        expect(yield* readTextFile(readmePath)).toBe("# test\n");
        expect(yield* git(tmp, ["status", "--porcelain"])).toBe("");
      }),
    );

    it.effect("unstages a staged submodule without removing its checkout", () =>
      Effect.gen(function* () {
        const superRepo = yield* makeTmpDir();
        const sub = yield* makeTmpDir();
        yield* initRepoWithCommit(superRepo);
        yield* initRepoWithCommit(sub);
        yield* writeTextFile(path.join(sub, "f.txt"), "f\n");
        yield* git(sub, ["add", "."]);
        yield* git(sub, ["commit", "-m", "add f"]);

        const added = yield* Effect.exit(
          git(superRepo, ["-c", "protocol.file.allow=always", "submodule", "add", sub, "sm"]),
        );
        // Local-path submodules depend on the environment's protocol policy; fail
        // here so the gitlink path below is never silently skipped.
        expect(Exit.isSuccess(added)).toBe(true);
        expect(yield* git(superRepo, ["status", "--porcelain"])).toBe("A  .gitmodules\nA  sm");

        const core = yield* GitCore;
        yield* core.discardFiles(superRepo, ["sm"]);

        expect(yield* git(superRepo, ["ls-files", "--", "sm"])).toBe("");
        // The checkout holds uncommitted work, so the discard must keep it.
        expect(existsSync(path.join(superRepo, "sm"))).toBe(true);
        expect(existsSync(path.join(superRepo, "sm", "f.txt"))).toBe(true);
        expect(existsSync(path.join(superRepo, "sm", ".git"))).toBe(true);
        // `.gitmodules` is a separate path, so discarding only the submodule
        // leaves its staged config entry in place.
        expect(yield* git(superRepo, ["status", "--porcelain"])).toBe("A  .gitmodules\n?? sm/");
      }),
    );

    it.effect("refuses to discard an untracked nested repository", () =>
      Effect.gen(function* () {
        const tmp = yield* makeTmpDir();
        yield* initRepoWithCommit(tmp);
        const vendor = path.join(tmp, "vendor");
        yield* initRepoWithCommit(vendor);

        const core = yield* GitCore;
        const failed = yield* Effect.exit(core.discardFiles(tmp, ["vendor"]));

        expect(Exit.isFailure(failed)).toBe(true);
        expect(existsSync(path.join(vendor, ".git"))).toBe(true);
        expect(yield* readTextFile(path.join(vendor, "README.md"))).toBe("# test\n");
      }),
    );

    it.effect("requires .gitmodules before restoring a removed submodule", () =>
      Effect.gen(function* () {
        const superRepo = yield* makeTmpDir();
        const sub = yield* makeTmpDir();
        yield* initRepoWithCommit(superRepo);
        yield* initRepoWithCommit(sub);

        yield* git(superRepo, ["-c", "protocol.file.allow=always", "submodule", "add", sub, "sub"]);
        yield* git(superRepo, ["commit", "-m", "add submodule"]);
        // `git rm` stages both the gitlink deletion and the `.gitmodules`
        // removal; the working config no longer maps `sub`.
        yield* git(superRepo, ["rm", "sub"]);
        expect(yield* git(superRepo, ["status", "--porcelain"])).toBe("M  .gitmodules\nD  sub");

        const core = yield* GitCore;
        const failed = yield* Effect.exit(core.discardFiles(superRepo, ["sub"]));

        // Failing before the restore leaves both the index and worktree intact.
        expect(Exit.isFailure(failed)).toBe(true);
        expect(yield* git(superRepo, ["status", "--porcelain"])).toBe("M  .gitmodules\nD  sub");

        // Discarding the config change first makes the submodule mapping
        // available, so the gitlink restore can populate the checkout.
        yield* git(superRepo, [
          "restore",
          "--source=HEAD",
          "--staged",
          "--worktree",
          "--",
          ".gitmodules",
        ]);
        yield* core.discardFiles(superRepo, ["sub"]);

        expect(yield* git(superRepo, ["status", "--porcelain"])).toBe("");
        expect((yield* git(superRepo, ["submodule", "status"])).startsWith("-")).toBe(false);
        expect(existsSync(path.join(superRepo, "sub", "README.md"))).toBe(true);
      }),
    );

    it.effect("restores a gitlink mapped only by the index .gitmodules", () =>
      Effect.gen(function* () {
        const superRepo = yield* makeTmpDir();
        const sub = yield* makeTmpDir();
        yield* initRepoWithCommit(superRepo);
        yield* initRepoWithCommit(sub);

        const added = yield* Effect.exit(
          git(superRepo, ["-c", "protocol.file.allow=always", "submodule", "add", sub, "sub"]),
        );
        expect(Exit.isSuccess(added)).toBe(true);
        yield* git(superRepo, ["commit", "-m", "add submodule"]);

        // A staged gitlink deletion and a deleted working `.gitmodules` leave the
        // mapping only in the index blob.
        yield* Effect.promise(() => fs.rm(path.join(superRepo, "sub"), { recursive: true }));
        yield* Effect.promise(() => fs.rm(path.join(superRepo, ".gitmodules")));
        yield* git(superRepo, ["rm", "--cached", "sub"]);
        expect(yield* git(superRepo, ["status", "--porcelain"])).toBe("D .gitmodules\nD  sub");

        const core = yield* GitCore;
        yield* core.discardFiles(superRepo, ["sub"]);

        expect(existsSync(path.join(superRepo, "sub", "README.md"))).toBe(true);
        expect(yield* git(superRepo, ["status", "--porcelain"])).toBe("D .gitmodules");
      }),
    );
  });
});
