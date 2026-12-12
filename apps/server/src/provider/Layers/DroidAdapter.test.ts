import { describe, expect, it } from "vitest";

import {
  classifyDroidPromptTurnCompletion,
  extractDroidApproveSpecPlanMarkdown,
  isExpectedDroidPlanRejection,
} from "./DroidAdapter.ts";

describe("DroidAdapter plan capture", () => {
  it("extracts Droid's current Approve Spec plan and recognizes its expected rejection", () => {
    const pending = {
      toolCallId: "spec-1",
      title: "Approve Spec",
      status: "pending" as const,
      data: {
        rawInput: {
          title: "Add the probe",
          plan: "\n# Plan\n\n- Add a focused test\n",
        },
      },
    };
    expect(extractDroidApproveSpecPlanMarkdown(pending)).toBe("# Plan\n\n- Add a focused test");
    expect(
      isExpectedDroidPlanRejection({
        ...pending,
        status: "failed",
        detail:
          "Error: Plan not approved - remaining in Spec Mode. Provide feedback to refine the spec.",
      }),
    ).toBe(true);
  });

  it("treats cancellation used to settle a captured Plan as successful completion", () => {
    expect(
      classifyDroidPromptTurnCompletion({
        planCaptured: true,
        stopReason: "cancelled",
        failedToolDetail: "Plan not approved - remaining in Spec Mode.",
      }),
    ).toEqual({ state: "completed" });
    expect(
      classifyDroidPromptTurnCompletion({
        planCaptured: false,
        stopReason: "cancelled",
      }),
    ).toEqual({ state: "cancelled" });
  });
});
