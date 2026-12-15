// FILE: watchGateAccess.ts
// Purpose: Whether this host may set or wake a heartbeat watch gate. Watch gates are a Mates
//          feature, so they follow the Mates gate: Mates on, plus Synara Alto where the host
//          requires it. The automation service (every entry point) and the scheduler read it;
//          the agent gateway reads it too for its own argument-level refusal.
// Layer: Runtime gate
// Exports: hasWatchGateAccess, WATCH_GATE_UNAVAILABLE_MESSAGE

import { Effect } from "effect";

import {
  checkServerAltoAccess,
  isServerMatesEnabled,
  requiresServerAlto,
} from "../mates/matesGate.ts";

export const WATCH_GATE_UNAVAILABLE_MESSAGE =
  "Watch gates are only available to Mates on this host.";

/** Mates on and, where the host requires it, Alto held right now. */
export const hasWatchGateAccess: Effect.Effect<boolean> = Effect.suspend(() => {
  if (!isServerMatesEnabled()) return Effect.succeed(false);
  if (!requiresServerAlto()) return Effect.succeed(true);
  return Effect.promise(() => checkServerAltoAccess());
});
