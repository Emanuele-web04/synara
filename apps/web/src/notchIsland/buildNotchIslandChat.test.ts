import { MessageId, NOTCH_ISLAND_CHAT_LIMITS, TurnId } from "@synara/contracts";
import { describe, expect, it, vi } from "vitest";

import {
  deriveMessagesTimelineRows,
  type MessagesTimelineRowsInput,
} from "../components/chat/MessagesTimeline.logic";
import { t } from "../i18n";
import type { TimelineEntry, WorkLogEntry } from "../session-logic";
import type { ChatMessage } from "../types";
import { buildNotchIslandChat, type NotchIslandChatInput } from "./buildNotchIslandChat";

const TURN = TurnId.makeUnsafe("turn-1");
const at = (second: number) => new Date(Date.UTC(2026, 11, 16, 8, 0, second)).toISOString();

function message(
  id: string,
  role: ChatMessage["role"],
  text: string,
  second: number,
  extra: Partial<ChatMessage> = {},
): TimelineEntry {
  return {
    id,
    kind: "message",
    createdAt: at(second),
    message: {
      id: MessageId.makeUnsafe(id),
      role,
      text,
      createdAt: at(second),
      completedAt: at(second),
      turnId: TURN,
      streaming: false,
      ...extra,
    },
  };
}

function command(
  id: string,
  second: number,
  toolStatus: "completed" | "running" | "failed" = "completed",
): TimelineEntry {
  const entry: WorkLogEntry = {
    id,
    createdAt: at(second),
    label: "Ran command",
    tone: "tool",
    itemType: "command_execution",
    command: `cmd ${id}`,
    toolStatus,
    turnId: TURN,
  };
  return { id, kind: "work", createdAt: at(second), entry };
}

function build(
  timelineEntries: TimelineEntry[],
  options: {
    live?: boolean;
    rows?: Partial<MessagesTimelineRowsInput>;
    chat?: Partial<NotchIslandChatInput>;
  } = {},
) {
  const live = options.live ?? false;
  return buildNotchIslandChat({
    threadId: "t-1",
    title: "Thread title",
    row: null,
    working: live,
    timelineRows: deriveMessagesTimelineRows({
      timelineEntries,
      isWorking: live,
      worktreeSetup: null,
      worktreeSetupOpen: false,
      activeTurnInProgress: live,
      activeTurnId: live ? TURN : null,
      activeTurnStartedAt: live ? at(0) : null,
      turnDiffSummaryByAssistantMessageId: new Map(),
      revertTurnCountByUserMessageId: new Map(),
      ...options.rows,
    }),
    openItemIds: new Set(),
    activeTurnInProgress: live,
    workingLabel: "Thinking",
    describeWork: (entry) => [
      {
        text: entry.command ?? entry.label,
        failure: entry.toolStatus === "failed" ? "Failed" : null,
      },
    ],
    describeLiveWork: (entry) => ({ text: `live ${entry.command}`, failure: "Failed" }),
    approval: null,
    translate: t,
    ...options.chat,
  });
}

const shape = (chat: ReturnType<typeof build>) =>
  chat.items.map((item) => `${item.nested ? "  " : ""}${item.kind}: ${item.text}`);

