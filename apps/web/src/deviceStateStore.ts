/** Deliberately not persisted: boot state is only meaningful while the reporting server is alive, and a stale Booted would lie. */

import type { DeviceOpenPaneRequestedEvent, ThreadDeviceState, ThreadId } from "@synara/contracts";
import { create } from "zustand";
import { isThreadDeleted } from "./deletedThreadGate";

interface DeviceStateStore {
  threadStatesByThreadId: Record<string, ThreadDeviceState | undefined>;
  pendingOpenRequests: Record<string, DeviceOpenPaneRequestedEvent | undefined>;
  queueOpenRequest: (event: DeviceOpenPaneRequestedEvent) => void;
  takeOpenRequests: () => DeviceOpenPaneRequestedEvent[];
  upsertThreadState: (state: ThreadDeviceState) => void;
  removeThreadState: (threadId: ThreadId) => void;
  clear: () => void;
}

export const useDeviceStateStore = create<DeviceStateStore>()((set, get) => ({
  threadStatesByThreadId: {},
  pendingOpenRequests: {},
  queueOpenRequest: (event) =>
    set((current) =>
      isThreadDeleted(event.threadId)
        ? current
        : { pendingOpenRequests: { ...current.pendingOpenRequests, [event.threadId]: event } },
    ),
  takeOpenRequests: () => {
    const requests = Object.values(get().pendingOpenRequests).filter(
      (event) => event !== undefined,
    );
    if (requests.length > 0) set({ pendingOpenRequests: {} });
    return requests;
  },
  upsertThreadState: (state) =>
    set((current) => {
      if (isThreadDeleted(state.threadId)) return current;
      const previousState = current.threadStatesByThreadId[state.threadId];
      // Pushes are independent of RPCs, so a slow getThreadState response can land after a newer push; stale versions must not overwrite.
      if (previousState && previousState.version >= state.version) {
        return current;
      }
      // Keep this behind the version gate so a late snapshot cannot discard a new request.
      let pendingOpenRequests = current.pendingOpenRequests;
      if (state.attachedDeviceUdid === null && pendingOpenRequests[state.threadId]) {
        pendingOpenRequests = { ...pendingOpenRequests };
        delete pendingOpenRequests[state.threadId];
      }
      return {
        pendingOpenRequests,
        threadStatesByThreadId: {
          ...current.threadStatesByThreadId,
          [state.threadId]: state,
        },
      };
    }),
  removeThreadState: (threadId) =>
    set((current) => {
      if (
        !Object.hasOwn(current.threadStatesByThreadId, threadId) &&
        !Object.hasOwn(current.pendingOpenRequests, threadId)
      ) {
        return current;
      }
      const nextThreadStatesByThreadId = { ...current.threadStatesByThreadId };
      delete nextThreadStatesByThreadId[threadId];
      const pendingOpenRequests = { ...current.pendingOpenRequests };
      delete pendingOpenRequests[threadId];
      return { threadStatesByThreadId: nextThreadStatesByThreadId, pendingOpenRequests };
    }),
  clear: () => set({ threadStatesByThreadId: {}, pendingOpenRequests: {} }),
}));

if (import.meta.env.DEV && typeof window !== "undefined") {
  (window as unknown as Record<string, unknown>).__deviceStateStoreForTests = useDeviceStateStore;
}

export function selectThreadDeviceState(
  threadId: ThreadId,
): (store: DeviceStateStore) => ThreadDeviceState | undefined {
  return (store) => store.threadStatesByThreadId[threadId];
}
