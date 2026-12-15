import { describe, expect, it } from "vitest";

import {
  collectTailTurnIds,
  failedTailTurnHintFor,
  resolveLatestTailUserMessageEditTarget,
  resolveTailUserMessageEditTarget,
} from "./conversationEdit";

describe("conversationEdit", () => {
  it.each([null, "turn-1", "turn-2"])(
    "does not skip an async answer with turn %s to edit the earlier native prompt",
    (answerTurnId) => {
      const messages = [
        { id: "prompt", role: "user", source: "native", turnId: "turn-1" },
        { id: "answer", role: "user", source: "async-user-input", turnId: answerTurnId },
      ];
      expect(
        resolveLatestTailUserMessageEditTarget({ messages, activeTurnId: "turn-1" }).editable,
      ).toBe(false);
      expect(
        resolveTailUserMessageEditTarget({ messages, messageId: "prompt", activeTurnId: "turn-1" }),
      ).toEqual({ editable: false, reason: "not-latest-native-user-message" });
    },
  );

  it("allows a new native prompt after a structured answer", () => {
    expect(
      resolveLatestTailUserMessageEditTarget({
        messages: [
          { id: "answer", role: "user", source: "async-user-input", turnId: "turn-1" },
          { id: "prompt", role: "user", source: "native", turnId: "turn-2" },
        ],
      }),
    ).toMatchObject({ editable: true, messageId: "prompt", removedTurnIds: ["turn-2"] });
  });
  it("rejects generated question replies even when the question is outside the loaded history", () => {
    expect(
      resolveLatestTailUserMessageEditTarget({
        messages: [{ id: "answer", role: "user", source: "async-user-input", turnId: "turn-2" }],
      }).editable,
    ).toBe(false);
    expect(
      resolveTailUserMessageEditTarget({
        messages: [{ id: "answer", role: "user", source: "async-user-input", turnId: "turn-2" }],
        messageId: "answer",
      }).editable,
    ).toBe(false);
  });

  it("also protects legacy native replies linked to a structured question", () => {
    expect(
      resolveLatestTailUserMessageEditTarget({
        messages: [
          {
            id: "question",
            role: "assistant",
            asyncUserInput: { response: { messageId: "answer" } },
          },
          { id: "answer", role: "user", source: "native", turnId: "turn-2" },
        ],
      }),
    ).toEqual({ editable: false, reason: "structured-answer" });
  });
  it("collects unique turn ids from a target message through the tail", () => {
    expect(
      collectTailTurnIds({
        messages: [
          { id: "m1", turnId: "turn-1" },
          { id: "m2", turnId: null },
          { id: "m3", turnId: "turn-2" },
          { id: "m4", turnId: "turn-2" },
        ],
        messageId: "m2",
      }),
    ).toEqual(["turn-2"]);
  });

  it("allows editing the native user message for the latest concrete turn", () => {
    expect(
      resolveLatestTailUserMessageEditTarget({
        messages: [
          { id: "user-1", role: "user", source: "native", turnId: null },
          { id: "assistant-1", role: "assistant", source: "native", turnId: "turn-1" },
        ],
      }),
    ).toEqual({
      editable: true,
      messageId: "user-1",
      messageIndex: 0,
      mode: "rollback",
      rollbackTurnCount: 1,
      removedTurnIds: ["turn-1"],
    });
  });

  it("allows editing the active tail prompt before assistant output exists", () => {
    expect(
      resolveTailUserMessageEditTarget({
        messages: [{ id: "user-active", role: "user", source: "native", turnId: null }],
        messageId: "user-active",
        activeTurnId: "turn-active",
      }),
    ).toMatchObject({
      editable: true,
      mode: "active-tail",
      rollbackTurnCount: 0,
      removedTurnIds: [],
    });
  });

  it("rejects older native user messages", () => {
    expect(
      resolveTailUserMessageEditTarget({
        messages: [
          { id: "user-1", role: "user", source: "native", turnId: null },
          { id: "assistant-1", role: "assistant", source: "native", turnId: "turn-1" },
          { id: "user-2", role: "user", source: "native", turnId: null },
          { id: "assistant-2", role: "assistant", source: "native", turnId: "turn-2" },
        ],
        messageId: "user-1",
      }),
    ).toEqual({ editable: false, reason: "not-latest-native-user-message" });
  });

  it("rejects old tail messages that do not have turn metadata", () => {
    expect(
      resolveTailUserMessageEditTarget({
        messages: [
          { id: "user-old", role: "user", source: "native", turnId: null },
          { id: "assistant-old", role: "assistant", source: "native", turnId: null },
        ],
        messageId: "user-old",
      }),
    ).toEqual({ editable: false, reason: "missing-turn-metadata" });
  });

  it("edits the tail prompt of a turn that settled without assistant output", () => {
    expect(
      resolveLatestTailUserMessageEditTarget({
        messages: [{ id: "user-failed", role: "user", source: "native", turnId: null }],
        failedTailTurn: { turnId: "turn-failed", pendingMessageId: "user-failed" },
      }),
    ).toEqual({
      editable: true,
      messageId: "user-failed",
      messageIndex: 0,
      mode: "rollback",
      rollbackTurnCount: 1,
      removedTurnIds: ["turn-failed"],
    });
  });

  it("keeps the failed-turn hint off messages it did not start", () => {
    expect(
      resolveLatestTailUserMessageEditTarget({
        messages: [{ id: "user-next", role: "user", source: "native", turnId: null }],
        failedTailTurn: { turnId: "turn-failed", pendingMessageId: "user-failed" },
      }),
    ).toEqual({ editable: false, reason: "missing-turn-metadata" });
  });

  it("prefers replacing the active prompt over rolling back a settled failure", () => {
    expect(
      resolveLatestTailUserMessageEditTarget({
        messages: [{ id: "user-active", role: "user", source: "native", turnId: null }],
        activeTurnId: "turn-active",
        failedTailTurn: { turnId: "turn-failed", pendingMessageId: "user-active" },
      }),
    ).toMatchObject({ editable: true, mode: "active-tail", removedTurnIds: [] });
  });

  it("derives a failed-turn hint only from a settled turn with no assistant output", () => {
    const failedTurn = {
      turnId: "turn-failed",
      state: "error",
      assistantMessageId: null,
      pendingMessageId: "user-failed",
    };
    expect(failedTailTurnHintFor(failedTurn)).toEqual({
      turnId: "turn-failed",
      pendingMessageId: "user-failed",
    });
    expect(failedTailTurnHintFor({ ...failedTurn, state: "interrupted" })).not.toBeNull();
    expect(failedTailTurnHintFor({ ...failedTurn, state: "running" })).toBeNull();
    expect(failedTailTurnHintFor({ ...failedTurn, state: "completed" })).toBeNull();
    expect(failedTailTurnHintFor({ ...failedTurn, assistantMessageId: "assistant-1" })).toBeNull();
    expect(failedTailTurnHintFor({ ...failedTurn, pendingMessageId: null })).toBeNull();
    expect(failedTailTurnHintFor(null)).toBeNull();
  });
});
