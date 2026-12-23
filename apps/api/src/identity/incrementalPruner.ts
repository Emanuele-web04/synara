/** Each prune examines at most this many entries for expiry; no timer, so nothing keeps the process alive. */
const PRUNE_BATCH = 8;

export function createIncrementalPruner<Entry>(
  cache: Map<string, Entry>,
  isExpired: (entry: Entry, now: number) => boolean,
): { prune(now: number): void; reset(): void } {
  let cursor: Iterator<[string, Entry]> | undefined;
  return {
    prune(now) {
      cursor ??= cache.entries();
      for (let step = 0; step < PRUNE_BATCH; step += 1) {
        const next = cursor.next();
        if (next.done) {
          cursor = undefined;
          return;
        }
        const [key, entry] = next.value;
        if (isExpired(entry, now)) cache.delete(key);
      }
    },
    reset() {
      cursor = undefined;
    },
  };
}
