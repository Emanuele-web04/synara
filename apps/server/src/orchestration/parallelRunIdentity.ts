import { CommandId, ThreadId } from "@synara/contracts";

type AttemptCommandPhase = "create" | "attach" | "start";

export const parallelRunAttemptThreadId = (runId: string, index: number) =>
  ThreadId.makeUnsafe(`parallel-${runId}-${index}`);

export const parallelRunAttemptCommandId = (
  runId: string,
  phase: AttemptCommandPhase,
  index: number,
) => CommandId.makeUnsafe(`parallel:${runId}:${phase}:${index}`);
