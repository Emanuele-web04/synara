import { ApprovalRequestId, MessageId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import type { TimelineEntry, WorkLogEntry } from "../session-logic";
import type { ChatMessage } from "../types";
import {
  bindIslandApproval,
  buildNotchIslandChat,
  NOTCH_ISLAND_CHAT_ITEM_LIMIT,
} from "./buildNotchIslandChat";

const AT = "2026-12-15T08:00:00.000Z";

function message(id: string, role: ChatMessage["role"], text: string): TimelineEntry {
  return {
    id,
    kind: "message",
    createdAt: AT,
    message: { id: MessageId.makeUnsafe(id), role, text, createdAt: AT, streaming: false },
  };
}

function work(id: string, label: string): TimelineEntry {
  return { id, kind: "work", createdAt: AT, entry: { id, label } as unknown as WorkLogEntry };
}

const describeWork = (entry: WorkLogEntry) => (entry as unknown as { label: string }).label;

const base = {
  threadId: "t-1",
  title: "Thread title",
  row: null,
  working: false,
  describeWork,
  approval: null,
};

it("rejects a stale island click when the provider reuses a request ID during the publish delay", () => {
  const requestId = ApprovalRequestId.makeUnsafe("reused");
  const old = bindIslandApproval("a", requestId, "first", "command", undefined)!;
  const current = bindIslandApproval("a", requestId, "second", "command", undefined)!;
  const click = {
    type: "approval",
    decision: "accept",
    threadId: "a",
    requestId: old.token,
  } as const;
  expect(current.resolve(click)).toBeNull();
  expect(current.resolve({ ...click, threadId: "b", requestId: current.token })).toBeNull();
  expect(current.resolve({ ...click, requestId: current.token })).toMatchObject({
    requestId,
    lifecycleGeneration: "second",
  });
});

describe("buildNotchIslandChat", () => {
  it("lists messages and work in order and leaves system and empty lines out", () => {
    const chat = buildNotchIslandChat({
      ...base,
      timelineEntries: [
        message("m-1", "user", "Ship it"),
        message("m-sys", "system", "hidden"),
        work("w-1", "Ran `bun run test`"),
        work("w-2", "  "),
        message("m-2", "assistant", "Done."),
        message("m-3", "assistant", ""),
      ],
    });
    expect(chat.items).toEqual([
      { id: "m-1", kind: "user", text: "Ship it" },
      { id: "w-1", kind: "tool", text: "Ran `bun run test`" },
      { id: "m-2", kind: "assistant", text: "Done." },
    ]);
    expect(chat).toMatchObject({ title: "Thread title", project: null, provider: null });
  });

  it("gives a line of work its glyph and carries only the glyphs it kept", () => {
    const chat = buildNotchIslandChat({
      ...base,
      timelineEntries: [work("w-1", "Read a file"), work("w-2", "  "), work("w-3", "Ran it")],
      workIcon: (entry) => {
        const { label } = entry as unknown as { label: string };
        if (label === "Ran it") return null;
        return { key: label === "Read a file" ? "work-0" : "work-1", svg: `<svg>${label}</svg>` };
      },
    });
    expect(chat.items).toEqual([
      { id: "w-1", kind: "tool", text: "Read a file", icon: "work-0" },
      { id: "w-3", kind: "tool", text: "Ran it" },
    ]);
    expect(chat.icons).toEqual({ "work-0": "<svg>Read a file</svg>" });
  });

  it("shows one slice of a streamed message for a segment entry", () => {
    const whole = message("m-1", "assistant", "first second");
    if (whole.kind !== "message") throw new Error("expected a message entry");
    const segmented: ChatMessage = {
      ...whole.message,
      textSegments: [
        { sequence: 1, startedAt: AT, endedAt: AT, text: "first" },
        { sequence: 2, startedAt: AT, endedAt: AT, text: "second" },
      ],
    };
    const chat = buildNotchIslandChat({
      ...base,
      timelineEntries: [
        {
          id: "m-1:1",
          kind: "message-segment",
          createdAt: AT,
          sequence: 2,
          message: segmented,
          segmentIndex: 1,
        },
      ],
    });
    expect(chat.items).toEqual([{ id: "m-1:1", kind: "assistant", text: "second" }]);
  });

  it("keeps the newest lines and takes the header from the island row", () => {
    const chat = buildNotchIslandChat({
      ...base,
      working: true,
      row: {
        threadId: "t-1",
        title: "Row title",
        project: "synara",
        provider: "codex",
        state: "approval",
      },
      approval: { requestId: "r-1", summary: "Run this command?", detail: "ls" },
      timelineEntries: Array.from({ length: NOTCH_ISLAND_CHAT_ITEM_LIMIT + 3 }, (_, index) =>
        message(`m-${index}`, "assistant", `line ${index}`),
      ),
    });
    expect(chat.items).toHaveLength(NOTCH_ISLAND_CHAT_ITEM_LIMIT);
    expect(chat.items[0]?.id).toBe("m-3");
    expect(chat).toMatchObject({
      title: "Row title",
      project: "synara",
      provider: "codex",
      state: "approval",
      working: true,
      approval: { requestId: "r-1" },
    });
  });
});
