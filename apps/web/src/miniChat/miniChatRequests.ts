// FILE: miniChatRequests.ts
// Purpose: Lets the app itself (a chat's context menu) ask for a chat in the mini chat
//          window, beside the requests desktop main sends for the notch island and the
//          quick chat shortcut.
// Layer: Web runtime helper
// Exports: popOutThreadInMiniChat, onMiniChatPopOutRequest

import type { ThreadId } from "@synara/contracts";

type Listener = (threadId: ThreadId) => void;

const listeners = new Set<Listener>();

/** Shows this chat in the mini chat window, opening it or replacing the chat it shows. */
export function popOutThreadInMiniChat(threadId: ThreadId): void {
  for (const listener of listeners) listener(threadId);
}

/** MiniChatHost draws what is asked for; returns the unsubscribe. */
export function onMiniChatPopOutRequest(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
