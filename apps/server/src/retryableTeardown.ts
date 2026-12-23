type Cleanup = () => void | Promise<void>;

/** Concurrent callers share one pass; after a failed pass, the next call reruns only the cleanups that failed. */
export function makeRetryableTeardown(
  cleanups: Cleanup[],
  ready: Promise<void>,
): () => Promise<void> {
  let running: Promise<void> | undefined;
  return () =>
    (running ??= (async () => {
      await ready;
      const batch = cleanups.splice(0);
      const results = await Promise.allSettled(
        batch.map((cleanup) => Promise.resolve().then(cleanup)),
      );
      const failures = results.flatMap((result, index) =>
        result.status === "rejected" ? [{ cleanup: batch[index]!, reason: result.reason }] : [],
      );
      if (failures.length === 0) return;
      cleanups.unshift(...failures.map((failure) => failure.cleanup));
      throw failures[0]!.reason;
    })().catch((error: unknown) => {
      running = undefined;
      throw error;
    }));
}
