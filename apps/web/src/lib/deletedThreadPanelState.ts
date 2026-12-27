import type { OrchestrationShellStreamEvent, ThreadId } from "@synara/contracts";

import { useBrowserStateStore } from "../browserStateStore";
import { useComposerDraftStore } from "../composerDraftStore";
import { useComputerStateStore } from "../computerStateStore";
import { blockDeletedThread } from "../deletedThreadGate";
import { useDeviceStateStore } from "../deviceStateStore";
import { useStore } from "../store";
import { readExecutionContext } from "./hosts/executionContext";

function isThreadLive(threadId: ThreadId): boolean {
  return (
    useStore.getState().threadShellById?.[threadId] !== undefined ||
    useComposerDraftStore.getState().draftThreadsByThreadId[threadId] !== undefined
  );
}

export function forgetRemovedThreadPanels(events: ReadonlyArray<OrchestrationShellStreamEvent>) {
  forgetMissingThreadPanels(
    events.flatMap((event) => (event.kind === "thread-removed" ? [event.threadId] : [])),
  );
}

/** Call after the store is updated, so a thread that was deleted and created again keeps its panels. */
export function forgetMissingThreadPanels(threadIds: ReadonlyArray<ThreadId>) {
  for (const threadId of threadIds) {
    if (isThreadLive(threadId)) continue;
    blockDeletedThread(threadId, () => isThreadLive(threadId));
    useBrowserStateStore.getState().removeThreadState(threadId);
    useComputerStateStore.getState().removeThreadState(threadId);
    useDeviceStateStore.getState().removeThreadState(threadId);
    if (readExecutionContext()?.remote) continue;
    void window.desktopBridge?.browser?.forgetThread?.({ threadId }).catch(() => undefined);
  }
}
