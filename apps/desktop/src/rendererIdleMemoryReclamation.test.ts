import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createRendererIdleMemoryReclamation,
  evaluateRendererIdleReclamation,
  INITIAL_RENDERER_IDLE_RECLAMATION_STATE,
  recordRendererIdleReclamation,
} from "./rendererIdleMemoryReclamation";

const MB = 1024 * 1024;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("evaluateRendererIdleReclamation", () => {
  it("skips an already-compact heap and lowers baselines opportunistically", () => {
    const decision = evaluateRendererIdleReclamation(INITIAL_RENDERER_IDLE_RECLAMATION_STATE, {
      nowMs: 1_000,
      jsHeapUsedBytes: 50 * MB,
      jsHeapTotalBytes: 55 * MB,
      blinkTotalBytes: 12 * MB,
      reclaimableWebCacheBytes: 2 * MB,
    });
    expect(decision.shouldReclaim).toBe(false);
    expect(decision.reason).toBeNull();
    expect(decision.nextState.baselineJsHeapTotalBytes).toBe(55 * MB);
    expect(decision.nextState.baselineBlinkTotalBytes).toBe(12 * MB);
  });

  it("triggers when unused committed JS heap or Blink committed memory exceeds thresholds", () => {
    const seeded = evaluateRendererIdleReclamation(INITIAL_RENDERER_IDLE_RECLAMATION_STATE, {
      nowMs: 1_000,
      jsHeapUsedBytes: 50 * MB,
      jsHeapTotalBytes: 54 * MB,
      blinkTotalBytes: 10 * MB,
      reclaimableWebCacheBytes: 0,
    }).nextState;

    const unusedJs = evaluateRendererIdleReclamation(seeded, {
      nowMs: 40_000,
      jsHeapUsedBytes: 50 * MB,
      jsHeapTotalBytes: 74 * MB,
      blinkTotalBytes: 10 * MB,
      reclaimableWebCacheBytes: 0,
    });
    expect(unusedJs.shouldReclaim).toBe(true);
    expect(unusedJs.reason).toBe("unused-js-heap");

    const blinkGrowth = evaluateRendererIdleReclamation(seeded, {
      nowMs: 40_000,
      jsHeapUsedBytes: 52 * MB,
      jsHeapTotalBytes: 56 * MB,
      blinkTotalBytes: 20 * MB,
      reclaimableWebCacheBytes: 0,
    });
    expect(blinkGrowth.shouldReclaim).toBe(true);
    expect(blinkGrowth.reason).toBe("blink-growth");
  });

  it("enforces adaptive cooldown after slow collections and does not re-trigger on unchanged heap", () => {
    const after = recordRendererIdleReclamation(INITIAL_RENDERER_IDLE_RECLAMATION_STATE, {
      nowMs: 10_000,
      durationMs: 120,
      jsHeapTotalBytes: 60 * MB,
      blinkTotalBytes: 12 * MB,
    });
    // 120ms * 500 = 60_000ms cooldown
    expect(after.nextAllowedAtMs).toBe(70_000);

    const duringCooldown = evaluateRendererIdleReclamation(after, {
      nowMs: 69_000,
      jsHeapUsedBytes: 40 * MB,
      jsHeapTotalBytes: 120 * MB,
      blinkTotalBytes: 30 * MB,
      reclaimableWebCacheBytes: 20 * MB,
    });
    expect(duringCooldown.shouldReclaim).toBe(false);

    const unchangedAfterCooldown = evaluateRendererIdleReclamation(after, {
      nowMs: 80_000,
      jsHeapUsedBytes: 55 * MB,
      jsHeapTotalBytes: 60 * MB,
      blinkTotalBytes: 12 * MB,
      reclaimableWebCacheBytes: 1 * MB,
    });
    expect(unchangedAfterCooldown.shouldReclaim).toBe(false);
  });
});

