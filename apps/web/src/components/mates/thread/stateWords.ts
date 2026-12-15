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

export function delegationStateKey(state: MateDelegationState): string {
  return DELEGATION_KEY[state];
}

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

export interface Words {
  readonly key: string;
  readonly values: Readonly<Record<string, number>>;
}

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

export function liveStepWords(count: number): Words {
  return { key: "mates:liveSteps", values: { count } };
}

const QUEUE_REASON_KEY: Readonly<Record<string, string>> = {
  "Resume this hub before starting work": "mates:queue_resumeMate",
  "Link this repository before starting": "mates:queue_linkProject",
  "Waiting for an available worker slot": "mates:queue_waitingSlot",
};

export function queueReasonKey(reason: string | null): string {
  return (reason ? QUEUE_REASON_KEY[reason.trim()] : undefined) ?? TASK_KEY.queued;
}
