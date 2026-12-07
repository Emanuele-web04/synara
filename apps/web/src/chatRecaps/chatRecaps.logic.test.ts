import { type ChatRecap, ProjectId, ThreadId, TurnId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  EMPTY_CHAT_RECAPS,
  applyChatRecapEvent,
  buildInboxPanelSections,
  mergeChatRecapsPage,
  orderedChatRecaps,
} from "./chatRecaps.logic";

const TODAY = Date.parse("2026-12-07T04:00:00.000Z");
const YESTERDAY = Date.parse("2026-12-06T04:00:00.000Z");

const recap = (id: string, updatedAt: string, overrides: Partial<ChatRecap> = {}): ChatRecap => ({
  threadId: ThreadId.makeUnsafe(id),
  projectId: ProjectId.makeUnsafe("project-1"),
  turnId: TurnId.makeUnsafe(`${id}-turn`),
  outcome: "completed",
  recap: `Recap of ${id}`,
  needsYou: false,
  createdAt: updatedAt,
  updatedAt,
  readAt: null,
  ...overrides,
});

describe("applyChatRecapEvent", () => {
  it("folds a snapshot, upserts, read marks and removals", () => {
    const a = recap("a", "2026-12-07T09:00:00.000Z");
    const b = recap("b", "2026-12-07T10:00:00.000Z");
    let data = applyChatRecapEvent(EMPTY_CHAT_RECAPS, {
      type: "snapshot",
      recaps: [a],
      nextCursor: { updatedAt: a.updatedAt, threadId: a.threadId },
      unreadCount: 1,
    });
    data = applyChatRecapEvent(data, { type: "recap-upserted", recap: b, unreadCount: 2 });
    expect(orderedChatRecaps(data).map((item) => item.threadId)).toEqual(["b", "a"]);
    expect(data.unreadCount).toBe(2);

    data = applyChatRecapEvent(data, {
      type: "recaps-read",
      threadIds: [a.threadId, ThreadId.makeUnsafe("gone")],
      readAt: "2026-12-07T11:00:00.000Z",
      unreadCount: 1,
    });
    expect(data.byThreadId.a?.readAt).toBe("2026-12-07T11:00:00.000Z");
    expect(data.byThreadId.gone).toBeUndefined();

    data = applyChatRecapEvent(data, {
      type: "recap-removed",
      threadId: b.threadId,
      unreadCount: 0,
    });
    expect(Object.keys(data.byThreadId)).toEqual(["a"]);
    expect(data.unreadCount).toBe(0);
  });

  it("keeps live rows over an older page's copy", () => {
    const live = recap("a", "2026-12-07T10:00:00.000Z", { recap: "Newest" });
    const data = applyChatRecapEvent(EMPTY_CHAT_RECAPS, {
      type: "recap-upserted",
      recap: live,
      unreadCount: 1,
    });
    const merged = mergeChatRecapsPage(data, {
      recaps: [recap("a", "2026-12-07T09:00:00.000Z"), recap("old", "2026-12-01T09:00:00.000Z")],
      nextCursor: null,
      unreadCount: 2,
    });
    expect(merged.byThreadId.a?.recap).toBe("Newest");
    expect(merged.byThreadId.old).toBeDefined();
    expect(merged.unreadCount).toBe(2);
  });
});

describe("buildInboxPanelSections", () => {
  it("lists each chat once: waiting, running, then recaps by working day", () => {
    const sections = buildInboxPanelSections({
      sources: [
        {
          hostKey: null,
          recaps: [
            recap("live-waiting", "2026-12-07T08:00:00.000Z"),
            recap("asks", "2026-12-07T07:00:00.000Z", { needsYou: true }),
            recap("asked-read", "2026-12-07T06:00:00.000Z", {
              needsYou: true,
              readAt: "2026-12-07T06:30:00.000Z",
            }),
            recap("today", "2026-12-07T05:00:00.000Z"),
            recap("yesterday", "2026-12-06T12:00:00.000Z"),
            recap("older", "2026-12-01T12:00:00.000Z"),
          ],
        },
        { hostKey: "studio-mac", recaps: [recap("today", "2026-12-07T09:30:00.000Z")] },
      ],
      live: [
        { threadId: ThreadId.makeUnsafe("live-waiting"), state: "waiting", atMs: TODAY },
        { threadId: ThreadId.makeUnsafe("working"), state: "running", atMs: TODAY },
      ],
      todayStartMs: TODAY,
      yesterdayStartMs: YESTERDAY,
    });
    expect(sections.waiting.map((row) => row.threadId)).toEqual(["live-waiting", "asks"]);
    expect(sections.waiting[0]?.recap?.recap).toBe("Recap of live-waiting");
    expect(sections.running.map((row) => [row.threadId, row.recap])).toEqual([["working", null]]);
    // The same thread id on another computer is another chat.
    expect(sections.today.map((row) => [row.hostKey, row.threadId])).toEqual([
      ["studio-mac", "today"],
      [null, "asked-read"],
      [null, "today"],
    ]);
    expect(sections.yesterday.map((row) => row.threadId)).toEqual(["yesterday"]);
    expect(sections.older.map((row) => row.threadId)).toEqual(["older"]);
  });
});
