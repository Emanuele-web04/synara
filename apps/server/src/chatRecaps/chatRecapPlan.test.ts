import {
  BOT_REPORT_MESSAGE_PREFIX,
  type OrchestrationMessage,
  ProjectId,
  ThreadId,
  TurnId,
} from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  CHAT_RECAP_AUTOMATION_MIN_INTERVAL_MS,
  CHAT_RECAP_MAX_TURN_AGE_MS,
  type ChatRecapThread,
  chatRecapStillCurrent,
  planChatRecap,
} from "./chatRecapPlan.ts";

const NOW_MS = Date.parse("2026-12-07T10:00:00.000Z");
const ENDED = "2026-12-07T09:59:50.000Z";
const TURN = TurnId.makeUnsafe("turn-2");

function makeThread(overrides: Partial<ChatRecapThread> = {}): ChatRecapThread {
  return {
    id: ThreadId.makeUnsafe("thread-1"),
    projectId: ProjectId.makeUnsafe("project-1"),
    title: "Fix the parser",
    archivedAt: null,
    creationSource: null,
    sidechatSourceThreadId: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    latestTurn: {
      turnId: TURN,
      state: "completed",
      requestedAt: ENDED,
      startedAt: ENDED,
      completedAt: ENDED,
      assistantMessageId: null,
    },
    session: {
      threadId: ThreadId.makeUnsafe("thread-1"),
      status: "ready",
      providerName: "codex",
      runtimeMode: "full-access",
      activeTurnId: null,
      lastError: null,
      updatedAt: ENDED,
    },
    ...overrides,
  } as ChatRecapThread;
}

const message = (
  id: string,
  role: "user" | "assistant",
  text: string,
  extra: Partial<OrchestrationMessage> = {},
) =>
  ({
    id,
    role,
    text,
    turnId: TURN,
    streaming: false,
    createdAt: ENDED,
    updatedAt: ENDED,
    ...extra,
  }) as OrchestrationMessage;

const TURN_MESSAGES = [
  message("user-1", "user", "Fix the failing parser test"),
  message("assistant-1", "assistant", "Fixed the stale fixture; parser.test.ts passes."),
];

const plan = (
  input: Partial<Parameters<typeof planChatRecap>[0]> & { thread?: ChatRecapThread | undefined },
) =>
  planChatRecap({
    thread: "thread" in input ? input.thread : makeThread(),
    messages: input.messages ?? TURN_MESSAGES,
    existing: input.existing ?? null,
    changedFiles: input.changedFiles ?? [],
    nowMs: input.nowMs ?? NOW_MS,
  });

