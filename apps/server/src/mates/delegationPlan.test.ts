import { describe, expect, it } from "vitest";

import { briefWithPlacement } from "./delegationPlan.ts";

describe("briefWithPlacement", () => {
  it("adds the project and base branch the brief does not already name", () => {
    expect(briefWithPlacement("Fix the picker.", { projectName: "app", baseRef: "fix-x" })).toBe(
      "Fix the picker.\n\nProject: app. Start from branch fix-x.",
    );
    expect(briefWithPlacement("Fix the picker on fix-x.", { baseRef: "fix-x" })).toBe(
      "Fix the picker on fix-x.",
    );
    expect(briefWithPlacement("Fix it.", {})).toBe("Fix it.");
  });

  it("clips the brief, never the placement, to fit the limit", () => {
    const brief = "x".repeat(8_000);
    const result = briefWithPlacement(brief, { projectName: "app", baseRef: "fix-x" }, 8_000);
    expect(result).toHaveLength(8_000);
    expect(result.endsWith("…\n\nProject: app. Start from branch fix-x.")).toBe(true);
    // Named only in the clipped-off tail, the placement is still said.
    const tail = `${"y".repeat(7_990)} on fix-x in app`;
    expect(briefWithPlacement(tail, { projectName: "app", baseRef: "fix-x" }, 8_000)).toMatch(
      /…\n\nProject: app\. Start from branch fix-x\.$/u,
    );
    // Within the limit, nothing changes.
    expect(briefWithPlacement("Fix it.", { baseRef: "fix-x" }, 8_000)).toBe(
      "Fix it.\n\nStart from branch fix-x.",
    );
    expect(briefWithPlacement("z".repeat(9_000), {}, 8_000)).toHaveLength(8_000);
  });
});
