export type StreamRetryCounterField =
  | "capacity"
  | "duplicate"
  | "threadBootstrap"
  | "resnapshot"
  | "projectFileWatch"
  | "overflow"
  | "completion";

export type StreamRetryTimerField = "admissionTimer" | "completionTimer";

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

export function streamRetryResetFields(reset: StreamRetryReset): readonly StreamRetryField[] {
  return FIELDS_BY_RESET[reset];
}

export type StreamRetryMapLookup = (field: StreamRetryField) => Map<string, number>;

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
