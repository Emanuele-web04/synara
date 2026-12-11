// FILE: pollWhile.ts
// Purpose: Poll for progress while a long request runs, one poll at a time.
// Layer: Web host feature logic
// Exports: pollWhile

/**
 * Await `task`, calling `poll` every `intervalMs` until it settles or `signal` aborts. The next
 * poll is scheduled only after the previous one settles, so a slow link never stacks requests.
 * Poll failures are ignored: progress is advisory and the task reports the real outcome.
 */
export async function pollWhile<T>(
  task: Promise<T>,
  poll: () => Promise<unknown>,
  intervalMs: number,
  signal?: AbortSignal,
): Promise<T> {
  let done = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const schedule = () => {
    if (done || signal?.aborted) return;
    timer = setTimeout(() => {
      if (done || signal?.aborted) return;
      void poll()
        .catch(() => {})
        .finally(schedule);
    }, intervalMs);
  };
  schedule();
  try {
    return await task;
  } finally {
    done = true;
    clearTimeout(timer);
  }
}
