import { describe, expect, it } from "vitest";

import { resolveComposerSendDispatchMode, resolveMateFollowUpMode } from "./ChatView.logic";

type Input = Parameters<typeof resolveComposerSendDispatchMode>[0];

const send = (overrides: Partial<Input>) =>
  resolveComposerSendDispatchMode({
    mateFollowUpMode: null,
    requestedDispatchMode: undefined,
    isQueuedTurn: false,
    hasLiveTurn: false,
    turnStarting: false,
    behavior: "queue",
    ...overrides,
  });

describe("resolveMateFollowUpMode", () => {
  it("queues behind Cursor's running turn and steers every other engine", () => {
    expect(resolveMateFollowUpMode("cursor")).toBe("queue");
    for (const provider of ["codex", "claudeAgent", "pi", "grok", "opencode", "droid"]) {
      expect(resolveMateFollowUpMode(provider)).toBe("steer");
    }
  });
});

describe("resolveComposerSendDispatchMode", () => {
  it("queues a Cursor mate's send while it works, whatever the setting or modifier says", () => {
    for (const behavior of ["queue", "steer"] as const) {
      for (const requestedDispatchMode of [undefined, "steer", "queue"] as const) {
        expect(
          send({ mateFollowUpMode: "queue", hasLiveTurn: true, behavior, requestedDispatchMode }),
        ).toBe("queue");
        // The turn was requested but has not gone live yet: a steer would still restart it.
        expect(
          send({ mateFollowUpMode: "queue", turnStarting: true, behavior, requestedDispatchMode }),
        ).toBe("queue");
      }
    }
  });

  it("sends a Cursor mate's message as a plain turn when it is idle", () => {
    expect(send({ mateFollowUpMode: "queue", behavior: "steer" })).toBe("queue");
  });

  it("dispatches a Cursor mate's queued turn the way the queue asks", () => {
    expect(
      send({ mateFollowUpMode: "queue", isQueuedTurn: true, requestedDispatchMode: "queue" }),
    ).toBe("queue");
    // The queued row's own Steer action stays an explicit choice.
    expect(
      send({
        mateFollowUpMode: "queue",
        isQueuedTurn: true,
        hasLiveTurn: true,
        requestedDispatchMode: "steer",
      }),
    ).toBe("steer");
  });

  it("keeps steering the running turn for other mates", () => {
    expect(
      send({
        mateFollowUpMode: "steer",
        hasLiveTurn: true,
        behavior: "queue",
        requestedDispatchMode: "queue",
      }),
    ).toBe("steer");
    expect(send({ mateFollowUpMode: "steer" })).toBe("queue");
  });

  it("leaves ordinary chats to the follow-up setting and the modifier key", () => {
    expect(send({ hasLiveTurn: true, behavior: "steer" })).toBe("steer");
    expect(send({ hasLiveTurn: true, behavior: "queue" })).toBe("queue");
    expect(send({ hasLiveTurn: true, behavior: "queue", requestedDispatchMode: "steer" })).toBe(
      "steer",
    );
    expect(send({ behavior: "steer" })).toBe("queue");
  });
});
