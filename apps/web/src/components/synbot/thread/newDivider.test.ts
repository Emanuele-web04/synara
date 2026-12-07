import { describe, expect, it } from "vitest";

import type { BotThreadRow } from "~/synbot/botThread.logic";
import type { ChatMessage } from "~/types";
import type { WorkLogSynbotNotice } from "~/workLog";

import { newDividerRowKey } from "./newDivider";

const at = (minute: number) => `2026-12-06T10:${String(minute).padStart(2, "0")}:00.000Z`;

const message = (id: string, role: ChatMessage["role"], minute: number): BotThreadRow => ({
  kind: "message",
  key: `msg:${id}`,
  groupStart: false,
  message: { id, role, text: id, streaming: false, createdAt: at(minute) } as ChatMessage,
});

const separator = (minute: number): BotThreadRow => ({
  kind: "separator",
  key: `sep:${minute}`,
  at: at(minute),
});

const card = (entryId: string): BotThreadRow => ({
  kind: "card",
  key: `card:${entryId}`,
  entryId,
  notice: { kind: "synbot.report", payload: null } as WorkLogSynbotNotice,
});

const rule = (id: string): BotThreadRow => ({ kind: "rule", key: `rule:${id}`, command: "ls" });

const NO_TIMES: ReadonlyMap<string, string> = new Map();
const hidden = (key: string) => key === "msg:a2";

describe("newDividerRowKey", () => {
  const rows = [
    separator(0),
    message("u1", "user", 0),
    message("a1", "assistant", 1),
    message("u2", "user", 5),
    message("a2", "assistant", 6),
    message("a3", "assistant", 7),
  ];

  it("goes before the first reply newer than the read mark", () => {
    expect(newDividerRowKey(rows, at(3), NO_TIMES)).toBe("msg:a2");
  });

  it("skips the user's own messages after the read mark", () => {
    expect(newDividerRowKey(rows, at(4), NO_TIMES)).toBe("msg:a2");
  });

  it("is not placed when everything is read, or only the user wrote since", () => {
    expect(newDividerRowKey(rows, at(8), NO_TIMES)).toBeNull();
    expect(
      newDividerRowKey([message("a1", "assistant", 1), message("u2", "user", 5)], at(3), NO_TIMES),
    ).toBeNull();
  });

  it("is not placed without a read mark", () => {
    expect(newDividerRowKey(rows, null, NO_TIMES)).toBeNull();
    expect(newDividerRowKey(rows, undefined, NO_TIMES)).toBeNull();
    expect(newDividerRowKey(rows, "not a time", NO_TIMES)).toBeNull();
  });

  it("goes after a day separator, before the row it opens", () => {
    const withGap = [message("a1", "assistant", 1), separator(30), message("a2", "assistant", 30)];
    expect(newDividerRowKey(withGap, at(10), NO_TIMES)).toBe("msg:a2");
  });

  it("takes a SynBot card's time from its activity", () => {
    const withCard = [message("a1", "assistant", 1), card("r1"), message("a2", "assistant", 6)];
    expect(newDividerRowKey(withCard, at(3), new Map([["r1", at(5)]]))).toBe("card:r1");
    expect(newDividerRowKey(withCard, at(3), new Map([["r1", at(2)]]))).toBe("msg:a2");
  });

  it("puts a row with no time of its own with the next row that has one", () => {
    const withRule = [message("a1", "assistant", 1), rule("x"), message("a2", "assistant", 6)];
    expect(newDividerRowKey(withRule, at(3), NO_TIMES)).toBe("rule:x");
    expect(newDividerRowKey(withRule, at(0), NO_TIMES)).toBe("msg:a1");
  });

  it("goes before the next drawn row when the first new one is not drawn", () => {
    expect(newDividerRowKey(rows, at(3), NO_TIMES, hidden)).toBe("msg:a3");
    expect(newDividerRowKey(rows.slice(0, 5), at(3), NO_TIMES, hidden)).toBeNull();
  });
});
