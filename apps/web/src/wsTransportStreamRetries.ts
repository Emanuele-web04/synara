// FILE: wsTransportStreamRetries.ts
// Purpose: The single decision table for which per-stream retry bookkeeping
//          each WsTransport reset clears, plus the pure helpers that apply it.
// Layer: Web transport helpers
// Exports: StreamRetryField, StreamRetryReset, STREAM_RETRY_RESETS,
//          resetStreamRetryKey, resetAllStreamRetries
//
// WsTransport keeps one Map<streamKey, number> per field (transport tests seed
// and inspect those maps by name). Counters are absent until a retry is armed,
// and "absent" differs from 0 for readers that use `.has`. Timer maps hold
// window timeout ids. Adding a field forces a decision for every reset below:
// the table is checked exhaustively at compile time.

export type StreamRetryCounterField =
  /** Admission rejected for capacity. */
  | "capacity"
  /** Admission rejected as a duplicate stream. */
  | "duplicate"
  /** Admission rejected while the thread was bootstrapping. */
  | "threadBootstrap"
  /** Admission demanded a fresh snapshot. */
  | "resnapshot"
  /** Project file watcher failed and retries in place. */
  | "projectFileWatch"
  /** Orchestration stream overflowed and retries in place. */
  | "overflow"
  /** Infinite subscription completed unexpectedly. */
  | "completion";

export type StreamRetryTimerField =
  /** Pending in-place restart: admission, overflow, file-watch and snapshot-fault retries. */
  | "admissionTimer"
  /** Pending reconnect after an unexpected completion. */
  | "completionTimer";

export type StreamRetryField = StreamRetryCounterField | StreamRetryTimerField;

const FIELD_KIND = {
  capacity: "counter",
  duplicate: "counter",
  threadBootstrap: "counter",
  resnapshot: "counter",
  projectFileWatch: "counter",
  overflow: "counter",
  completion: "counter",
  admissionTimer: "timer",
  completionTimer: "timer",
} as const satisfies Record<StreamRetryCounterField, "counter"> &
  Record<StreamRetryTimerField, "timer">;

export const STREAM_RETRY_FIELDS = Object.keys(FIELD_KIND) as readonly StreamRetryField[];

export function isStreamRetryTimerField(field: StreamRetryField): field is StreamRetryTimerField {
  return FIELD_KIND[field] === "timer";
}

/**
 * Every reset point and the fields it clears. `true` clears the field for the
 * key (timers are cancelled first); `false` leaves it.
 *
 * - admission: explicit (re)subscribe, reconnect, trip and dispose. Clears the
 *   in-place restart timer and the six admission/in-place counters, never the
 *   completion state (that has its own reset).
 * - completion: explicit (re)subscribe, reconnect, trip and dispose. Clears only
 *   the unexpected-completion timer and counter.
 * - streamStart: a stream (re)starts; only pending timers are cancelled.
 * - streamEvent: a stream delivered an item; the four admission counters reset.
 *   The overflow and file-watch budgets renew only after a stable lifetime.
 * - streamFailure: a stream failed; the completion backoff restarts.
 * - stop / stopKeepingAdmission: stopStream with and without
 *   `resetCapacityRetry: false` (a restart that keeps its admission backoff).
 */
export const STREAM_RETRY_RESETS = {
  admission: {
    capacity: true,
    duplicate: true,
    threadBootstrap: true,
    resnapshot: true,
    projectFileWatch: true,
    overflow: true,
    completion: false,
    admissionTimer: true,
    completionTimer: false,
  },
  completion: {
    capacity: false,
    duplicate: false,
    threadBootstrap: false,
    resnapshot: false,
    projectFileWatch: false,
    overflow: false,
    completion: true,
    admissionTimer: false,
    completionTimer: true,
  },
  streamStart: {
    capacity: false,
    duplicate: false,
    threadBootstrap: false,
    resnapshot: false,
    projectFileWatch: false,
    overflow: false,
    completion: false,
    admissionTimer: true,
    completionTimer: true,
  },
  streamEvent: {
    capacity: true,
    duplicate: true,
    threadBootstrap: true,
    resnapshot: true,
    projectFileWatch: false,
    overflow: false,
    completion: false,
    admissionTimer: false,
    completionTimer: false,
  },
  streamFailure: {
    capacity: false,
    duplicate: false,
    threadBootstrap: false,
    resnapshot: false,
    projectFileWatch: false,
    overflow: false,
    completion: true,
    admissionTimer: false,
    completionTimer: false,
  },
  stop: {
    capacity: true,
    duplicate: true,
    threadBootstrap: true,
    resnapshot: true,
    projectFileWatch: true,
    overflow: true,
    completion: true,
    admissionTimer: true,
    completionTimer: true,
  },
  stopKeepingAdmission: {
    capacity: false,
    duplicate: false,
    threadBootstrap: false,
    resnapshot: false,
    projectFileWatch: false,
    overflow: false,
    completion: true,
    admissionTimer: true,
    completionTimer: true,
  },
} as const satisfies Record<string, Record<StreamRetryField, boolean>>;

export type StreamRetryReset = keyof typeof STREAM_RETRY_RESETS;

const FIELDS_BY_RESET = {} as Record<StreamRetryReset, readonly StreamRetryField[]>;
for (const reset of Object.keys(STREAM_RETRY_RESETS) as StreamRetryReset[]) {
  const decisions: Record<StreamRetryField, boolean> = STREAM_RETRY_RESETS[reset];
  FIELDS_BY_RESET[reset] = STREAM_RETRY_FIELDS.filter((field) => decisions[field]);
}

/** The fields a reset clears, in table order. */
export function streamRetryResetFields(reset: StreamRetryReset): readonly StreamRetryField[] {
  return FIELDS_BY_RESET[reset];
}

export type StreamRetryMapLookup = (field: StreamRetryField) => Map<string, number>;

/** Clear one stream key's fields for `reset`, cancelling its timers. */
export function resetStreamRetryKey(
  lookup: StreamRetryMapLookup,
  key: string,
  reset: StreamRetryReset,
  clearTimer: (timeoutId: number) => void,
): void {
  for (const field of FIELDS_BY_RESET[reset]) {
    const map = lookup(field);
    if (isStreamRetryTimerField(field)) {
      const timeoutId = map.get(key);
      if (timeoutId === undefined) continue;
      clearTimer(timeoutId);
    }
    map.delete(key);
  }
}

/** Clear every stream key's fields for `reset`, cancelling all their timers. */
export function resetAllStreamRetries(
  lookup: StreamRetryMapLookup,
  reset: StreamRetryReset,
  clearTimer: (timeoutId: number) => void,
): void {
  for (const field of FIELDS_BY_RESET[reset]) {
    const map = lookup(field);
    if (isStreamRetryTimerField(field)) {
      for (const timeoutId of map.values()) clearTimer(timeoutId);
    }
    map.clear();
  }
}
