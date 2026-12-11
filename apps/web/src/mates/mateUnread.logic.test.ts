import { MessageId, ThreadId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import type { AppState } from "../storeState";
import type { ChatMessage } from "../types";
import { hasMateReplySince, isMateUnread, latestMateReplyAt } from "./mateUnread.logic";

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

describe("latestMateReplyAt", () => {
  it("takes the mate's newest reply, skipping the user's messages and silent check-ins", () => {
    const state = stateWith([
      { text: "First" },
      { text: "Second" },
      { role: "user" },
      { text: "SILENT" },
    ]);
    expect(latestMateReplyAt(state, mate)).toBe("2026-11-05T09:01:00.000Z");
  });

  it("counts a reply still streaming", () => {
    const state = stateWith([{ text: "Old" }, { text: "", streaming: true }]);
    expect(latestMateReplyAt(state, mate)).toBe("2026-11-05T09:01:00.000Z");
  });

  it("is null when the loaded thread has no reply", () => {
    expect(latestMateReplyAt(stateWith([{ role: "user" }]), mate)).toBeNull();
  });

  it("falls back to the latest turn when the thread is not loaded", () => {
    const shell = (latestTurn: unknown) =>
      ({ threadTurnStateById: { [thread]: { latestTurn } } }) as unknown as AppState;
    expect(
      latestMateReplyAt(
        shell({
          assistantMessageId: "a1",
          startedAt: "2026-11-05T09:00:00.000Z",
          completedAt: "2026-11-05T09:05:00.000Z",
        }),
        mate,
      ),
    ).toBe("2026-11-05T09:05:00.000Z");
    expect(
      latestMateReplyAt(
        shell({ assistantMessageId: null, completedAt: "2026-11-05T09:05:00Z" }),
        mate,
      ),
    ).toBeNull();
    expect(
      latestMateReplyAt(
        {
          sidebarThreadSummaryById: {
            [thread]: {
              latestTurn: { assistantMessageId: "a2", completedAt: "2026-11-05T09:07:00.000Z" },
            },
          },
        } as unknown as AppState,
        mate,
      ),
    ).toBe("2026-11-05T09:07:00.000Z");
    expect(latestMateReplyAt({} as AppState, mate)).toBeNull();
  });

  it("takes the host's last word for a chat that is not loaded, past a silent wake", () => {
    // The silent check-in's turn wrote a reply ("SILENT"); the host says the mate last spoke
    // before it.
    const state = {
      threadTurnStateById: {
        [thread]: {
          latestTurn: { assistantMessageId: "silent", completedAt: "2026-11-05T12:00:00.000Z" },
        },
      },
    } as unknown as AppState;
    const spoke = "2026-11-05T09:00:00.000Z";
    expect(latestMateReplyAt(state, { threadId: thread, lastSpokeAt: spoke })).toBe(spoke);
    expect(latestMateReplyAt(state, { threadId: thread, lastSpokeAt: null })).toBeNull();
    // So the wake leaves a chat read since then read.
    const readAt = "2026-11-05T10:00:00.000Z";
    expect(
      isMateUnread({ readAt }, latestMateReplyAt(state, { threadId: thread, lastSpokeAt: spoke })),
    ).toBe(false);
    // A host that predates it: the wake's turn counts, as before.
    expect(isMateUnread({ readAt }, latestMateReplyAt(state, mate))).toBe(true);
    // A loaded chat reads its messages, whatever the host says.
    expect(
      latestMateReplyAt(stateWith([{ text: "Hi" }]), { threadId: thread, lastSpokeAt: null }),
    ).toBe("2026-11-05T09:00:00.000Z");
  });
});

describe("isMateUnread", () => {
  const reply = "2026-11-05T10:00:00.000Z";

  it("is unread when the mate replied after the last read", () => {
    expect(isMateUnread({ readAt: "2026-11-05T09:59:59.000Z" }, reply)).toBe(true);
    expect(isMateUnread({ readAt: "2026-11-05T10:00:00.000Z" }, reply)).toBe(false);
    expect(isMateUnread({ readAt: "2026-11-05T10:00:01.000Z" }, reply)).toBe(false);
  });

  it("is unread while marked unread, whatever was read", () => {
    expect(isMateUnread({ readAt: "2026-11-05T11:00:00.000Z", markedUnread: true }, reply)).toBe(
      true,
    );
    expect(isMateUnread({ markedUnread: true }, null)).toBe(true);
  });

  it("is read when never read on this host, or when the mate never replied", () => {
    expect(isMateUnread({}, reply)).toBe(false);
    expect(isMateUnread({ readAt: "2026-11-05T09:00:00.000Z" }, null)).toBe(false);
  });

  it("ignores times it cannot read", () => {
    expect(hasMateReplySince("not a time", reply)).toBe(false);
    expect(hasMateReplySince("2026-11-05T09:00:00.000Z", "garbage")).toBe(false);
  });
});
