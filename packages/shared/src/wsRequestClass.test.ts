import { ORCHESTRATION_WS_METHODS, WS_METHODS } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import { classifyWsRequest, WS_REQUEST_CLASS_LIMITS } from "./wsRequestClass";

describe("wsRequestClass", () => {
  it("keeps the per-connection budgets the server and client both enforce", () => {
    expect(WS_REQUEST_CLASS_LIMITS).toEqual({ control: 16, standard: 12, "expensive-read": 2 });
    expect(classifyWsRequest(ORCHESTRATION_WS_METHODS.dispatchCommand)).toBe("control");
    // Both halves of "Unblock thread" share the control budget.
    expect(classifyWsRequest(ORCHESTRATION_WS_METHODS.listProviderDeliveryBlockers)).toBe(
      "control",
    );
    expect(classifyWsRequest(ORCHESTRATION_WS_METHODS.reconcileProviderDelivery)).toBe("control");
    expect(classifyWsRequest(ORCHESTRATION_WS_METHODS.replayEvents)).toBe("expensive-read");
    expect(classifyWsRequest(WS_METHODS.statsGetUsageAnalytics)).toBe("expensive-read");
    expect(classifyWsRequest(WS_METHODS.gitListBranches)).toBe("standard");
    // History and commit-diff reads share the standard budget: the pane fires
    // them alongside the two expensive stats reads, which already use it up.
    expect(classifyWsRequest(WS_METHODS.gitListCommitHistory)).toBe("standard");
    expect(classifyWsRequest(WS_METHODS.gitReadCommitDiff)).toBe("standard");
    expect(classifyWsRequest(WS_METHODS.gitWorkingTreeDiffStats)).toBe("expensive-read");
    // Refinement is user-driven, ref-capped, and wall-clock-bounded: it belongs beside the
    // branch read it refines, not behind the two expensive slots the pane's first paint
    // already uses.
    expect(classifyWsRequest(WS_METHODS.gitRefineBranchMergeStates)).toBe("standard");
  });
});
