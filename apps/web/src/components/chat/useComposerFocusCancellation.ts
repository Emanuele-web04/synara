import { useLayoutEffect, type RefObject } from "react";

import { useComposerFocusRequestStore } from "~/composerFocusRequestStore";

export function useComposerFocusCancellation({
  enabled,
  isFocusedPane,
  pendingFocusRef,
}: {
  /** Only on-request composers; the default composer keeps its own focus rules. */
  enabled: boolean;
  isFocusedPane: boolean;
  /** Set while a focus waits for the editor to be ready (ChatView's pending focus). */
  pendingFocusRef: RefObject<boolean>;
}): void {
  // Every canvas command cancels pending focus. Only a ref changes, so do not
  // schedule a render of every live ChatView on each arrow key.
  useLayoutEffect(() => {
    if (!enabled) return;
    if (!isFocusedPane) pendingFocusRef.current = false;
    return useComposerFocusRequestStore.subscribe((state, previous) => {
      if (state.cancelGeneration !== previous.cancelGeneration) pendingFocusRef.current = false;
    });
  }, [enabled, isFocusedPane, pendingFocusRef]);
}
