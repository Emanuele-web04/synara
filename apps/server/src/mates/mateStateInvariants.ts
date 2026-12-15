import {
  MATE_DELEGATION_MAX_DEPTH,
  MATE_DELEGATION_TERMINAL_STATES,
  type MateDelegationState,
} from "@synara/contracts";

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
