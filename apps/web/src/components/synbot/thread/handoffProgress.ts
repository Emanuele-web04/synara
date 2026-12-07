// FILE: handoffProgress.ts
// Purpose: How far a report's hand-offs have come, for the "3/5" and ring by its title: how
//          many ended of how many, and the ring's tone (the active blue while any still runs,
//          then good, or bad when one failed). Only for a report of two or more hand-offs.
// Layer: SynBot thread UI (pure)
// Exports: HandoffProgress, handoffProgress

import { BOT_DELEGATION_TERMINAL_STATES, type BotDelegationState } from "@synara/contracts";

export interface HandoffProgress {
  readonly done: number;
  readonly total: number;
  readonly tone: "active" | "good" | "bad";
}

/** The progress of a report's hand-offs (`states`, one each), or null under two. */
export function handoffProgress(states: readonly BotDelegationState[]): HandoffProgress | null {
  const total = states.length;
  if (total < 2) return null;
  const done = states.filter((state) => BOT_DELEGATION_TERMINAL_STATES.has(state)).length;
  const tone =
    done < total ? "active" : states.some((state) => state === "failed") ? "bad" : "good";
  return { done, total, tone };
}
