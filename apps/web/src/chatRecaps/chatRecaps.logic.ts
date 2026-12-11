// FILE: chatRecaps.logic.ts
// Purpose: Pure rules for Inbox chat recaps (Beta): folding the `inbox.recaps.*` stream into the
//          client's data, and laying the recaps of this computer and connected ones out as the
//          Inbox chat's messages (oldest first, a day line where the day changes).
// Layer: Web logic (no React, no stores)
// Exports: ChatRecapsData, EMPTY_CHAT_RECAPS, applyChatRecapEvent, mergeChatRecapsPage,
//          orderedChatRecaps, threadHasUnreadRecap, InboxChatRow, InboxChatSource,
//          buildInboxChatRows

import type {
  ChatRecap,
  ChatRecapStreamEvent,
  ChatRecapsCursor,
  ChatRecapsListResult,
  ThreadId,
} from "@synara/contracts";

export interface ChatRecapsData {
  readonly byId: Readonly<Record<string, ChatRecap>>;
  /** Where the next older page starts; null when every recap is loaded. */
  readonly nextCursor: ChatRecapsCursor | null;
  readonly unreadCount: number;
}

export const EMPTY_CHAT_RECAPS: ChatRecapsData = {
  byId: {},
  nextCursor: null,
  unreadCount: 0,
};

function withRecaps(
  byId: Readonly<Record<string, ChatRecap>>,
  recaps: readonly ChatRecap[],
): Readonly<Record<string, ChatRecap>> {
  const next = { ...byId };
  for (const recap of recaps) next[recap.id] = recap;
  return next;
}

export function applyChatRecapEvent(
  data: ChatRecapsData,
  event: ChatRecapStreamEvent,
): ChatRecapsData {
  switch (event.type) {
    case "snapshot":
      // The first page again (a reconnect): older pages load anew from its cursor.
      return {
        byId: withRecaps({}, event.recaps),
        nextCursor: event.nextCursor,
        unreadCount: event.unreadCount,
      };
    case "recap-added":
      return {
        ...data,
        byId: withRecaps(data.byId, [event.recap]),
        unreadCount: event.unreadCount,
      };
    case "recaps-read": {
      // Reading a chat reads every message about it.
      const threads = new Set<string>(event.threadIds);
      const byId = { ...data.byId };
      for (const [id, recap] of Object.entries(byId)) {
        if (recap.readAt === null && threads.has(recap.threadId)) {
          byId[id] = { ...recap, readAt: event.readAt };
        }
      }
      return { ...data, byId, unreadCount: event.unreadCount };
    }
    case "thread-recaps-removed": {
      const byId: Record<string, ChatRecap> = {};
      for (const [id, recap] of Object.entries(data.byId)) {
        if (recap.threadId !== event.threadId) byId[id] = recap;
      }
      return { ...data, byId, unreadCount: event.unreadCount };
    }
  }
}

/** An older page from `inbox.recaps.list`: rows already held (live ones) win over the page's. */
export function mergeChatRecapsPage(
  data: ChatRecapsData,
  page: ChatRecapsListResult,
): ChatRecapsData {
  const byId = { ...data.byId };
  for (const recap of page.recaps) byId[recap.id] ??= recap;
  return { byId, nextCursor: page.nextCursor, unreadCount: page.unreadCount };
}

const oldestFirst = (left: ChatRecap, right: ChatRecap) =>
  left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id);

/** Oldest first, as a chat reads. */
export function orderedChatRecaps(data: ChatRecapsData): ChatRecap[] {
  return Object.values(data.byId).toSorted(oldestFirst);
}

/** Whether a message about this chat is still unread. */
export function threadHasUnreadRecap(data: ChatRecapsData, threadId: ThreadId): boolean {
  return Object.values(data.byId).some(
    (recap) => recap.threadId === threadId && recap.readAt === null,
  );
}

/** The recaps one computer holds; `hostKey` is null on this computer. */
export interface InboxChatSource {
  readonly hostKey: string | null;
  readonly recaps: readonly ChatRecap[];
}

/** A row of the Inbox chat: a day line, or a message about one chat on one computer. */
export type InboxChatRow =
  | { readonly kind: "day"; readonly key: string; readonly at: string }
  | {
      readonly kind: "message";
      readonly key: string;
      readonly hostKey: string | null;
      readonly recap: ChatRecap;
    };

/** The local calendar day a time falls in, for the day lines. */
const dayOf = (at: string): string => {
  const date = new Date(at);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
};

/** Every computer's recaps as one conversation, oldest first, a day line before each new day. */
export function buildInboxChatRows(sources: readonly InboxChatSource[]): InboxChatRow[] {
  const messages = sources
    .flatMap((source) => source.recaps.map((recap) => ({ hostKey: source.hostKey, recap })))
    .toSorted(
      (left, right) =>
        oldestFirst(left.recap, right.recap) ||
        (left.hostKey ?? "").localeCompare(right.hostKey ?? ""),
    );
  const rows: InboxChatRow[] = [];
  let day: string | null = null;
  for (const { hostKey, recap } of messages) {
    const next = dayOf(recap.createdAt);
    if (next !== day) {
      day = next;
      rows.push({ kind: "day", key: `day:${recap.createdAt}`, at: recap.createdAt });
    }
    rows.push({
      kind: "message",
      key: hostKey === null ? `local:${recap.id}` : `host:${JSON.stringify([hostKey, recap.id])}`,
      hostKey,
      recap,
    });
  }
  return rows;
}
