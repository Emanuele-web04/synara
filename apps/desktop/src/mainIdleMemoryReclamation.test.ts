import { afterEach, describe, expect, it, vi } from "vitest";

import { startMainIdleMemoryReclamation } from "./mainIdleMemoryReclamation";

const MB = 1024 * 1024;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("startMainIdleMemoryReclamation", () => {
  it("reclaims after background settle and trims caches on cooldown", () => {
    vi.useFakeTimers();
    let nowMs = 0;
    const collect = vi.fn();
    const clearCaches = vi.fn();
    const controller = startMainIdleMemoryReclamation({
      collect,
      clearCaches,
      now: () => nowMs,
      readMemory: () => ({ heapTotal: 120 * MB, heapUsed: 80 * MB }),
      backgroundSettleDelayMs: 30_000,
      minCooldownMs: 60_000,
      minCacheTrimCooldownMs: 300_000,
      periodicCheckMs: 60_000,
    });

    try {
      controller.notifyBackgrounded();
      nowMs += 29_000;
      vi.advanceTimersByTime(29_000);
      expect(collect).not.toHaveBeenCalled();

      nowMs += 1_000;
      vi.advanceTimersByTime(1_000);
      expect(collect).toHaveBeenCalledTimes(1);
      expect(clearCaches).toHaveBeenCalledTimes(1);

      // Returning to foreground cancels pending background reclamation.
      controller.notifyForegrounded();
      controller.notifyBackgrounded();
      controller.notifyForegrounded();
      nowMs += 120_000;
      vi.advanceTimersByTime(120_000);
      expect(collect).toHaveBeenCalledTimes(1);
    } finally {
      controller.dispose();
    }
  });
});
