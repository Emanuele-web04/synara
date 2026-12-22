import { executionStorage } from "./lib/hosts/executionStorage";

import type { ThreadId } from "@synara/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { randomUUID } from "./lib/utils";
import {
  type OpenPaneInput,
  type RightDockHostId,
  type RightDockPane,
  type RightDockThreadState,
  closePaneInState,
  createDefaultRightDockState,
  movePaneInState,
  openPaneInState,
  removePaneFromState,
  sanitizeRightDockStateByThreadId,
  setActivePaneInState,
  setDockOpenInState,
  setSidechatPaneThreadInState,
  toggleSingletonPaneInState,
  toggleTerminalPaneInState,
  updatePaneInState,
} from "./rightDockStore.logic";

const RIGHT_DOCK_STORAGE_KEY = "synara:right-dock-state:v1";

interface RightDockStore {
  dockStateByThreadId: Record<string, RightDockThreadState | undefined>;
  openPane: (
    threadId: RightDockHostId,
    input: Omit<OpenPaneInput, "paneId"> & { paneId?: string },
  ) => void;
  toggleSingletonPane: (
    threadId: RightDockHostId,
    input: Omit<OpenPaneInput, "paneId"> & { paneId?: string },
  ) => void;
  toggleTerminalPane: (threadId: RightDockHostId) => void;
  closePane: (threadId: RightDockHostId, paneId: string) => void;
  removePane: (threadId: RightDockHostId, paneId: string) => void;
  movePane: (threadId: RightDockHostId, paneId: string, overPaneId: string) => void;
  setActivePane: (threadId: RightDockHostId, paneId: string) => void;
  setDockOpen: (threadId: RightDockHostId, open: boolean) => void;
  updatePane: (
    threadId: RightDockHostId,
    paneId: string,
    patch: Partial<
      Pick<
        RightDockPane,
        | "diffTurnId"
        | "diffFilePath"
        | "filePath"
        | "threadId"
        | "pullRequestProjectId"
        | "pullRequestRepository"
        | "pullRequestNumber"
        | "pullRequestInitialTab"
      >
    >,
  ) => void;
  setSidechatPaneThread: (hostId: RightDockHostId, threadId: ThreadId | null) => void;
  clearThreadDockState: (threadId: ThreadId) => void;
}

// Frozen shared fallback returned for every thread without persisted state, so it must stay a stable immutable reference.
const DEFAULT_RIGHT_DOCK_STATE = createDefaultRightDockState();
Object.freeze(DEFAULT_RIGHT_DOCK_STATE);
Object.freeze(DEFAULT_RIGHT_DOCK_STATE.panes);

export interface RightDockVisibility {
  readonly open: boolean;
  readonly readOpen: () => boolean;
  readonly setOpen: (open: boolean) => void;
}

const hostedDocks = new Map<RightDockHostId, RightDockVisibility>();

export function registerDockVisibility(threadId: RightDockHostId, visibility: RightDockVisibility) {
  hostedDocks.set(threadId, visibility);
  return () => {
    if (hostedDocks.get(threadId) === visibility) hostedDocks.delete(threadId);
  };
}

function commit(
  set: (fn: (store: RightDockStore) => Partial<RightDockStore>) => void,
  get: () => RightDockStore,
  threadId: RightDockHostId,
  transform: (state: RightDockThreadState) => RightDockThreadState,
): void {
  const previous = get().dockStateByThreadId[threadId] ?? DEFAULT_RIGHT_DOCK_STATE;
  // Slash commands and links can open a tab even when the regular chat already has its dock open.
  const host = hostedDocks.get(threadId);
  const open = host?.readOpen() ?? previous.open;
  const shown = open === previous.open ? previous : { ...previous, open };
  const next = transform(shown);
  if (next === shown) return;
  if (host && next.open !== open) host.setOpen(next.open);
  set((store) => ({
    dockStateByThreadId: {
      ...store.dockStateByThreadId,
      [threadId]: host && next.open !== previous.open ? { ...next, open: previous.open } : next,
    },
  }));
}

export const useRightDockStore = create<RightDockStore>()(
  persist(
    (set, get) => ({
      dockStateByThreadId: {},
      openPane: (threadId, input) =>
        commit(set, get, threadId, (state) =>
          openPaneInState(state, { ...input, paneId: input.paneId ?? randomUUID() }),
        ),
      toggleSingletonPane: (threadId, input) =>
        commit(set, get, threadId, (state) =>
          toggleSingletonPaneInState(state, { ...input, paneId: input.paneId ?? randomUUID() }),
        ),
      toggleTerminalPane: (threadId) =>
        commit(set, get, threadId, (state) =>
          toggleTerminalPaneInState(state, { paneId: randomUUID() }),
        ),
      closePane: (threadId, paneId) =>
        commit(set, get, threadId, (state) => closePaneInState(state, paneId)),
      removePane: (threadId, paneId) =>
        commit(set, get, threadId, (state) => removePaneFromState(state, paneId)),
      movePane: (threadId, paneId, overPaneId) =>
        commit(set, get, threadId, (state) => movePaneInState(state, paneId, overPaneId)),
      setActivePane: (threadId, paneId) =>
        commit(set, get, threadId, (state) => setActivePaneInState(state, paneId)),
      setDockOpen: (threadId, open) =>
        commit(set, get, threadId, (state) => setDockOpenInState(state, open)),
      updatePane: (threadId, paneId, patch) =>
        commit(set, get, threadId, (state) => updatePaneInState(state, paneId, patch)),
      setSidechatPaneThread: (hostId, threadId) =>
        commit(set, get, hostId, (state) =>
          setSidechatPaneThreadInState(state, { paneId: randomUUID(), threadId }),
        ),
      clearThreadDockState: (threadId) => {
        if (!Object.hasOwn(get().dockStateByThreadId, threadId)) {
          return;
        }
        set((store) => {
          if (!Object.hasOwn(store.dockStateByThreadId, threadId)) {
            return {};
          }
          const next = { ...store.dockStateByThreadId };
          delete next[threadId];
          return { dockStateByThreadId: next };
        });
      },
    }),
    {
      name: RIGHT_DOCK_STORAGE_KEY,
      storage: createJSONStorage(() => executionStorage),
      merge: (persisted, current) => ({
        ...current,
        dockStateByThreadId: sanitizeRightDockStateByThreadId(
          (persisted as { dockStateByThreadId?: unknown } | undefined)?.dockStateByThreadId,
        ),
      }),
    },
  ),
);

export function selectRightDockState(threadId: RightDockHostId | null) {
  return (store: RightDockStore) =>
    (threadId ? store.dockStateByThreadId[threadId] : undefined) ?? DEFAULT_RIGHT_DOCK_STATE;
}
