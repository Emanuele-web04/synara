import { MessageId, ProjectId, type DesktopAppSnapCapture, type Mate } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import type { MateThreadRow } from "~/mates/mateThread.logic";
import type { ChatMessage } from "~/types";

import {
  buildPointAskPrompt,
  cycleMate,
  pointAskSource,
  rowsAnsweringPointAsk,
} from "./pointAsk.logic";

function capture(overrides: Partial<DesktopAppSnapCapture> = {}): DesktopAppSnapCapture {
  return {
    id: "c1",
    capturedAt: "2026-12-14T09:00:00.000Z",
    name: "appsnap-c1.png",
    mimeType: "image/png",
    sizeBytes: 3,
    bytes: new Uint8Array([1, 2, 3]),
    sourceAppName: "Slack",
    sourceBundleIdentifier: "com.tinyspeck.slackmacgap",
    sourceAppIconDataUrl: null,
    sourceWindowTitle: "support (Channel) - Acme",
    ...overrides,
  };
}

const pointedAt = (text: string, selectedText: string | null = null) =>
  capture({
    pointer: {
      x: 10,
      y: 20,
      windowWidth: 800,
      windowHeight: 600,
      element: { role: "text", text, frame: null },
      selectedText,
    },
  });

function messageRow(id: string, role: ChatMessage["role"], text: string): MateThreadRow {
  const messageId = MessageId.makeUnsafe(id);
  return {
    kind: "message",
    key: id,
    groupStart: true,
    message: { id: messageId, role, text, createdAt: "2026-12-14T09:00:00.000Z", streaming: false },
  };
}

describe("buildPointAskPrompt", () => {
  it("tells SynMate what the pointer was on, where, and what was selected", () => {
    expect(
      buildPointAskPrompt(
        "  where are we on this fix? ",
        pointedAt("Jenny: i'll write back to all three.\n where does this stand?", "PR #4131"),
      ),
    ).toBe(
      "where are we on this fix?\n\n" +
        "Pointing at “Jenny: i'll write back to all three. where does this stand?” in Slack · support (Channel) - Acme.\n" +
        "Selected: “PR #4131”",
    );
  });

  it("describes a region without quoting other text or the title of a cropped window", () => {
    const original = pointedAt("private control", "private selection");
    const region = (selection: "crop" | "lasso") =>
      capture({ pointer: { ...original.pointer!, selection } });
    expect(buildPointAskPrompt("Compare", region("crop"))).toBe(
      "Compare\n\nI selected the attached area of the screen.",
    );
    expect(buildPointAskPrompt("Explain", region("lasso"))).toBe(
      "Explain\n\nFocus on the area I marked in blue in the attached screenshot.",
    );
  });

  it("names the window when nothing under the pointer could be read", () => {
    expect(buildPointAskPrompt("summarize this", pointedAt(""))).toBe(
      "summarize this\n\nPointing at Slack · support (Channel) - Acme (marked in the screenshot).",
    );
  });

  it("claims no mark when the pointer missed the captured window", () => {
    expect(buildPointAskPrompt("summarize this", capture())).toBe(
      "summarize this\n\nAsking about Slack · support (Channel) - Acme (in the screenshot).",
    );
  });

  it("treats a page that only repeats the window title as nothing pointed at", () => {
    expect(buildPointAskPrompt("summarize this", pointedAt("support (Channel) - Acme"))).toBe(
      "summarize this\n\nPointing at Slack · support (Channel) - Acme (marked in the screenshot).",
    );
  });

  it("sends the words alone without a capture", () => {
    expect(buildPointAskPrompt("hi", null)).toBe("hi");
  });
});

describe("pointAskSource", () => {
  it("keeps the pointed text apart from the window title, each on one short line", () => {
    const source = pointAskSource(pointedAt(`Launch review ${"x".repeat(100)}`));
    expect(source.appName).toBe("Slack");
    expect(source.pointed).toHaveLength(72);
    expect(source.pointed?.endsWith("…")).toBe(true);
    expect(pointAskSource(capture())).toMatchObject({
      pointed: null,
      windowTitle: "support (Channel) - Acme",
    });
  });
});

describe("rowsAnsweringPointAsk", () => {
  const earlier = messageRow("m1", "assistant", "Hi.");
  const asked = messageRow("ask", "user", "is this real?");
  const reply = messageRow("m3", "assistant", "Yes.");
  const askId = MessageId.makeUnsafe("ask");

  it("waits until the ask reaches the thread", () => {
    expect(rowsAnsweringPointAsk([earlier], askId)).toBeNull();
  });

  it("returns the ask and everything after it", () => {
    expect(rowsAnsweringPointAsk([earlier, asked, reply], askId)).toEqual([asked, reply]);
  });
});

describe("cycleMate", () => {
  const mate = (id: string, kind: Mate["kind"], name: string, pinned = false) =>
    ({ id: ProjectId.makeUnsafe(id), kind, name, pinned }) as Mate;
  const main = mate("main", "main", "SynMate");
  const writer = mate("writer", "mate", "Writer");
  const code = mate("code", "mate", "Code", true);
  const mates = [writer, main, code];

  it("follows the mate list's order (main, pinned, others) and wraps both ways", () => {
    expect(cycleMate(mates, null, 1)).toBe(code);
    expect(cycleMate(mates, code.id, 1)).toBe(writer);
    expect(cycleMate(mates, writer.id, 1)).toBe(main);
    expect(cycleMate(mates, null, -1)).toBe(writer);
    expect(cycleMate(mates, main.id, 1)).toBe(code);
  });

  it("restarts from the main mate when the recipient is gone", () => {
    expect(cycleMate(mates, ProjectId.makeUnsafe("deleted"), 1)).toBe(main);
    expect(cycleMate([], null, 1)).toBeNull();
  });
});
