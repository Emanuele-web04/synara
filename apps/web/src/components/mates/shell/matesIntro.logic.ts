// FILE: matesIntro.logic.ts
// Purpose: When the one-time "Say hi to your mates" sheet opens on the Mates page.
// Layer: Mates UI logic
// Exports: matesIntroState

import type { MatesStatus } from "../../../mates/matesStore";

/**
 * `show` once the page has loaded for a user who has only SynMate and has not seen the sheet;
 * `acknowledge` for a user who already made other mates, so it never opens for them later.
 */
export function matesIntroState(input: {
  readonly status: MatesStatus;
  readonly mates: ReadonlyArray<{ readonly kind: string }>;
  readonly seen: boolean;
}): "show" | "acknowledge" | "wait" {
  if (input.seen || input.status !== "ready" || input.mates.length === 0) return "wait";
  return input.mates.some((mate) => mate.kind !== "main") ? "acknowledge" : "show";
}
