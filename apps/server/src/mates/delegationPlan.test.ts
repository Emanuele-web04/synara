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
});
