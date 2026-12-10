// FILE: MateFace.tsx
// Purpose: A mate's mascot and state wherever its face appears in SynMate.
//          A mate that was removed shows as the gray pebble.
// Layer: SynMate UI primitive
// Exports: MateFace, mateMood, taskMood, delegationMood

import type { Mate, MateDelegationState, HubWorkState } from "@synara/contracts";

import { MateMascot, PebbleMascot, type MascotMood, type MascotSize } from "./kit/Mascot";

/** What a mate's face shows for its status. */
export function mateMood(status: Mate["status"] | undefined): MascotMood {
  switch (status) {
    case "working":
    case "waiting":
    case "paused":
      return status;
    default:
      return "idle";
  }
}

/** What a task's mate shows: running, waiting for the user, or done when it finished. */
export function taskMood(state: HubWorkState): MascotMood {
  switch (state) {
    case "starting":
    case "working":
      return "working";
    case "waiting":
      return "waiting";
    case "completed":
      return "done";
    default:
      return "idle";
  }
}

/** Animate hand-offs while they are pending or running; settlement alone has no verdict. */
export function delegationMood(state: MateDelegationState): MascotMood {
  switch (state) {
    case "awaiting-start":
    case "waiting":
      return "waiting";
    case "sent":
    case "working":
      return "working";
    default:
      return "idle";
  }
}

export function MateFace({
  mate,
  size,
  mood,
  still,
}: {
  readonly mate: Pick<Mate, "id" | "kind" | "mascot"> | null | undefined;
  readonly size: MascotSize;
  readonly mood?: MascotMood | undefined;
  /** No motion (pickers, previews). */
  readonly still?: boolean | undefined;
}) {
  if (!mate) return <PebbleMascot size={size} />;
  return (
    <MateMascot
      shape={mate.kind === "main" ? "synara" : mate.mascot.shape}
      color={mate.mascot.color}
      size={size}
      mood={mood}
      seed={mate.id}
      still={still}
    />
  );
}
