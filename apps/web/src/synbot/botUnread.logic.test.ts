import { MessageId, ThreadId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import type { AppState } from "../storeState";
import type { ChatMessage } from "../types";
import { hasBotReplySince, isBotUnread, latestBotReplyAt } from "./botUnread.logic";

const thread = ThreadId.makeUnsafe("bot-thread");

function stateWith(messages: readonly Partial<ChatMessage>[]): AppState {
  const byId: Record<string, ChatMessage> = {};
  const ids = messages.map((partial, index) => {
    const id = MessageId.makeUnsafe(partial.id ?? `m${index}`);
    byId[id] = {
      id,
      role: "assistant",
      text: "Done",
      createdAt: `2026-11-05T09:0${index}:00.000Z`,
      streaming: false,
      ...partial,
    } as ChatMessage;
    return id;
  });
  return {
    messageIdsByThreadId: { [thread]: ids },
    messageByThreadId: { [thread]: byId },
  } as unknown as AppState;
}

describe("latestBotReplyAt", () => {
  it("takes the bot's newest reply, skipping the user's messages and silent check-ins", () => {
    const state = stateWith([
      { text: "First" },
      { text: "Second" },
      { role: "user" },
      { text: "SILENT" },
    ]);
    expect(latestBotReplyAt(state, thread)).toBe("2026-11-05T09:01:00.000Z");
  });

  it("counts a reply still streaming", () => {
    const state = stateWith([{ text: "Old" }, { text: "", streaming: true }]);
    expect(latestBotReplyAt(state, thread)).toBe("2026-11-05T09:01:00.000Z");
  });

  it("is null when the loaded thread has no reply", () => {
    expect(latestBotReplyAt(stateWith([{ role: "user" }]), thread)).toBeNull();
  });

  it("falls back to the latest turn when the thread is not loaded", () => {
    const shell = (latestTurn: unknown) =>
      ({ threadTurnStateById: { [thread]: { latestTurn } } }) as unknown as AppState;
    expect(
      latestBotReplyAt(
        shell({
          assistantMessageId: "a1",
          startedAt: "2026-11-05T09:00:00.000Z",
          completedAt: "2026-11-05T09:05:00.000Z",
        }),
        thread,
      ),
    ).toBe("2026-11-05T09:05:00.000Z");
    expect(
      latestBotReplyAt(
        shell({ assistantMessageId: null, completedAt: "2026-11-05T09:05:00Z" }),
        thread,
      ),
    ).toBeNull();
    expect(
      latestBotReplyAt(
        {
          sidebarThreadSummaryById: {
            [thread]: {
              latestTurn: { assistantMessageId: "a2", completedAt: "2026-11-05T09:07:00.000Z" },
            },
          },
        } as unknown as AppState,
        thread,
      ),
    ).toBe("2026-11-05T09:07:00.000Z");
    expect(latestBotReplyAt({} as AppState, thread)).toBeNull();
  });
});

describe("isBotUnread", () => {
  const reply = "2026-11-05T10:00:00.000Z";

  it("is unread when the bot replied after the last read", () => {
    expect(isBotUnread({ readAt: "2026-11-05T09:59:59.000Z" }, reply)).toBe(true);
    expect(isBotUnread({ readAt: "2026-11-05T10:00:00.000Z" }, reply)).toBe(false);
    expect(isBotUnread({ readAt: "2026-11-05T10:00:01.000Z" }, reply)).toBe(false);
  });

  it("is unread while marked unread, whatever was read", () => {
    expect(isBotUnread({ readAt: "2026-11-05T11:00:00.000Z", markedUnread: true }, reply)).toBe(
      true,
    );
    expect(isBotUnread({ markedUnread: true }, null)).toBe(true);
  });

  it("is read when never read on this host, or when the bot never replied", () => {
    expect(isBotUnread({}, reply)).toBe(false);
    expect(isBotUnread({ readAt: "2026-11-05T09:00:00.000Z" }, null)).toBe(false);
  });

  it("ignores times it cannot read", () => {
    expect(hasBotReplySince("not a time", reply)).toBe(false);
    expect(hasBotReplySince("2026-11-05T09:00:00.000Z", "garbage")).toBe(false);
  });
});
