import { describe, expect, it } from "vitest";

import {
  coordinatorCheckinTurnReport,
  isAutomationDispatchedUserMessage,
  isCoordinatorCheckinUserMessage,
  isPendingSilentCoordinatorCheckinReply,
  isSilentCoordinatorCheckinReply,
  suppressCoordinatorCheckinMessages,
} from "./coordinatorCheckin";

describe("isSilentCoordinatorCheckinReply", () => {
  it("treats the bare sentinel (any case, trailing punctuation) as silent", () => {
    expect(isSilentCoordinatorCheckinReply("SILENT")).toBe(true);
    expect(isSilentCoordinatorCheckinReply("silent.")).toBe(true);
    expect(isSilentCoordinatorCheckinReply("  Silent!  ")).toBe(true);
    expect(isSilentCoordinatorCheckinReply("SILENT…")).toBe(true);
  });

  it("treats empty text as silent", () => {
    expect(isSilentCoordinatorCheckinReply("")).toBe(true);
    expect(isSilentCoordinatorCheckinReply("   ")).toBe(true);
  });

  it("treats any other reply as a report", () => {
    expect(isSilentCoordinatorCheckinReply("Silent until the build finishes")).toBe(false);
    expect(isSilentCoordinatorCheckinReply("Worker beta needs a look")).toBe(false);
  });
});

describe("isPendingSilentCoordinatorCheckinReply", () => {
  it("holds back what may still become the sentinel", () => {
    for (const text of ["S", "sil", "  SILEN ", "SILENT", "silent."]) {
      expect(isPendingSilentCoordinatorCheckinReply(text)).toBe(true);
    }
  });

  it("lets any other text through, and empty text too", () => {
    for (const text of ["Sure", "Silently done", "SILENTLY", "", "   "]) {
      expect(isPendingSilentCoordinatorCheckinReply(text)).toBe(false);
    }
  });
});

describe("isCoordinatorCheckinUserMessage", () => {
  const automation = { role: "user", dispatchOrigin: "automation" };

  it("matches an automation run's user message, by its id or its envelope", () => {
    expect(
      isCoordinatorCheckinUserMessage({ ...automation, id: "automation:run-1:message", text: "x" }),
    ).toBe(true);
    expect(
      isCoordinatorCheckinUserMessage({ ...automation, id: "m1", text: "Automation: Heartbeat" }),
    ).toBe(true);
    expect(
      isCoordinatorCheckinUserMessage({
        id: "automation:run-1:message",
        role: "user",
        text: "Automation: Heartbeat",
      }),
    ).toBe(false);
    expect(
      isCoordinatorCheckinUserMessage({
        ...automation,
        role: "assistant",
        id: "automation:run-1:message",
        text: "Automation: Heartbeat",
      }),
    ).toBe(false);
  });

  it("is no check-in for a usage-limit resume or a goal continuation", () => {
    const resume = { ...automation, id: "usage-limit:r1", text: "I hit my usage limit…" };
    const goal = { ...automation, id: "goal-continuation:e1", text: "Continue the goal." };
    expect(isCoordinatorCheckinUserMessage(resume)).toBe(false);
    expect(isCoordinatorCheckinUserMessage(goal)).toBe(false);
    expect(isAutomationDispatchedUserMessage(resume)).toBe(true);
    expect(isAutomationDispatchedUserMessage(goal)).toBe(true);
    expect(isAutomationDispatchedUserMessage({ role: "user" })).toBe(false);
  });
});

const user = (id: string, dispatchOrigin?: string, turnId: string | null = null) => ({
  id,
  role: "user",
  text: "Automation: Hourly heartbeat",
  ...(dispatchOrigin === undefined ? {} : { dispatchOrigin }),
  turnId,
});

const assistant = (id: string, text: string, turnId: string | null = null) => ({
  id,
  role: "assistant",
  text,
  turnId,
});

