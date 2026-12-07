// FILE: chatRecaps.logic.ts
// Purpose: Pure rules for Inbox chat recaps (Beta): folding the `inbox.recaps.*` stream into the
//          client's data, and splitting the Inbox panel's rows into its sections (Waiting on you,
//          Running, Today, Yesterday, Older) across this computer and connected ones.
// Layer: Web logic (no React, no stores)
// Exports: ChatRecapsData, EMPTY_CHAT_RECAPS, applyChatRecapEvent, mergeChatRecapsPage,
//          orderedChatRecaps, InboxPanelRow, InboxPanelSections, buildInboxPanelSections

import type {
  ChatRecap,
  ChatRecapStreamEvent,
  ChatRecapsCursor,
  ChatRecapsListResult,
  ThreadId,
} from "@synara/contracts";

export interface ChatRecapsData {
  readonly byThreadId: Readonly<Record<string, ChatRecap>>;
  /** Where the next older page starts; null when every recap is loaded. */
  readonly nextCursor: ChatRecapsCursor | null;
  readonly unreadCount: number;
}

export const EMPTY_CHAT_RECAPS: ChatRecapsData = {
  byThreadId: {},
  nextCursor: null,
  unreadCount: 0,
};

function withRecaps(
  data: ChatRecapsData,
  recaps: readonly ChatRecap[],
): Readonly<Record<string, ChatRecap>> {
  const next = { ...data.byThreadId };
  for (const recap of recaps) next[recap.threadId] = recap;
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
        byThreadId: withRecaps(EMPTY_CHAT_RECAPS, event.recaps),
        nextCursor: event.nextCursor,
        unreadCount: event.unreadCount,
      };
    case "recap-upserted":
      return {
        ...data,
        byThreadId: withRecaps(data, [event.recap]),
        unreadCount: event.unreadCount,
      };
    case "recaps-read": {
      const byThreadId = { ...data.byThreadId };
      for (const threadId of event.threadIds) {
        const recap = byThreadId[threadId];
        if (recap) byThreadId[threadId] = { ...recap, readAt: event.readAt };
      }
      return { ...data, byThreadId, unreadCount: event.unreadCount };
    }
    case "recap-removed": {
      const { [event.threadId]: _removed, ...byThreadId } = data.byThreadId;
      return { ...data, byThreadId, unreadCount: event.unreadCount };
    }
  }
}

/** An older page from `inbox.recaps.list`: live rows already held win over the page's. */
export function mergeChatRecapsPage(
  data: ChatRecapsData,
  page: ChatRecapsListResult,
): ChatRecapsData {
  const byThreadId = { ...data.byThreadId };
  for (const recap of page.recaps) byThreadId[recap.threadId] ??= recap;
  return { byThreadId, nextCursor: page.nextCursor, unreadCount: page.unreadCount };
}

/** Newest first, as the server pages them. */
export function orderedChatRecaps(data: ChatRecapsData): ChatRecap[] {
  return Object.values(data.byThreadId).toSorted(
    (left, right) =>
      right.updatedAt.localeCompare(left.updatedAt) || right.threadId.localeCompare(left.threadId),
  );
}

/** Where a chat stands live, on this computer only (other computers publish recaps alone). */
export type InboxLiveState = "waiting" | "running";

/**
 * One row of the Inbox panel: a chat with its recap, its live state, or both. `key` is unique
 * across computers; `hostKey` is null on this computer.
 */
export interface InboxPanelRow {
  readonly key: string;
  readonly hostKey: string | null;
  readonly threadId: ThreadId;
  readonly recap: ChatRecap | null;
  readonly live: InboxLiveState | null;
  /** When it last moved: the recap's time, else the live chat's. */
  readonly atMs: number;
}

export interface InboxPanelSections {
  readonly waiting: readonly InboxPanelRow[];
  readonly running: readonly InboxPanelRow[];
  readonly today: readonly InboxPanelRow[];
  readonly yesterday: readonly InboxPanelRow[];
  readonly older: readonly InboxPanelRow[];
}

export interface InboxPanelRecapSource {
  readonly hostKey: string | null;
  readonly recaps: readonly ChatRecap[];
}

export interface InboxPanelLiveThread {
  readonly threadId: ThreadId;
  readonly state: InboxLiveState;
  readonly atMs: number;
}

const rowKey = (hostKey: string | null, threadId: string) =>
  hostKey === null ? `local:${threadId}` : `host:${JSON.stringify([hostKey, threadId])}`;

const newestFirst = (left: InboxPanelRow, right: InboxPanelRow) =>
  right.atMs - left.atMs || left.key.localeCompare(right.key);

/**
 * The panel's sections. A chat is listed once: waiting (live, or its unread recap said it waits
 * on the user) before running, then the rest of the recaps by the working day they were written
 * in (`todayStartMs`, `yesterdayStartMs`: the Inbox's 04:00 day).
 */
export function buildInboxPanelSections(input: {
  readonly sources: readonly InboxPanelRecapSource[];
  readonly live: readonly InboxPanelLiveThread[];
  readonly todayStartMs: number;
  readonly yesterdayStartMs: number;
}): InboxPanelSections {
  const rows = new Map<string, InboxPanelRow>();
  for (const source of input.sources) {
    for (const recap of source.recaps) {
      const key = rowKey(source.hostKey, recap.threadId);
      rows.set(key, {
        key,
        hostKey: source.hostKey,
        threadId: recap.threadId,
        recap,
        live: null,
        atMs: Date.parse(recap.updatedAt) || 0,
      });
    }
  }
  for (const thread of input.live) {
    const key = rowKey(null, thread.threadId);
    const existing = rows.get(key);
    rows.set(
      key,
      existing
        ? { ...existing, live: thread.state }
        : {
            key,
            hostKey: null,
            threadId: thread.threadId,
            recap: null,
            live: thread.state,
            atMs: thread.atMs,
          },
    );
  }

  const sections = {
    waiting: [] as InboxPanelRow[],
    running: [] as InboxPanelRow[],
    today: [] as InboxPanelRow[],
    yesterday: [] as InboxPanelRow[],
    older: [] as InboxPanelRow[],
  };
  for (const row of rows.values()) {
    const unreadWaiting = row.recap?.needsYou === true && row.recap.readAt === null;
    if (row.live === "waiting" || (row.live === null && unreadWaiting)) sections.waiting.push(row);
    else if (row.live === "running") sections.running.push(row);
    else if (row.atMs >= input.todayStartMs) sections.today.push(row);
    else if (row.atMs >= input.yesterdayStartMs) sections.yesterday.push(row);
    else sections.older.push(row);
  }
  return {
    waiting: sections.waiting.toSorted(newestFirst),
    running: sections.running.toSorted(newestFirst),
    today: sections.today.toSorted(newestFirst),
    yesterday: sections.yesterday.toSorted(newestFirst),
    older: sections.older.toSorted(newestFirst),
  };
}
