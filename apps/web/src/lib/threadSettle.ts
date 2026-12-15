import type { NativeApi, ThreadId } from "@synara/contracts";

import { newCommandId } from "./utils";

type ThreadCommandDispatcher = Pick<NativeApi["orchestration"], "dispatchCommand">;

export interface OptimisticSettledMutation {
  readonly desiredSettled: boolean;
  readonly commandSequence: number | null;
  /** Prevents Done -> Undo from treating the pre-Done snapshot as acknowledgement of Undo. */
  readonly observedDifferentState: boolean;
}

export function createOptimisticSettledMutation(input: {
  desiredSettled: boolean;
  serverSettledAtDispatch: boolean;
}): OptimisticSettledMutation {
  return {
    desiredSettled: input.desiredSettled,
    commandSequence: null,
    observedDifferentState: input.serverSettledAtDispatch !== input.desiredSettled,
  };
}

export function recordOptimisticSettledMutationSequence(
  mutation: OptimisticSettledMutation,
  commandSequence: number,
): OptimisticSettledMutation {
  if (mutation.commandSequence === commandSequence) return mutation;
  return { ...mutation, commandSequence };
}

export function reconcileOptimisticSettledMutation(
  mutation: OptimisticSettledMutation,
  serverSettled: boolean,
  projectionSequence: number = 0,
): { acknowledged: boolean; mutation: OptimisticSettledMutation } {
  // Reconnect replay can batch Done -> Undo into one update; the durable sequence proves the latest command was projected.
  if (mutation.commandSequence !== null && projectionSequence >= mutation.commandSequence) {
    return { acknowledged: true, mutation };
  }
  if (serverSettled === mutation.desiredSettled) {
    return { acknowledged: mutation.observedDifferentState, mutation };
  }
  if (mutation.observedDifferentState) {
    return { acknowledged: false, mutation };
  }
  return {
    acknowledged: false,
    mutation: { ...mutation, observedDifferentState: true },
  };
}

export async function setThreadSettledFromClient(
  api: ThreadCommandDispatcher,
  threadId: ThreadId,
  isSettled: boolean,
): Promise<number> {
  const result = await api.dispatchCommand({
    type: "thread.meta.update",
    commandId: newCommandId(),
    threadId,
    isSettled,
  });
  return result.sequence;
}
