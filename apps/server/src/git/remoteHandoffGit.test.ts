// Exercises portable handoff on independent on-disk Git clones.
// Tests cover Git state, destination ownership and refusal before writes.
import * as fs from "node:fs/promises";
import path from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { Deferred, Effect, Fiber, FileSystem, Layer } from "effect";
import { expect, test } from "vitest";

import { ServerConfig } from "../config";
import { GitCoreLive } from "./Layers/GitCore";
import {
  captureRemoteHandoffGit,
  cleanupRemoteHandoffGit,
  describeRemoteHandoffGitDestination,
  readRemoteHandoffGitOwnership,
  restoreRemoteHandoffGit,
} from "./remoteHandoffGit";
import { GitCore } from "./Services/GitCore";

const runtime = GitCoreLive.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "handoff-git-runtime-" })),
  Layer.provideMerge(NodeServices.layer),
);

const git = (cwd: string, ...args: string[]) =>
  Effect.gen(function* () {
    const core = yield* GitCore;
    return (yield* core.execute({
      cwd,
      args,
      operation: "remoteHandoffGit.test",
      timeoutMs: 10_000,
    })).stdout.trimEnd();
  });

const fixture = Effect.gen(function* () {
  const files = yield* FileSystem.FileSystem;
  const root = yield* files.makeTempDirectoryScoped({ prefix: "synara-handoff-git-test-" });
  const source = path.join(root, "source");
  const destination = path.join(root, "destination");
  const worktreePath = path.join(root, "installed");
  const artifactPath = path.join(root, "handoff.pack");
  yield* files.makeDirectory(source);
  yield* git(source, "init", "--initial-branch=main");
  yield* Effect.promise(() =>
    Promise.all([
      fs.writeFile(path.join(source, "tracked"), "committed\n"),
      fs.writeFile(path.join(source, "delete"), "deleted later\n"),
      fs.writeFile(path.join(source, ".gitignore"), "private.env\n"),
    ]),
  );
  yield* git(source, "config", "user.name", "Handoff Test");
  yield* git(source, "config", "user.email", "handoff@example.com");
  yield* git(source, "config", "commit.gpgsign", "false");
  yield* git(source, "add", ".");
  yield* git(source, "commit", "-m", "shared base");
  yield* git(root, "clone", "--no-local", "--", source, destination);
  yield* git(destination, "config", "user.name", "Handoff Test");
  yield* git(destination, "config", "user.email", "handoff@example.com");
  yield* git(destination, "config", "commit.gpgsign", "false");
  return { source, destination, artifactPath, worktreePath };
});

test(
  "restores committed, staged and unstaged state across independently advanced clones",
  () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { source, destination, artifactPath, worktreePath } = yield* fixture;
          yield* Effect.promise(() =>
            fs.writeFile(path.join(destination, "local-only"), "destination commit\n"),
          );
          yield* git(destination, "add", "local-only");
          yield* git(destination, "commit", "-m", "destination ahead");
          yield* Effect.promise(() =>
            fs.writeFile(path.join(destination, "tracked"), "destination dirty\n"),
          );
          yield* Effect.promise(() =>
            fs.writeFile(path.join(source, "unpushed"), "source commit\n"),
          );
          yield* git(source, "add", "unpushed");
          yield* git(source, "commit", "-m", "source ahead");
          yield* git(source, "checkout", "--detach", "HEAD");
          yield* Effect.promise(() => fs.writeFile(path.join(source, "tracked"), "staged\n"));
          yield* git(source, "add", "tracked");
          yield* Effect.promise(() =>
            Promise.all([
              fs.writeFile(path.join(source, "tracked"), "unstaged\n"),
              fs.writeFile(
                path.join(source, "-untracked [binary]"),
                Uint8Array.of(0, 0xff, 0xfe, 0),
              ),
              fs.writeFile(path.join(source, "private.env"), "ignore this"),
              fs.unlink(path.join(source, "delete")),
            ]),
          );
          if (process.platform !== "win32")
            yield* Effect.promise(() => fs.chmod(path.join(source, "tracked"), 0o755));

          const before = yield* git(source, "status", "--porcelain=v1", "--untracked-files=all");
          const sourceIndex = yield* Effect.promise(() =>
            fs.readFile(path.join(source, ".git/index")),
          );
          const sourceObjects = yield* git(source, "count-objects", "-v");
          const base = yield* describeRemoteHandoffGitDestination({ cwd: destination });
          const artifact = yield* captureRemoteHandoffGit({ cwd: source, ...base, artifactPath });
          const input = {
            cwd: destination,
            artifactPath,
            artifact,
            worktreePath,
            expectedDestinationHead: base.baseCommit,
          };
          expect(artifact.baseCommit).not.toBe(base.baseCommit);
          const restored = yield* restoreRemoteHandoffGit(input);
          expect(yield* restoreRemoteHandoffGit(input)).toEqual(restored);
          expect(yield* git(restored.worktreePath, "rev-parse", "HEAD")).toBe(
            yield* git(source, "rev-parse", "HEAD"),
          );
          expect(yield* git(restored.worktreePath, "show", ":tracked")).toBe("staged");
          expect(
            yield* git(restored.worktreePath, "status", "--porcelain=v1", "--untracked-files=all"),
          ).toBe(before);
          expect(
            yield* Effect.promise(() =>
              fs.readFile(path.join(restored.worktreePath, "tracked"), "utf8"),
            ),
          ).toBe("unstaged\n");
          expect(
            yield* Effect.promise(() =>
              fs.readFile(path.join(restored.worktreePath, "-untracked [binary]")),
            ),
          ).toEqual(Buffer.from([0, 0xff, 0xfe, 0]));
          expect(yield* Effect.promise(() => fs.readdir(restored.worktreePath))).not.toContain(
            "private.env",
          );
          expect(yield* git(destination, "rev-parse", "HEAD")).toBe(base.baseCommit);
          expect(
            yield* Effect.promise(() => fs.readFile(path.join(destination, "tracked"), "utf8")),
          ).toBe("destination dirty\n");
          expect(yield* Effect.promise(() => fs.readFile(path.join(source, ".git/index")))).toEqual(
            sourceIndex,
          );
          expect(yield* git(source, "count-objects", "-v")).toBe(sourceObjects);
        }),
      ).pipe(Effect.provide(runtime)),
    ),
  30_000,
);

