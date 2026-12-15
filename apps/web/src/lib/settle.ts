// FILE: settle.ts
// Purpose: Run a task and always run a settle step afterwards, outside components and hooks.
// Layer: Client utility
// Exports: settleAfter, settleAttempt, runThenSettle
//
// React Compiler cannot lower try/finally, so a component or hook that uses one loses
// automatic memoization entirely. Components call these module-level helpers instead.

/** Awaits `task`, then runs `settle` however it ended. A rejection still propagates. */
export async function settleAfter(task: () => Promise<unknown>, settle: () => void): Promise<void> {
  try {
    await task();
  } finally {
    settle();
  }
}

/**
 * Awaits `task`; a rejection goes to `onError`, whose value is returned instead. `settle`
 * (when given) runs however it ended.
 */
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

/** Synchronous `settleAfter`: runs `run`, then `settle` even if `run` throws. */
export function runThenSettle(run: () => void, settle: () => void): void {
  try {
    run();
  } finally {
    settle();
  }
}
