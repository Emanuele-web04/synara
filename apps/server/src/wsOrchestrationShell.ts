import type { OrchestrationShellSnapshot, OrchestrationThreadShell } from "@synara/contracts";

/** The active thread detail carries the saved request needed to resume a launch. */
export function toWireThreadShell(thread: OrchestrationThreadShell): OrchestrationThreadShell {
  if (!thread.parallelRun?.request) return thread;
  const { request: _request, ...parallelRun } = thread.parallelRun;
  return { ...thread, parallelRun };
}

export function toWireShellSnapshot(
  snapshot: OrchestrationShellSnapshot,
): OrchestrationShellSnapshot {
  return { ...snapshot, threads: snapshot.threads.map(toWireThreadShell) };
}
