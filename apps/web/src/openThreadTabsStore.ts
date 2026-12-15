import { executionStorage } from "./lib/hosts/executionStorage";

import type { ThreadId } from "@synara/contracts";
import { create } from "zustand";
import { createJSONStorage, persist, type StateStorage } from "zustand/middleware";

import { createMemoryStorage } from "./lib/storage";
import {
  addOpenThreadTab,
  moveOpenThreadTab,
  normalizeOpenThreadTabIds,
  pruneOpenThreadTabs,
  removeOpenThreadTab,
} from "./openThreadTabs.logic";

interface OpenThreadTabsStoreState {
  threadIds: readonly ThreadId[];
  openThreadTab: (threadId: ThreadId) => void;
  closeThreadTab: (threadId: ThreadId) => void;
  moveThreadTab: (threadId: ThreadId, overThreadId: ThreadId) => void;
  pruneThreadTabs: (isKept: (threadId: ThreadId) => boolean) => void;
}

const OPEN_THREAD_TABS_STORAGE_KEY = "synara:open-thread-tabs:v1";
const LEGACY_EDITOR_RAIL_CHAT_TABS_STORAGE_KEY = "synara.editor.railChatTabsByProjectId";

function createOpenThreadTabsStorage(): StateStorage {
  return {
    getItem: (name) => executionStorage.getItem(name),
    setItem: (name, value) => {
      executionStorage.setItem(name, value);
      executionStorage.removeItem(LEGACY_EDITOR_RAIL_CHAT_TABS_STORAGE_KEY);
    },
    removeItem: (name) => {
      executionStorage.removeItem(name);
      executionStorage.removeItem(LEGACY_EDITOR_RAIL_CHAT_TABS_STORAGE_KEY);
    },
  };
}

export const useOpenThreadTabsStore = create<OpenThreadTabsStoreState>()(
  persist(
    (set, get) => ({
      threadIds: [],
      // Zustand persist writes even when set returns the same state. Skip set
      // entirely for unchanged tabs, especially on the layout-effect navigation path.
      openThreadTab: (threadId) => {
        const current = get().threadIds;
        const threadIds = addOpenThreadTab(current, threadId);
        if (threadIds !== current) set({ threadIds });
      },
      closeThreadTab: (threadId) => {
        const current = get().threadIds;
        const threadIds = removeOpenThreadTab(current, threadId);
        if (threadIds !== current) set({ threadIds });
      },
      moveThreadTab: (threadId, overThreadId) => {
        const current = get().threadIds;
        const threadIds = moveOpenThreadTab(current, threadId, overThreadId);
        if (threadIds !== current) set({ threadIds });
      },
      pruneThreadTabs: (isKept) => {
        const current = get().threadIds;
        const threadIds = pruneOpenThreadTabs(current, isKept);
        if (threadIds !== current) set({ threadIds });
      },
    }),
    {
      name: OPEN_THREAD_TABS_STORAGE_KEY,
      storage: createJSONStorage(() =>
        typeof localStorage === "undefined" ? createMemoryStorage() : createOpenThreadTabsStorage(),
      ),
      partialize: (state) => ({ threadIds: state.threadIds }),
      merge: (persistedState, currentState) => ({
        ...currentState,
        threadIds: normalizeOpenThreadTabIds(
          (persistedState as { threadIds?: unknown } | undefined)?.threadIds,
        ),
      }),
    },
  ),
);
