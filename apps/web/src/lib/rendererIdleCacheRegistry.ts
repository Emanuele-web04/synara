import type { QueryClient } from "@tanstack/react-query";

const reclaimers = new Set<() => void>();
const HIDDEN_RECLAIM_DELAY_MS = 30_000;
const MIN_RECLAIM_INTERVAL_MS = 15_000;

let lastReclaimAtMs = Number.NEGATIVE_INFINITY;
let hiddenTimer: ReturnType<typeof setTimeout> | null = null;
let visibilityAttached = false;

export function registerIdleCacheReclaimer(reclaimer: () => void): () => void {
  reclaimers.add(reclaimer);
  ensureVisibilityListener();
  return () => {
    reclaimers.delete(reclaimer);
  };
}

export function registerIdleQueryReclaimer(client: QueryClient): () => void {
  return registerIdleCacheReclaimer(() => {
    // Removing an unobserved prefetch cancels its promise, even while a route is waiting for it.
    client.removeQueries({
      stale: true,
      fetchStatus: "idle",
      predicate: (query) => query.getObserversCount() === 0,
    });
  });
}

export function runIdleCacheReclaimers(options?: { readonly force?: boolean }): number {
  const now = Date.now();
  if (!options?.force && now - lastReclaimAtMs < MIN_RECLAIM_INTERVAL_MS) {
    return 0;
  }
  lastReclaimAtMs = now;
  let ran = 0;
  for (const reclaimer of reclaimers) {
    try {
      reclaimer();
      ran += 1;
    } catch {
      // One cache reclaimer failing must not skip other reclaimers.
    }
  }
  return ran;
}

export function resetIdleCacheRegistryForTests(): void {
  lastReclaimAtMs = Number.NEGATIVE_INFINITY;
  if (hiddenTimer !== null) {
    clearTimeout(hiddenTimer);
    hiddenTimer = null;
  }
}

function ensureVisibilityListener(): void {
  if (visibilityAttached || typeof document === "undefined") {
    return;
  }
  visibilityAttached = true;
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") {
      if (hiddenTimer !== null) clearTimeout(hiddenTimer);
      hiddenTimer = setTimeout(() => {
        hiddenTimer = null;
        if (document.visibilityState === "hidden") {
          runIdleCacheReclaimers();
        }
      }, HIDDEN_RECLAIM_DELAY_MS);
    } else if (hiddenTimer !== null) {
      clearTimeout(hiddenTimer);
      hiddenTimer = null;
    }
  });
}
