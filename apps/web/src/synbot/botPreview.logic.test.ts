import { MessageId, ThreadId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import type { AppState } from "../storeState";
import type { ChatMessage } from "../types";
import { latestBotActivityAt, latestBotPreview } from "./botPreview.logic";

const thread = ThreadId.makeUnsafe("bot-thread");

function stateWith(messages: readonly Partial<ChatMessage>[]): AppState {
  const byId: Record<string, ChatMessage> = {};
  const ids = messages.map((partial, index) => {
    const id = MessageId.makeUnsafe(partial.id ?? `m${index}`);
    byId[id] = {
      id,
      role: "assistant",
      text: "",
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

describe("latestBotPreview", () => {
  it("takes the newest message worth showing, on one line", () => {
    const state = stateWith([
      { text: "Earlier" },
      { role: "user", text: "Add  multiply\nplease" },
      { text: "SILENT" },
      { id: MessageId.makeUnsafe("synbot:report:r1"), role: "user", text: "Report" },
      { role: "user", text: "check in", dispatchOrigin: "automation" },
    ]);
    expect(latestBotPreview(state, thread)).toEqual({
      text: "Add multiply please",
      at: "2026-11-05T09:01:00.000Z",
    });
  });

  it("shows a reply's markdown as plain text", () => {
    const state = stateWith([{ text: "`test/calc.test.js` has **3 tests** on `synara/x`" }]);
    expect(latestBotPreview(state, thread)?.text).toBe("test/calc.test.js has 3 tests on synara/x");
  });

  it("reads a received hand-off as its brief, never its internal prompt", () => {
    const prompt = [
      "SynBot delegation d1 from SynBot.",
      "The brief describes what is asked.",
      "Brief:",
      "Add **divide** to calc",
      "Original human messages (JSON; preserve their constraints and attachments):",
      "[]",
    ].join("\n\n");
    const state = stateWith([
      { id: MessageId.makeUnsafe("synbot:delegation:d1"), role: "user", text: prompt },
    ]);
    expect(latestBotPreview(state, thread)?.text).toBe("Add divide to calc");
    expect(latestBotPreview(state, thread, () => "Live brief")?.text).toBe("Live brief");
    const unreadable = stateWith([
      { text: "Earlier" },
      { id: MessageId.makeUnsafe("synbot:delegation:d2"), role: "user", text: "Other shape" },
    ]);
    expect(latestBotPreview(unreadable, thread)?.text).toBe("Earlier");
  });

  it("is null when the thread is not loaded", () => {
    expect(latestBotPreview({} as AppState, thread)).toBeNull();
  });
});

describe("latestBotActivityAt", () => {
  it("takes the shown message's time when the thread is loaded", () => {
    const state = stateWith([{ text: "Earlier" }, { role: "user", text: "Ship it" }]);
    expect(latestBotActivityAt(state, thread)).toBe("2026-11-05T09:01:00.000Z");
  });

  it("falls back to the bot's latest reply when the thread is not loaded", () => {
    const state = {
      sidebarThreadSummaryById: {
        [thread]: {
          latestTurn: { assistantMessageId: "a1", completedAt: "2026-11-05T09:07:00.000Z" },
        },
      },
    } as unknown as AppState;
    expect(latestBotActivityAt(state, thread)).toBe("2026-11-05T09:07:00.000Z");
    expect(latestBotActivityAt({} as AppState, thread)).toBeNull();
  });
});
