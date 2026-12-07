// FILE: botBadge.logic.ts
// Purpose: What the badge at a bot's face (bottom right) shows in the SynBot sidebar, rows and
//          pinned tiles alike: waiting for the user first, then working, then unread; SynBot's
//          own star when none of these.
// Layer: Web domain logic (pure)
// Exports: BotBadgeState, botBadgeState

import type { Bot } from "@synara/contracts";

export type BotBadgeState = "waiting" | "working" | "unread" | "star";

/** The badge on a bot's face, or null for none. `star`: the bot wears SynBot's star (a tile). */
export function botBadgeState(input: {
  readonly status: Bot["status"];
  readonly unread: boolean;
  readonly star?: boolean;
}): BotBadgeState | null {
  if (input.status === "waiting") return "waiting";
  if (input.status === "working") return "working";
  if (input.unread) return "unread";
  return input.star ? "star" : null;
}
