import { describe, expect, it } from "vitest";

import { resolveGitPaneCwd } from "./GitPanel";

describe("resolveGitPaneCwd", () => {
  const cwd = (worktreePath: string | null, workingDirectory: string | null) =>
    resolveGitPaneCwd({ worktreePath, workingDirectory }, "/repos/new");

  it("follows a moved thread to the folder it still works in", () => {
    expect(cwd(null, "/repos/old")).toBe("/repos/old");
    expect(cwd("/worktrees/old", "/repos/old")).toBe("/worktrees/old");
  });

  it("stays at the project root for a folder inside it, since staged paths are relative", () => {
    expect(cwd(null, "/repos/new/packages/web")).toBe("/repos/new");
    expect(cwd(null, null)).toBe("/repos/new");
  });
});
