import type { HubWorkProgressStep, HubWorkState } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import { t } from "~/i18n";

import {
  liveStepWords,
  queueReasonKey,
  taskPhase,
  taskStateKey,
  taskStepWords,
  taskTone,
  type Words,
} from "./stateWords";

describe("queueReasonKey", () => {
  it("says why a task is queued in the user's words, never the server's raw string", () => {
    expect(queueReasonKey("Waiting for an available worker slot")).toBe("synbot:queue_waitingSlot");
    expect(queueReasonKey("Resume this hub before starting work")).toBe("synbot:queue_resumeBot");
    expect(queueReasonKey("Link this repository before starting")).toBe("synbot:queue_linkProject");
    expect(queueReasonKey("Something new from the server")).toBe("synbot:task_queued");
    expect(queueReasonKey(null)).toBe("synbot:task_queued");
  });
});

const say = (words: Words | null) => (words ? t(words.key, words.values) : null);
const steps = (...statuses: HubWorkProgressStep["status"][]) =>
  statuses.map((status) => ({ status }));

describe("task card words", () => {
  it("reads the card's phase from the same state as its chip", () => {
    const cases: [HubWorkState, string, string][] = [
      ["working", "live", "Working"],
      ["starting", "live", "Starting"],
      ["waiting", "waiting", "Waiting for you"],
      ["queued", "queued", "Queued"],
      ["idle", "ended", "Finished"],
      ["completed", "ended", "Done"],
      ["failed", "ended", "Failed"],
    ];
    for (const [state, phase, chip] of cases) {
      expect([taskPhase(state), t(taskStateKey(state))]).toEqual([phase, chip]);
    }
    expect(taskTone("working")).toBe("active");
    expect(taskTone("waiting")).toBe("attention");
  });

  it("says where an open task is in its plan", () => {
    expect(say(taskStepWords("working", steps("inProgress")))).toBe("Step 1 of 1");
    expect(say(taskStepWords("working", steps("completed", "inProgress", "pending")))).toBe(
      "Step 2 of 3",
    );
    expect(say(taskStepWords("waiting", steps("completed", "pending")))).toBe("Step 2 of 2");
    expect(say(taskStepWords("working", steps("completed", "completed")))).toBe("Step 2 of 2");
    expect(say(taskStepWords("working", []))).toBeNull();
  });

  it("counts what an ended task did, with the right plural", () => {
    expect(say(taskStepWords("idle", steps("completed")))).toBe("1 of 1 step");
    expect(say(taskStepWords("completed", steps("completed", "completed")))).toBe("2 of 2 steps");
    expect(say(taskStepWords("failed", steps("completed", "pending", "pending")))).toBe(
      "1 of 3 steps",
    );
  });

  it("counts a running task's tool steps", () => {
    expect(say(liveStepWords(1))).toBe("1 step");
    expect(say(liveStepWords(14))).toBe("14 steps");
  });
});
