import { describe, expect, it } from "vitest";

import { projectScriptRuntimeEnv } from "./projectScripts";

describe("projectScriptRuntimeEnv", () => {
  it("builds default runtime env for scripts", () => {
    const env = projectScriptRuntimeEnv({
      project: { cwd: "/repo" },
      worktreePath: "/repo/worktree-a",
    });

    expect(env).toMatchObject({
      SYNARA_PROJECT_ROOT: "/repo",
      SYNARA_WORKTREE_PATH: "/repo/worktree-a",
    });
  });

  it("allows overriding runtime env values", () => {
    const env = projectScriptRuntimeEnv({
      project: { cwd: "/repo" },
      extraEnv: {
        SYNARA_PROJECT_ROOT: "/custom-root",
        CUSTOM_FLAG: "1",
      },
    });

    expect(env.SYNARA_PROJECT_ROOT).toBe("/custom-root");
    expect(env.CUSTOM_FLAG).toBe("1");
    expect(env.SYNARA_WORKTREE_PATH).toBeUndefined();
  });
});
