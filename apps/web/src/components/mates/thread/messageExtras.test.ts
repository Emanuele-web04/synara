import { describe, expect, it } from "vitest";

import type { MateThreadRow } from "~/mates/mateThread.logic";
import type { ChatMessage } from "~/types";

import { loneEmoji, messageExtras } from "./messageExtras";

const row = (
  id: string,
  role: ChatMessage["role"],
  text: string,
  streaming = false,
): MateThreadRow => ({
  kind: "message",
  key: `msg:${id}`,
  groupStart: false,
  message: { id, role, text, streaming, createdAt: "2026-12-06T10:00:00.000Z" } as ChatMessage,
});

describe("loneEmoji", () => {
  it("takes one to three emoji and nothing else", () => {
    expect(loneEmoji("👍")).toEqual(["👍"]);
    expect(loneEmoji(" 🎉🎉 ")).toEqual(["🎉", "🎉"]);
    expect(loneEmoji("❤️")).toEqual(["❤️"]);
    expect(loneEmoji("👍🏽")).toEqual(["👍🏽"]);
    expect(loneEmoji("👍 done")).toBeNull();
    expect(loneEmoji("👍👍👍👍")).toBeNull();
    expect(loneEmoji("123")).toBeNull();
    expect(loneEmoji("")).toBeNull();
  });
});

describe("messageExtras", () => {
  it("finds who a reply quotes and where", () => {
    const extras = messageExtras([
      row("a", "assistant", "Run the tests?"),
      row("b", "user", "> Run the tests?\n\nYes please"),
    ]);
    expect(extras.replies.get("b")).toEqual({
      quote: "Run the tests?",
      body: "Yes please",
      fromUser: false,
      targetId: "a",
    });
  });

  it("keeps a reply whose message is gone, with no target", () => {
    const extras = messageExtras([row("b", "user", "> Long gone\n\nStill?")]);
    expect(extras.replies.get("b")).toMatchObject({ fromUser: null, targetId: null });
  });

  it("puts the mate's emoji-only replies on the user's message before them", () => {
    const extras = messageExtras([
      row("u", "user", "Thanks!"),
      row("r", "assistant", "❤️"),
      row("s", "assistant", "Anything else?"),
      row("t", "assistant", "🎉", true),
    ]);
    expect(extras.mateReactions.get("u")).toEqual(["❤️"]);
    expect([...extras.reactionRowKeys]).toEqual(["msg:r"]);
  });
});
