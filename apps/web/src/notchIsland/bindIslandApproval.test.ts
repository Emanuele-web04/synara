import { ApprovalRequestId } from "@synara/contracts";
import { expect, it } from "vitest";

import { bindIslandApproval } from "./bindIslandApproval";

it("rejects a stale island click when the provider reuses a request ID during the publish delay", () => {
  const requestId = ApprovalRequestId.makeUnsafe("reused");
  const old = bindIslandApproval("a", requestId, "first", "command", undefined)!;
  const current = bindIslandApproval("a", requestId, "second", "command", undefined)!;
  const click = {
    type: "approval",
    decision: "accept",
    threadId: "a",
    requestId: old.token,
  } as const;
  expect(current.resolve(click)).toBeNull();
  expect(current.resolve({ ...click, threadId: "b", requestId: current.token })).toBeNull();
  expect(current.resolve({ ...click, requestId: current.token })).toMatchObject({
    requestId,
    lifecycleGeneration: "second",
  });
});
