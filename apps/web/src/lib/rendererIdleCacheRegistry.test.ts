import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { deferred } from "./pullRequestReactQuery.testUtils";

import {
  registerIdleCacheReclaimer,
  registerIdleQueryReclaimer,
  resetIdleCacheRegistryForTests,
  runIdleCacheReclaimers,
} from "./rendererIdleCacheRegistry";

afterEach(() => {
  resetIdleCacheRegistryForTests();
  vi.restoreAllMocks();
});

describe("rendererIdleCacheRegistry", () => {
  it("preserves in-flight loads and disabled subscribers during idle cleanup", async () => {
    const client = new QueryClient();
    const off = registerIdleQueryReclaimer(client);
    const pending = deferred<string>();
    const observer = new QueryObserver(client, { queryKey: ["observed"], enabled: false });
    const unsubscribe = observer.subscribe(() => {});
    try {
      const request = client.fetchQuery({ queryKey: ["pending"], queryFn: () => pending.promise });
      await client.invalidateQueries({ queryKey: ["observed"] });
      client.setQueryData(["stale"], true);
      await client.invalidateQueries({ queryKey: ["stale"] });
      runIdleCacheReclaimers({ force: true });
      pending.resolve("complete");
      await expect(request).resolves.toBe("complete");
      expect(client.getQueryState(["observed"])).toBeDefined();
      expect(client.getQueryState(["stale"])).toBeUndefined();
    } finally {
      off();
      unsubscribe();
      client.clear();
    }
  });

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
