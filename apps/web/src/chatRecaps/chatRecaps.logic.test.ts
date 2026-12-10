import { type ChatRecap, ChatRecapId, ProjectId, ThreadId, TurnId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  EMPTY_CHAT_RECAPS,
  applyChatRecapEvent,
  buildInboxChatRows,
  mergeChatRecapsPage,
  orderedChatRecaps,
  threadHasUnreadRecap,
} from "./chatRecaps.logic";

const recap = (
  id: string,
  threadId: string,
  createdAt: string,
  overrides: Partial<ChatRecap> = {},
): ChatRecap => ({
  id: ChatRecapId.makeUnsafe(id),
  threadId: ThreadId.makeUnsafe(threadId),
  projectId: ProjectId.makeUnsafe("project-1"),
  turnId: TurnId.makeUnsafe(`${id}-turn`),
  outcome: "completed",
  recap: `Recap ${id}`,
  needsYou: false,
  filesChanged: null,
  durationMs: null,
  createdAt,
  readAt: null,
  ...overrides,
});

describe("applyChatRecapEvent", () => {
  it("folds a snapshot, new messages, read marks per chat and a removed chat", () => {
    const a1 = recap("a1", "a", "2026-12-07T09:00:00.000Z");
    const a2 = recap("a2", "a", "2026-12-07T10:00:00.000Z");
    const b1 = recap("b1", "b", "2026-12-07T11:00:00.000Z");
    let data = applyChatRecapEvent(EMPTY_CHAT_RECAPS, {
      type: "snapshot",
      recaps: [a1],
      nextCursor: { createdAt: a1.createdAt, id: a1.id },
      unreadCount: 1,
    });
    data = applyChatRecapEvent(data, { type: "recap-added", recap: b1, unreadCount: 2 });
    data = applyChatRecapEvent(data, { type: "recap-added", recap: a2, unreadCount: 3 });
    expect(orderedChatRecaps(data).map((item) => item.id)).toEqual(["a1", "a2", "b1"]);
    expect(threadHasUnreadRecap(data, a1.threadId)).toBe(true);

    // Reading a chat reads every message about it.
    data = applyChatRecapEvent(data, {
      type: "recaps-read",
      threadIds: [a1.threadId],
      readAt: "2026-12-07T12:00:00.000Z",
      unreadCount: 1,
    });
    expect(data.byId.a1?.readAt).toBe("2026-12-07T12:00:00.000Z");
    expect(data.byId.a2?.readAt).toBe("2026-12-07T12:00:00.000Z");
    expect(data.byId.b1?.readAt).toBeNull();
    expect(threadHasUnreadRecap(data, a1.threadId)).toBe(false);

    data = applyChatRecapEvent(data, {
      type: "thread-recaps-removed",
      threadId: a1.threadId,
      unreadCount: 1,
    });
    expect(Object.keys(data.byId)).toEqual(["b1"]);
    expect(data.unreadCount).toBe(1);
  });

  it("keeps the messages it holds over an older page's copy", () => {
    const live = recap("a1", "a", "2026-12-07T10:00:00.000Z", {
      readAt: "2026-12-07T10:05:00.000Z",
    });
    const data = applyChatRecapEvent(EMPTY_CHAT_RECAPS, {
      type: "recap-added",
      recap: live,
      unreadCount: 0,
    });
    const merged = mergeChatRecapsPage(data, {
      recaps: [
        recap("a1", "a", "2026-12-07T10:00:00.000Z"),
        recap("old", "c", "2026-12-01T09:00:00.000Z"),
      ],
      nextCursor: null,
      unreadCount: 1,
    });
    expect(merged.byId.a1?.readAt).toBe("2026-12-07T10:05:00.000Z");
    expect(merged.byId.old).toBeDefined();
    expect(merged.nextCursor).toBeNull();
  });
});

describe("buildInboxChatRows", () => {
  it("reads every computer's messages as one conversation with a line per day", () => {
    const rows = buildInboxChatRows([
      {
        hostKey: null,
        recaps: [
          recap("today-2", "a", "2026-12-07T15:00:00"),
          recap("yesterday", "a", "2026-12-06T12:00:00"),
          recap("today-1", "b", "2026-12-07T09:00:00"),
        ],
      },
      // The same ids on another computer are other messages.
      { hostKey: "studio-mac", recaps: [recap("today-1", "b", "2026-12-07T10:00:00")] },
    ]);
    expect(
      rows.map((row) => (row.kind === "day" ? `day ${row.at.slice(0, 10)}` : row.key)),
    ).toEqual([
      "day 2026-12-06",
      "local:yesterday",
      "day 2026-12-07",
      "local:today-1",
      'host:["studio-mac","today-1"]',
      "local:today-2",
    ]);
  });
});
