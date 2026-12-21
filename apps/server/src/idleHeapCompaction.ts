import { performance, type EventLoopUtilization } from "node:perf_hooks";
import * as V8 from "node:v8";
import * as VM from "node:vm";

import type { RuntimeMode } from "./config";

const MB = 1024 * 1024;
const DEFAULT_TICK_INTERVAL_MS = 5_000;
const IDLE_BACKOFF_TICK_INTERVAL_MS = 30_000;
const QUIET_TICKS_BEFORE_COMPACTION = 2;
const QUIET_TICKS_BEFORE_BACKOFF = 6;
const QUIET_EVENT_LOOP_UTILIZATION = 0.05;
const MIN_HEAP_GROWTH_BYTES = 16 * MB;
const MIN_HEAP_GROWTH_RATIO = 0.15;
const MIN_COMPACTION_INTERVAL_MS = 30_000;
// A compaction that paused the loop for 100 ms waits at least 40 s before the next one.
const COMPACTION_PAUSE_BACKOFF_FACTOR = 400;
const DISABLE_VALUES = new Set(["0", "false", "off"]);
const IDLE_HEAP_COMPACTION_ENV_KEY = "SYNARA_SERVER_IDLE_HEAP_COMPACTION";

export interface IdleHeapCompactionState {
  readonly quietTicks: number;
  readonly heapTotalAtLastCompaction: number;
  readonly heapUsedAtLastCompaction: number;
  readonly lastCompactionAtMs: number;
  readonly lastCompactionDurationMs: number;
}

export interface IdleHeapCompactionSample {
  readonly nowMs: number;
  readonly eventLoopUtilization: number;
  readonly heapTotalBytes: number;
  readonly heapUsedBytes: number;
}

export const INITIAL_IDLE_HEAP_COMPACTION_STATE: IdleHeapCompactionState = {
  quietTicks: 0,
  heapTotalAtLastCompaction: 0,
  heapUsedAtLastCompaction: 0,
  lastCompactionAtMs: Number.NEGATIVE_INFINITY,
  lastCompactionDurationMs: 0,
};

// V8 sizes the next collection from survivors, so a burst's pages stay committed long after the objects die
export function nextIdleHeapCompactionStep(
  state: IdleHeapCompactionState,
  sample: IdleHeapCompactionSample,
): { readonly state: IdleHeapCompactionState; readonly compact: boolean } {
  const quietTicks =
    sample.eventLoopUtilization <= QUIET_EVENT_LOOP_UTILIZATION ? state.quietTicks + 1 : 0;
  const requiredGrowth = Math.max(
    MIN_HEAP_GROWTH_BYTES,
    state.heapTotalAtLastCompaction * MIN_HEAP_GROWTH_RATIO,
  );
  const requiredInterval = Math.max(
    MIN_COMPACTION_INTERVAL_MS,
    state.lastCompactionDurationMs * COMPACTION_PAUSE_BACKOFF_FACTOR,
  );
  const heapGrew = sample.heapTotalBytes - state.heapTotalAtLastCompaction >= requiredGrowth;
  const releasedObjectsLeftSlack =
    state.heapUsedAtLastCompaction - sample.heapUsedBytes >= requiredGrowth &&
    sample.heapTotalBytes - sample.heapUsedBytes >= requiredGrowth;
  const compact =
    quietTicks >= QUIET_TICKS_BEFORE_COMPACTION &&
    (heapGrew || releasedObjectsLeftSlack) &&
    sample.nowMs - state.lastCompactionAtMs >= requiredInterval;
  return { state: { ...state, quietTicks }, compact };
}

export function recordIdleHeapCompaction(
  state: IdleHeapCompactionState,
  result: {
    readonly nowMs: number;
    readonly durationMs: number;
    readonly heapTotalBytes: number;
    readonly heapUsedBytes: number;
  },
): IdleHeapCompactionState {
  return {
    quietTicks: 0,
    heapTotalAtLastCompaction: result.heapTotalBytes,
    heapUsedAtLastCompaction: result.heapUsedBytes,
    lastCompactionAtMs: result.nowMs,
    lastCompactionDurationMs: result.durationMs,
  };
}

// A full GC frees objects but keeps pages; Node exposes the memory-reducing GC only via gc(), so --expose-gc is set briefly.
function resolveMemoryReducingGc(): (() => void) | null {
  if (process.versions.bun !== undefined) return null;
  try {
    V8.setFlagsFromString("--expose-gc");
    const gc: unknown = VM.runInNewContext("gc");
    V8.setFlagsFromString("--no-expose-gc");
    if (typeof gc !== "function") return null;
    return () => {
      gc({ type: "major", flavor: "last-resort" });
    };
  } catch {
    return null;
  }
}

function isIdleHeapCompactionDisabled(): boolean {
  const value = process.env[IDLE_HEAP_COMPACTION_ENV_KEY]?.trim().toLowerCase();
  return value !== undefined && DISABLE_VALUES.has(value);
}

export function startIdleHeapCompaction(input: {
  readonly mode: RuntimeMode;
  readonly hasActiveWork: () => boolean;
  readonly onBeforeCompact?: () => void;
  readonly intervalMs?: number;
  readonly collect?: (() => void) | null;
}): (() => void) | null {
  if (input.mode !== "desktop" || isIdleHeapCompactionDisabled()) {
    return null;
  }
  const collect = input.collect === undefined ? resolveMemoryReducingGc() : input.collect;
  if (!collect) {
    return null;
  }

  const baseIntervalMs = input.intervalMs ?? DEFAULT_TICK_INTERVAL_MS;
  const idleIntervalMs = Math.max(baseIntervalMs, IDLE_BACKOFF_TICK_INTERVAL_MS);
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let state = INITIAL_IDLE_HEAP_COMPACTION_STATE;
  let previousUtilization: EventLoopUtilization = performance.eventLoopUtilization();

  const scheduleNext = () => {
    if (stopped) return;
    const delayMs =
      state.quietTicks >= QUIET_TICKS_BEFORE_BACKOFF ? idleIntervalMs : baseIntervalMs;
    timer = setTimeout(() => {
      timer = null;
      if (stopped) return;
      const currentUtilization = performance.eventLoopUtilization();
      const { utilization } = performance.eventLoopUtilization(
        currentUtilization,
        previousUtilization,
      );
      previousUtilization = currentUtilization;
      const before = process.memoryUsage();
      const step = nextIdleHeapCompactionStep(state, {
        nowMs: performance.now(),
        eventLoopUtilization: utilization,
        heapTotalBytes: before.heapTotal,
        heapUsedBytes: before.heapUsed,
      });
      state = step.state;
      if (!step.compact) {
        scheduleNext();
        return;
      }
      // Check current turns right before synchronous GC; an I/O-bound stream can keep the event loop quiet for minutes.
      if (input.hasActiveWork()) {
        state = { ...state, quietTicks: 0 };
        scheduleNext();
        return;
      }
      const startedAt = performance.now();
      try {
        input.onBeforeCompact?.();
      } catch {
        // Best-effort cache/SQLite trim must not prevent heap compaction.
      }
      collect();
      const finishedAt = performance.now();
      const after = process.memoryUsage();
      state = recordIdleHeapCompaction(state, {
        nowMs: finishedAt,
        durationMs: finishedAt - startedAt,
        heapTotalBytes: after.heapTotal,
        heapUsedBytes: after.heapUsed,
      });
      // The pause must not count against the next tick's quiet reading.
      previousUtilization = performance.eventLoopUtilization();
      scheduleNext();
    }, delayMs);
    timer.unref();
  };

  scheduleNext();
  return () => {
    stopped = true;
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
}
