import { getExecutionStorage } from "./lib/hosts/executionStorage";
// FILE: pinnedProjectsStore.ts
// Purpose: Persists sidebar project pin ids with the shared pin ordering cap.
// Layer: UI state store
// Exports: usePinnedProjectsStore

import { MAX_PINNED_PROJECTS, type ProjectId, type SpaceId } from "@synara/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { normalizePinnedIds, pinId, prunePinnedIds, unpinId } from "./pinning.logic";
import { spaceKey } from "./lib/spaceGrouping";
import type { Project } from "./types";

interface PinnedProjectsStoreState {
  pinnedProjectIds: ProjectId[];
  pinnedBySpace: Record<string, ProjectId[]>;
  toggleSpaceProjectPin: (spaceId: SpaceId | null, projectId: ProjectId) => boolean;
  pinProject: (projectId: ProjectId) => boolean;
  unpinProject: (projectId: ProjectId) => void;
  restoreProjectPin: (projectId: ProjectId, before: PinnedProjectsStoreState) => void;
  prunePinnedProjects: (
    projectIds: readonly ProjectId[],
    projectsById?: ReadonlyMap<ProjectId, Pick<Project, "spaceId">>,
  ) => void;
}

const PINNED_PROJECTS_STORAGE_KEY = "synara:pinned-projects:v1";
const PINNED_PROJECTS_OPTIONS = { maxCount: MAX_PINNED_PROJECTS } as const;

export const usePinnedProjectsStore = create<PinnedProjectsStoreState>()(
  persist(
    (set, get) => ({
      pinnedProjectIds: [],
      pinnedBySpace: {},
      toggleSpaceProjectPin: (spaceId, projectId) => {
        const key = spaceKey(spaceId);
        const pins = get().pinnedBySpace[key] ?? [];
        const result = pins.includes(projectId)
          ? unpinId(pins, projectId)
          : pinId(pins, projectId, PINNED_PROJECTS_OPTIONS);
        if (result.changed) {
          set((state) => ({ pinnedBySpace: { ...state.pinnedBySpace, [key]: result.pinnedIds } }));
        }
        return !result.rejected;
      },
      pinProject: (projectId) => {
        if (projectId.length === 0) return false;
        const result = pinId(get().pinnedProjectIds, projectId, PINNED_PROJECTS_OPTIONS);
        if (result.rejected) {
          return false;
        }
        if (result.changed) {
          set({ pinnedProjectIds: result.pinnedIds });
        }
        return true;
      },
      unpinProject: (projectId) => {
        if (projectId.length === 0) return;
        set((state) => {
          // Unpinning is global: the all-projects view shows space pins too, so a
          // project unpinned there must not come back pinned inside its space.
          const result = unpinId(state.pinnedProjectIds, projectId);
          let pinnedBySpace = state.pinnedBySpace;
          for (const [key, pins] of Object.entries(state.pinnedBySpace)) {
            const kept = unpinId(pins, projectId);
            if (!kept.changed) continue;
            if (pinnedBySpace === state.pinnedBySpace) pinnedBySpace = { ...state.pinnedBySpace };
            if (kept.pinnedIds.length) pinnedBySpace[key] = kept.pinnedIds;
            else delete pinnedBySpace[key];
          }
          if (!result.changed && pinnedBySpace === state.pinnedBySpace) {
            return state;
          }
          return {
            pinnedProjectIds: result.pinnedIds,
            pinnedBySpace,
          };
        });
      },
      restoreProjectPin: (projectId, before) => {
        // Other pins may have changed while this project's request was in flight.
        const restore = (current: ProjectId[], previous: ProjectId[], scoped = false) => {
          const index = previous.indexOf(projectId);
          if (index < 0) return current.filter((id) => id !== projectId);
          if (current.includes(projectId) || (!scoped && current.length >= MAX_PINNED_PROJECTS))
            return current;
          return current.toSpliced(index, 0, projectId);
        };
        set((state) => {
          const pinnedBySpace = { ...state.pinnedBySpace };
          for (const [key, pins] of Object.entries(before.pinnedBySpace)) {
            if (pins.includes(projectId))
              pinnedBySpace[key] = restore(pinnedBySpace[key] ?? [], pins, true);
          }
          return {
            pinnedBySpace,
            pinnedProjectIds: restore(state.pinnedProjectIds, before.pinnedProjectIds),
          };
        });
      },
      prunePinnedProjects: (projectIds, projectsById) => {
        set((state) => {
          const nextPinnedProjectIds = prunePinnedIds(state.pinnedProjectIds, projectIds).slice(
            0,
            MAX_PINNED_PROJECTS,
          );
          let pinnedBySpace = state.pinnedBySpace;
          if (projectsById) {
            // Moves can merge full groups. Keep existing pins ahead of arrivals
            // and enforce the limit on new pins only, including after relaunch.
            const moves = new Map<ProjectId, string>();
            for (const [key, pins] of Object.entries(state.pinnedBySpace)) {
              const kept = pins.filter((id) => {
                const project = projectsById.get(id);
                if (!project) return false;
                const destination = spaceKey(project.spaceId ?? null);
                if (key === destination) return true;
                moves.set(id, destination);
                return false;
              });
              if (kept.length === pins.length && kept.length > 0) continue;
              if (pinnedBySpace === state.pinnedBySpace) pinnedBySpace = { ...state.pinnedBySpace };
              if (kept.length) pinnedBySpace[key] = kept;
              else delete pinnedBySpace[key];
            }
            for (const [id, destination] of moves) {
              const pins = pinnedBySpace[destination] ?? [];
              if (!pins.includes(id)) pinnedBySpace[destination] = [...pins, id];
            }
          }
          return pinnedBySpace === state.pinnedBySpace &&
            nextPinnedProjectIds.length === state.pinnedProjectIds.length &&
            nextPinnedProjectIds.every((id, index) => id === state.pinnedProjectIds[index])
            ? state
            : { pinnedProjectIds: nextPinnedProjectIds, pinnedBySpace };
        });
      },
    }),
    {
      name: PINNED_PROJECTS_STORAGE_KEY,
      storage: createJSONStorage(getExecutionStorage),
      partialize: (state) => ({
        pinnedBySpace: state.pinnedBySpace,
        pinnedProjectIds: normalizePinnedIds(state.pinnedProjectIds, PINNED_PROJECTS_OPTIONS),
      }),
      merge: (persistedState, currentState) => {
        const saved = persistedState as Partial<PinnedProjectsStoreState> | undefined;
        return {
          ...currentState,
          pinnedProjectIds: normalizePinnedIds(
            saved?.pinnedProjectIds ?? [],
            PINNED_PROJECTS_OPTIONS,
          ),
          pinnedBySpace: Object.fromEntries(
            Object.entries(saved?.pinnedBySpace ?? {}).map(([key, pins]) => [
              key,
              normalizePinnedIds(Array.isArray(pins) ? pins : []),
            ]),
          ),
        };
      },
    },
  ),
);
