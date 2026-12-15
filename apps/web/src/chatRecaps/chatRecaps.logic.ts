import type {
  ChatRecap,
  ChatRecapStreamEvent,
  ChatRecapsCursor,
  ChatRecapsListResult,
  ThreadId,
} from "@synara/contracts";

export interface ChatRecapsData {
  readonly byId: Readonly<Record<string, ChatRecap>>;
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

export function orderedChatRecaps(data: ChatRecapsData): ChatRecap[] {
  return Object.values(data.byId).toSorted(oldestFirst);
}

export function threadHasUnreadRecap(data: ChatRecapsData, threadId: ThreadId): boolean {
  return Object.values(data.byId).some(
    (recap) => recap.threadId === threadId && recap.readAt === null,
  );
}

export interface InboxChatSource {
  readonly hostKey: string | null;
  readonly recaps: readonly ChatRecap[];
}

export type InboxChatRow =
  | { readonly kind: "day"; readonly key: string; readonly at: string }
  | {
      readonly kind: "message";
      readonly key: string;
      readonly hostKey: string | null;
      readonly recap: ChatRecap;
    };

const dayOf = (at: string): string => {
  const date = new Date(at);
  return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
};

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
