import { NOTCH_ISLAND_CHAT_LIMITS } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  encodeNotchIslandChatCommand,
  encodeNotchIslandSnapshotCommand,
  MAX_NOTCH_ISLAND_ROWS,
  sanitizeNotchIslandChat,
  resolveNotchIslandLead,
  sanitizeNotchIslandSnapshot,
} from "./notchIslandSnapshot";

const row = (overrides: Record<string, unknown> = {}) => ({
  threadId: "thread-1",
  title: "Add the notch island",
  project: "synara",
  provider: "codex",
  state: "approval",
  ...overrides,
});

const snapshot = (overrides: Record<string, unknown> = {}) => ({
  needsYou: 1,
  working: 2,
  done: 3,
  failed: 0,
  rows: [row()],
  icons: { codex: "<svg viewBox='0 0 24 24'></svg>" },
  ...overrides,
});

describe("sanitizeNotchIslandSnapshot", () => {
  it("keeps a well-formed snapshot", () => {
    expect(sanitizeNotchIslandSnapshot(snapshot())).toEqual(snapshot());
  });

  it("rejects payloads without valid counts or rows", () => {
    expect(sanitizeNotchIslandSnapshot(null)).toBeNull();
    expect(sanitizeNotchIslandSnapshot(snapshot({ needsYou: -1 }))).toBeNull();
    expect(sanitizeNotchIslandSnapshot(snapshot({ working: 1.5 }))).toBeNull();
    expect(sanitizeNotchIslandSnapshot(snapshot({ rows: "nope" }))).toBeNull();
  });

  it("drops malformed rows and caps the list", () => {
    const rows = [
      row({ state: "sleeping" }),
      row({ title: "   " }),
      row({ threadId: "" }),
      ...Array.from({ length: 6 }, (_, index) => row({ threadId: `t-${index}` })),
    ];
    const result = sanitizeNotchIslandSnapshot(snapshot({ rows }));
    expect(result?.rows.map((entry) => entry.threadId)).toEqual(
      ["t-0", "t-1", "t-2", "t-3"].slice(0, MAX_NOTCH_ISLAND_ROWS),
    );
  });

  it("trims long text, clamps counts and drops unknown provider keys", () => {
    const result = sanitizeNotchIslandSnapshot(
      snapshot({
        done: 5_000,
        rows: [row({ title: `  ${"x".repeat(200)}\n`, project: "", provider: "../evil" })],
      }),
    );
    expect(result?.done).toBe(999);
    expect(result?.rows[0]?.title).toHaveLength(120);
    expect(result?.rows[0]?.title.endsWith("…")).toBe(true);
    expect(result?.rows[0]?.project).toBeNull();
    expect(result?.rows[0]?.provider).toBeNull();
  });

  it("keeps icons only for providers in the rows and only SVG markup", () => {
    const result = sanitizeNotchIslandSnapshot(
      snapshot({
        rows: [row({ provider: "codex" }), row({ threadId: "t-2", provider: "claudeAgent" })],
        icons: {
          codex: "<svg/>",
          claudeAgent: "<script>alert(1)</script>",
          cursor: "<svg/>",
        },
      }),
    );
    expect(result?.icons).toEqual({ codex: "<svg/>" });
    const huge = sanitizeNotchIslandSnapshot(
      snapshot({ icons: { codex: `<svg>${"a".repeat(20_000)}</svg>` } }),
    );
    expect(huge?.icons).toEqual({});
  });
});

const counts = (needsYou: number, working: number, failed: number, done: number) => ({
  needsYou,
  working,
  failed,
  done,
  rows: [],
  icons: {},
});

