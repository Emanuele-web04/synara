// FILE: threadUnblock.test.ts
// Purpose: Guards reviewed delivery recovery against reconciliation regressions.
// Layer: Web orchestration helper tests
// Depends on: threadUnblock helpers with a stubbed orchestration API.

import type { OrchestrationListProviderDeliveryBlockersResult } from "@synara/contracts";
import { formatProviderDeliveryBlockDetail } from "@synara/shared/providerDeliveryBlock";
import { ThreadId } from "@synara/contracts";
import { describe, expect, it, vi } from "vitest";

import {
  isProviderDeliveryReconciliationConflict,
  PROVIDER_DELIVERY_RECONCILIATION_CONFLICT_CODE,
  readThreadDelivery,
  resolveThreadUnblockTarget,
  unblockThreadFromClient,
} from "./threadUnblock";

const threadId = ThreadId.makeUnsafe("thread-blocked");

function blocker(input: {
  readonly eventSequence: number;
  readonly state: "dead" | "uncertain";
}): OrchestrationListProviderDeliveryBlockersResult[number] {
  return {
    consumerName: "provider-command-reactor.v1",
    eventSequence: input.eventSequence,
    eventId: "event-1",
    eventType: "thread.turn-start-requested",
    occurredAt: "2026-07-26T10:00:00.000Z",
    threadId,
    state: input.state,
    attemptCount: 1,
    lastError: "External provider command claim expired without a durable acceptance result;",
    updatedAt: "2026-07-26T10:00:00.000Z",
    lastReconciliationOutcome: null,
    lastReconciledAt: null,
    lastReconciledBy: null,
    lastReconciliationNote: null,
  } as OrchestrationListProviderDeliveryBlockersResult[number];
}

function conflictError() {
  return Object.assign(new Error("Provider delivery no longer matches the requested thread."), {
    code: PROVIDER_DELIVERY_RECONCILIATION_CONFLICT_CODE,
  });
}

describe("unblockThreadFromClient", () => {
  const reviewed = {
    ...blocker({ eventSequence: 17, state: "uncertain" }),
    canSetAside: true as const,
  };
  const detail = formatProviderDeliveryBlockDetail(reviewed.lastError!);

  it("sets aside only the reviewed attempt, leaving later blockers for review", async () => {
    const api = {
      listProviderDeliveryBlockers: vi.fn(async () => [
        reviewed,
        blocker({ eventSequence: 42, state: "dead" }),
      ]),
      reconcileProviderDelivery: vi.fn(),
    };
    const row = await readThreadDelivery(api, threadId, detail);
    expect(row).toEqual(reviewed);
    expect(api.listProviderDeliveryBlockers).toHaveBeenCalledWith({ threadId, limit: 1 });
    await unblockThreadFromClient(api, threadId, reviewed);
    expect(api.reconcileProviderDelivery).toHaveBeenCalledExactlyOnceWith({
      threadId,
      eventSequence: 17,
      expectedAttemptCount: 1,
      expectedState: "uncertain",
      outcome: "abandon",
      note: expect.any(String),
    });
  });

  it("reports an already-clear thread without reconciling anything", async () => {
    const api = {
      listProviderDeliveryBlockers: vi.fn(async () => []),
      reconcileProviderDelivery: vi.fn(),
    };
    expect(await readThreadDelivery(api, threadId, detail)).toBeNull();
    await unblockThreadFromClient(api, threadId);
    expect(api.reconcileProviderDelivery).not.toHaveBeenCalled();
  });

  it("surfaces a reconciliation conflict for a fresh review", async () => {
    const api = {
      listProviderDeliveryBlockers: vi.fn(),
      reconcileProviderDelivery: vi.fn().mockRejectedValue(conflictError()),
    };
    await expect(unblockThreadFromClient(api, threadId, reviewed)).rejects.toMatchObject({
      code: PROVIDER_DELIVERY_RECONCILIATION_CONFLICT_CODE,
    });
    expect(api.reconcileProviderDelivery).toHaveBeenCalledTimes(1);
  });

  it("never authorizes a later blocker or a server that replays skipped work", async () => {
    const later = blocker({ eventSequence: 42, state: "dead" });
    const api = {
      listProviderDeliveryBlockers: vi.fn(async () => [later]),
      reconcileProviderDelivery: vi.fn(),
    };
    expect(
      await readThreadDelivery(
        api,
        threadId,
        formatProviderDeliveryBlockDetail("A different request"),
      ),
    ).toBe("changed");
    await unblockThreadFromClient(api, threadId, later);
    await unblockThreadFromClient(api, ThreadId.makeUnsafe("other"), reviewed);
    expect(api.reconcileProviderDelivery).not.toHaveBeenCalled();
  });

  it("propagates unexpected reconciliation failures", async () => {
    const api = {
      listProviderDeliveryBlockers: vi.fn(),
      reconcileProviderDelivery: vi.fn().mockRejectedValue(new Error("Socket closed")),
    };
    await expect(unblockThreadFromClient(api, threadId, reviewed)).rejects.toThrow("Socket closed");
  });
});

describe("resolveThreadUnblockTarget", () => {
  it("keeps a real thread id target", () => {
    expect(resolveThreadUnblockTarget(threadId, null)).toBe(threadId);
    expect(resolveThreadUnblockTarget(threadId, ThreadId.makeUnsafe("other"))).toBe(threadId);
  });

  it("falls back to the bound thread when a click event arrives instead", () => {
    // A `() => void` prop wired straight into `onClick` delivers the DOM event
    // as the first argument; it must never reach the server as a thread id.
    const clickEventLike = { type: "click", nativeEvent: {}, target: {} };
    expect(resolveThreadUnblockTarget(clickEventLike, threadId)).toBe(threadId);
    expect(resolveThreadUnblockTarget(clickEventLike, null)).toBeNull();
    expect(resolveThreadUnblockTarget(undefined, threadId)).toBe(threadId);
    expect(resolveThreadUnblockTarget(null, threadId)).toBe(threadId);
  });
});

describe("isProviderDeliveryReconciliationConflict", () => {
  it("matches only the server conflict code", () => {
    expect(isProviderDeliveryReconciliationConflict(conflictError())).toBe(true);
    expect(isProviderDeliveryReconciliationConflict(new Error("Socket closed"))).toBe(false);
    expect(isProviderDeliveryReconciliationConflict(null)).toBe(false);
    expect(isProviderDeliveryReconciliationConflict({ code: "WS_REQUEST_TIMEOUT" })).toBe(false);
  });
});