describe("planChatRecap", () => {
  it("asks the model for a finished turn, with the turn's messages, state and files", () => {
    const result = plan({ changedFiles: ["src/parser.ts", "test/parser.test.ts"] });
    expect(result).toMatchObject({ kind: "generate", turnId: TURN, outcome: "completed" });
    if (result.kind !== "generate") throw new Error("expected generate");
    expect(result.newMaterial).toBe(
      [
        "Thread: Fix the parser",
        "[user] Fix the failing parser test",
        "[assistant] Fixed the stale fixture; parser.test.ts passes.",
      ].join("\n"),
    );
    expect(result.currentState).toContain("Latest turn: completed");
    expect(result.currentState).toContain(
      "Latest changed files: src/parser.ts, test/parser.test.ts",
    );
    expect(result.needsYou).toBe(false);
  });

  it("passes the chat's previous recap so the model can keep it when nothing changed", () => {
    const result = plan({
      existing: { turnId: TurnId.makeUnsafe("turn-1"), recap: "Old recap", updatedAtMs: 0 },
    });
    expect(result).toMatchObject({ kind: "generate", previousRecap: "Old recap" });
  });

  it("marks a chat that waits on the user", () => {
    expect(plan({ thread: makeThread({ hasPendingApprovals: true }) })).toMatchObject({
      kind: "generate",
      needsYou: true,
    });
  });

  it.each([
    ["missing", undefined],
    ["archived", makeThread({ archivedAt: ENDED })],
    ["subagent", makeThread({ creationSource: "provider_native" })],
    ["sidechat", makeThread({ sidechatSourceThreadId: ThreadId.makeUnsafe("parent") })],
    ["no-turn", makeThread({ latestTurn: null })],
  ] as const)("skips a %s chat", (reason, thread) => {
    expect(plan({ thread })).toEqual({ kind: "skip", reason });
  });

  it("skips while the turn still runs or a new one started", () => {
    const thread = makeThread();
    expect(
      plan({ thread: { ...thread, latestTurn: { ...thread.latestTurn!, state: "running" } } }),
    ).toEqual({ kind: "skip", reason: "turn-running" });
    expect(
      plan({
        thread: {
          ...thread,
          session: {
            ...thread.session!,
            status: "running",
            activeTurnId: TurnId.makeUnsafe("turn-3"),
          },
        },
      }),
    ).toEqual({ kind: "skip", reason: "turn-running" });
  });

  it("writes a turn's recap once", () => {
    expect(plan({ existing: { turnId: TURN, recap: "Done", updatedAtMs: 0 } })).toEqual({
      kind: "skip",
      reason: "already-recapped",
    });
  });

  it("never recaps old turns (a restart resetting sessions)", () => {
    expect(plan({ nowMs: Date.parse(ENDED) + CHAT_RECAP_MAX_TURN_AGE_MS + 1 })).toEqual({
      kind: "skip",
      reason: "stale",
    });
  });

  it("skips a completed or interrupted turn with no reply", () => {
    const silentMessages = [message("user-1", "user", "Hello")];
    expect(plan({ messages: silentMessages })).toEqual({ kind: "skip", reason: "no-reply" });
    const thread = makeThread();
    expect(
      plan({
        messages: silentMessages,
        thread: { ...thread, latestTurn: { ...thread.latestTurn!, state: "interrupted" } },
      }),
    ).toEqual({ kind: "skip", reason: "no-reply" });
  });

  it("writes a failed turn with no reply without the model", () => {
    const thread = makeThread();
    expect(
      plan({
        messages: [message("user-1", "user", "Deploy")],
        thread: {
          ...thread,
          latestTurn: { ...thread.latestTurn!, state: "error" },
          session: { ...thread.session!, status: "error", lastError: "Rate limit reached" },
        },
      }),
    ).toEqual({
      kind: "write",
      turnId: TURN,
      outcome: "failed",
      needsYou: false,
      recap: "The turn failed: Rate limit reached",
    });
  });

  it("skips a bot's silent check-in", () => {
    expect(
      plan({
        messages: [
          message("checkin-1", "user", "Check in", { dispatchOrigin: "automation" }),
          message("assistant-1", "assistant", "SILENT"),
        ],
      }),
    ).toEqual({ kind: "skip", reason: "silent-checkin" });
  });

  it("rate-limits chats driven by automations, but never a SynBot report", () => {
    const recent = {
      turnId: TurnId.makeUnsafe("turn-1"),
      recap: "Earlier",
      updatedAtMs: NOW_MS - 60_000,
    };
    const automationTurn = [
      message("run-1", "user", "Nightly check", { dispatchOrigin: "automation" }),
      message("assistant-1", "assistant", "All green."),
    ];
    expect(plan({ messages: automationTurn, existing: recent })).toEqual({
      kind: "skip",
      reason: "automation-rate-limit",
    });
    expect(
      plan({
        messages: automationTurn,
        existing: { ...recent, updatedAtMs: NOW_MS - CHAT_RECAP_AUTOMATION_MIN_INTERVAL_MS },
      }),
    ).toMatchObject({ kind: "generate" });
    expect(
      plan({
        thread: makeThread({ creationSource: "automation_run" }),
        existing: recent,
      }),
    ).toEqual({ kind: "skip", reason: "automation-rate-limit" });
    expect(
      plan({
        messages: [
          message(`${BOT_REPORT_MESSAGE_PREFIX}abc`, "user", "Report", {
            dispatchOrigin: "automation",
          }),
          message("assistant-1", "assistant", "Frontend finished the panel."),
        ],
        existing: recent,
      }),
    ).toMatchObject({ kind: "generate" });
  });
});

describe("chatRecapStillCurrent", () => {
  it("holds only while the planned turn is the latest finished one", () => {
    const thread = makeThread();
    expect(chatRecapStillCurrent(thread, TURN)).toBe(true);
    expect(chatRecapStillCurrent(thread, TurnId.makeUnsafe("turn-1"))).toBe(false);
    expect(
      chatRecapStillCurrent(
        { ...thread, latestTurn: { ...thread.latestTurn!, state: "running" } },
        TURN,
      ),
    ).toBe(false);
    expect(chatRecapStillCurrent(undefined, TURN)).toBe(false);
  });
});
