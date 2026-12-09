import { CommandId, MessageId, ThreadId, type ClientOrchestrationCommand } from "@synara/contracts";

type AttemptCommandPhase = "create" | "attach" | "start";

const attemptCommandId = /^parallel:[^:]+:(?:create|attach|start):[0-2]$/u;
const attemptPromptId = /^parallel:[^:]+:prompt:[0-2]$/u;
const attemptThreadId = /^parallel-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}-[0-2]$/u;

export const parallelRunAttemptThreadId = (runId: string, index: number) =>
  ThreadId.makeUnsafe(`parallel-${runId}-${index}`);

export const parallelRunAttemptCommandId = (
  runId: string,
  phase: AttemptCommandPhase,
  index: number,
) => CommandId.makeUnsafe(`parallel:${runId}:${phase}:${index}`);

export const parallelRunAttemptPromptId = (runId: string, index: number) =>
  MessageId.makeUnsafe(`parallel:${runId}:prompt:${index}`);

export function isServerOwnedParallelRunCommand(command: ClientOrchestrationCommand): boolean {
  if (attemptCommandId.test(command.commandId)) return true;

  switch (command.type) {
    case "thread.create":
      return command.parallelRun !== undefined || attemptThreadId.test(command.threadId);
    case "thread.fork.create":
    case "thread.handoff.create":
      return attemptThreadId.test(command.threadId);
    case "thread.turn.start":
      return attemptPromptId.test(command.message.messageId);
    default:
      return false;
  }
}
