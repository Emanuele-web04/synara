import { createHistogram, performance } from "node:perf_hooks";
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeEventLoopMonitor, startEventLoopMonitor } from "./eventLoopMonitor";

const monitors: ReturnType<typeof makeEventLoopMonitor>[] = [];
function makeMonitor(input: Parameters<typeof makeEventLoopMonitor>[0]) {
  const monitor = makeEventLoopMonitor(input);
  monitors.push(monitor);
  return monitor;
}

function fixture() {
  let now = 0;
  const histogram = Object.assign(createHistogram(), { enable: () => true, disable: vi.fn() });
  const summaryHistogram = Object.assign(createHistogram(), {
    enable: () => true,
    disable: vi.fn(),
  });
  const warn = vi.fn();
  const info = vi.fn();
  const monitor = makeMonitor({
    histogram,
    summaryHistogram,
    now: () => now,
    logger: { warn, info },
    readLoop: () => ({ activeMs: 1_000_000, utilization: 0.9 }),
  });
  monitor.sample();
  return {
    monitor,
    histogram,
    warn,
    info,
    sample(ms: number, elapsed = 1000) {
      now += elapsed;
      histogram.record(Math.round((ms + 20) * 1e6));
      summaryHistogram.record(Math.round((ms + 20) * 1e6));
      monitor.sample();
    },
  };
}

afterEach(() => {
  for (const monitor of monitors.splice(0)) monitor.stop();
  vi.useRealTimers();
});

describe("event loop monitor", () => {
  it("warns at two seconds and retains finite summary stats", () => {
    const f = fixture();
    f.monitor.sample();
    expect(f.monitor.getSnapshot()).toMatchObject({
      available: true,
      sampleCount: 0,
      delayMaxMs: 0,
    });
    f.sample(1999);
    expect(f.warn).not.toHaveBeenCalled();
    f.sample(2000);
    expect(f.warn).toHaveBeenCalledOnce();
    expect(f.warn.mock.calls[0]?.[1]).toMatchObject({
      stallDurationMs: expect.any(Number),
      utilization: expect.any(Number),
      loadAverage: expect.any(Array),
    });
    expect(f.monitor.getSnapshot()).toMatchObject({
      stallWindowCount: 1,
      lastStall: { ageMs: 0, durationMs: expect.any(Number) },
    });
  });

  it("rate limits warnings while retaining suppressed windows and their worst delay", () => {
    const f = fixture();
    f.sample(2100);
    f.sample(5000);
    f.sample(3100);
    expect(f.warn).toHaveBeenCalledOnce();
    expect(f.monitor.getSnapshot().stallWindowCount).toBe(3);
    f.sample(2100, 30_000);
    expect(f.warn).toHaveBeenCalledTimes(2);
    expect(f.warn.mock.calls[1]?.[1]).toMatchObject({
      suppressedStallWindows: 2,
      suppressedMaxMs: expect.any(Number),
    });
    expect(f.warn.mock.calls[1]?.[1].suppressedMaxMs).toBeGreaterThanOrEqual(5000);
  });

  it("detects delayed sampling even before the native histogram records recovery", () => {
    const f = fixture();
    f.sample(20, 61_000);
    expect(f.monitor.getSnapshot().lastStall?.durationMs).toBe(60_000);
    expect(f.warn).toHaveBeenCalledOnce();
  });

  it("publishes thirty-second summaries and preserves the completed window", () => {
    const f = fixture();
    for (let i = 0; i < 30; i++) f.sample(i === 12 ? 2500 : 20);
    expect(f.info).toHaveBeenCalledOnce();
    expect(f.monitor.getSnapshot()).toMatchObject({ sampleCount: 30, sampleWindowMs: 30_000 });
    expect(f.monitor.getSnapshot().delayMaxMs).toBeGreaterThanOrEqual(2500);
    f.sample(20);
    expect(f.monitor.getSnapshot().lastStall?.ageMs).toBe(18_000);
  });

  it("stops timers and disables the native histogram on cleanup", () => {
    vi.useFakeTimers();
    const f = fixture();
    const stop = startEventLoopMonitor(f.monitor);
    expect(vi.getTimerCount()).toBe(1);
    stop();
    stop();
    expect(vi.getTimerCount()).toBe(0);
    expect(f.histogram.disable).toHaveBeenCalledOnce();
  });
});

