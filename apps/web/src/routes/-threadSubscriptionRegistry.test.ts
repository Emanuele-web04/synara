import { ThreadId, type OrchestrationEvent } from "@synara/contracts";
import { describe, expect, it } from "vitest";

import {
  createPreSnapshotThreadEventBuffer,
  type PreSnapshotThreadEventBuffer,
} from "./-threadDetailSnapshotOrdering";
import {
  THREAD_SUBSCRIPTION_RESETS,
  ThreadSubscriptionRegistry,
  type ThreadCatchupBackoff,
  type ThreadSubscriptionField,
  type ThreadSubscriptionState,
} from "./-threadSubscriptionRegistry";

const A = ThreadId.makeUnsafe("thread-a");
const B = ThreadId.makeUnsafe("thread-b");
const C = ThreadId.makeUnsafe("thread-c");

const ALL_FIELDS: readonly ThreadSubscriptionField[] = [
  "subscribed",
  "snapshotSequence",
  "pendingEvents",
  "resumeSeedSequence",
  "snapshotRequestInFlight",
  "snapshotRefreshPending",
  "evictedLease",
  "snapshotNotFoundRetryAttempted",
  "replayRequestInFlight",
  "projectionReconcileInFlight",
  "projectionReconcilePending",
  "terminalFence",
  "subscriptionGeneration",
  "nextProjectionReconcileAt",
  "catchupBackoff",
  "lastLiveEventAt",
];

function makeBackoff(): ThreadCatchupBackoff {
  return {
    turnId: "turn-1",
    replayNoopStreak: 1,
    nextReplayAt: 2,
    reconcileNoopStreak: 3,
    appliedEventSerial: 4,
    emptyReplayAtEventSerial: null,
    lastProjectionReconciledAt: null,
    liveDeferralAnchorAt: null,
  };
}

function makeBuffer(): PreSnapshotThreadEventBuffer<OrchestrationEvent> {
  return createPreSnapshotThreadEventBuffer();
}

/** Every field set to a non-empty value. */
function populate(registry: ThreadSubscriptionRegistry, threadId: ThreadId) {
  const values = {
    pendingEvents: makeBuffer(),
    terminalFence: { sequence: 9, armedAt: 90 },
    catchupBackoff: makeBackoff(),
  };
  registry.beginSubscription(threadId, {
    resumeCursor: 5,
    pendingEvents: values.pendingEvents,
    subscriptionGeneration: 7,
    nextProjectionReconcileAt: 100,
  });
  registry.markSubscribed(threadId);
  registry.set(threadId, "snapshotRequestInFlight", true);
  registry.set(threadId, "snapshotRefreshPending", true);
  registry.set(threadId, "evictedLease", true);
  registry.set(threadId, "snapshotNotFoundRetryAttempted", true);
  registry.set(threadId, "replayRequestInFlight", true);
  registry.set(threadId, "projectionReconcileInFlight", 7);
  registry.set(threadId, "projectionReconcilePending", 7);
  registry.set(threadId, "terminalFence", values.terminalFence);
  registry.set(threadId, "catchupBackoff", values.catchupBackoff);
  registry.set(threadId, "lastLiveEventAt", 50);
  const expected: ThreadSubscriptionState = {
    subscribed: true,
    snapshotSequence: 5,
    pendingEvents: values.pendingEvents,
    resumeSeedSequence: 5,
    snapshotRequestInFlight: true,
    snapshotRefreshPending: true,
    evictedLease: true,
    snapshotNotFoundRetryAttempted: true,
    replayRequestInFlight: true,
    projectionReconcileInFlight: 7,
    projectionReconcilePending: 7,
    terminalFence: values.terminalFence,
    subscriptionGeneration: 7,
    nextProjectionReconcileAt: 100,
    catchupBackoff: values.catchupBackoff,
    lastLiveEventAt: 50,
  };
  return expected;
}

function read(registry: ThreadSubscriptionRegistry, threadId: ThreadId) {
  return Object.fromEntries(
    ALL_FIELDS.map((field) => [field, registry.get(threadId, field)]),
  ) as unknown as ThreadSubscriptionState;
}

