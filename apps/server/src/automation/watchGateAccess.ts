import { Effect } from "effect";

import {
  checkServerAltoAccess,
  isServerMatesEnabled,
  requiresServerAlto,
} from "../mates/matesGate.ts";

export const WATCH_GATE_UNAVAILABLE_MESSAGE =
  "Watch gates are only available to Mates on this host.";

export const hasWatchGateAccess: Effect.Effect<boolean> = Effect.suspend(() => {
  if (!isServerMatesEnabled()) return Effect.succeed(false);
  if (!requiresServerAlto()) return Effect.succeed(true);
  return Effect.promise(() => checkServerAltoAccess());
});
