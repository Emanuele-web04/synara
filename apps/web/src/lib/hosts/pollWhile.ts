/** The next poll is scheduled only after the previous settles so a slow link never stacks; poll failures are ignored. */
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
