import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "vitest-browser-react";

import { useNowMs } from "./useNowMs";

const INTERVAL_MS = 50;

describe("useNowMs", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("stops with a hidden page unless something outside it shows the time", async () => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    const paused = await renderHook(() => useNowMs(true, INTERVAL_MS));
    const ticking = await renderHook(() => useNowMs(true, INTERVAL_MS, { whileHidden: true }));
    const pausedAt = paused.result.current;
    const startedAt = ticking.result.current;
    await vi.waitFor(() =>
      expect(ticking.result.current).toBeGreaterThanOrEqual(startedAt + INTERVAL_MS * 2),
    );
    expect(paused.result.current).toBe(pausedAt);
    await paused.unmount();
    await ticking.unmount();
  });
});