it("retains ambiguous idle gaps without classifying them as active stalls", () => {
  let now = 0;
  const histogram = Object.assign(createHistogram(), { enable: () => true, disable: () => true });
  const warn = vi.fn();
  const info = vi.fn();
  const monitor = makeMonitor({
    histogram,
    now: () => now,
    readLoop: () => ({ activeMs: 10, utilization: 0.001 }),
    logger: { warn, info },
  });
  monitor.sample();
  now = 61_000;
  histogram.record(60_020_000_000);
  monitor.sample();
  expect(monitor.getSnapshot()).toMatchObject({ stallWindowCount: 0, lastStall: null });
  expect(monitor.getSnapshot()).toMatchObject({
    discardedIdleGapCount: 1,
    discardedIdleGapMs: expect.any(Number),
  });
  expect(monitor.getSnapshot().discardedIdleGapMs).toBeGreaterThanOrEqual(60_000);
  expect(info).toHaveBeenCalledWith(
    "[server-event-loop] idle gap",
    expect.objectContaining({
      discardedIdleGapCount: 1,
      loadAverage: expect.any(Array),
    }),
  );
  expect(warn).not.toHaveBeenCalled();
  now = 122_000;
  histogram.record(60_020_000_000);
  monitor.sample();
  expect(monitor.getSnapshot().discardedIdleGapCount).toBe(2);
  expect(monitor.getSnapshot().discardedIdleGapMs).toBeGreaterThanOrEqual(120_000);
});

it("disables an enabled histogram if summary monitoring cannot start", () => {
  const histogram = Object.assign(createHistogram(), { enable: () => true, disable: vi.fn() });
  const summaryHistogram = Object.assign(createHistogram(), {
    enable: () => {
      throw new Error("unsupported runtime");
    },
    disable: vi.fn(),
  });
  expect(() => makeEventLoopMonitor({ histogram, summaryHistogram })).toThrow(
    "unsupported runtime",
  );
  expect(histogram.disable).toHaveBeenCalledOnce();
});

it("discards startup work before counting runtime stalls", () => {
  let now = 0;
  const histogram = Object.assign(createHistogram(), { enable: () => true, disable: () => true });
  const warn = vi.fn();
  const monitor = makeMonitor({
    histogram,
    now: () => now,
    readLoop: () => ({ activeMs: 10000, utilization: 1 }),
    logger: { warn, info: vi.fn() },
  });
  now = 10000;
  histogram.record(10_020_000_000);
  monitor.sample();
  expect(monitor.getSnapshot().stallWindowCount).toBe(0);
  expect(warn).not.toHaveBeenCalled();
});

it("records a real native stall across a sampling boundary", async () => {
  const warn = vi.fn();
  const monitor = makeMonitor({ logger: { warn, info: vi.fn() } });
  const stop = startEventLoopMonitor(monitor);
  try {
    await new Promise((resolve) => setTimeout(resolve, 1150));
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2100);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(monitor.getSnapshot().stallWindowCount).toBeGreaterThanOrEqual(1);
    expect(monitor.getSnapshot().lastStall?.durationMs).toBeGreaterThanOrEqual(2000);
  } finally {
    stop();
  }
}, 10000);

it("does not discard a long active stall due to native histogram quantization", () => {
  let now = 0;
  const histogram = Object.assign(createHistogram(), { enable: () => true, disable: () => true });
  const monitor = makeMonitor({
    histogram,
    summaryHistogram: Object.assign(createHistogram(), { enable: () => true, disable: () => true }),
    now: () => now,
    readLoop: () => ({ activeMs: 40011, utilization: 0.98 }),
    logger: { warn: vi.fn(), info: vi.fn() },
  });
  monitor.sample();
  now = 41011;
  histogram.record(40_031_000_000);
  monitor.sample();
  expect(monitor.getSnapshot().lastStall?.durationMs).toBeGreaterThanOrEqual(40011);
});

