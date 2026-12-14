import type { OrchestrationEvent } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import { ruleEventOf } from "./MateReactor.ts";

const appended = (activity: Record<string, unknown>) =>
  ({
    type: "thread.activity-appended",
    payload: { threadId: "thread-1", activity: { turnId: "turn-1", ...activity } },
  }) as unknown as OrchestrationEvent;

describe("ruleEventOf", () => {
  it("passes a command request that reached the thread, with its turn and generation", () => {
    expect(
      ruleEventOf(
        appended({
          kind: "approval.requested",
          payload: { requestId: "r1", requestKind: "command", lifecycleGeneration: "g1" },
        }),
      ),
    ).toEqual({
      type: "requested",
      threadId: "thread-1",
      requestId: "r1",
      turnId: "turn-1",
      lifecycleGeneration: "g1",
    });
  });

  it("tracks an explicit refusal only for its own turn, including file reads", () => {
    expect(
      ruleEventOf(
        appended({
          kind: "approval.resolved",
          payload: { requestId: "r1", decision: "decline", requestKind: "file-read" },
        }),
      ),
    ).toMatchObject({ declinedTurnId: "turn-1" });
    expect(
      ruleEventOf(
        appended({ kind: "approval.resolved", payload: { requestId: "r1", decision: "cancel" } }),
      ),
    ).not.toHaveProperty("declinedTurnId");
  });

  it("passes every answer, so a pending request is forgotten", () => {
    expect(
      ruleEventOf(appended({ kind: "approval.resolved", payload: { requestId: "r1" } })),
    ).toEqual({ type: "resolved", threadId: "thread-1", requestId: "r1" });
  });

  it("ignores other request kinds, other activities and requests without an id", () => {
    for (const requestKind of ["file-change", "file-read", "permissions", "tool", undefined]) {
      expect(
        ruleEventOf(
          appended({ kind: "approval.requested", payload: { requestId: "r1", requestKind } }),
        ),
      ).toBeNull();
    }
    expect(
      ruleEventOf(appended({ kind: "approval.requested", payload: { requestKind: "command" } })),
    ).toBeNull();
    expect(ruleEventOf(appended({ kind: "tool.started", payload: {} }))).toBeNull();
    expect(
      ruleEventOf({ type: "project.created", payload: {} } as unknown as OrchestrationEvent),
    ).toBeNull();
  });
});
