import { afterEach, describe, expect, it, vi } from "vitest";

import {
  registerIdleCacheReclaimer,
  resetIdleCacheRegistryForTests,
  runIdleCacheReclaimers,
} from "./rendererIdleCacheRegistry";

afterEach(() => {
  resetIdleCacheRegistryForTests();
  vi.restoreAllMocks();
});

describe("rendererIdleCacheRegistry", () => {
  it("runs registered reclaimers, isolates failures, and respects unregister", () => {
    const first = vi.fn();
    const failing = vi.fn(() => {
      throw new Error("boom");
    });
    const second = vi.fn();

    const offFirst = registerIdleCacheReclaimer(first);
    const offFailing = registerIdleCacheReclaimer(failing);
    const offSecond = registerIdleCacheReclaimer(second);

    try {
      expect(runIdleCacheReclaimers({ force: true })).toBe(2);
      expect(first).toHaveBeenCalledTimes(1);
      expect(failing).toHaveBeenCalledTimes(1);
      expect(second).toHaveBeenCalledTimes(1);

      // Cooldown suppresses immediate repeat unless forced.
      expect(runIdleCacheReclaimers()).toBe(0);

      offFirst();
      offFailing();
      expect(runIdleCacheReclaimers({ force: true })).toBe(1);
      expect(first).toHaveBeenCalledTimes(1);
      expect(second).toHaveBeenCalledTimes(2);
    } finally {
      offFirst();
      offFailing();
      offSecond();
    }
  });
});
