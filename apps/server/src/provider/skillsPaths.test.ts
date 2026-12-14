// FILE: skillsPaths.test.ts
// Purpose: Verifies skill path validation, writable-root resolution, and trash layout.
// Layer: Provider filesystem helper tests
// Depends on: skillsPaths and no filesystem fixtures.

import * as nodePath from "node:path";

import { describe, expect, it } from "vitest";

import {
  parseSkillRelativePath,
  resolveSkillRoot,
  resolveSkillTarget,
  SkillOperationError,
  skillTrashEntryName,
  skillTrashRoot,
} from "./skillsPaths.ts";

function expectCode(action: () => unknown, code: SkillOperationError["code"]): SkillOperationError {
  try {
    action();
  } catch (cause) {
    expect(cause).toBeInstanceOf(SkillOperationError);
    const error = cause as SkillOperationError;
    expect(error).toMatchObject({ name: "SkillOperationError", code });
    return error;
  }
  throw new Error(`Expected a SkillOperationError with code ${code}`);
}

describe("parseSkillRelativePath", () => {
  it("accepts nested folders and normalizes separators", () => {
    expect(parseSkillRelativePath("team/alpha")).toEqual({
      segments: ["team", "alpha"],
      relativePath: nodePath.join("team", "alpha"),
    });
    if (process.platform === "win32") {
      expect(parseSkillRelativePath("team\\alpha").segments).toEqual(["team", "alpha"]);
    }
    expect(parseSkillRelativePath("alpha").segments).toEqual(["alpha"]);
  });

  it.each([
    ["absolute posix", "/etc/skills"],
    ["absolute windows", "C:\\skills\\alpha"],
    ["unc", "\\\\server\\share\\alpha"],
    ["nul", "alpha\u0000beta"],
    ["newline", "alpha\nbeta"],
    ["parent segment", "../alpha"],
    ["nested parent", "team/../alpha"],
    ["dot segment", "./alpha"],
    ["empty segment", "team//alpha"],
    ["trailing separator", "alpha/"],
    ["leading whitespace", " alpha"],
    ["trailing whitespace", "alpha "],
    ["alternate data stream", "alpha:stream"],
    ["trailing dot", "alpha."],
    ["reserved windows name", "con"],
    ["reserved windows name with extension", "nul.md"],
    ["too deep", "a/b/c"],
    ["empty", ""],
    ["overlong", "a".repeat(513)],
  ])("rejects %s", (_label, relativePath) => {
    expectCode(() => parseSkillRelativePath(relativePath), "INVALID");
  });
});

describe("resolveSkillRoot", () => {
  const baseDir = nodePath.join("/tmp", "synara-base");
  const homeDir = nodePath.join("/tmp", "synara-home");
  const cwd = nodePath.join("/tmp", "synara-project");

  it("keeps the home skill folder outside project mutations in every flavor", () => {
    expectCode(
      () =>
        resolveSkillRoot({
          homeDir,
          baseDir,
          target: { scope: "project", cwd: homeDir, relativePath: "alpha" },
        }),
      "INVALID",
    );
  });

  it("resolves the global root under the Synara base directory", () => {
    const resolved = resolveSkillRoot({
      baseDir,
      homeDir,
      target: { scope: "global", relativePath: "alpha" },
    });
    expect(resolved).toEqual({
      scope: "global",
      root: nodePath.join(baseDir, "skills"),
      cwd: undefined,
    });
  });

  it("resolves the project root under the workspace", () => {
    const resolved = resolveSkillRoot({
      baseDir,
      homeDir,
      cwd,
      target: { scope: "project", relativePath: "alpha" },
    });
    expect(resolved).toEqual({
      scope: "project",
      root: nodePath.join(cwd, ".synara", "skills"),
      cwd,
    });
  });

  it("falls back to target.cwd for project scope", () => {
    const resolved = resolveSkillTarget({
      baseDir,
      homeDir,
      target: { scope: "project", cwd, relativePath: "team/alpha" },
    });
    expect(resolved.directory).toBe(nodePath.join(cwd, ".synara", "skills", "team", "alpha"));
  });

  it("rejects a project scope without a workspace", () => {
    expectCode(
      () =>
        resolveSkillRoot({
          baseDir,
          homeDir,
          target: { scope: "project", relativePath: "alpha" },
        }),
      "INVALID",
    );
  });

  it("rejects a relative or non-canonical project workspace", () => {
    expectCode(
      () =>
        resolveSkillRoot({
          baseDir,
          homeDir,
          cwd: "project",
          target: { scope: "project", relativePath: "alpha" },
        }),
      "INVALID",
    );
    expectCode(
      () =>
        resolveSkillRoot({
          baseDir,
          homeDir,
          cwd: "/tmp/project/../other",
          target: { scope: "project", relativePath: "alpha" },
        }),
      "INVALID",
    );
  });

  it("rejects a relative base directory", () => {
    expectCode(
      () =>
        resolveSkillRoot({
          baseDir: "relative/base",
          homeDir,
          target: { scope: "global", relativePath: "alpha" },
        }),
      "INVALID",
    );
  });
});

describe("trash layout", () => {
  const baseDir = nodePath.join("/tmp", "synara-base");
  const cwd = nodePath.join("/tmp", "synara-project");

  it("keeps trash under the same authority as the writable roots", () => {
    expect(skillTrashRoot({ baseDir, scope: "global" })).toBe(
      nodePath.join(baseDir, "trash", "skills"),
    );
    expect(skillTrashRoot({ baseDir, scope: "project", cwd })).toBe(
      nodePath.join(cwd, ".synara", "trash", "skills"),
    );
  });

  it("builds a sortable unique entry name", () => {
    const now = new Date("2026-12-07T08:11:12.345Z");
    const first = skillTrashEntryName(now);
    const second = skillTrashEntryName(now);
    expect(first.startsWith("2026-12-07T08-11-12-345Z-")).toBe(true);
    expect(first).not.toBe(second);
  });
});
