import { describe, expect, it } from "vitest";

import type { Mate, ThreadId } from "@synara/contracts";

import { nextQuickChatMate } from "./quickChatRecipients";

const mate = (name: string, extra: Partial<Mate> = {}) =>
  ({ id: name, name, kind: "mate", pinned: false, threadId: `t-${name}`, ...extra }) as Mate;

describe("nextQuickChatMate", () => {
  const mates = [mate("Zed"), mate("Piper", { pinned: true }), mate("SynMate", { kind: "main" })];
  const from = (threadId: string | null, direction: 1 | -1) =>
    nextQuickChatMate(mates, threadId as ThreadId | null, direction)?.name;

  it("goes SynMate, pinned, others, and wraps both ways", () => {
    expect(from("t-SynMate", 1)).toBe("Piper");
    expect(from("t-Piper", 1)).toBe("Zed");
    expect(from("t-Zed", 1)).toBe("SynMate");
    expect(from("t-SynMate", -1)).toBe("Zed");
  });

  it("comes in from another chat at the near end", () => {
    expect(from("a draft", 1)).toBe("SynMate");
    expect(from("a draft", -1)).toBe("Zed");
  });

  it("has nobody to go to without mates", () => {
    expect(nextQuickChatMate([], null, 1)).toBeNull();
  });
});
