import { describe, expect, it } from "vitest";

import {
  isLiveThreadStreamDelivering,
  isThreadDetailVerifiedInSync,
  shouldDeferProjectionReconcileForActiveLiveStream,
} from "./threadDetailCatchupPolicy";

describe("isThreadDetailVerifiedInSync", () => {
  it("is false before any replay poll has resolved empty", () => {
    expect(
      isThreadDetailVerifiedInSync({ appliedEventSerial: 0, emptyReplayAtEventSerial: null }),
    ).toBe(false);
    expect(
      isThreadDetailVerifiedInSync({ appliedEventSerial: 5, emptyReplayAtEventSerial: null }),
    ).toBe(false);
  });

  it("is true when the empty replay observed the current applied-event serial", () => {
    expect(
      isThreadDetailVerifiedInSync({ appliedEventSerial: 0, emptyReplayAtEventSerial: 0 }),
    ).toBe(true);
    expect(
      isThreadDetailVerifiedInSync({ appliedEventSerial: 7, emptyReplayAtEventSerial: 7 }),
    ).toBe(true);
  });

  it("is false once any event has been applied after the empty replay", () => {
    expect(
      isThreadDetailVerifiedInSync({ appliedEventSerial: 8, emptyReplayAtEventSerial: 7 }),
    ).toBe(false);
  });
});

describe("isLiveThreadStreamDelivering", () => {
  it("is false before the thread stream applied any event", () => {
    expect(isLiveThreadStreamDelivering(null, 10_000, 1_500)).toBe(false);
  });

  it("is true only while the last live event is inside the window", () => {
    expect(isLiveThreadStreamDelivering(9_000, 10_000, 1_500)).toBe(true);
    expect(isLiveThreadStreamDelivering(8_500, 10_000, 1_500)).toBe(false);
  });
});

describe("shouldDeferProjectionReconcileForActiveLiveStream", () => {
  const base = {
    hasSnapshot: true,
    hasRepairPending: false,
    draftAwaitingProjection: false,
    lastLiveEventAt: 9_800,
    nowMs: 10_000,
    liveWindowMs: 1_500,
    lastProjectionReconciledAt: null,
    deferralAnchorAt: null,
    maxIntervalMs: 36_000,
  };

  it("defers while live stream is delivering with a snapshot and no repair pending", () => {
    expect(shouldDeferProjectionReconcileForActiveLiveStream(base)).toBe(true);
  });

  it("never defers when snapshot is missing, repair is pending, or draft awaits projection", () => {
    expect(shouldDeferProjectionReconcileForActiveLiveStream({ ...base, hasSnapshot: false })).toBe(
      false,
    );
    expect(
      shouldDeferProjectionReconcileForActiveLiveStream({ ...base, hasRepairPending: true }),
    ).toBe(false);
    expect(
      shouldDeferProjectionReconcileForActiveLiveStream({ ...base, draftAwaitingProjection: true }),
    ).toBe(false);
  });

  it("stops deferring once the live stream goes quiet or maxIntervalMs elapses", () => {
    expect(
      shouldDeferProjectionReconcileForActiveLiveStream({ ...base, lastLiveEventAt: 8_000 }),
    ).toBe(false);
    expect(
      shouldDeferProjectionReconcileForActiveLiveStream({
        ...base,
        lastProjectionReconciledAt: 10_000 - 36_000,
      }),
    ).toBe(false);
    expect(
      shouldDeferProjectionReconcileForActiveLiveStream({
        ...base,
        lastProjectionReconciledAt: null,
        deferralAnchorAt: 10_000 - 36_000,
      }),
    ).toBe(false);
    expect(
      shouldDeferProjectionReconcileForActiveLiveStream({
        ...base,
        lastProjectionReconciledAt: null,
        deferralAnchorAt: 10_000 - 10_000,
      }),
    ).toBe(true);
  });
});
