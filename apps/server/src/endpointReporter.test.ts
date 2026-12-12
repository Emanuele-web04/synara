import { afterEach, describe, expect, it, vi } from "vitest";

import { startEndpointReporter } from "./endpointReporter";

describe("startEndpointReporter", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([false, true])(
    "coalesces network changes during a report (stop=%s)",
    async (stopEarly) => {
      vi.useFakeTimers();
      const active = Promise.withResolvers<void>();
      let network = "a";
      const report = vi.fn(async () => {}).mockReturnValueOnce(active.promise);
      const stop = startEndpointReporter({ report, fingerprint: () => network, intervalMs: 100 });
      network = "b";
      await vi.advanceTimersByTimeAsync(100);
      network = "c";
      await vi.advanceTimersByTimeAsync(100);
      expect(report).toHaveBeenCalledTimes(1);
      if (stopEarly) stop();
      active.resolve();
      await vi.advanceTimersByTimeAsync(100);
      expect(report).toHaveBeenCalledTimes(stopEarly ? 1 : 2);
      if (!stopEarly) stop();
    },
  );

  it.each([false, true])(
    "only queues a follow-up during a slow retry for a network change (%s)",
    async (changed) => {
      vi.useFakeTimers();
      const retry = Promise.withResolvers<void>();
      let network = "a";
      const report = vi
        .fn(async () => {})
        .mockRejectedValueOnce(new Error("offline"))
        .mockReturnValueOnce(retry.promise);
      const stop = startEndpointReporter({ report, fingerprint: () => network, intervalMs: 100 });
      await vi.advanceTimersByTimeAsync(100);
      expect(report).toHaveBeenCalledTimes(2);
      if (changed) network = "b";
      await vi.advanceTimersByTimeAsync(300);
      expect(report).toHaveBeenCalledTimes(2);
      retry.resolve();
      await vi.advanceTimersByTimeAsync(100);
      expect(report).toHaveBeenCalledTimes(changed ? 3 : 2);
      stop();
    },
  );

  it("reports on startup and on network changes only", async () => {
    let tick: (() => void) | undefined;
    let fingerprint = "a";
    const report = vi.fn(async () => {});
    const stop = startEndpointReporter({
      report,
      fingerprint: () => fingerprint,
      setIntervalFn: ((callback: () => void) => {
        tick = callback;
        return { unref() {} };
      }) as unknown as typeof setInterval,
      clearIntervalFn: vi.fn() as unknown as typeof clearInterval,
    });
    await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(1));
    tick?.();
    await Promise.resolve();
    expect(report).toHaveBeenCalledTimes(1);
    fingerprint = "b";
    tick?.();
    await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(2));
    stop();
  });
});

it("retries a failed report without a network change and stops after teardown", async () => {
  let tick: (() => void) | undefined;
  const report = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(undefined);
  const stop = startEndpointReporter({
    report,
    fingerprint: () => "same-network",
    setIntervalFn: ((callback: () => void) => {
      tick = callback;
      return { unref() {} };
    }) as unknown as typeof setInterval,
    clearIntervalFn: vi.fn() as unknown as typeof clearInterval,
  });
  await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(1));
  tick?.();
  await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(2));
  stop();
  tick?.();
  await Promise.resolve();
  expect(report).toHaveBeenCalledTimes(2);
});
