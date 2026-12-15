// FILE: spacesUiStore.ts
// Purpose: Keeps per-window Space selection and last working-context restoration.

import type { ProjectId, SpaceId, ThreadId } from "@synara/contracts";
import { create } from "zustand";

import { APP_SETTINGS_STORAGE_KEY } from "./appSettingsStorage";
import { executionSessionStorage } from "./lib/hosts/executionStorage";
import type { ThreadRef } from "./lib/projectCatalog/model";
import { resolveActiveSpaceId, spaceKey } from "~/lib/spaceGrouping";
import { useStore } from "./store";

const STORAGE_KEY = "synara:spaces-ui:v1";

interface PersistedSpacesUiState {
  allProjects: boolean;
  activeSpaceId: SpaceId | null;
  lastThreadIdBySpace: Record<string, ThreadId | ThreadRef>;
  lastProjectIdBySpace: Record<string, ProjectId>;
}

function readPersisted(): PersistedSpacesUiState {
  const empty: PersistedSpacesUiState = {
    allProjects: true,
    activeSpaceId: null,
    lastThreadIdBySpace: {},
    lastProjectIdBySpace: {},
  };
  if (typeof window === "undefined") return empty;
  try {
    const parsed = JSON.parse(
      executionSessionStorage.getItem(STORAGE_KEY) ?? "null",
    ) as Partial<PersistedSpacesUiState> | null;
    return {
      // An existing null selection meant unassigned. New windows start unfiltered.
      allProjects: parsed?.allProjects ?? parsed?.activeSpaceId === undefined,
      activeSpaceId:
        !parsed?.allProjects && typeof parsed?.activeSpaceId === "string"
          ? (parsed.activeSpaceId as SpaceId)
          : null,
      lastThreadIdBySpace:
        parsed?.lastThreadIdBySpace && typeof parsed.lastThreadIdBySpace === "object"
          ? parsed.lastThreadIdBySpace
          : {},
      lastProjectIdBySpace:
        parsed?.lastProjectIdBySpace && typeof parsed.lastProjectIdBySpace === "object"
          ? parsed.lastProjectIdBySpace
          : {},
    };
  } catch {
    return empty;
  }
}

function persist(state: PersistedSpacesUiState): void {
  if (typeof window === "undefined") return;
  try {
    executionSessionStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        allProjects: state.allProjects,
        activeSpaceId: state.activeSpaceId,
        lastThreadIdBySpace: state.lastThreadIdBySpace,
        lastProjectIdBySpace: state.lastProjectIdBySpace,
      }),
    );
  } catch {
    // A blocked storage API must not make Space switching unusable.
  }
}

function recordsEqual<T>(left: Record<string, T>, right: Record<string, T>): boolean {
  const leftEntries = Object.entries(left);
  return (
    leftEntries.length === Object.keys(right).length &&
    leftEntries.every(([key, value]) => right[key] === value)
  );
}

interface SpacesUiState extends PersistedSpacesUiState {
  pendingActiveSpace: { spaceId: SpaceId; minSequence: number } | null;
  setAllProjects: () => void;
  setActiveSpaceId: (spaceId: SpaceId | null) => void;
  setOptimisticActiveSpaceId: (
    spaceId: SpaceId,
    minSequence: number,
    allProjects?: boolean,
  ) => void;
  rememberThread: (spaceId: SpaceId | null, threadId: ThreadId, environmentId?: string) => void;
  rememberProject: (spaceId: SpaceId | null, projectId: ProjectId) => void;
  getLastThreadId: (spaceId: SpaceId | null) => ThreadId | null;
  getLastProjectId: (spaceId: SpaceId | null) => ProjectId | null;
  reconcile: (input: {
    activeSpaceIds: ReadonlySet<SpaceId>;
    snapshotSequence: number;
    projectSpaceById: ReadonlyMap<ProjectId, SpaceId | null>;
    threadProjectById: ReadonlyMap<ThreadId, ProjectId>;
  }) => void;
}

const persisted = readPersisted();

