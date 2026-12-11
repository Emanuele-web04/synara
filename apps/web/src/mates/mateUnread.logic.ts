// FILE: mateUnread.logic.ts
// Purpose: When a mate's chat counts as unread (HoloBot's read marks): the user marked it unread,
//          or the mate said something after the user last read it. A mate never read on this host
//          (no read mark yet, or a host that keeps none) is not unread.
// Layer: Web domain logic (pure)
// Exports: latestMateReplyAt, hasMateReplySince, isMateUnread

import type { Mate, ThreadId } from "@synara/contracts";

import type { AppState } from "../storeState";
import { isQuietReply } from "./mateThread.logic";

/**
 * When `mate` last said something in its chat: its newest reply when the chat's messages are
 * loaded, else the host's `lastSpokeAt` (which skips silent check-in replies), else, from a host
 * that predates it, the end of its latest turn that wrote a reply (from the thread's turn state
 * or its sidebar summary; a silent check-in counts there).
 */
export function latestMateReplyAt(
  state: AppState,
  mate: Pick<Mate, "threadId" | "lastSpokeAt">,
): string | null {
  const threadId: ThreadId = mate.threadId;
  const ids = state.messageIdsByThreadId?.[threadId];
  const byId = state.messageByThreadId?.[threadId];
  if (ids && byId) {
    for (let index = ids.length - 1; index >= 0; index -= 1) {
      const message = byId[ids[index]!];
      if (!message || message.role !== "assistant") continue;
      if (isQuietReply(message)) continue;
      return message.createdAt;
    }
    return null;
  }
  if (mate.lastSpokeAt !== undefined) return mate.lastSpokeAt;
  const turn =
    state.threadTurnStateById?.[threadId]?.latestTurn ??
    state.sidebarThreadSummaryById?.[threadId]?.latestTurn;
  if (!turn?.assistantMessageId) return null;
  return turn.completedAt ?? turn.startedAt ?? null;
}

/** The mate replied after the user last read its chat. */
export function hasMateReplySince(readAt: string | undefined, lastReplyAt: string | null): boolean {
  if (!readAt || !lastReplyAt) return false;
  const reply = Date.parse(lastReplyAt);
  const read = Date.parse(readAt);
  if (Number.isNaN(reply) || Number.isNaN(read)) return false;
  return reply > read;
}

export function isMateUnread(
  mate: Pick<Mate, "readAt" | "markedUnread">,
  lastReplyAt: string | null,
): boolean {
  return mate.markedUnread === true || hasMateReplySince(mate.readAt, lastReplyAt);
}