describe("suppressCoordinatorCheckinMessages", () => {
  it("drops the automation prompt and a silent reply, keeping the turn ids", () => {
    const messages = [
      { id: "u1", role: "user", text: "Ship it" },
      user("u2", "automation", "turn-check-1"),
      assistant("a2", "SILENT", "turn-check-1"),
    ];
    const { messages: kept, checkinTurnIds } = suppressCoordinatorCheckinMessages(messages);
    expect(kept.map((message) => message.id)).toEqual(["u1"]);
    expect([...checkinTurnIds]).toEqual(["turn-check-1"]);
  });

  it("keeps a non-silent reply while hiding the prompt", () => {
    const messages = [
      user("u1", "automation", "turn-check-1"),
      assistant("a1", "Worker beta failed", "turn-check-1"),
    ];
    const { messages: kept, checkinTurnIds } = suppressCoordinatorCheckinMessages(messages);
    expect(kept.map((message) => message.id)).toEqual(["a1"]);
    expect([...checkinTurnIds]).toEqual(["turn-check-1"]);
  });

  it("leaves ordinary user and assistant turns untouched", () => {
    const messages = [
      { id: "u1", role: "user", text: "Do it" },
      assistant("a1", "Done", "turn-1"),
      { id: "u2", role: "user", text: "And this" },
    ];
    const { messages: kept, checkinTurnIds } = suppressCoordinatorCheckinMessages(messages);
    expect(kept.map((message) => message.id)).toEqual(["u1", "a1", "u2"]);
    expect(checkinTurnIds.size).toBe(0);
  });

  it("an unbound assistant after a check-in counts as its reply", () => {
    const messages = [user("u1", "automation"), assistant("a1", "SILENT")];
    const { messages: kept } = suppressCoordinatorCheckinMessages(messages);
    expect(kept.map((message) => message.id)).toEqual([]);
  });

  it("an assistant bound to another turn does not close the check-in", () => {
    const messages = [
      user("u1", "automation", "turn-check-1"),
      assistant("a1", "Streaming other turn", "turn-other"),
      assistant("a2", "SILENT", "turn-check-1"),
    ];
    const { messages: kept } = suppressCoordinatorCheckinMessages(messages);
    expect(kept.map((message) => message.id)).toEqual(["a1"]);
  });

  it("drops a trailing SILENT after a reply in the same check-in turn", () => {
    const messages = [
      user("u1", "automation"),
      assistant("a1", "Backend finished", "turn-check-1"),
      assistant("a2", "SILENT", "turn-check-1"),
      assistant("a3", "SILENT", "turn-other"),
    ];
    const { messages: kept } = suppressCoordinatorCheckinMessages(messages);
    expect(kept.map((message) => message.id)).toEqual(["a1", "a3"]);
  });

  it("hides a streaming check-in reply while it may still become SILENT", () => {
    const streaming = (text: string) => [
      user("u1", "automation", "turn-check-1"),
      { ...assistant("a1", text, "turn-check-1"), streaming: true },
    ];
    for (const text of ["S", "SILEN", "silent"]) {
      expect(suppressCoordinatorCheckinMessages(streaming(text)).messages).toEqual([]);
    }
    expect(
      suppressCoordinatorCheckinMessages(streaming("Sure")).messages.map((message) => message.id),
    ).toEqual(["a1"]);
    // Settled, only the sentinel itself is silent.
    const settled = [
      user("u1", "automation", "turn-check-1"),
      assistant("a1", "SIL", "turn-check-1"),
    ];
    expect(suppressCoordinatorCheckinMessages(settled).messages.map((m) => m.id)).toEqual(["a1"]);
  });

  it("hides another automation turn's prompt but keeps its turn as ordinary work", () => {
    const messages = [
      {
        id: "usage-limit:r1",
        role: "user",
        text: "I hit my usage limit…",
        dispatchOrigin: "automation",
        turnId: "turn-resume",
      },
      assistant("a1", "Picked it back up", "turn-resume"),
    ];
    const { messages: kept, checkinTurnIds } = suppressCoordinatorCheckinMessages(messages);
    expect(kept.map((message) => message.id)).toEqual(["a1"]);
    expect(checkinTurnIds.size).toBe(0);
  });

  it("back-to-back check-ins each suppress only their own prompt", () => {
    const messages = [
      user("u1", "automation", "turn-check-1"),
      assistant("a1", "SILENT", "turn-check-1"),
      user("u2", "automation", "turn-check-2"),
      assistant("a2", "Gamma finished", "turn-check-2"),
      { id: "u3", role: "user", text: "thanks" },
    ];
    const { messages: kept, checkinTurnIds } = suppressCoordinatorCheckinMessages(messages);
    expect(kept.map((message) => message.id)).toEqual(["a2", "u3"]);
    expect(checkinTurnIds.size).toBe(2);
  });
});

describe("coordinatorCheckinTurnReport", () => {
  it("reports silent when the check-in reply is the sentinel", () => {
    const report = coordinatorCheckinTurnReport({
      messages: [user("u1", "automation", "turn-1"), assistant("a1", "SILENT.", "turn-1")],
      turnId: "turn-1",
    });
    expect(report).toEqual({ silent: true, replyText: "SILENT." });
  });

  it("reports the reply text when the check-in has something for the user", () => {
    const report = coordinatorCheckinTurnReport({
      messages: [
        user("u1", "automation", "turn-1"),
        assistant("a1", "Worker beta stalled", "turn-1"),
      ],
      turnId: "turn-1",
    });
    expect(report).toEqual({ silent: false, replyText: "Worker beta stalled" });
  });

  it("returns null for an ordinary turn", () => {
    const report = coordinatorCheckinTurnReport({
      messages: [{ id: "u1", role: "user", text: "hi" }, assistant("a1", "hello", "turn-1")],
      turnId: "turn-1",
    });
    expect(report).toBeNull();
  });

  it("is silent when no reply arrived yet", () => {
    const report = coordinatorCheckinTurnReport({
      messages: [user("u1", "automation", "turn-1")],
      turnId: "turn-1",
    });
    expect(report).toEqual({ silent: true, replyText: null });
  });
});
