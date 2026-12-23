import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { Effect, Layer } from "effect";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ServerConfig } from "../config";
import { GitCoreLive } from "../git/Layers/GitCore";
import { isLinkedWorktreeOf } from "./localPreviewWorktrees";

const GitLayer = GitCoreLive.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "synara-linked-worktree-" })),
  Layer.provide(NodeServices.layer),
);

const isLinked = (cwd: string, worktreePath: string) =>
  Effect.runPromise(isLinkedWorktreeOf(cwd, worktreePath).pipe(Effect.provide(GitLayer)));

describe("isLinkedWorktreeOf", () => {
  let root: string;
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], { cwd });

  beforeAll(() => {
    root = mkdtempSync(path.join(os.tmpdir(), "synara-linked-worktree-"));
    for (const name of ["repo", "other"]) {
      const repo = path.join(root, name);
      mkdirSync(path.join(repo, "packages"), { recursive: true });
      git(repo, "init", "-q");
      git(repo, "commit", "-q", "--allow-empty", "-m", "init");
      git(repo, "worktree", "add", "-q", path.join(root, `${name}-worktree`));
    }
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it("accepts only the project repository's own linked worktrees", async () => {
    const repo = path.join(root, "repo");

    expect(await isLinked(repo, path.join(root, "repo-worktree"))).toBe(true);
    expect(await isLinked(path.join(repo, "packages"), path.join(root, "repo-worktree"))).toBe(
      true,
    );
    expect(await isLinked(repo, repo)).toBe(false);
    expect(await isLinked(path.join(repo, "packages"), repo)).toBe(false);
    expect(await isLinked(repo, path.join(root, "other-worktree"))).toBe(false);
    expect(await isLinked(repo, path.join(root, "missing"))).toBe(false);
    expect(await isLinked(repo, root)).toBe(false);
  });
});
