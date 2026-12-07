// FILE: botUnread.logic.ts
// Purpose: When a bot's chat counts as unread (HoloBot's read marks): the user marked it unread,
//          or the bot said something after the user last read it. A bot never read on this host
//          (no read mark yet, or a host that keeps none) is not unread.
// Layer: Web domain logic (pure)
// Exports: latestBotReplyAt, hasBotReplySince, isBotUnread

import type { Bot, ThreadId } from "@synara/contracts";

import type { AppState } from "../storeState";
import { isQuietReply } from "./botThread.logic";

/**
 * When the bot last said something in `threadId`: its newest reply when the thread's messages
 * are loaded, else the end of its latest turn that wrote a reply (from the thread's turn state
 * or its sidebar summary).
 */
export function latestBotReplyAt(state: AppState, threadId: ThreadId): string | null {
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
  const turn =
    state.threadTurnStateById?.[threadId]?.latestTurn ??
    state.sidebarThreadSummaryById?.[threadId]?.latestTurn;
  if (!turn?.assistantMessageId) return null;
  return turn.completedAt ?? turn.startedAt ?? null;
}

/** The bot replied after the user last read its chat. */
export function hasBotReplySince(readAt: string | undefined, lastReplyAt: string | null): boolean {
  if (!readAt || !lastReplyAt) return false;
  const reply = Date.parse(lastReplyAt);
  const read = Date.parse(readAt);
  if (Number.isNaN(reply) || Number.isNaN(read)) return false;
  return reply > read;
}

export function isBotUnread(
  bot: Pick<Bot, "readAt" | "markedUnread">,
  lastReplyAt: string | null,
): boolean {
  return bot.markedUnread === true || hasBotReplySince(bot.readAt, lastReplyAt);
}
