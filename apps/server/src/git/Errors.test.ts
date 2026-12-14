// FILE: Errors.test.ts
// Purpose: Covers the shared Git error classification helpers.
// Layer: Server Git unit tests
import { PlatformError } from "effect";
import { describe, expect, it } from "vitest";

import {
  GIT_ENGLISH_MESSAGES_ENV,
  GitCommandError,
  isMissingGitCwdError,
  isNotAGitRepositoryResult,
} from "./Errors.ts";

const NOT_A_REPOSITORY = "fatal: not a git repository (or any of the parent directories): .git\n";

describe("isNotAGitRepositoryResult", () => {
  it("recognises Git's plain-folder exit", () => {
    expect(isNotAGitRepositoryResult({ code: 128, stderr: NOT_A_REPOSITORY })).toBe(true);
    expect(isNotAGitRepositoryResult({ code: 128, stderr: "Fatal: Not A Git Repository" })).toBe(
      true,
    );
  });

  it("does not treat other failures as absence", () => {
    // A repository Git refuses to open also exits 128.
    expect(
      isNotAGitRepositoryResult({
        code: 128,
        stderr: "fatal: detected dubious ownership in repository at '/repo'",
      }),
    ).toBe(false);
    expect(isNotAGitRepositoryResult({ code: 1, stderr: NOT_A_REPOSITORY })).toBe(false);
    expect(isNotAGitRepositoryResult({ code: 128, stderr: "" })).toBe(false);
    // A translated line is not recognised, which is why callers pin the locale.
    expect(
      isNotAGitRepositoryResult({
        code: 128,
        stderr: "fatal: kein Git-Repository (oder irgendein Elternverzeichnis): .git",
      }),
    ).toBe(false);
  });
});

describe("GIT_ENGLISH_MESSAGES_ENV", () => {
  it("pins Git to the C locale", () => {
    expect(GIT_ENGLISH_MESSAGES_ENV).toEqual({ LC_ALL: "C" });
  });
});

describe("isMissingGitCwdError", () => {
  const spawnError = (input: {
    readonly cwd: string;
    readonly tag: "NotFound" | "PermissionDenied";
    readonly module: string;
    readonly method: string;
    readonly pathOrDescriptor: string;
  }) => {
    const cause = PlatformError.systemError({
      _tag: input.tag,
      module: input.module,
      method: input.method,
      pathOrDescriptor: input.pathOrDescriptor,
    });
    return new GitCommandError({
      operation: "test",
      command: "git status",
      cwd: input.cwd,
      detail: `${cause.message} - failed to spawn.`,
      cause,
    });
  };

  it("treats a missing working folder as absence", () => {
    expect(
      isMissingGitCwdError(
        spawnError({
          cwd: "/work/gone",
          tag: "NotFound",
          module: "FileSystem",
          method: "access",
          pathOrDescriptor: "/work/gone",
        }),
      ),
    ).toBe(true);
  });

  it("keeps a missing git binary a failure", () => {
    expect(
      isMissingGitCwdError(
        spawnError({
          cwd: "/work/repo",
          tag: "NotFound",
          module: "ChildProcess",
          method: "spawn",
          pathOrDescriptor: "git status",
        }),
      ),
    ).toBe(false);
  });

  it("keeps an unreadable working folder a failure", () => {
    expect(
      isMissingGitCwdError(
        spawnError({
          cwd: "/work/locked/in",
          tag: "PermissionDenied",
          module: "FileSystem",
          method: "access",
          pathOrDescriptor: "/work/locked/in",
        }),
      ),
    ).toBe(false);
  });

  it("keeps a timeout a failure", () => {
    expect(
      isMissingGitCwdError(
        new GitCommandError({
          operation: "test",
          command: "git status",
          cwd: "/work/repo",
          detail: "git status timed out.",
        }),
      ),
    ).toBe(false);
  });

  it("still recognises an error that only carries the errno text", () => {
    expect(
      isMissingGitCwdError(
        new GitCommandError({
          operation: "test",
          command: "git status",
          cwd: "/work/gone",
          detail: "ENOENT: no such file or directory",
        }),
      ),
    ).toBe(true);
  });

  it("is not fooled by an ENOENT-like cwd or command in an unrelated failure", () => {
    const cwd = "/work/enoent/not a directory";
    // A structured spawn failure for a missing binary in such a folder.
    expect(
      isMissingGitCwdError(
        spawnError({
          cwd,
          tag: "NotFound",
          module: "ChildProcess",
          method: "spawn",
          pathOrDescriptor: "git status",
        }),
      ),
    ).toBe(false);
    // An unreadable folder whose path embeds the word.
    expect(
      isMissingGitCwdError(
        spawnError({
          cwd,
          tag: "PermissionDenied",
          module: "FileSystem",
          method: "access",
          pathOrDescriptor: cwd,
        }),
      ),
    ).toBe(false);
    // A plain failure whose rendered message embeds the cwd.
    expect(
      isMissingGitCwdError(
        new GitCommandError({
          operation: "test",
          command: "git status",
          cwd,
          detail: "fatal: detected dubious ownership",
        }),
      ),
    ).toBe(false);
    // A timeout whose command line embeds the word.
    expect(
      isMissingGitCwdError(
        new GitCommandError({
          operation: "test",
          command: "git checkout enoent",
          cwd: "/work/repo",
          detail: "git checkout enoent timed out.",
        }),
      ),
    ).toBe(false);
  });
});
