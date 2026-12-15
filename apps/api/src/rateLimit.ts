export type RateLimiter = {
  tryConsume(key: string): boolean;
};

function liveHits(timestamps: number[] | undefined, cutoff: number): number[] {
  if (!timestamps) return [];
  return timestamps.filter((at) => at > cutoff);
}

/** The old whole-map sweep made each request O(map size) when an attacker minted unique keys; now each request examines at most this many. */
const PRUNE_BATCH = 8;

/** Process-local on purpose: it stops one instance becoming a free amplifier against WorkOS, not a fleet-wide quota. */
export function createRateLimiter(options: {
  limit: number;
  windowMs: number;
  now?: () => number;
  pruneThreshold?: number;
}): RateLimiter {
  const { limit, windowMs } = options;
  const now = options.now ?? Date.now;
  const pruneThreshold = options.pruneThreshold ?? 1024;
  const hits = new Map<string, number[]>();

  let pruneCursor: Iterator<[string, number[]]> | undefined;

  function pruneSome(cutoff: number): void {
    if (hits.size <= pruneThreshold) {
      pruneCursor = undefined;
      return;
    }
    pruneCursor ??= hits.entries();
    for (let step = 0; step < PRUNE_BATCH; step += 1) {
      const next = pruneCursor.next();
      if (next.done) {
        pruneCursor = undefined;
        return;
      }
      const [existingKey, timestamps] = next.value;
      const live = liveHits(timestamps, cutoff);
      if (live.length === 0) hits.delete(existingKey);
      else if (live.length !== timestamps.length) hits.set(existingKey, live);
    }
  }

  return {
    tryConsume(key) {
      const currentTime = now();
      const cutoff = currentTime - windowMs;

      pruneSome(cutoff);

      const recent = liveHits(hits.get(key), cutoff);
      if (recent.length >= limit) {
        hits.set(key, recent);
        return false;
      }
      recent.push(currentTime);
      hits.set(key, recent);
      return true;
    },
  };
}
