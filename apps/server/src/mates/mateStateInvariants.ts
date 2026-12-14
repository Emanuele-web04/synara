// FILE: mateStateInvariants.ts
// Purpose: Pure runtime invariants and decision policies for Synara Mates:
//          (1) delegation lifecycle invariants (no self-delegation, bounded depth, terminal
//              timestamps, report ordering),
//          (2) tri-state steer decision (forbids interrupt-and-reprompt double execution when
//              a steering attempt's outcome is indeterminate), and
//          (3) outward-side-effect guard preventing automatic turn reruns after restart once
//              irreversible external effects (pushes, PRs, external tool calls) occurred.
// Layer: Pure domain logic (no I/O)
// Exports: MateSteerOutcome, MateSteerFollowUp, decideMateSteerFollowUp,
//          canAutoRerunAfterRestart, validateMateDelegationInvariants

import {
  MATE_DELEGATION_MAX_DEPTH,
  MATE_DELEGATION_TERMINAL_STATES,
  type MateDelegationState,
} from "@synara/contracts";

/** Tri-state result of attempting to steer a live mate turn. */
export type MateSteerOutcome = "steered" | "refused" | "indeterminate";

/** Follow-up action after a steer attempt; interrupt-and-reprompt is never returned. */
export type MateSteerFollowUp = "done" | "queue" | "halt-ambiguous";

/**
 * Only an explicitly `refused` steer may be queued behind the running turn.
 * `indeterminate` (e.g. transport dropped mid-send) must never be replayed automatically
 * so user instructions cannot execute twice.
 */
export function decideMateSteerFollowUp(outcome: MateSteerOutcome): MateSteerFollowUp {
  switch (outcome) {
    case "steered":
      return "done";
    case "refused":
      return "queue";
    case "indeterminate":
      return "halt-ambiguous";
  }
}

export interface MateRestartEligibilityInput {
  readonly alreadyActedOutward: boolean;
  readonly hasSpawnedChildren: boolean;
  readonly rerunCount: number;
  readonly maxReruns?: number;
}

/**
 * Whether an interrupted mate turn may be automatically rerun after a server restart.
 * A turn that already produced outward side effects (pushed, opened a PR, called an
 * external connector/payment/message) or spawned child work fails instead of rerunning.
 */
export function canAutoRerunAfterRestart(input: MateRestartEligibilityInput): boolean {
  const maxReruns = input.maxReruns ?? 1;
  if (input.alreadyActedOutward || input.hasSpawnedChildren) return false;
  return input.rerunCount < maxReruns;
}

export interface MateDelegationInvariantSubject {
  readonly id: string;
  readonly fromMateId: string;
  readonly toMateId: string;
  readonly depth: number;
  readonly state: MateDelegationState;
  readonly settledAt: string | null;
  readonly reportedAt: string | null;
}

/**
 * Validates core delegation state-machine invariants and returns human-readable violations.
 * Empty array means all invariants hold.
 */
export function validateMateDelegationInvariants(
  record: MateDelegationInvariantSubject,
): readonly string[] {
  const violations: string[] = [];
  if (record.fromMateId === record.toMateId) {
    violations.push(`I1: delegation ${record.id} targets itself (${record.fromMateId}).`);
  }
  if (record.depth < 1 || record.depth > MATE_DELEGATION_MAX_DEPTH) {
    violations.push(
      `I2: delegation ${record.id} depth ${record.depth} outside 1..${MATE_DELEGATION_MAX_DEPTH}.`,
    );
  }
  const isTerminal = MATE_DELEGATION_TERMINAL_STATES.has(record.state);
  if (isTerminal && record.settledAt === null) {
    violations.push(`I3: terminal delegation ${record.id} (${record.state}) is missing settledAt.`);
  }
  if (!isTerminal && record.settledAt !== null) {
    violations.push(`I4: active delegation ${record.id} (${record.state}) already has settledAt.`);
  }
  if (record.reportedAt !== null && record.settledAt === null) {
    violations.push(`I5: delegation ${record.id} has reportedAt without settledAt.`);
  }
  return violations;
}
