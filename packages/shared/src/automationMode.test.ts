import { AutomationMode, ThreadId } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  automationContinuationThreadId,
  automationContinuesThread,
  automationOwnsItsThread,
  automationRequiresTargetThread,
} from "./automationMode";

const threadId = ThreadId.makeUnsafe("thread-automation");

describe("automationMode", () => {
  it("groups every thread-continuing mode together", () => {
    expect(AutomationMode.literals.filter(automationContinuesThread)).toEqual([
      "heartbeat",
      "dedicated",
    ]);
    expect(AutomationMode.literals.filter(automationOwnsItsThread)).toEqual(["dedicated"]);
    expect(AutomationMode.literals.filter(automationRequiresTargetThread)).toEqual(["heartbeat"]);
  });

  it("resolves the thread the next run continues", () => {
    expect(automationContinuationThreadId({ mode: "heartbeat", targetThreadId: threadId })).toBe(
      threadId,
    );
    expect(automationContinuationThreadId({ mode: "dedicated", targetThreadId: threadId })).toBe(
      threadId,
    );
    expect(automationContinuationThreadId({ mode: "dedicated", targetThreadId: null })).toBeNull();
    expect(
      automationContinuationThreadId({ mode: "standalone", targetThreadId: threadId }),
    ).toBeNull();
  });
});
