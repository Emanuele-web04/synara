import { describe, expect, it } from "vitest";

import { handoffProgress } from "./handoffProgress";

describe("handoffProgress", () => {
  it("shows for two or more hand-offs only", () => {
    expect(handoffProgress([])).toBeNull();
    expect(handoffProgress(["working"])).toBeNull();
    expect(handoffProgress(["completed"])).toBeNull();
    expect(handoffProgress(["working", "completed"])).toEqual({
      done: 1,
      total: 2,
      tone: "active",
    });
  });

  it("counts every ended hand-off, failed and stopped too, while others run", () => {
    expect(
      handoffProgress(["completed", "failed", "cancelled", "working", "awaiting-start"]),
    ).toEqual({ done: 3, total: 5, tone: "active" });
    expect(handoffProgress(["sent", "waiting"])).toEqual({ done: 0, total: 2, tone: "active" });
  });

  it("turns good once all ended, bad when one failed", () => {
    expect(handoffProgress(["completed", "cancelled", "completed"])).toEqual({
      done: 3,
      total: 3,
      tone: "good",
    });
    expect(handoffProgress(["completed", "failed"])).toEqual({ done: 2, total: 2, tone: "bad" });
  });
});
