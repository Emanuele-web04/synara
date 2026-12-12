import { CommandId, ThreadId, type ClientOrchestrationCommand } from "@synara/contracts";

type AttemptCommandPhase = "create" | "attach" | "start";

export const parallelRunAttemptThreadId = (runId: string, index: number) =>
  ThreadId.makeUnsafe(`parallel-${runId}-${index}`);

export const parallelRunAttemptCommandId = (
  runId: string,
  phase: AttemptCommandPhase,
  index: number,
) => CommandId.makeUnsafe(`parallel:${runId}:${phase}:${index}`);

export const PARALLEL_RUNS_UNAVAILABLE_MESSAGE = "Parallel runs are not available on this server.";

/**
 * Parallel runs have no runtime in this build, so clients may neither record an
 * attempt on a new thread nor keep one. The runtime slice replaces this with the
 * full server-owned identity guard.
 */
export function isUnavailableParallelRunCommand(command: ClientOrchestrationCommand): boolean {
  return (
    command.type === "thread.parallel-run.keep" ||
    (command.type === "thread.create" && command.parallelRun !== undefined)
  );
}
