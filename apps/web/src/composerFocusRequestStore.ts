import type { ThreadId } from "@synara/contracts";
import { create } from "zustand";

interface ComposerFocusRequestState {
  requestsByThreadId: Record<string, number>;
  /**
   * The newest nonce a composer has acted on, per thread. A chat that only takes focus on
   * request (an Infinity pane) acts on a newer nonce once, also when it mounts after the
   * request, and never on an old one again when it remounts.
   */
  handledByThreadId: Record<string, number>;
  /**
   * Bumped when the user leaves typing for a surface around the chats (Synara Infinity's
   * canvas: Esc, a canvas key, a click on the canvas). On-request composers drop a focus they
   * still owe from an earlier request or send, so the caret never comes back on its own.
   */
  cancelGeneration: number;
  requestFocus: (threadId: ThreadId) => void;
}

export const useComposerFocusRequestStore = create<ComposerFocusRequestState>((set) => ({
  requestsByThreadId: {},
  handledByThreadId: {},
  cancelGeneration: 0,
  requestFocus: (threadId) => {
    set((state) => ({
      requestsByThreadId: {
        ...state.requestsByThreadId,
        [threadId]: (state.requestsByThreadId[threadId] ?? 0) + 1,
      },
    }));
  },
}));

export function requestComposerFocus(threadId: ThreadId): void {
  useComposerFocusRequestStore.getState().requestFocus(threadId);
}

/**
 * Marks `nonce` handled for the thread. True when it is newer than any nonce handled before,
 * i.e. when an on-request composer should still act on it.
 */
export function takeComposerFocusRequest(threadId: ThreadId, nonce: number): boolean {
  const handled = useComposerFocusRequestStore.getState().handledByThreadId[threadId] ?? 0;
  if (nonce <= handled) return false;
  useComposerFocusRequestStore.setState((state) => ({
    handledByThreadId: { ...state.handledByThreadId, [threadId]: nonce },
  }));
  return true;
}

/** The user left typing (see `cancelGeneration`): pending on-request composer focus is dropped. */
export function cancelPendingComposerFocus(): void {
  useComposerFocusRequestStore.setState((state) => ({
    cancelGeneration: state.cancelGeneration + 1,
    // A composer that has yet to mount must also ignore the old request.
    handledByThreadId: state.requestsByThreadId,
  }));
}
