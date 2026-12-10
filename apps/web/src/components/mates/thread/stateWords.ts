// FILE: stateWords.ts
// Purpose: One state vocabulary for every card in a mate's thread (the task, the hand-off, the
//          report): Working, Waiting for you, Finished or Done, Failed, Stopped (plus Queued and Starting
//          for a task, and Waiting for your Start for a hand-off; the words are the mates
//          catalog's delegation_* and task_* keys), each with its chip tone; and a queued task's
//          reason in the user's words (the server's known reasons, else "Queued"); what a task
//          card shows for its state (TaskPhase) and its step counts ("Step 1 of 1",
//          "1 of 1 step", "14 steps").
// Layer: SynMate thread UI (pure)
// Exports: delegationStateKey, delegationTone, taskStateKey, taskTone, queueReasonKey,
//          TaskPhase, taskPhase, Words, taskStepWords, liveStepWords

import type { MateDelegationState, HubWorkState } from "@synara/contracts";

import type { Tone } from "../kit/controls";

const DELEGATION_KEY: Record<MateDelegationState, string> = {
  "awaiting-start": "mates:delegation_awaiting-start",
  sent: "mates:delegation_sent",
  working: "mates:delegation_working",
  waiting: "mates:delegation_waiting",
  completed: "mates:delegation_completed",
  failed: "mates:delegation_failed",
  cancelled: "mates:delegation_cancelled",
};

/** The i18n key of a hand-off's state. */
export function delegationStateKey(state: MateDelegationState): string {
  return DELEGATION_KEY[state];
}

/** A delegation's tone: amber while it waits for the user, then working, done, failed. */
export function delegationTone(state: MateDelegationState): Tone {
  switch (state) {
    case "awaiting-start":
    case "waiting":
      return "attention";
    case "sent":
    case "working":
      return "active";
    case "failed":
      return "bad";
    case "completed":
    case "cancelled":
      return "muted";
  }
}

const TASK_KEY: Record<HubWorkState, string> = {
  queued: "mates:task_queued",
  starting: "mates:task_starting",
  working: "mates:task_working",
  waiting: "mates:task_waiting",
  idle: "mates:task_idle",
  completed: "mates:task_completed",
  failed: "mates:task_failed",
  cancelled: "mates:task_cancelled",
};

/** The i18n key of a task's state. */
export function taskStateKey(state: HubWorkState): string {
  return TASK_KEY[state];
}

export function taskTone(state: HubWorkState): Tone {
  switch (state) {
    case "starting":
    case "working":
      return "active";
    case "waiting":
      return "attention";
    case "completed":
      return "good";
    case "failed":
      return "bad";
    case "queued":
    case "idle":
    case "cancelled":
      return "muted";
  }
}

/** What a task card shows for its state, from the same state as its chip: the live line while
 * it runs, the request it waits on, why it is queued, or (once it ended) its plan and summary. */
export type TaskPhase = "live" | "waiting" | "queued" | "ended";

export function taskPhase(state: HubWorkState): TaskPhase {
  switch (state) {
    case "starting":
    case "working":
      return "live";
    case "waiting":
      return "waiting";
    case "queued":
      return "queued";
    case "idle":
    case "completed":
    case "failed":
    case "cancelled":
      return "ended";
  }
}

/** A message key and its values. */
export interface Words {
  readonly key: string;
  readonly values: Readonly<Record<string, number>>;
}

/**
 * A task card's step count: where an open task is in its plan ("Step 2 of 3", the step under
 * way, else the next one, else the last), and how much of it an ended task did ("1 of 1
 * step", "2 of 3 steps"); null without a plan.
 */
export function taskStepWords(
  state: HubWorkState,
  steps: readonly { readonly status: "pending" | "inProgress" | "completed" }[],
): Words | null {
  const total = steps.length;
  if (total === 0) return null;
  if (taskPhase(state) === "ended") {
    const done = steps.filter((step) => step.status === "completed").length;
    return { key: "mates:taskStepsDone", values: { done, count: total } };
  }
  const running = steps.findIndex((step) => step.status === "inProgress");
  const next = running === -1 ? steps.findIndex((step) => step.status !== "completed") : running;
  return { key: "mates:taskStepOf", values: { current: next === -1 ? total : next + 1, total } };
}

/** "14 steps": how many tool steps a running task took so far. */
export function liveStepWords(count: number): Words {
  return { key: "mates:liveSteps", values: { count } };
}

/** The reasons the server queues a task with (hubWorkService), in the user's words. */
const QUEUE_REASON_KEY: Readonly<Record<string, string>> = {
  "Resume this hub before starting work": "mates:queue_resumeMate",
  "Link this repository before starting": "mates:queue_linkProject",
  "Waiting for an available worker slot": "mates:queue_waitingSlot",
};

/** Why a task waits, as an i18n key: a known server reason, else plain "Queued" (an unknown
 * server string never shows raw). */
export function queueReasonKey(reason: string | null): string {
  return (reason ? QUEUE_REASON_KEY[reason.trim()] : undefined) ?? TASK_KEY.queued;
}