function surviving(state: ThreadSubscriptionState, keep: readonly ThreadSubscriptionField[]) {
  return ALL_FIELDS.filter((field) => keep.includes(field)).map((field) => [field, state[field]]);
}

function nonEmptyFields(registry: ThreadSubscriptionRegistry, threadId: ThreadId) {
  return ALL_FIELDS.filter((field) => {
    const value = registry.get(threadId, field);
    return value !== undefined && value !== false;
  });
}

describe("ThreadSubscriptionRegistry", () => {
  it("decides every field in every reset row", () => {
    for (const row of Object.values(THREAD_SUBSCRIPTION_RESETS)) {
      expect(Object.keys(row).toSorted()).toEqual([...ALL_FIELDS].toSorted());
    }
  });

  describe("named resets against a fully populated entry", () => {
    it("begin re-seeds the cursor, buffer, generation and clock and keeps the lease and eviction flag", () => {
      const registry = new ThreadSubscriptionRegistry();
      const before = populate(registry, A);
      const buffer = makeBuffer();

      registry.beginSubscription(A, {
        resumeCursor: 11,
        pendingEvents: buffer,
        subscriptionGeneration: 8,
        nextProjectionReconcileAt: 200,
      });

      expect(read(registry, A)).toEqual({
        ...before,
        snapshotSequence: 11,
        resumeSeedSequence: 11,
        pendingEvents: buffer,
        subscriptionGeneration: 8,
        nextProjectionReconcileAt: 200,
        snapshotRequestInFlight: false,
        snapshotRefreshPending: false,
        snapshotNotFoundRetryAttempted: false,
        replayRequestInFlight: false,
        projectionReconcileInFlight: undefined,
        projectionReconcilePending: undefined,
        terminalFence: undefined,
        catchupBackoff: undefined,
        lastLiveEventAt: undefined,
      });
      expect(registry.get(A, "pendingEvents")).toBe(buffer);
    });

    it("begin without a resume cursor leaves both cursors absent", () => {
      const registry = new ThreadSubscriptionRegistry();
      populate(registry, A);

      registry.beginSubscription(A, {
        resumeCursor: undefined,
        pendingEvents: makeBuffer(),
        subscriptionGeneration: 8,
        nextProjectionReconcileAt: 200,
      });

      expect(registry.get(A, "snapshotSequence")).toBeUndefined();
      expect(registry.get(A, "resumeSeedSequence")).toBeUndefined();
    });

    it("forget clears every field and drops the entry", () => {
      const registry = new ThreadSubscriptionRegistry();
      populate(registry, A);
      populate(registry, B);

      registry.forget(A);

      expect(nonEmptyFields(registry, A)).toEqual([]);
      expect(registry.subscribedThreadIds()).toEqual([B]);
      expect(nonEmptyFields(registry, B)).toEqual(ALL_FIELDS);
    });

    it("reconnect clears every field for every thread and returns the dropped leases", () => {
      const registry = new ThreadSubscriptionRegistry();
      populate(registry, A);
      populate(registry, B);
      registry.set(C, "pendingEvents", makeBuffer());

      expect(registry.resetForReconnect()).toEqual([A, B]);

      for (const threadId of [A, B, C]) {
        expect(nonEmptyFields(registry, threadId)).toEqual([]);
      }
      expect(registry.subscribedThreadIds()).toEqual([]);
      expect(registry.size).toBe(0);
    });

    it("dispose clears the eviction, replay, reconcile, fence, generation, clock, backoff and live-event fields", () => {
      const registry = new ThreadSubscriptionRegistry();
      const before = populate(registry, A);

      registry.resetForDispose();

      const kept: ThreadSubscriptionField[] = [
        "subscribed",
        "snapshotSequence",
        "pendingEvents",
        "resumeSeedSequence",
        "snapshotRequestInFlight",
        "snapshotRefreshPending",
        "snapshotNotFoundRetryAttempted",
        "projectionReconcilePending",
      ];
      expect(nonEmptyFields(registry, A)).toEqual(kept);
      expect(surviving(read(registry, A), kept)).toEqual(surviving(before, kept));
      expect(registry.subscribedThreadIds()).toEqual([A]);
    });
  });

  describe("presence semantics", () => {
    it("reports absence for unknown threads and cleared fields", () => {
      const registry = new ThreadSubscriptionRegistry();
      expect(read(registry, A)).toEqual({
        subscribed: false,
        snapshotSequence: undefined,
        pendingEvents: undefined,
        resumeSeedSequence: undefined,
        snapshotRequestInFlight: false,
        snapshotRefreshPending: false,
        evictedLease: false,
        snapshotNotFoundRetryAttempted: false,
        replayRequestInFlight: false,
        projectionReconcileInFlight: undefined,
        projectionReconcilePending: undefined,
        terminalFence: undefined,
        subscriptionGeneration: undefined,
        nextProjectionReconcileAt: undefined,
        catchupBackoff: undefined,
        lastLiveEventAt: undefined,
      });
    });

    it("distinguishes a zero value from an absent one", () => {
      const registry = new ThreadSubscriptionRegistry();
      registry.set(A, "snapshotSequence", 0);
      registry.set(A, "projectionReconcileInFlight", 0);
      expect(registry.get(A, "snapshotSequence")).toBe(0);
      expect(registry.get(A, "projectionReconcileInFlight")).toBe(0);
      expect(registry.countProjectionReconcilesInFlight()).toBe(1);
      registry.clear(A, "snapshotSequence");
      expect(registry.get(A, "snapshotSequence")).toBeUndefined();
    });

    it("take clears a flag and reports whether it was set", () => {
      const registry = new ThreadSubscriptionRegistry();
      registry.set(A, "snapshotRefreshPending", true);
      expect(registry.take(A, "snapshotRefreshPending")).toBe(true);
      expect(registry.take(A, "snapshotRefreshPending")).toBe(false);
      expect(registry.get(A, "snapshotRefreshPending")).toBe(false);
    });

    it("keeps state for threads that hold no lease", () => {
      const registry = new ThreadSubscriptionRegistry();
      registry.set(A, "pendingEvents", makeBuffer());
      registry.armTerminalFence(A, 3, 30);
      expect(registry.isSubscribed(A)).toBe(false);
      expect(registry.subscribedThreadIds()).toEqual([]);
      expect(registry.get(A, "terminalFence")).toEqual({ sequence: 3, armedAt: 30 });
    });

    it("hands back the stored backoff object for in-place mutation", () => {
      const registry = new ThreadSubscriptionRegistry();
      const backoff = makeBackoff();
      registry.set(A, "catchupBackoff", backoff);
      registry.get(A, "catchupBackoff")!.replayNoopStreak = 9;
      expect(backoff.replayNoopStreak).toBe(9);
    });

    it("counts reconciles in flight across leased and unleased threads", () => {
      const registry = new ThreadSubscriptionRegistry();
      registry.markSubscribed(A);
      registry.set(A, "projectionReconcileInFlight", 1);
      registry.set(B, "projectionReconcileInFlight", 2);
      registry.set(C, "projectionReconcilePending", 3);
      expect(registry.countProjectionReconcilesInFlight()).toBe(2);
    });
  });

  describe("terminal fence", () => {
    it("keeps the earliest arming sequence and the first arming clock", () => {
      const registry = new ThreadSubscriptionRegistry();
      registry.armTerminalFence(A, 10, 100);
      registry.armTerminalFence(A, 12, 200);
      expect(registry.get(A, "terminalFence")).toEqual({ sequence: 10, armedAt: 100 });
      registry.armTerminalFence(A, 8, 300);
      expect(registry.get(A, "terminalFence")).toEqual({ sequence: 8, armedAt: 100 });
      registry.clear(A, "terminalFence");
      registry.armTerminalFence(A, 20, 400);
      expect(registry.get(A, "terminalFence")).toEqual({ sequence: 20, armedAt: 400 });
    });
  });

  describe("lease order", () => {
    it("lists leases in the order they were taken, not the order state appeared", () => {
      const registry = new ThreadSubscriptionRegistry();
      registry.set(C, "pendingEvents", makeBuffer());
      registry.set(B, "lastLiveEventAt", 1);
      registry.markSubscribed(A);
      registry.markSubscribed(B);
      registry.markSubscribed(C);
      expect(registry.subscribedThreadIds()).toEqual([A, B, C]);
      expect([...registry.leasedThreadIds()]).toEqual([A, B, C]);
    });

    it("keeps an existing lease in place and appends a re-taken one", () => {
      const registry = new ThreadSubscriptionRegistry();
      registry.markSubscribed(A);
      registry.markSubscribed(B);
      registry.markSubscribed(A);
      expect(registry.subscribedThreadIds()).toEqual([A, B]);

      registry.forget(A);
      registry.markSubscribed(A);
      expect(registry.subscribedThreadIds()).toEqual([B, A]);
    });

    it("does not reorder leases when their fields empty and refill", () => {
      const registry = new ThreadSubscriptionRegistry();
      registry.markSubscribed(A);
      registry.markSubscribed(B);
      registry.set(A, "lastLiveEventAt", 1);
      registry.clear(A, "lastLiveEventAt");
      registry.set(A, "lastLiveEventAt", 2);
      expect(registry.subscribedThreadIds()).toEqual([A, B]);
    });

    it("returns a snapshot that later lease changes do not affect", () => {
      const registry = new ThreadSubscriptionRegistry();
      registry.markSubscribed(A);
      const leased = registry.leasedThreadIds();
      const ids = registry.subscribedThreadIds();
      registry.markSubscribed(B);
      expect([...leased]).toEqual([A]);
      expect(ids).toEqual([A]);
    });
  });

  describe("empty-entry cleanup", () => {
    it("drops an entry once its last field is cleared", () => {
      const registry = new ThreadSubscriptionRegistry();
      registry.set(A, "replayRequestInFlight", true);
      registry.set(A, "lastLiveEventAt", 1);
      registry.clear(A, "replayRequestInFlight");
      expect(registry.size).toBe(1);
      registry.clear(A, "lastLiveEventAt");
      expect(registry.size).toBe(0);
      registry.set(A, "snapshotRefreshPending", true);
      registry.take(A, "snapshotRefreshPending");
      expect(registry.size).toBe(0);
    });

    it("never creates an entry when clearing or reading an unknown thread", () => {
      const registry = new ThreadSubscriptionRegistry();
      registry.clear(A, "snapshotSequence");
      registry.forget(A);
      registry.get(A, "subscribed");
      expect(registry.take(A, "snapshotRefreshPending")).toBe(false);
      expect(registry.resetForReconnect()).toEqual([]);
      expect(registry.size).toBe(0);
    });

    it("keeps a lease entry with no other state", () => {
      const registry = new ThreadSubscriptionRegistry();
      registry.markSubscribed(A);
      registry.set(A, "lastLiveEventAt", 1);
      registry.clear(A, "lastLiveEventAt");
      expect(registry.size).toBe(1);
      expect(registry.subscribedThreadIds()).toEqual([A]);
    });

    it("drops entries emptied by a bulk reset or forget", () => {
      const registry = new ThreadSubscriptionRegistry();
      registry.set(A, "lastLiveEventAt", 1);
      populate(registry, B);
      registry.set(C, "pendingEvents", makeBuffer());
      registry.resetForDispose();
      expect(registry.size).toBe(2);
      registry.forget(B);
      expect(registry.size).toBe(1);
      registry.resetForReconnect();
      expect(registry.size).toBe(0);
    });

    it("keeps the entry that begin seeds even from flags-only state", () => {
      const registry = new ThreadSubscriptionRegistry();
      registry.set(A, "snapshotRequestInFlight", true);
      registry.beginSubscription(A, {
        resumeCursor: undefined,
        pendingEvents: makeBuffer(),
        subscriptionGeneration: 1,
        nextProjectionReconcileAt: 1,
      });
      // begin always seeds the buffer, generation and clock, so the entry stays.
      expect(registry.size).toBe(1);
    });
  });
});
