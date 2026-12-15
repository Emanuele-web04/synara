export interface ThreadDetailSyncEvidence {
  /** Counter, not a timestamp: wall-clock time cannot order an applied event against the replay that should have proven it. */
  readonly appliedEventSerial: number;
  readonly emptyReplayAtEventSerial: number | null;
}

export function isThreadDetailVerifiedInSync(evidence: ThreadDetailSyncEvidence): boolean {
  return (
    evidence.emptyReplayAtEventSerial !== null &&
    evidence.emptyReplayAtEventSerial === evidence.appliedEventSerial
  );
}

/** A replay only returns events past the cursor; an event lost behind newer ones is repairable only by reconcile, so poll once quiet. */
export function isLiveThreadStreamDelivering(
  lastLiveEventAt: number | null,
  nowMs: number,
  windowMs: number,
): boolean {
  return lastLiveEventAt !== null && nowMs - lastLiveEventAt < windowMs;
}

/**
 * True when an actively streaming thread should defer its periodic full-transcript
 * `getThreadDetailSnapshot` reconcile. While the live detail stream is actively
 * delivering deltas, a full snapshot RPC routinely races newer live events and gets
 * discarded (`snapshotSequence < currentSequence`), wasting megabytes per turn.
 * Any repair condition (missing snapshot, terminal fence, pending dispatch, or
 * unprojected draft) or exceeding `maxIntervalMs` bypasses deferral.
 */
export function shouldDeferProjectionReconcileForActiveLiveStream(input: {
  readonly hasSnapshot: boolean;
  readonly hasRepairPending: boolean;
  readonly draftAwaitingProjection: boolean;
  readonly lastLiveEventAt: number | null;
  readonly nowMs: number;
  readonly liveWindowMs: number;
  readonly lastProjectionReconciledAt: number | null;
  readonly deferralAnchorAt: number | null;
  readonly maxIntervalMs: number;
}): boolean {
  if (!input.hasSnapshot || input.hasRepairPending || input.draftAwaitingProjection) {
    return false;
  }
  if (!isLiveThreadStreamDelivering(input.lastLiveEventAt, input.nowMs, input.liveWindowMs)) {
    return false;
  }
  const anchorAt = input.lastProjectionReconciledAt ?? input.deferralAnchorAt;
  if (anchorAt !== null && input.nowMs >= anchorAt + input.maxIntervalMs) {
    return false;
  }
  return true;
}
