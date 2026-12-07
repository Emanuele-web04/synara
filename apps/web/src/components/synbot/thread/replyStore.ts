// FILE: replyStore.ts
// Purpose: The message each bot chat's next send replies to (a message's Reply), per thread,
//          for this window only: the composer shows it and quotes it (ChatView's composerReply).
// Layer: SynBot thread state
// Exports: BotReply, useBotReplies, replyTo

import type { ThreadId } from "@synara/contracts";
import { create } from "zustand";

/** What a reply answers: who wrote it and its words. */
export interface BotReply {
  readonly messageId: string;
  readonly who: string;
  readonly quote: string;
}

interface BotReplies {
  readonly byThread: Readonly<Record<string, BotReply>>;
}

export const useBotReplies = create<BotReplies>(() => ({ byThread: {} }));

/** Sets (or, with null, drops) the message `threadId`'s next send replies to. */
export function replyTo(threadId: ThreadId, reply: BotReply | null): void {
  useBotReplies.setState((state) => {
    const byThread = { ...state.byThread };
    if (reply) byThread[threadId] = reply;
    else delete byThread[threadId];
    return { byThread };
  });
}