it("handles delayed native sampling without counting the same stall twice", () => {
  let now = 0;
  let activeMs = 0;
  const histogram = Object.assign(createHistogram(), { enable: () => true, disable: () => true });
  const monitor = makeMonitor({
    histogram,
    summaryHistogram: Object.assign(createHistogram(), { enable: () => true, disable: () => true }),
    now: () => now,
    readLoop: () => ({ activeMs, utilization: 0.9 }),
    logger: { warn: vi.fn(), info: vi.fn() },
  });
  monitor.sample();
  now = 2300;
  activeMs = 2200;
  monitor.sample();
  now = 3300;
  activeMs = 10;
  histogram.record(2_220_000_000);
  monitor.sample();
  expect(monitor.getSnapshot().stallWindowCount).toBe(1);
  expect(monitor.getSnapshot().lastStall?.durationMs).toBeGreaterThanOrEqual(2000);
  now = 6500;
  activeMs = 3100;
  monitor.sample();
  now = 7500;
  activeMs = 10;
  histogram.record(3_120_000_000);
  monitor.sample();
  expect(monitor.getSnapshot().stallWindowCount).toBe(2);
});

function idleFixture(utilization = 0) {
  let loop = { activeMs: 0, utilization };
  let clock = 0;
  const info = vi.fn();
  const enabled = { histogram: false, summary: false };
  const native = (key: keyof typeof enabled) =>
    Object.assign(createHistogram(), {
      enable: () => (enabled[key] = true),
      disable: () => {
        enabled[key] = false;
        return true;
      },
    });
  const monitor = makeMonitor({
    histogram: native("histogram"),
    summaryHistogram: native("summary"),
    backOffWhenIdle: true,
    now: () => clock,
    readLoop: () => loop,
    logger: { warn: vi.fn(), info },
  });
  const sample = () => {
    clock += 1000;
    monitor.sample();
  };
  return {
    monitor,
    info,
    sample,
    enabled,
    setLoop: (next: typeof loop) => (loop = next),
    async settle() {
      for (let index = 0; index < 4; index += 1) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        sample();
      }
    },
  };
}

it("measures a stall between idle ticks without any native sampling timer", async () => {
  const f = idleFixture();
  await f.settle();
  expect(f.monitor.isIdle()).toBe(true);
  expect(f.enabled).toEqual({ histogram: false, summary: false });

  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2050);
  await new Promise((resolve) => setTimeout(resolve, 30));
  f.setLoop({ activeMs: 2060, utilization: 0.41 });
  f.sample();

  const status = f.monitor.getSnapshot();
  expect(status.stallWindowCount).toBe(1);
  expect(status.lastStall?.durationMs).toBeGreaterThanOrEqual(2000);
  expect(status.sampleCount).toBeGreaterThan(0);
  expect(f.monitor.isIdle()).toBe(false);
  expect(f.enabled).toEqual({ histogram: true, summary: true });

  f.sample();
  expect(f.monitor.getSnapshot().stallWindowCount).toBe(1);
}, 10_000);

it("leaves idle and reports short blocking that uses no CPU", async () => {
  const f = idleFixture();
  await f.settle();
  for (let index = 0; index < 30; index += 1) f.sample();
  expect(f.info).not.toHaveBeenCalled();

  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
  await new Promise((resolve) => setTimeout(resolve, 10));
  f.setLoop({ activeMs: 160, utilization: 0.03 });
  f.sample();
  expect(f.monitor.isIdle()).toBe(false);
  expect(f.enabled).toEqual({ histogram: true, summary: true });

  f.setLoop({ activeMs: 0, utilization: 0 });
  for (let index = 0; index < 60; index += 1) f.sample();
  expect(f.info).toHaveBeenCalledTimes(1);
  expect(f.info.mock.calls[0]?.[1].delayMaxMs).toBeGreaterThanOrEqual(100);
});

it("keeps the native timers stopped through brief background work", async () => {
  const f = idleFixture();
  await f.settle();
  f.setLoop({ activeMs: 30, utilization: 0.03 });
  f.sample();
  expect(f.monitor.isIdle()).toBe(true);
  expect(f.enabled).toEqual({ histogram: false, summary: false });
});

it("backs off when timer wakeups inflate utilization of a process that uses no CPU", async () => {
  const f = idleFixture(0.05);
  await f.settle();
  expect(f.monitor.isIdle()).toBe(true);
});

it("keeps the native timers armed while the loop is busy", async () => {
  const f = idleFixture(0.05);
  for (let index = 0; index < 5; index += 1) {
    const until = performance.now() + 20;
    while (performance.now() < until);
    f.sample();
  }
  expect(f.monitor.isIdle()).toBe(false);
  expect(f.enabled).toEqual({ histogram: true, summary: true });
});
