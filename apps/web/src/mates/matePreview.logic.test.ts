import { MessageId, ThreadId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import type { AppState } from "../storeState";
import type { ChatMessage } from "../types";
import { latestMateActivityAt, latestMatePreview } from "./matePreview.logic";

const thread = ThreadId.makeUnsafe("mate-thread");
/** A mate from a host that predates `lastSpokeAt`. */
const mate = { threadId: thread };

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

describe("latestMatePreview", () => {
  it("takes the newest message worth showing, on one line", () => {
    const state = stateWith([
      { text: "Earlier" },
      { role: "user", text: "Add  multiply\nplease" },
      { text: "SILENT" },
      { id: MessageId.makeUnsafe("mates:report:r1"), role: "user", text: "Report" },
      { role: "user", text: "check in", dispatchOrigin: "automation" },
    ]);
    expect(latestMatePreview(state, thread)).toEqual({
      text: "Add multiply please",
      at: "2026-11-05T09:01:00.000Z",
    });
  });

  it("shows a reply's markdown as plain text", () => {
    const state = stateWith([{ text: "`test/calc.test.js` has **3 tests** on `synara/x`" }]);
    expect(latestMatePreview(state, thread)?.text).toBe(
      "test/calc.test.js has 3 tests on synara/x",
    );
  });

  it("reads a received hand-off as its brief, never its internal prompt", () => {
    const prompt = [
      "Mates delegation d1 from SynMate.",
      "The brief describes what is asked.",
      "Brief:",
      "Add **divide** to calc",
      "Original human messages (JSON; preserve their constraints and attachments):",
      "[]",
    ].join("\n\n");
    const state = stateWith([
      { id: MessageId.makeUnsafe("mates:delegation:d1"), role: "user", text: prompt },
    ]);
    expect(latestMatePreview(state, thread)?.text).toBe("Add divide to calc");
    expect(latestMatePreview(state, thread, () => "Live brief")?.text).toBe("Live brief");
    const unreadable = stateWith([
      { text: "Earlier" },
      { id: MessageId.makeUnsafe("mates:delegation:d2"), role: "user", text: "Other shape" },
    ]);
    expect(latestMatePreview(unreadable, thread)?.text).toBe("Earlier");
  });

  it("skips a reply streaming in while it may still become SILENT", () => {
    const streaming = (text: string) => stateWith([{ text: "Earlier" }, { text, streaming: true }]);
    expect(latestMatePreview(streaming("SIL"), thread)?.text).toBe("Earlier");
    expect(latestMatePreview(streaming("silent"), thread)?.text).toBe("Earlier");
    expect(latestMatePreview(streaming("Sure"), thread)?.text).toBe("Sure");
  });

  it("skips a usage-limit resume's prompt like a check-in's", () => {
    const state = stateWith([
      { text: "Earlier" },
      {
        id: MessageId.makeUnsafe("usage-limit:r1"),
        role: "user",
        text: "I hit my usage limit while you were working",
        dispatchOrigin: "automation",
      },
    ]);
    expect(latestMatePreview(state, thread)?.text).toBe("Earlier");
  });

  it("is null when the thread is not loaded", () => {
    expect(latestMatePreview({} as AppState, thread)).toBeNull();
  });
});

describe("latestMateActivityAt", () => {
  it("takes the shown message's time when the thread is loaded", () => {
    const state = stateWith([{ text: "Earlier" }, { role: "user", text: "Ship it" }]);
    expect(latestMateActivityAt(state, mate)).toBe("2026-11-05T09:01:00.000Z");
  });

  it("falls back to the mate's latest reply when the thread is not loaded", () => {
    const state = {
      sidebarThreadSummaryById: {
        [thread]: {
          latestTurn: { assistantMessageId: "a1", completedAt: "2026-11-05T09:07:00.000Z" },
        },
      },
    } as unknown as AppState;
    expect(latestMateActivityAt(state, mate)).toBe("2026-11-05T09:07:00.000Z");
    expect(latestMateActivityAt({} as AppState, mate)).toBeNull();
  });

  it("keeps the row's time on the host's last word when a silent wake ended later", () => {
    const state = {
      sidebarThreadSummaryById: {
        [thread]: {
          latestTurn: { assistantMessageId: "silent", completedAt: "2026-11-05T12:00:00.000Z" },
        },
      },
    } as unknown as AppState;
    expect(
      latestMateActivityAt(state, { threadId: thread, lastSpokeAt: "2026-11-05T09:00:00.000Z" }),
    ).toBe("2026-11-05T09:00:00.000Z");
  });
});