describe("createRendererIdleMemoryReclamation", () => {
  it("arms zero timers at rest and stays quiet until a candidate or hidden event arrives", () => {
    vi.useFakeTimers();
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    const clearCache = vi.fn();
    const collectGarbage = vi.fn();

    const controller = createRendererIdleMemoryReclamation({
      enabled: true,
      sampleMemory: () => ({
        jsHeapUsedBytes: 50 * MB,
        jsHeapTotalBytes: 90 * MB,
        blinkTotalBytes: 20 * MB,
        reclaimableWebCacheBytes: 0,
      }),
      clearCache,
      collectGarbage,
      now: () => Date.now(),
    });

    // Bare user input without a candidate must not arm any timer.
    controller.recordUserInput();
    vi.advanceTimersByTime(120_000);
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    expect(clearCache).not.toHaveBeenCalled();
    expect(collectGarbage).not.toHaveBeenCalled();

    controller.dispose();
  });

  it("defers reclamation while busy or typing and runs once settled", () => {
    vi.useFakeTimers();
    let jsTotal = 90 * MB;
    const clearCache = vi.fn();
    const collectGarbage = vi.fn(() => {
      jsTotal = 55 * MB;
    });

    const controller = createRendererIdleMemoryReclamation({
      enabled: true,
      sampleMemory: () => ({
        jsHeapUsedBytes: 50 * MB,
        jsHeapTotalBytes: jsTotal,
        blinkTotalBytes: 12 * MB,
        reclaimableWebCacheBytes: 0,
      }),
      clearCache,
      collectGarbage,
      now: () => Date.now(),
      scheduleIdle: (run) => {
        run();
        return () => undefined;
      },
    });

    // While busy (active streaming turns), notifyCandidate does not compact.
    controller.setBusy(true);
    controller.notifyCandidate();
    vi.advanceTimersByTime(60_000);
    expect(collectGarbage).not.toHaveBeenCalled();

    // Settling arms one quiet window; user input postpones it.
    controller.setBusy(false);
    vi.advanceTimersByTime(15_000);
    controller.recordUserInput();
    vi.advanceTimersByTime(15_000);
    expect(collectGarbage).not.toHaveBeenCalled();

    // After the postponed 20s quiet window completes, it compacts once and disarms.
    vi.advanceTimersByTime(5_000);
    expect(clearCache).toHaveBeenCalledTimes(1);
    expect(collectGarbage).toHaveBeenCalledTimes(1);

    // Remaining idle schedules no further work.
    vi.advanceTimersByTime(300_000);
    expect(collectGarbage).toHaveBeenCalledTimes(1);

    controller.dispose();
  });

  it("does not collect in a hidden window while a turn is running, and does once it settles", () => {
    vi.useFakeTimers();
    const clearCache = vi.fn();
    const collectGarbage = vi.fn();

    const controller = createRendererIdleMemoryReclamation({
      enabled: true,
      sampleMemory: () => ({
        jsHeapUsedBytes: 50 * MB,
        jsHeapTotalBytes: 90 * MB,
        blinkTotalBytes: 12 * MB,
        reclaimableWebCacheBytes: 0,
      }),
      clearCache,
      collectGarbage,
      now: () => Date.now(),
      scheduleIdle: (run) => {
        run();
        return () => undefined;
      },
    });

    // A turn streams in the background while the window is hidden.
    controller.setBusy(true);
    controller.onVisibilityChange(true);
    vi.advanceTimersByTime(30_000);
    // The cache purge a hidden window always had still runs; the collection waits.
    expect(clearCache).toHaveBeenCalledTimes(1);
    expect(collectGarbage).not.toHaveBeenCalled();
    vi.advanceTimersByTime(300_000);
    expect(collectGarbage).not.toHaveBeenCalled();

    // The turn settles with the window still hidden: one quiet window, then it collects.
    controller.setBusy(false);
    vi.advanceTimersByTime(29_999);
    expect(collectGarbage).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(collectGarbage).toHaveBeenCalledTimes(1);

    // Nothing stays armed afterwards.
    vi.advanceTimersByTime(300_000);
    expect(collectGarbage).toHaveBeenCalledTimes(1);

    controller.dispose();
  });

  it("waits for foreground quiet time if the window returns before a hidden pass runs", () => {
    vi.useFakeTimers();
    const clearCache = vi.fn();
    const collectGarbage = vi.fn();
    const controller = createRendererIdleMemoryReclamation({
      enabled: true,
      sampleMemory: () => ({
        jsHeapUsedBytes: 50 * MB,
        jsHeapTotalBytes: 90 * MB,
        blinkTotalBytes: 12 * MB,
        reclaimableWebCacheBytes: 0,
      }),
      clearCache,
      collectGarbage,
      now: () => Date.now(),
      scheduleIdle: (run) => {
        const timer = setTimeout(run, 1_000);
        return () => clearTimeout(timer);
      },
    });

    try {
      controller.onVisibilityChange(true);
      vi.advanceTimersByTime(30_000);
      controller.onVisibilityChange(false);
      controller.recordUserInput();

      // The hidden timer queued a pass, but its idle callback had not run.
      vi.advanceTimersByTime(1_000);
      expect(clearCache).not.toHaveBeenCalled();
      expect(collectGarbage).not.toHaveBeenCalled();

      vi.advanceTimersByTime(19_999);
      expect(collectGarbage).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(clearCache).toHaveBeenCalledTimes(1);
      expect(collectGarbage).toHaveBeenCalledTimes(1);
    } finally {
      controller.dispose();
    }
  });

  it("preserves hidden WebCache clear after 30s even when idle GC is disabled", () => {
    vi.useFakeTimers();
    const clearCache = vi.fn();
    const collectGarbage = vi.fn();

    const controller = createRendererIdleMemoryReclamation({
      enabled: false,
      sampleMemory: () => ({
        jsHeapUsedBytes: 50 * MB,
        jsHeapTotalBytes: 90 * MB,
        blinkTotalBytes: 12 * MB,
        reclaimableWebCacheBytes: 0,
      }),
      clearCache,
      collectGarbage,
      now: () => Date.now(),
    });

    controller.notifyCandidate();
    vi.advanceTimersByTime(60_000);
    expect(clearCache).not.toHaveBeenCalled();
    expect(collectGarbage).not.toHaveBeenCalled();

    controller.onVisibilityChange(true);
    vi.advanceTimersByTime(29_999);
    expect(clearCache).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(clearCache).toHaveBeenCalledTimes(1);
    expect(collectGarbage).not.toHaveBeenCalled();

    controller.dispose();
  });
});