export const useSpacesUiStore = create<SpacesUiState>((set, get) => ({
  ...persisted,
  pendingActiveSpace: null,
  setAllProjects: () => {
    set({ allProjects: true, activeSpaceId: null, pendingActiveSpace: null });
    persist(get());
  },
  setActiveSpaceId: (activeSpaceId) => {
    set({ allProjects: false, activeSpaceId, pendingActiveSpace: null });
    persist(get());
  },
  setOptimisticActiveSpaceId: (activeSpaceId, minSequence, allProjects = false) => {
    set({
      allProjects,
      activeSpaceId: allProjects ? null : activeSpaceId,
      pendingActiveSpace: useStore.getState().spaces.some((space) => space.id === activeSpaceId)
        ? null
        : { spaceId: activeSpaceId, minSequence },
    });
    persist(get());
  },
  rememberThread: (spaceId, threadId, environmentId) => {
    const key = spaceKey(spaceId);
    const previous = get().lastThreadIdBySpace[key];
    if (
      environmentId
        ? typeof previous === "object" &&
          previous?.environmentId === environmentId &&
          previous.threadId === threadId
        : previous === threadId
    )
      return;
    set((state) => ({
      lastThreadIdBySpace: {
        ...state.lastThreadIdBySpace,
        [key]: environmentId ? { environmentId, threadId } : threadId,
      },
      lastProjectIdBySpace: Object.fromEntries(
        Object.entries(state.lastProjectIdBySpace).filter(([entryKey]) => entryKey !== key),
      ) as Record<string, ProjectId>,
    }));
    persist(get());
  },
  rememberProject: (spaceId, projectId) => {
    const key = spaceKey(spaceId);
    if (get().lastProjectIdBySpace[key] === projectId && !(key in get().lastThreadIdBySpace))
      return;
    set((state) => ({
      lastProjectIdBySpace: { ...state.lastProjectIdBySpace, [key]: projectId },
      lastThreadIdBySpace: Object.fromEntries(
        Object.entries(state.lastThreadIdBySpace).filter(([entryKey]) => entryKey !== key),
      ) as PersistedSpacesUiState["lastThreadIdBySpace"],
    }));
    persist(get());
  },
  getLastThreadId: (spaceId) => {
    const ref = get().lastThreadIdBySpace[spaceKey(spaceId)];
    return typeof ref === "string" ? ref : null;
  },
  getLastProjectId: (spaceId) => get().lastProjectIdBySpace[spaceKey(spaceId)] ?? null,
  reconcile: ({ activeSpaceIds, snapshotSequence, projectSpaceById, threadProjectById }) => {
    const current = get();
    const pendingActiveSpace =
      current.pendingActiveSpace !== null &&
      (activeSpaceIds.has(current.pendingActiveSpace.spaceId) ||
        snapshotSequence >= current.pendingActiveSpace.minSequence)
        ? null
        : current.pendingActiveSpace;
    const activeSpaceId =
      current.activeSpaceId !== null &&
      !activeSpaceIds.has(current.activeSpaceId) &&
      !(
        pendingActiveSpace?.spaceId === current.activeSpaceId &&
        snapshotSequence < pendingActiveSpace.minSequence
      )
        ? null
        : current.activeSpaceId;
    const lastThreadIdBySpace: PersistedSpacesUiState["lastThreadIdBySpace"] = {};
    for (const [key, threadId] of Object.entries(current.lastThreadIdBySpace)) {
      // Remote summaries can be temporarily absent. Validate the host and project on restore.
      if (typeof threadId !== "string") {
        if (threadId && (key === spaceKey(null) || activeSpaceIds.has(key as SpaceId)))
          lastThreadIdBySpace[key] = threadId;
        continue;
      }
      const projectId = threadProjectById.get(threadId);
      if (!projectId) continue;
      const assignedSpaceId = projectSpaceById.get(projectId);
      if (assignedSpaceId !== undefined && spaceKey(assignedSpaceId) === key) {
        lastThreadIdBySpace[key] = threadId;
      }
    }
    const lastProjectIdBySpace: Record<string, ProjectId> = {};
    for (const [key, projectId] of Object.entries(current.lastProjectIdBySpace)) {
      const assignedSpaceId = projectSpaceById.get(projectId);
      if (assignedSpaceId !== undefined && spaceKey(assignedSpaceId) === key) {
        lastProjectIdBySpace[key] = projectId;
      }
    }
    if (
      activeSpaceId === current.activeSpaceId &&
      pendingActiveSpace === current.pendingActiveSpace &&
      recordsEqual(lastThreadIdBySpace, current.lastThreadIdBySpace) &&
      recordsEqual(lastProjectIdBySpace, current.lastProjectIdBySpace)
    ) {
      return;
    }
    set({ activeSpaceId, pendingActiveSpace, lastThreadIdBySpace, lastProjectIdBySpace });
    persist(get());
  },
}));

// undefined leaves projects unfiltered. null is the explicit Unassigned filter.
export function useSpaceFilter(enabled: boolean): SpaceId | null | undefined {
  const spaces = useStore((state) => state.spaces);
  return useSpacesUiStore((state) =>
    !enabled || state.allProjects
      ? undefined
      : resolveActiveSpaceId(state.activeSpaceId, spaces, state.pendingActiveSpace?.spaceId),
  );
}

export function readActiveSpaceId(): SpaceId | null {
  const { allProjects, activeSpaceId, pendingActiveSpace } = useSpacesUiStore.getState();
  if (allProjects || !activeSpaceId) return null;
  // Non-React project creation can run while the sidebar is unmounted.
  try {
    const settings = JSON.parse(
      globalThis.localStorage?.getItem(APP_SETTINGS_STORAGE_KEY) ?? "null",
    );
    if (settings?.spacesEnabled === false) return null;
    const shell = useStore.getState();
    return shell.threadsHydrated
      ? resolveActiveSpaceId(activeSpaceId, shell.spaces, pendingActiveSpace?.spaceId)
      : activeSpaceId;
  } catch {
    return null;
  }
}
