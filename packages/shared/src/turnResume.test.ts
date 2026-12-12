import { EventId, MessageId, TurnId, type OrchestrationThreadActivity } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import { resolveTurnResumeTarget, type TurnResumeMessage } from "./turnResume";

const turnId = TurnId.makeUnsafe("turn-latest");
const user = (id: string, patch: Partial<TurnResumeMessage> = {}): TurnResumeMessage => ({
  id: MessageId.makeUnsafe(id),
  role: "user",
  turnId: null,
  ...patch,
});
const assistant = (id: string): TurnResumeMessage => ({
  id: MessageId.makeUnsafe(id),
  role: "assistant",
  turnId,
});

describe("resolveTurnResumeTarget", () => {
  it("resends a request that never started a turn", () => {
    expect(
      resolveTurnResumeTarget({
        messages: [user("first", { turnId }), assistant("reply"), user("unsent")],
        activities: [
          {
            id: EventId.makeUnsafe("rejection"),
            tone: "error",
            kind: "provider.turn.start.failed",
            summary: "Startup failed",
            turnId: null,
            sequence: 12,
            sequenceSource: "orchestration",
            createdAt: "2026-05-01T00:00:00Z",
            payload: { messageId: "unsent", settlementStatus: "retryable" },
          },
        ],
        latestTurn: { turnId, state: "completed" },
      }),
    ).toEqual({ kind: "resend", messageId: MessageId.makeUnsafe("unsent"), rejectionSequence: 12 });
  });

  // The screen must never offer a resend that the server cannot prove was never sent.
  it("offers no resend for an unanswered request without a recorded rejection", () => {
    expect(
      resolveTurnResumeTarget({
        messages: [user("first", { turnId }), assistant("reply"), user("may-have-run")],
        latestTurn: { turnId, state: "completed" },
      }),
    ).toBeNull();
  });

  it("offers no resend from another message's rejection or one without a durable sequence", () => {
    const rejection = (messageId: string, durable = true): OrchestrationThreadActivity => ({
      id: EventId.makeUnsafe(`rejection-${messageId}-${durable}`),
      tone: "error",
      kind: "provider.turn.start.failed",
      summary: "Startup failed",
      turnId: null,
      sequence: 12,
      ...(durable ? { sequenceSource: "orchestration" as const } : {}),
      createdAt: "2026-05-01T00:00:00Z",
      payload: { messageId, settlementStatus: "retryable" },
    });
    const thread = {
      messages: [user("first", { turnId }), assistant("reply"), user("unsent")],
      latestTurn: { turnId, state: "completed" as const },
    };
    expect(
      resolveTurnResumeTarget({ ...thread, activities: [rejection("other", true)] }),
    ).toBeNull();
    expect(
      resolveTurnResumeTarget({ ...thread, activities: [rejection("unsent", false)] }),
    ).toBeNull();
  });

  it.each(["interrupted", "error"] as const)(
    "continues a delivered request whose turn ended %s",
    (state) => {
      expect(
        resolveTurnResumeTarget({
          messages: [user("request", { turnId })],
          latestTurn: { turnId, state },
        }),
      ).toEqual({ kind: "continue", turnId, state });
    },
  );

  it("treats an answered request as delivered even without a turn link", () => {
    expect(
      resolveTurnResumeTarget({
        messages: [user("legacy"), assistant("reply")],
        latestTurn: { turnId, state: "interrupted" },
      }),
    ).toEqual({ kind: "continue", turnId, state: "interrupted" });
  });

  it("skips steers, which never start a turn of their own", () => {
    expect(
      resolveTurnResumeTarget({
        messages: [user("request", { turnId }), user("steer", { startsNewTurn: false })],
        latestTurn: { turnId, state: "interrupted" },
      }),
    ).toEqual({ kind: "continue", turnId, state: "interrupted" });
  });

  it.each([
    ["the latest turn completed", { turnId, state: "completed" as const }],
    ["a turn is still running", { turnId, state: "running" as const }],
    ["the thread never ran a turn", null],
  ])("offers nothing when %s and every request was delivered", (_case, latestTurn) => {
    expect(
      resolveTurnResumeTarget({ messages: [user("request", { turnId })], latestTurn }),
    ).toBeNull();
  });

  it("never resends while a turn is running", () => {
    expect(
      resolveTurnResumeTarget({
        messages: [user("queued")],
        latestTurn: { turnId, state: "running" },
      }),
    ).toBeNull();
  });
});
