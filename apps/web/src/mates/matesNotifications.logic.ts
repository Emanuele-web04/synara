import type { Mate, OrchestrationLatestTurn, ThreadId, TurnId } from "@synara/contracts";

import {
  mateById,
  mateByThreadId,
  OPEN_TASK_STATES,
  taskEntryForThread,
  type MatesData,
} from "./matesState.logic";

export function matesPageSearch(mate: Pick<Mate, "id" | "kind">): { readonly mate?: string } {
  return mate.kind === "main" ? {} : { mate: mate.id };
}

export function matesPageForThread(
  data: MatesData,
  threadId: string,
): { readonly mate?: string; readonly task?: string } | null {
  const mate = mateByThreadId(data, threadId);
  if (mate) return matesPageSearch(mate);
  const owner = mateForTaskThread(data, threadId);
  return owner ? { ...matesPageSearch(owner), task: threadId } : null;
}

export function mateForTaskThread(data: MatesData, threadId: string): Mate | null {
  return mateById(data, taskEntryForThread(data, threadId)?.mateId);
}

export function isMateOnScreen(
  mate: Pick<Mate, "threadId">,
  pageThreadIds: readonly string[],
): boolean {
  return pageThreadIds.includes(mate.threadId);
}

export function turnStartedOpenWork(
  data: MatesData,
  mate: Pick<Mate, "id">,
  turnId: TurnId,
): boolean {
  return (
    data.delegations.some(
      (delegation) =>
        delegation.fromMateId === mate.id &&
        delegation.settledAt === null &&
        (delegation.fromTurnId === undefined || delegation.fromTurnId === turnId),
    ) ||
    data.tasks.some(
      (entry) =>
        entry.mateId === mate.id &&
        OPEN_TASK_STATES.has(entry.task.state) &&
        (entry.task.delegationTurnId === undefined || entry.task.delegationTurnId === turnId),
    )
  );
}

export type MateCompletionNotice =
  | { readonly kind: "thread" }
  | { readonly kind: "quiet" }
  | { readonly kind: "mate"; readonly mate: Mate };

export function mateCompletionNotice(
  data: MatesData,
  threadId: string,
  turnId: TurnId,
): MateCompletionNotice {
  const mate = mateByThreadId(data, threadId);
  if (mate)
    return turnStartedOpenWork(data, mate, turnId) ? { kind: "quiet" } : { kind: "mate", mate };
  return mateForTaskThread(data, threadId) ? { kind: "quiet" } : { kind: "thread" };
}

export function matesNewlyWaiting(
  previous: ReadonlyMap<string, Mate["status"]>,
  mates: readonly Mate[],
): readonly Mate[] {
  return mates.filter((mate) => {
    const before = previous.get(mate.id);
    return mate.status === "waiting" && before !== undefined && before !== "waiting";
  });
}

export function matesSpokeWithoutTurn(
  previous: ReadonlyMap<string, string | null>,
  mates: readonly Mate[],
  latestTurnOf: (
    threadId: ThreadId,
  ) => Pick<OrchestrationLatestTurn, "state" | "requestedAt" | "completedAt"> | null | undefined,
): readonly Mate[] {
  return mates.filter((mate) => {
    if (!previous.has(mate.id)) return false;
    const before = previous.get(mate.id) ?? null;
    const spokeAt = mate.lastSpokeAt ?? null;
    if (spokeAt === null || (before !== null && Date.parse(spokeAt) <= Date.parse(before))) {
      return false;
    }
    const turn = latestTurnOf(mate.threadId);
    if (!turn || turn.state === "running") return false;
    return Date.parse(spokeAt) > Date.parse(turn.completedAt ?? turn.requestedAt);
  });
}

export type MateWaitReason =
  | { readonly kind: "start"; readonly brief: string }
  | { readonly kind: "approval" }
  | { readonly kind: "question" }
  | { readonly kind: "task"; readonly title: string; readonly threadId: ThreadId | null }
  | { readonly kind: "unknown" };

export function mateWaitReason(
  data: MatesData,
  mate: Pick<Mate, "id">,
  shell:
    | { readonly hasPendingApprovals?: boolean; readonly hasPendingUserInput?: boolean }
    | undefined,
): MateWaitReason {
  const start = data.delegations.find(
    (delegation) => delegation.toMateId === mate.id && delegation.state === "awaiting-start",
  );
  if (start) return { kind: "start", brief: start.brief };
  if (shell?.hasPendingApprovals) return { kind: "approval" };
  if (shell?.hasPendingUserInput) return { kind: "question" };
  const task = data.tasks.find(
    (entry) => entry.mateId === mate.id && entry.task.state === "waiting",
  );
  if (task) return { kind: "task", title: task.task.title, threadId: task.task.workerThreadId };
  return { kind: "unknown" };
}
