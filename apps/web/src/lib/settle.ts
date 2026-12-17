export async function settleAfter<T>(task: () => Promise<T>, settle: () => void): Promise<T> {
  try {
    return await task();
  } finally {
    settle();
  }
}

export async function settleAttempt<T, F>(
  task: () => Promise<T>,
  onError: (error: unknown) => F,
  settle?: () => void,
): Promise<T | F> {
  try {
    return await task();
  } catch (error) {
    return onError(error);
  } finally {
    settle?.();
  }
}

export function runThenSettle(run: () => void, settle: () => void): void {
  try {
    run();
  } finally {
    settle();
  }
}