test(
  "refuses corrupt packs and occupied paths, and retains changed handoff worktrees",
  () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { source, destination, artifactPath, worktreePath } = yield* fixture;
          const base = yield* describeRemoteHandoffGitDestination({ cwd: destination });
          const artifact = yield* captureRemoteHandoffGit({ cwd: source, ...base, artifactPath });
          const input = { cwd: destination, artifactPath, artifact, worktreePath };
          const failure = (effect: ReturnType<typeof restoreRemoteHandoffGit>) =>
            effect.pipe(
              Effect.flip,
              Effect.map((error) => error.detail),
            );
          const corrupt = { ...input, artifact: { ...artifact, sha256: "0".repeat(64) } };
          expect(yield* failure(restoreRemoteHandoffGit(corrupt))).toMatch(/checksum/);
          yield* Effect.promise(() => fs.mkdir(worktreePath));
          yield* Effect.promise(() => fs.writeFile(path.join(worktreePath, "mine"), "user file"));
          expect(yield* failure(restoreRemoteHandoffGit(input))).toMatch(
            /managed worktree|linked Git worktree/,
          );
          expect(
            yield* Effect.promise(() => fs.readFile(path.join(worktreePath, "mine"), "utf8")),
          ).toBe("user file");
          yield* Effect.promise(() => fs.rm(worktreePath, { recursive: true }));

          const installed = yield* restoreRemoteHandoffGit(input);
          expect(yield* readRemoteHandoffGitOwnership(input)).toBe(installed.ownership);
          yield* Effect.promise(() =>
            fs.writeFile(path.join(installed.worktreePath, "private.env"), "new private work"),
          );
          expect(
            yield* cleanupRemoteHandoffGit({ ...input, ownership: installed.ownership }).pipe(
              Effect.flip,
            ),
          ).toMatchObject({
            detail: expect.stringMatching(/changed/),
          });
          yield* Effect.promise(() => fs.unlink(path.join(installed.worktreePath, "private.env")));
          yield* cleanupRemoteHandoffGit({ ...input, ownership: installed.ownership });
          expect(yield* readRemoteHandoffGitOwnership(input)).toBeNull();
        }),
      ).pipe(Effect.provide(runtime)),
    ),
  30_000,
);

test(
  "refuses active source filters without executing the configured filter",
  () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { source, destination, artifactPath } = yield* fixture;
          yield* Effect.promise(() =>
            fs.writeFile(path.join(source, ".gitattributes"), "tracked filter=handoff\n"),
          );
          yield* git(source, "config", "filter.handoff.clean", "touch filter-ran");
          const base = yield* describeRemoteHandoffGitDestination({ cwd: destination });
          const capture = yield* captureRemoteHandoffGit({
            cwd: source,
            ...base,
            artifactPath,
          }).pipe(Effect.flip);
          expect(capture.detail).toMatch(/custom filters/);
          expect(yield* Effect.promise(() => fs.readdir(source))).not.toContain("filter-ran");
        }),
      ).pipe(Effect.provide(runtime)),
    ),
  30_000,
);

test(
  "interrupting an unfinished install releases its worktree so the same operation can retry",
  () =>
    Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const { source, destination, artifactPath, worktreePath } = yield* fixture;
          const base = yield* describeRemoteHandoffGitDestination({ cwd: destination });
          const artifact = yield* captureRemoteHandoffGit({ cwd: source, ...base, artifactPath });
          const input = { cwd: destination, artifactPath, artifact, worktreePath };
          const core = yield* GitCore;
          const started = yield* Deferred.make<void>();
          const blocked = restoreRemoteHandoffGit(input).pipe(
            Effect.provideService(GitCore, {
              ...core,
              execute: (command) => {
                const result = core.execute(command);
                const worktree = command.args.indexOf("worktree");
                return worktree >= 0 && command.args[worktree + 1] === "add"
                  ? result.pipe(
                      Effect.tap(() =>
                        Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)),
                      ),
                    )
                  : result;
              },
            }),
          );
          const fiber = yield* Effect.forkScoped(blocked);
          yield* Deferred.await(started).pipe(Effect.timeout(10_000));
          expect(yield* readRemoteHandoffGitOwnership(input)).toMatch(/^[a-f0-9-]+$/);
          yield* Fiber.interrupt(fiber);
          expect(yield* git(destination, "worktree", "list", "--porcelain")).not.toContain(
            worktreePath,
          );
          expect(yield* readRemoteHandoffGitOwnership(input)).toBeNull();
          expect((yield* restoreRemoteHandoffGit(input)).headCommit).toBe(artifact.headCommit);
        }),
      ).pipe(Effect.provide(runtime)),
    ),
  30_000,
);
