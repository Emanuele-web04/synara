// FILE: idleHeapCompaction.test.ts
// Purpose: Verifies when the desktop backend hands idle heap pages back to the OS.
// Layer: Server runtime memory tests

import { performance } from "node:perf_hooks";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  INITIAL_IDLE_HEAP_COMPACTION_STATE,
  nextIdleHeapCompactionStep,
  recordIdleHeapCompaction,
  startIdleHeapCompaction,
  type IdleHeapCompactionState,
} from "./idleHeapCompaction";

const MB = 1024 * 1024;

function step(state: IdleHeapCompactionState, nowMs: number, elu: number, heapMb: number) {
  return nextIdleHeapCompactionStep(state, {
    nowMs,
    eventLoopUtilization: elu,
    heapTotalBytes: heapMb * MB,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("nextIdleHeapCompactionStep", () => {
  it("waits for two quiet ticks in a row", () => {
    const first = step(INITIAL_IDLE_HEAP_COMPACTION_STATE, 0, 0.01, 200);
    expect(first.compact).toBe(false);
    const second = step(first.state, 5_000, 0.01, 200);
    expect(second.compact).toBe(true);
  });

  it("restarts the quiet count when the loop gets busy", () => {
    const quiet = step(INITIAL_IDLE_HEAP_COMPACTION_STATE, 0, 0.01, 200);
    const busy = step(quiet.state, 5_000, 0.4, 200);
    expect(busy.compact).toBe(false);
    expect(busy.state.quietTicks).toBe(0);
    expect(step(busy.state, 10_000, 0.01, 200).compact).toBe(false);
  });

  it("skips a heap that has not grown enough since the last compaction", () => {
    const compacted = recordIdleHeapCompaction(INITIAL_IDLE_HEAP_COMPACTION_STATE, {
      nowMs: 0,
      durationMs: 5,
      heapTotalBytes: 100 * MB,
    });
    const quiet = step(compacted, 60_000, 0.01, 120);
    expect(step(quiet.state, 65_000, 0.01, 120).compact).toBe(false);
    const grown = step(compacted, 60_000, 0.01, 140);
    expect(step(grown.state, 65_000, 0.01, 140).compact).toBe(true);
  });

  it("backs off after a slow compaction", () => {
    const compacted = recordIdleHeapCompaction(INITIAL_IDLE_HEAP_COMPACTION_STATE, {
      nowMs: 0,
      durationMs: 100,
      heapTotalBytes: 10 * MB,
    });
    const quiet = step(compacted, 35_000, 0.01, 200);
    expect(step(quiet.state, 39_000, 0.01, 200).compact).toBe(false);
    expect(step(quiet.state, 40_000, 0.01, 200).compact).toBe(true);
  });
});

describe("startIdleHeapCompaction", () => {
  it("does not run outside the desktop backend", () => {
    expect(
      startIdleHeapCompaction({ mode: "web", hasActiveWork: () => false, collect: vi.fn() }),
    ).toBeNull();
  });

  it("can be switched off with the environment", () => {
    vi.stubEnv("SYNARA_SERVER_IDLE_HEAP_COMPACTION", "off");
    expect(
      startIdleHeapCompaction({ mode: "desktop", hasActiveWork: () => false, collect: vi.fn() }),
    ).toBeNull();
  });

  it("stays off when no memory-reducing collector is available", () => {
    expect(
      startIdleHeapCompaction({ mode: "desktop", hasActiveWork: () => false, collect: null }),
    ).toBeNull();
  });

  it("defers GC throughout a quiet stream, collects once settled and stops cleanly", () => {
    vi.useFakeTimers();
    vi.spyOn(performance, "eventLoopUtilization").mockReturnValue({
      idle: 1,
      active: 0,
      utilization: 0,
    });
    vi.spyOn(process, "memoryUsage").mockReturnValue({
      rss: 300 * MB,
      heapTotal: 200 * MB,
      heapUsed: 60 * MB,
      external: 0,
      arrayBuffers: 0,
    });
    const collect = vi.fn();
    let active = true;
    const stop = startIdleHeapCompaction({
      mode: "desktop",
      hasActiveWork: () => active,
      intervalMs: 5_000,
      collect,
    });
    expect(stop).toBeTypeOf("function");
    vi.advanceTimersByTime(60_000);
    expect(collect).not.toHaveBeenCalled();
    active = false;
    vi.advanceTimersByTime(5_000);
    expect(collect).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5_000);
    expect(collect).toHaveBeenCalledTimes(1);
    stop?.();
    vi.advanceTimersByTime(60_000);
    expect(collect).toHaveBeenCalledTimes(1);
  });
});
