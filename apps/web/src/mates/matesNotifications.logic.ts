// FILE: matesNotifications.logic.ts
// Purpose: How mate chats ride Synara's thread notifications (SynMate, Beta): a mate's chat and its
//          tasks' threads notify as the mate and open on the Mates page; a mate's finished turn
//          notifies only once the work it handed out or started has settled, so the hand-off
//          stays quiet and its report or recap notifies; a mate that starts waiting on the user
//          notifies once, named by what it waits for (a Start, an approval, a question, a task).
//          The mate's status is the signal for that: its chat's requests are not loaded unless
//          its chat is open.
// Layer: Web domain logic (no React, no I/O)
// Exports: matesPageSearch, matesPageForThread, isMateOnScreen, mateHasOpenWork,
//          matesNewlyWaiting, mateWaitReason, MateWaitReason

import type { Mate, ThreadId } from "@synara/contracts";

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
  const owner = mateById(data, taskEntryForThread(data, threadId)?.mateId);
  return owner ? { ...matesPageSearch(owner), task: threadId } : null;
}

/**
 * Whether the Mates page shows `mate`'s chat. `pageMate` is the page's `?mate` ("" without one,
 * SynMate's chat), or null when another page is open.
 */
export function isMateOnScreen(mate: Pick<Mate, "id" | "kind">, pageMate: string | null): boolean {
  if (pageMate === null) return false;
  return pageMate === "" ? mate.kind === "main" : pageMate === mate.id;
}

/** `mate` still has work out: a hand-off it sent that has not settled, or an unfinished task. */
export function mateHasOpenWork(data: MatesData, mate: Pick<Mate, "id">): boolean {
  return (
    data.delegations.some(
      (delegation) => delegation.fromMateId === mate.id && delegation.settledAt === null,
    ) ||
    data.tasks.some((entry) => entry.mateId === mate.id && OPEN_TASK_STATES.has(entry.task.state))
  );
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
