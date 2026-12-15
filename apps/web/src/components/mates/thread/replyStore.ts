// FILE: replyStore.ts
// Purpose: The message each mate chat's next send replies to (a message's Reply), per thread,
//          for this window only: the composer shows it and quotes it (ChatView's composerReply).
// Layer: SynMate thread state
// Exports: MateReply, useMateReplies, replyTo

import type { ThreadId } from "@synara/contracts";
import { create } from "zustand";

/** What a reply answers: who wrote it and its words. */
export interface MateReply {
  readonly messageId: string;
  readonly who: string;
  readonly quote: string;
}

interface MateReplies {
  readonly byThread: Readonly<Record<string, MateReply>>;
}

export const useMateReplies = create<MateReplies>(() => ({ byThread: {} }));

/** Sets (or, with null, drops) the message `threadId`'s next send replies to. */
export function replyTo(threadId: ThreadId, reply: MateReply | null): void {
  useMateReplies.setState((state) => {
    const byThread = { ...state.byThread };
    if (reply) byThread[threadId] = reply;
    else delete byThread[threadId];
    return { byThread };
  });
}
