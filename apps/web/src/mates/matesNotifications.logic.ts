// FILE: matesNotifications.logic.ts
// Purpose: How mate chats ride Synara's thread notifications (SynMate, Beta): a mate's chat and its
//          tasks' threads notify as the mate and open on the Mates page; a task's own finish never
//          notifies (its mate speaks for it); a mate's finished turn that handed work out or
//          started a task stays quiet until that work settles, so the hand-off stays quiet and its
//          report or recap notifies; a mate that starts waiting on the user notifies once, named
//          by what it waits for (a Start, an approval, a question, a task). The mate's status is
//          the signal for that: its chat's requests are not loaded unless its chat is open. A
//          message no turn wrote (Synara's recap after the mate stayed silent) notifies through
//          the mate's `lastSpokeAt` moving past its chat's last turn.
// Layer: Web domain logic (no React, no I/O)
// Exports: matesPageSearch, matesPageForThread, mateForTaskThread, isMateOnScreen,
//          turnStartedOpenWork, mateCompletionNotice, MateCompletionNotice, matesNewlyWaiting,
//          matesSpokeWithoutTurn, mateWaitReason, MateWaitReason

import type { Mate, OrchestrationLatestTurn, ThreadId, TurnId } from "@synara/contracts";

import {
  mateById,
  mateByThreadId,
  OPEN_TASK_STATES,
  taskEntryForThread,
  type MatesData,
} from "./matesState.logic";

/** The Mates page's search for `mate`'s chat (SynMate's is the page without `?mate`). */
export function matesPageSearch(mate: Pick<Mate, "id" | "kind">): { readonly mate?: string } {
  return mate.kind === "main" ? {} : { mate: mate.id };
}

/**
 * Where a notification about `threadId` opens when a mate owns it: the mate's chat for its own
 * thread, the mate's chat with the task pane for one of its tasks' threads; null otherwise.
 */
export function matesPageForThread(
  data: MatesData,
  threadId: string,
): { readonly mate?: string; readonly task?: string } | null {
  const mate = mateByThreadId(data, threadId);
  if (mate) return matesPageSearch(mate);
  const owner = mateForTaskThread(data, threadId);
  return owner ? { ...matesPageSearch(owner), task: threadId } : null;
}

/** The mate whose task runs in `threadId`, or null when it is no mate's task thread. */
export function mateForTaskThread(data: MatesData, threadId: string): Mate | null {
  return mateById(data, taskEntryForThread(data, threadId)?.mateId);
}

/**
 * Whether the Mates page shows `mate`'s chat. `pageThreadIds` are the page's threads on screen
 * (`matesPageThreadIds`: the chat it shows, which is SynMate's for a `?mate` that names no mate,
 * then the open task), empty when another page is open.
 */
export function isMateOnScreen(
  mate: Pick<Mate, "threadId">,
  pageThreadIds: readonly string[],
): boolean {
  return pageThreadIds.includes(mate.threadId);
}

/**
 * Whether `mate`'s turn `turnId` handed out work or started a task that is still open, so its
 * finish stays quiet until that work's report or recap. Other open work does not hold it: the
 * recap of one task, or a plain answer, notifies while an unrelated task runs. Work whose
 * starting turn the host does not send (an older host) holds every turn, as before.
 */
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

/**
 * How a finished turn in `threadId` notifies, as far as Mates is concerned: `thread` when no mate
 * owns the thread (the generic notification); `quiet` for a mate's task (its mate speaks for it)
 * and for a mate's turn that started work still open; `mate` for any other turn in a mate's chat,
 * which notifies as the mate.
 */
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

/**
 * Mates that began waiting on the user since `previous` (each mate's last status). A mate not in
 * `previous` is new to this window (a first snapshot after launch) and does not count.
 */
export function matesNewlyWaiting(
  previous: ReadonlyMap<string, Mate["status"]>,
  mates: readonly Mate[],
): readonly Mate[] {
  return mates.filter((mate) => {
    const before = previous.get(mate.id);
    return mate.status === "waiting" && before !== undefined && before !== "waiting";
  });
}

/**
 * Mates that spoke with no turn behind it since `previous` (their `lastSpokeAt` then): Synara's
 * own recap after the mate's recap turns stayed silent. A turn's reply is written before that
 * turn completes and notifies through the completion, so only a `lastSpokeAt` later than the
 * chat's last turn (none running) counts. Mates first seen now, or whose chat's turn is
 * unknown, never do.
 */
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

/** What a waiting mate waits for, from the hand-offs, its chat's shell and its tasks. */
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
