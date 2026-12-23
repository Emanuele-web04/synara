import { executionStorage } from "./lib/hosts/executionStorage";
import type { ProjectId, ThreadEnvironmentMode } from "@synara/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { createMemoryStorage } from "./lib/storage";
import { isPlainObject, sanitizeStringKeyedRecord } from "./persistedRecord";

interface ProjectEnvironmentStoreState {
  envModeByProjectId: Partial<Record<ProjectId, ThreadEnvironmentMode>>;
  /** The branch the user last picked as the base for a new worktree. */
  worktreeBaseBranchByProjectId: Partial<Record<ProjectId, string>>;
  setProjectEnvMode: (projectId: ProjectId, envMode: ThreadEnvironmentMode) => void;
  setProjectWorktreeBaseBranch: (projectId: ProjectId, branch: string) => void;
}

const storage = typeof localStorage !== "undefined" ? executionStorage : createMemoryStorage();

export const useProjectEnvironmentStore = create<ProjectEnvironmentStoreState>()(
  persist(
    (set) => ({
      envModeByProjectId: {},
      worktreeBaseBranchByProjectId: {},
      setProjectEnvMode: (projectId, envMode) =>
        set((state) =>
          state.envModeByProjectId[projectId] === envMode
            ? state
            : { envModeByProjectId: { ...state.envModeByProjectId, [projectId]: envMode } },
        ),
      setProjectWorktreeBaseBranch: (projectId, branch) =>
        set((state) =>
          state.worktreeBaseBranchByProjectId[projectId] === branch
            ? state
            : {
                worktreeBaseBranchByProjectId: {
                  ...state.worktreeBaseBranchByProjectId,
                  [projectId]: branch,
                },
              },
        ),
    }),
    {
      name: "synara:project-environment:v1",
      storage: createJSONStorage(() => storage),
      partialize: (state) => ({
        envModeByProjectId: state.envModeByProjectId,
        worktreeBaseBranchByProjectId: state.worktreeBaseBranchByProjectId,
      }),
      merge: (persisted, current) => ({
        ...current,
        envModeByProjectId: sanitizeStringKeyedRecord(
          isPlainObject(persisted) ? persisted.envModeByProjectId : undefined,
          (value) => (value === "local" || value === "worktree" ? value : null),
        ),
        worktreeBaseBranchByProjectId: sanitizeStringKeyedRecord(
          isPlainObject(persisted) ? persisted.worktreeBaseBranchByProjectId : undefined,
          (value) => (typeof value === "string" && value.length > 0 ? value : null),
        ),
      }),
    },
  ),
);
