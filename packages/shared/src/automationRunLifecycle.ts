// `claimed` is never written: claiming inserts `pending` with a lease, so it keeps pending's outgoing edges to stay settleable.

import type { AutomationRunStatus } from "@synara/contracts";

export const ACTIVE_AUTOMATION_RUN_STATUSES = [
  "pending",
  "claimed",
  "running",
  "waiting-for-approval",
] as const satisfies ReadonlyArray<AutomationRunStatus>;

export type ActiveAutomationRunStatus = (typeof ACTIVE_AUTOMATION_RUN_STATUSES)[number];

export const TERMINAL_AUTOMATION_RUN_STATUSES = [
  "succeeded",
  "failed",
  "cancelled",
  "interrupted",
  "skipped",
] as const satisfies ReadonlyArray<AutomationRunStatus>;

export type TerminalAutomationRunStatus = (typeof TERMINAL_AUTOMATION_RUN_STATUSES)[number];

export const AUTOMATION_RUN_TRANSITIONS = {
  pending: [
    "running",
    "waiting-for-approval",
    "succeeded",
    "failed",
    "cancelled",
    "interrupted",
    "skipped",
  ],
  claimed: [
    "running",
    "waiting-for-approval",
    "succeeded",
    "failed",
    "cancelled",
    "interrupted",
    "skipped",
  ],
  running: ["waiting-for-approval", "succeeded", "failed", "cancelled", "interrupted"],
  "waiting-for-approval": ["running", "succeeded", "failed", "cancelled", "interrupted"],
  succeeded: [],
  failed: [],
  cancelled: [],
  interrupted: [],
  skipped: [],
} as const satisfies Record<AutomationRunStatus, ReadonlyArray<AutomationRunStatus>>;

const ACTIVE_STATUS_SET: ReadonlySet<AutomationRunStatus> = new Set(ACTIVE_AUTOMATION_RUN_STATUSES);

export function isActiveAutomationRunStatus(
  status: AutomationRunStatus,
): status is ActiveAutomationRunStatus {
  return ACTIVE_STATUS_SET.has(status);
}

export function isTerminalAutomationRunStatus(
  status: AutomationRunStatus,
): status is TerminalAutomationRunStatus {
  return !ACTIVE_STATUS_SET.has(status);
}

export function canTransitionAutomationRun(
  from: AutomationRunStatus,
  to: AutomationRunStatus,
): boolean {
  return (AUTOMATION_RUN_TRANSITIONS[from] as ReadonlyArray<AutomationRunStatus>).includes(to);
}

export function automationRunStatusesLeadingTo(
  to: AutomationRunStatus,
): ReadonlyArray<AutomationRunStatus> {
  return (Object.keys(AUTOMATION_RUN_TRANSITIONS) as AutomationRunStatus[]).filter((from) =>
    canTransitionAutomationRun(from, to),
  );
}
