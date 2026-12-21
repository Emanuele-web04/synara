import type { ThreadId } from "@synara/contracts";
import { create } from "zustand";

export interface ComposerActionRequest {
  readonly nonce: number;
  readonly action:
    | { readonly kind: "send"; readonly text: string }
    | { readonly kind: "interrupt" };
}

interface ComposerActionRequestState {
  /** The newest request per thread. */
  requestsByThreadId: Record<string, ComposerActionRequest>;
  nextNonce: number;
}

export const useComposerActionRequestStore = create<ComposerActionRequestState>(() => ({
  requestsByThreadId: {},
  nextNonce: 1,
}));

function request(threadId: ThreadId, action: ComposerActionRequest["action"]): void {
  useComposerActionRequestStore.setState((state) => ({
    requestsByThreadId: {
      ...state.requestsByThreadId,
      [threadId]: { nonce: state.nextNonce, action },
    },
    nextNonce: state.nextNonce + 1,
  }));
}

/** Sends `text` from the thread's composer (after any draft it holds), as Send would. */
export function requestComposerSend(threadId: ThreadId, text: string): void {
  request(threadId, { kind: "send", text });
}

/** Stops the thread's turn, as the composer's Stop would. */
export function requestComposerInterrupt(threadId: ThreadId): void {
  request(threadId, { kind: "interrupt" });
}

/** Marks a request handled; true the first time, when the chat should act on it. */
export function takeComposerActionRequest(threadId: ThreadId, nonce: number): boolean {
  const state = useComposerActionRequestStore.getState();
  if (state.requestsByThreadId[threadId]?.nonce !== nonce) return false;
  // Do not keep sent text around for the rest of the session.
  const requestsByThreadId = { ...state.requestsByThreadId };
  delete requestsByThreadId[threadId];
  useComposerActionRequestStore.setState({ requestsByThreadId });
  return true;
}
