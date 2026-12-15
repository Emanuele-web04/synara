import type { ThreadId } from "@synara/contracts";
import { create } from "zustand";

export interface MateReply {
  readonly messageId: string;
  readonly who: string;
  readonly quote: string;
}

interface MateReplies {
  readonly byThread: Readonly<Record<string, MateReply>>;
}

export const useMateReplies = create<MateReplies>(() => ({ byThread: {} }));

export function replyTo(threadId: ThreadId, reply: MateReply | null): void {
  useMateReplies.setState((state) => {
    const byThread = { ...state.byThread };
    if (reply) byThread[threadId] = reply;
    else delete byThread[threadId];
    return { byThread };
  });
}
