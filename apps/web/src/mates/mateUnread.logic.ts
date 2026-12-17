import type { Mate, ThreadId } from "@synara/contracts";

import type { AppState } from "../storeState";
import { isQuietReply } from "./mateThread.logic";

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
