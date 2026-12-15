// FILE: matesIntro.logic.ts
// Purpose: When the one-time "Say hi to your mates" sheet opens on the Mates page.
// Layer: Mates UI logic
// Exports: matesIntroState

import type { MatesStatus } from "../../../mates/matesStore";

/**
 * `show` once the page has loaded for a user who has only SynMate and has not seen the sheet;
 * `acknowledge` for a user who already made other mates, so it never opens for them later.
 * While the mate editor is open (New Mate from the menu, `?new=mate`) the sheet waits for it to
 * close, so it never restarts a creation already under way.
 */
export function matesIntroState(input: {
  readonly status: MatesStatus;
  readonly mates: ReadonlyArray<{ readonly kind: string }>;
  readonly seen: boolean;
  readonly editorOpen: boolean;
}): "show" | "acknowledge" | "wait" {
  if (input.seen || input.status !== "ready" || input.mates.length === 0) return "wait";
  if (input.mates.some((mate) => mate.kind !== "main")) return "acknowledge";
  return input.editorOpen ? "wait" : "show";
}
