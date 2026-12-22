import { describe, expect, it } from "vitest";

import {
  canAutoRerunAfterRestart,
  decideMateSteerFollowUp,
  validateMateDelegationInvariants,
} from "./mateStateInvariants.ts";

describe("mateStateInvariants", () => {
  it("only queues explicitly refused steers and never replays indeterminate ones", () => {
    expect(decideMateSteerFollowUp("steered")).toBe("done");
    expect(decideMateSteerFollowUp("refused")).toBe("queue");
    expect(decideMateSteerFollowUp("indeterminate")).toBe("halt-ambiguous");
  });

  it("refuses automatic restart reruns once outward effects or children exist", () => {
    expect(
      canAutoRerunAfterRestart({
        alreadyActedOutward: false,
        hasSpawnedChildren: false,
        rerunCount: 0,
      }),
    ).toBe(true);
    expect(
      canAutoRerunAfterRestart({
        alreadyActedOutward: true,
        hasSpawnedChildren: false,
        rerunCount: 0,
      }),
    ).toBe(false);
    expect(
      canAutoRerunAfterRestart({
        alreadyActedOutward: false,
        hasSpawnedChildren: true,
        rerunCount: 0,
      }),
    ).toBe(false);
    expect(
      canAutoRerunAfterRestart({
        alreadyActedOutward: false,
        hasSpawnedChildren: false,
        rerunCount: 1,
      }),
    ).toBe(false);
  });

  it("enforces delegation lifecycle invariants I1-I5", () => {
    expect(
      validateMateDelegationInvariants({
        id: "d-ok",
        fromMateId: "mate-a",
        toMateId: "mate-b",
        depth: 1,
        state: "completed",
        settledAt: "2026-12-14T12:00:00Z",
        reportedAt: "2026-12-14T12:00:05Z",
      }),
    ).toEqual([]);

    const violations = validateMateDelegationInvariants({
      id: "d-bad",
      fromMateId: "mate-a",
      toMateId: "mate-a",
      depth: 9,
      state: "working",
      settledAt: "2026-12-14T12:00:00Z",
      reportedAt: null,
    });
    expect(violations).toHaveLength(3);
  });
});
