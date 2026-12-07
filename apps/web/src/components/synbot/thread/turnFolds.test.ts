import type { TurnId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import type { BotThreadRow } from "~/synbot/botThread.logic";
import type { ChatMessage } from "~/types";
import type { WorkLogEntry } from "~/workLog";

import type { TurnTiming } from "../../chat/MessagesTimeline.logic";
import { isFoldStep, isTroubleStep, turnFoldsByRowKey } from "./turnFolds";

const turn = (id: string) => id as TurnId;
const at = (second: number) => `2026-12-06T10:00:${String(second).padStart(2, "0")}.000Z`;

const step = (id: string, turnId: string, second: number, extra: Partial<WorkLogEntry> = {}) =>
  ({
    id,
    turnId: turn(turnId),
    createdAt: at(second),
    label: id,
    tone: "tool",
    ...extra,
  }) as WorkLogEntry;

const message = (
  id: string,
  role: ChatMessage["role"],
  turnId: string | null,
  second: number,
): BotThreadRow => ({
  kind: "message",
  key: `msg:${id}`,
  groupStart: false,
  message: {
    id,
    role,
    text: id,
    streaming: false,
    createdAt: at(second),
    turnId: turnId ? turn(turnId) : null,
  } as ChatMessage,
});

const failure = (id: string, turnId: string): BotThreadRow => ({
  kind: "failure",
  key: `fail:${id}`,
  entry: step(id, turnId, 50, { tone: "error", turnFailure: { cause: "x", message: "x" } }),
});

const NO_TIMINGS: ReadonlyMap<TurnId, TurnTiming> = new Map();

describe("isFoldStep / isTroubleStep", () => {
  it("keeps the turn's tool and thinking rows, not the rows the thread draws itself", () => {
    expect(isFoldStep(step("a", "t1", 1))).toBe(true);
    expect(isFoldStep(step("a", "t1", 1, { tone: "thinking" }))).toBe(true);
    expect(isFoldStep(step("a", "t1", 1, { turnId: null }))).toBe(false);
    expect(
      isFoldStep(step("a", "t1", 1, { synbotNotice: { kind: "synbot.card", payload: {} } })),
    ).toBe(false);
    expect(isFoldStep(step("a", "t1", 1, { ruleAllowedCommand: "ls" }))).toBe(false);
    // SynBot's own tools are drawn as hand-off lines and cards, not as steps.
    expect(isFoldStep(step("a", "t1", 1, { toolName: "synara_bot_delegate" }))).toBe(false);
    expect(isFoldStep(step("a", "t1", 1, { toolTitle: "mcp__synara__synara_bot_propose" }))).toBe(
      false,
    );
    expect(isFoldStep(step("a", "t1", 1, { turnFailure: { cause: "x", message: "x" } }))).toBe(
      false,
    );
  });

  it("marks failed tool calls and tool errors as trouble, not notices", () => {
    expect(isTroubleStep(step("a", "t1", 1, { tone: "error", toolName: "bash" }))).toBe(true);
    // A notice such as "The session restarted without its previous history." stays folded.
    expect(isTroubleStep(step("a", "t1", 1, { tone: "error" }))).toBe(false);
    expect(isTroubleStep(step("a", "t1", 1, { toolStatus: "failed" }))).toBe(true);
    expect(isTroubleStep(step("a", "t1", 1, { toolStatus: "completed" }))).toBe(false);
  });
});

describe("turnFoldsByRowKey", () => {
  const rows = [
    message("u1", "user", null, 0),
    message("a1", "assistant", "t1", 30),
    message("a1b", "assistant", "t1", 31),
    message("u2", "user", null, 40),
    failure("f2", "t2"),
    message("u3", "user", null, 55),
    message("a3", "assistant", "t3", 58),
  ];
  const workEntries = [
    step("s1", "t1", 2),
    step("s2", "t1", 10, { toolStatus: "failed" }),
    step("s3", "t2", 45),
    step("s4", "t3", 56),
  ];

  it("puts each finished turn's fold before its first bubble (or its failure row)", () => {
    const folds = turnFoldsByRowKey({ rows, workEntries, timings: NO_TIMINGS, liveTurnId: null });
    expect([...folds.keys()]).toEqual(["msg:a1", "fail:f2", "msg:a3"]);
    const first = folds.get("msg:a1")!;
    expect(first.key).toBe("fold:t1");
    expect(first.steps.map((entry) => entry.id)).toEqual(["s1", "s2"]);
    expect(first.trouble.map((entry) => entry.id)).toEqual(["s2"]);
  });

  it("gives the running turn no fold, and none to a turn without steps", () => {
    const folds = turnFoldsByRowKey({
      rows,
      workEntries: workEntries.filter((entry) => entry.turnId !== turn("t2")),
      timings: NO_TIMINGS,
      liveTurnId: turn("t3"),
    });
    expect([...folds.keys()]).toEqual(["msg:a1"]);
  });

  it("skips rows the thread does not draw", () => {
    const folds = turnFoldsByRowKey({
      rows,
      workEntries,
      timings: NO_TIMINGS,
      liveTurnId: null,
      hidden: (key) => key === "msg:a1",
    });
    expect(folds.get("msg:a1b")?.turnId).toBe(turn("t1"));
  });

  it("reads the turn's own clock and outcome when the thread knows them", () => {
    const timings = new Map<TurnId, TurnTiming>([
      [turn("t1"), { startedAt: at(0), completedAt: at(29), interrupted: false }],
      [
        turn("t2"),
        {
          startedAt: at(40),
          completedAt: at(56),
          interrupted: true,
          stoppedByUser: true,
        },
      ],
    ]);
    const folds = turnFoldsByRowKey({ rows, workEntries, timings, liveTurnId: null });
    expect(folds.get("msg:a1")!.header).toMatchObject({ elapsed: "29s", outcome: "completed" });
    expect(folds.get("fail:f2")!.header).toMatchObject({ elapsed: "16s", outcome: "stopped" });
  });

  it("without a turn clock, runs from the first step to the last word", () => {
    const folds = turnFoldsByRowKey({ rows, workEntries, timings: NO_TIMINGS, liveTurnId: null });
    // s1 at 0:02 to the second bubble at 0:31.
    expect(folds.get("msg:a1")!.header.elapsed).toBe("29s");
  });
});