describe("resolveNotchIslandLead", () => {
  it("shows the most urgent state and its count", () => {
    expect(resolveNotchIslandLead(counts(2, 3, 1, 4))).toEqual({ lead: "needs-you", count: 2 });
    expect(resolveNotchIslandLead(counts(0, 3, 1, 4))).toEqual({ lead: "working", count: 3 });
    expect(resolveNotchIslandLead(counts(0, 0, 1, 4))).toEqual({ lead: "failed", count: 1 });
    expect(resolveNotchIslandLead(counts(0, 0, 0, 4))).toEqual({ lead: "finished", count: 4 });
    expect(resolveNotchIslandLead(counts(0, 0, 0, 0))).toEqual({ lead: "idle", count: 0 });
  });

  it("encodes the lead into the helper line without the icons", () => {
    const line = encodeNotchIslandSnapshotCommand(sanitizeNotchIslandSnapshot(snapshot())!);
    const parsed = JSON.parse(line) as Record<string, unknown>;
    expect(parsed).toMatchObject({ type: "snapshot", lead: "needs-you", count: 1, working: 2 });
    expect(parsed).not.toHaveProperty("icons");
  });
});

describe("sanitizeNotchIslandChat", () => {
  const chat = (overrides: Record<string, unknown> = {}) => ({
    threadId: "thread-1",
    title: "Add the notch island",
    project: "synara",
    provider: "codex",
    state: "working",
    working: true,
    items: [
      { id: "m-1", kind: "user", text: "Ship it" },
      { id: "w-1", kind: "tool", text: "Ran `bun run test`", icon: "work-0" },
      { id: "m-2", kind: "assistant", text: "Done.\n\nAll green." },
    ],
    icons: { "work-0": "<svg>terminal</svg>" },
    approval: { requestId: "r-1", summary: "Run this command?", detail: "rm -rf dist" },
    ...overrides,
  });

  it("keeps a well-formed chat, line breaks included", () => {
    expect(sanitizeNotchIslandChat(chat())).toEqual(chat());
  });

  it("keeps only the glyphs its lines of work use, and only as SVG", () => {
    const sanitized = sanitizeNotchIslandChat(
      chat({
        items: [
          { id: "w-1", kind: "tool", text: "Read a file", icon: "work-0" },
          { id: "w-2", kind: "tool", text: "Ran a script", icon: "work-1" },
          { id: "w-3", kind: "tool", text: "Too big", icon: "work-2" },
          { id: "w-4", kind: "tool", text: "A provider's key", icon: "codex" },
          { id: "m-1", kind: "assistant", text: "Done.", icon: "work-0" },
        ],
        icons: {
          "work-0": "<svg>read</svg>",
          "work-1": "<script>alert(1)</script>",
          "work-2": `<svg>${"x".repeat(10_000)}</svg>`,
          "work-9": "<svg>unused</svg>",
          codex: "<svg>codex</svg>",
        },
      }),
    );
    expect(sanitized?.icons).toEqual({ "work-0": "<svg>read</svg>" });
    expect(sanitized?.items).toEqual([
      { id: "w-1", kind: "tool", text: "Read a file", icon: "work-0" },
      { id: "w-2", kind: "tool", text: "Ran a script" },
      { id: "w-3", kind: "tool", text: "Too big" },
      { id: "w-4", kind: "tool", text: "A provider's key" },
      { id: "m-1", kind: "assistant", text: "Done." },
    ]);
  });

  it("keeps the fold, count and timing fields of a line, and only well-formed ones", () => {
    const lines = [
      { id: "t", kind: "turn", text: "Working for", startedAt: 1_000, rule: true },
      { id: "n", kind: "narration", text: "First I look.\nThen I run." },
      {
        id: "g",
        kind: "group",
        text: "Ran 3 commands",
        open: true,
        failure: "1 failed",
        running: "1 running",
      },
      { id: "e", kind: "tool", text: "Edited a.ts", nested: true, added: 3, removed: 1 },
      { id: "w", kind: "working", text: "Thinking", shimmer: true },
    ];
    expect(sanitizeNotchIslandChat(chat({ items: lines, icons: {} }))?.items).toEqual(lines);
    expect(
      sanitizeNotchIslandChat(
        chat({
          icons: {},
          items: [
            {
              id: "x",
              kind: "tool",
              text: "Ran it",
              open: "yes",
              failure: 1,
              added: -2,
              removed: 1.5,
              startedAt: Number.NaN,
              nested: "true",
              extra: "dropped",
            },
          ],
        }),
      )?.items,
    ).toEqual([{ id: "x", kind: "tool", text: "Ran it" }]);
  });

  it("keeps an opened call's output as printed, without terminal escapes", () => {
    const item = {
      id: "w-1:detail:0",
      kind: "detail",
      nested: true,
      text: "  \u001b[31mred\u001b[0m\r\n\tindented\u0007\n\n",
      detail: {
        format: "code",
        title: "Output",
        header: "Stderr",
        tone: "error",
        badge: "Exit code 1",
        warning: "Truncated",
        extra: "dropped",
      },
    };
    const { extra: _extra, ...detail } = item.detail;
    expect(sanitizeNotchIslandChat(chat({ items: [item], icons: {} }))?.items).toEqual([
      { ...item, text: "  red\n\tindented", detail },
    ]);
  });

  it("drops a detail it cannot draw and caps a long one", () => {
    const long = "x".repeat(NOTCH_ISLAND_CHAT_LIMITS.detailLength + 50);
    const items = [
      { id: "a", kind: "detail", text: "no format" },
      { id: "b", kind: "detail", text: "bad format", detail: { format: "html" } },
      { id: "c", kind: "detail", text: " \n ", detail: { format: "code" } },
      { id: "d", kind: "detail", text: long, detail: { format: "code", tone: "loud" } },
    ];
    const kept = sanitizeNotchIslandChat(chat({ items, icons: {} }))?.items;
    expect(kept?.map((entry) => entry.id)).toEqual(["d"]);
    expect(kept?.[0]?.text).toHaveLength(NOTCH_ISLAND_CHAT_LIMITS.detailLength);
    expect(kept?.[0]?.detail).toEqual({ format: "code" });
  });

  it("rejects a chat without a thread or a list of items", () => {
    expect(sanitizeNotchIslandChat(null)).toBeNull();
    expect(sanitizeNotchIslandChat(chat({ threadId: "" }))).toBeNull();
    expect(sanitizeNotchIslandChat(chat({ items: "nope" }))).toBeNull();
  });

  it("drops malformed items and keeps only the newest", () => {
    const items = [
      { id: "bad", kind: "system", text: "hidden" },
      { id: "empty", kind: "assistant", text: "   " },
      ...Array.from({ length: NOTCH_ISLAND_CHAT_LIMITS.items + 5 }, (_, index) => ({
        id: `m-${index}`,
        kind: "assistant",
        text: `line ${index}`,
      })),
    ];
    const result = sanitizeNotchIslandChat(chat({ items }));
    expect(result?.items).toHaveLength(NOTCH_ISLAND_CHAT_LIMITS.items);
    expect(result?.items[0]?.id).toBe("m-5");
    expect(result?.items.at(-1)?.id).toBe(`m-${NOTCH_ISLAND_CHAT_LIMITS.items + 4}`);
  });

  it("caps long text, oversized transcripts and unknown fields", () => {
    const long = "x".repeat(10_000);
    const result = sanitizeNotchIslandChat(
      chat({
        provider: "not a key!",
        state: "exploded",
        working: "yes",
        items: Array.from({ length: 30 }, (_, index) => ({
          id: `m-${index}`,
          kind: "assistant",
          text: long,
        })),
        approval: { requestId: "r-1", summary: "", detail: long },
      }),
    );
    expect(result?.provider).toBeNull();
    expect(result?.state).toBeNull();
    expect(result?.working).toBe(false);
    expect(result?.approval).toBeNull();
    expect(result?.items.every((item) => item.text.length <= 4_000)).toBe(true);
    expect(result?.items.at(-1)?.id).toBe("m-29");
    const total = result?.items.reduce((sum, item) => sum + item.text.length, 0) ?? 0;
    expect(total).toBeLessThanOrEqual(48_000);
  });

  it("encodes one line and leaves out what is absent", () => {
    const sanitized = sanitizeNotchIslandChat(chat({ project: null, approval: null }))!;
    const line = encodeNotchIslandChatCommand(sanitized);
    expect(line.endsWith("\n")).toBe(true);
    expect(line.slice(0, -1)).not.toContain("\n");
    const decoded = JSON.parse(line) as Record<string, unknown>;
    expect(decoded.type).toBe("chat");
    expect(decoded.threadId).toBe("thread-1");
    expect("project" in decoded).toBe(false);
    expect("approval" in decoded).toBe(false);
    expect(decoded.items).toHaveLength(3);
  });
});