describe("buildNotchIslandChat", () => {
  it("folds adjacent tool calls and shows the newest running one on the live line", () => {
    const chat = build(
      [
        message("u", "user", "Ship it", 0),
        message("a-1", "assistant", "Checking.", 1),
        command("c-1", 2),
        command("c-2", 3, "failed"),
        command("c-3", 4, "running"),
        command("c-4", 5, "running"),
      ],
      { live: true },
    );
    expect(shape(chat)).toEqual([
      "user: Ship it",
      "turn: Working for ",
      "assistant: Checking.",
      "group: Ran 3 commands",
      "working: live cmd c-4",
    ]);
    expect(chat.items[1]).toMatchObject({ startedAt: Date.parse(at(0)), rule: true });
    expect(chat.items[3]).toMatchObject({ open: false, failure: "1 failed", running: "1 running" });
    expect(chat.items[4]).toMatchObject({ shimmer: true });
    expect(chat.items[4]).not.toHaveProperty("failure");
  });

  it("keeps a lone tool call as its own line and says Thinking when nothing runs", () => {
    const chat = build(
      [message("u", "user", "Go", 0), message("a", "assistant", "Ok.", 1), command("c-1", 2)],
      { live: true },
    );
    expect(shape(chat).slice(2)).toEqual(["assistant: Ok.", "tool: cmd c-1", "working: Thinking"]);
  });

  it("leaves the running call in its group while the chat waits on the user", () => {
    const chat = build(
      [message("u", "user", "Go", 0), command("c-1", 1), command("c-2", 2, "running")],
      { live: true, chat: { workingLabel: "Waiting for approval" } },
    );
    expect(shape(chat).slice(2)).toEqual([
      "group: Ran 2 commands",
      "working: Waiting for approval",
    ]);
    expect(chat.items.at(-1)).not.toHaveProperty("shimmer");
  });

  it("lists the calls of an opened group on its branch", () => {
    const entries = [message("u", "user", "Go", 0), command("c-1", 1), command("c-2", 2)];
    const closed = build(entries, { live: true });
    const group = closed.items.find((item) => item.kind === "group")!;
    const opened = build(entries, { live: true, chat: { openItemIds: new Set([group.id]) } });
    expect(shape(opened).slice(2)).toEqual([
      "group: Ran 2 commands",
      "  tool: cmd c-1",
      "  tool: cmd c-2",
      "working: Thinking",
    ]);
    expect(opened.items.find((item) => item.id === group.id)?.open).toBe(true);
  });

  it("folds a finished turn behind its header and opens it in two steps", () => {
    const entries = [
      message("u", "user", "Go", 0),
      message("a-1", "assistant", "First I look.", 1),
      command("c-1", 2),
      command("c-2", 3),
      message("a-2", "assistant", "Done.", 12),
    ];
    const closed = build(entries);
    expect(shape(closed)).toEqual(["user: Go", "turn: Worked for 12s", "assistant: Done."]);
    const turn = closed.items[1]!;
    const opened = build(entries, { chat: { openItemIds: new Set([turn.id]) } });
    expect(shape(opened)).toEqual([
      "user: Go",
      "turn: Worked for 12s",
      "narration: First I look.",
      "group: Ran 2 commands",
      "assistant: Done.",
    ]);
    const group = opened.items.find((item) => item.kind === "group")!;
    expect(
      shape(build(entries, { chat: { openItemIds: new Set([turn.id, group.id]) } })).slice(3, 6),
    ).toEqual(["group: Ran 2 commands", "  tool: cmd c-1", "  tool: cmd c-2"]);
  });

  it("keeps finished turns open when the app setting does", () => {
    const entries = [
      message("u", "user", "Go", 0),
      message("a-1", "assistant", "First I look.", 1),
      command("c-1", 2),
      command("c-2", 3),
      message("a-2", "assistant", "Done.", 12),
    ];
    expect(shape(build(entries, { rows: { collapseFinishedTurns: false } }))).toEqual([
      "user: Go",
      "assistant: First I look.",
      "group: Ran 2 commands",
      "assistant: Done.",
    ]);
  });

  it("leaves system and empty lines out", () => {
    const chat = build([
      message("s", "system", "hidden", 0),
      message("u", "user", "  ", 1),
      message("a", "assistant", "Done.", 2),
    ]);
    expect(shape(chat)).toEqual(["assistant: Done."]);
    expect(chat).toMatchObject({ title: "Thread title", project: null, provider: null });
  });

  it("carries only the glyphs of the lines it kept", () => {
    const chat = build([message("u", "user", "Go", 0), command("c-1", 1), command("c-2", 2)], {
      live: true,
      chat: {
        describeWork: () => [{ text: "x", icon: { key: "work-0", svg: "<svg>0</svg>" } }],
        groupIcon: () => ({ key: "work-1", svg: "<svg>1</svg>" }),
      },
    });
    expect(chat.items.find((item) => item.kind === "group")?.icon).toBe("work-1");
    expect(chat.icons).toEqual({ "work-1": "<svg>1</svg>" });
  });

  it("caps at the newest lines and keeps the header of the fold the cut lands in", () => {
    const entries = [
      message("u", "user", "Go", 0),
      ...Array.from({ length: NOTCH_ISLAND_CHAT_LIMITS.items + 10 }, (_, index) =>
        command(`c-${index}`, 1),
      ),
      message("a", "assistant", "Done.", 9),
    ];
    const turn = build(entries).items[1]!;
    const group = build(entries, { chat: { openItemIds: new Set([turn.id]) } }).items[2]!;
    const chat = build(entries, { chat: { openItemIds: new Set([turn.id, group.id]) } });
    expect(chat.items).toHaveLength(NOTCH_ISLAND_CHAT_LIMITS.items);
    expect(chat.items.slice(0, 2).map((item) => item.id)).toEqual([turn.id, group.id]);
    expect(chat.items.at(-1)?.text).toBe("Done.");
  });

  it("keeps an open turn's header when long narration fills the text budget", () => {
    const entries = [
      message("u", "user", "Go", 0),
      ...Array.from({ length: 15 }, (_, index) => [
        message(`n-${index}`, "assistant", `${index} ${"x".repeat(5_000)}`, 1),
        command(`c-${index}`, 1),
      ]).flat(),
      message("a", "assistant", "Done.", 9),
    ];
    const turn = build(entries).items[1]!;
    const { items } = build(entries, { chat: { openItemIds: new Set([turn.id]) } });
    const sent = items.reduce(
      (total, item) => total + Math.min(item.text.length, NOTCH_ISLAND_CHAT_LIMITS.messageLength),
      0,
    );

    expect(sent).toBeLessThanOrEqual(NOTCH_ISLAND_CHAT_LIMITS.totalLength);
    expect(items[0]?.id).toBe(turn.id);
    expect(items.filter((item) => item.kind === "narration")).toHaveLength(11);
    expect(items.at(-1)?.text).toBe("Done.");
  });

  it("opens a call in place, on the branch of its group, and closes it again", () => {
    const entries = [message("u", "user", "Go", 0), command("c-1", 1), command("c-2", 2)];
    const details = vi.fn(() => [{ format: "code" as const, text: "$ cmd", badge: "Exit code 0" }]);
    const describeWork: NotchIslandChatInput["describeWork"] = (entry) => [
      { text: entry.command ?? "", ...(entry.id === "c-1" ? { details } : {}) },
    ];
    const group = build(entries, { live: true }).items.find((item) => item.kind === "group")!;
    const closed = build(entries, {
      live: true,
      chat: { describeWork, openItemIds: new Set([group.id]) },
    });
    expect(closed.items.find((item) => item.id === "c-1")?.open).toBe(false);
    expect(closed.items.find((item) => item.id === "c-2")).not.toHaveProperty("open");
    expect(details).not.toHaveBeenCalled();

    const opened = build(entries, {
      live: true,
      chat: { describeWork, openItemIds: new Set([group.id, "c-1"]) },
    });
    expect(shape(opened).slice(2)).toEqual([
      "group: Ran 2 commands",
      "  tool: cmd c-1",
      "  detail: $ cmd",
      "  tool: cmd c-2",
      "working: Thinking",
    ]);
    expect(opened.items.find((item) => item.kind === "detail")).toMatchObject({
      id: "c-1:detail:0",
      detail: { format: "code", badge: "Exit code 0" },
    });
  });

  it("keeps both ends of an output too long for the island", () => {
    const text = `start${"x".repeat(NOTCH_ISLAND_CHAT_LIMITS.detailLength)}end`;
    const chat = build([message("u", "user", "Go", 0), command("c-1", 1)], {
      live: true,
      chat: {
        describeWork: () => [{ text: "cmd", details: () => [{ format: "code", text }] }],
        openItemIds: new Set(["c-1"]),
      },
    });
    const detail = chat.items.find((item) => item.kind === "detail")!;
    expect(detail.text).toHaveLength(NOTCH_ISLAND_CHAT_LIMITS.detailLength);
    expect(detail.text.startsWith("start")).toBe(true);
    expect(detail.text).toContain("\n…\n");
    expect(detail.text.endsWith("end")).toBe(true);
  });

  it("takes the header from the island row", () => {
    const chat = build([], {
      chat: {
        row: {
          threadId: "t-1",
          title: "Row title",
          project: "synara",
          provider: "codex",
          state: "approval",
        },
        approval: { requestId: "r-1", summary: "Run this command?", detail: "ls" },
      },
    });
    expect(chat).toMatchObject({
      title: "Row title",
      project: "synara",
      provider: "codex",
      state: "approval",
      approval: { requestId: "r-1" },
    });
  });
});
