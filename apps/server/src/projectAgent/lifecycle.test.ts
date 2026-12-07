import { describe, expect, it } from "vitest";

import { wakeReceiptRequestId } from "./digest";

describe("project coordinator lifecycle guards", () => {
  it("uses a stable event-range receipt so wake restart cannot silently replace the operation", () => {
    const first = wakeReceiptRequestId({
      projectId: "project-a",
      fromInboxId: "inbox-1",
      toInboxId: "inbox-4",
    });
    const retry = wakeReceiptRequestId({
      projectId: "project-a",
      fromInboxId: "inbox-1",
      toInboxId: "inbox-4",
    });
    expect(first).toBe(retry);
    expect(first).not.toBe(
      wakeReceiptRequestId({
        projectId: "project-a",
        fromInboxId: "inbox-1",
        toInboxId: "inbox-5",
      }),
    );
  });
});
