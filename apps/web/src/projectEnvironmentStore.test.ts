import { ProjectId } from "@synara/contracts";
import { assert, beforeEach, describe, expect, it } from "vitest";

import { useProjectEnvironmentStore } from "./projectEnvironmentStore";

const PROJECT_A = ProjectId.makeUnsafe("project-a");
const PROJECT_B = ProjectId.makeUnsafe("project-b");

describe("project environment preferences", () => {
  beforeEach(() => {
    useProjectEnvironmentStore.setState(useProjectEnvironmentStore.getInitialState(), true);
  });

  it("remembers each project's latest choice independently", () => {
    const { setProjectEnvMode } = useProjectEnvironmentStore.getState();
    setProjectEnvMode(PROJECT_A, "worktree");
    expect(useProjectEnvironmentStore.getState().envModeByProjectId[PROJECT_B]).toBeUndefined();

    setProjectEnvMode(PROJECT_B, "worktree");
    setProjectEnvMode(PROJECT_A, "local");
    expect(useProjectEnvironmentStore.getState().envModeByProjectId).toEqual({
      [PROJECT_A]: "local",
      [PROJECT_B]: "worktree",
    });
  });

  it("restores both choices from persisted storage", async () => {
    const { setProjectEnvMode, setProjectWorktreeBaseBranch } =
      useProjectEnvironmentStore.getState();
    setProjectEnvMode(PROJECT_A, "local");
    setProjectEnvMode(PROJECT_B, "worktree");
    setProjectWorktreeBaseBranch(PROJECT_A, "develop");
    setProjectWorktreeBaseBranch(PROJECT_A, "main");
    setProjectWorktreeBaseBranch(PROJECT_B, "release");
    const { name, storage } = useProjectEnvironmentStore.persist.getOptions();
    assert(name);
    assert(storage);
    const saved = await storage.getItem(name);
    assert(saved);

    useProjectEnvironmentStore.setState(useProjectEnvironmentStore.getInitialState(), true);
    await storage.setItem(name, saved);
    await useProjectEnvironmentStore.persist.rehydrate();

    expect(useProjectEnvironmentStore.getState().envModeByProjectId).toEqual({
      [PROJECT_A]: "local",
      [PROJECT_B]: "worktree",
    });
    expect(useProjectEnvironmentStore.getState().worktreeBaseBranchByProjectId).toEqual({
      [PROJECT_A]: "main",
      [PROJECT_B]: "release",
    });
  });

  it("ignores invalid stored choices while preserving valid preferences", () => {
    const { merge } = useProjectEnvironmentStore.persist.getOptions();
    expect(
      merge!(
        {
          envModeByProjectId: { [PROJECT_A]: "worktree", [PROJECT_B]: "invalid" },
          worktreeBaseBranchByProjectId: { [PROJECT_A]: "main", [PROJECT_B]: 7 },
        },
        useProjectEnvironmentStore.getState(),
      ),
    ).toMatchObject({
      envModeByProjectId: { [PROJECT_A]: "worktree" },
      worktreeBaseBranchByProjectId: { [PROJECT_A]: "main" },
    });
  });
});
