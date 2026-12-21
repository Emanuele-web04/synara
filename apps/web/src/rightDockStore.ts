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

/**
 * `preserveOpen` changes a thread's tabs without its own open flag: a host that shows the
 * dock on its own terms (Synara Infinity's inspector) keeps visibility to itself.
 */
export interface RightDockTabOptions {
  readonly preserveOpen?: boolean;
}

interface RightDockStore {
  dockStateByThreadId: Record<string, RightDockThreadState | undefined>;
  openPane: (
    threadId: RightDockHostId,
    input: Omit<OpenPaneInput, "paneId"> & { paneId?: string },
    options?: RightDockTabOptions,
  ) => void;
  toggleSingletonPane: (
    threadId: RightDockHostId,
    input: Omit<OpenPaneInput, "paneId"> & { paneId?: string },
  ) => void;
  toggleTerminalPane: (threadId: RightDockHostId) => void;
  closePane: (threadId: RightDockHostId, paneId: string) => void;
  removePane: (threadId: RightDockHostId, paneId: string) => void;
  movePane: (threadId: RightDockHostId, paneId: string, overPaneId: string) => void;
  setActivePane: (threadId: RightDockHostId, paneId: string, options?: RightDockTabOptions) => void;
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

/** With `preserveOpen`, a transition keeps the thread's open flag as it was. */
function keepOpenFlag(
  previous: RightDockThreadState,
  next: RightDockThreadState,
  options: RightDockTabOptions | undefined,
): RightDockThreadState {
  return options?.preserveOpen && next !== previous && next.open !== previous.open
    ? { ...next, open: previous.open }
    : next;
}

function commit(
  set: (fn: (store: RightDockStore) => Partial<RightDockStore>) => void,
  get: () => RightDockStore,
  threadId: RightDockHostId,
  transform: (state: RightDockThreadState) => RightDockThreadState,
): void {
  const previous = get().dockStateByThreadId[threadId] ?? DEFAULT_RIGHT_DOCK_STATE;
  const next = transform(previous);
  if (next === previous) {
    return;
  }
  set((store) => ({
    dockStateByThreadId: {
      ...store.dockStateByThreadId,
      [threadId]: next,
    },
  }));
}

export const useRightDockStore = create<RightDockStore>()(
  persist(
    (set, get) => ({
      dockStateByThreadId: {},
      openPane: (threadId, input, options) =>
        commit(set, get, threadId, (state) =>
          keepOpenFlag(
            state,
            openPaneInState(state, { ...input, paneId: input.paneId ?? randomUUID() }),
            options,
          ),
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
      setActivePane: (threadId, paneId, options) =>
        commit(set, get, threadId, (state) =>
          keepOpenFlag(state, setActivePaneInState(state, paneId), options),
        ),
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
