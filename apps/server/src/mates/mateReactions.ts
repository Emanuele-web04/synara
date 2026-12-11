// FILE: mateReactions.ts
// Purpose: Pure rules for the user's emoji reactions in mate chats: what counts as an emoji, and
//          how a toggle changes a message's reactions under the per-message cap.
// Layer: Server domain helpers (no I/O)

import { MATE_MESSAGE_REACTIONS_MAX } from "@synara/contracts";

// Pictographs and the parts emoji are built from: flags (regional indicators), keycaps, skin
// tones, joiners and variation selectors are all Emoji_Component.
const EMOJI_ONLY = /^[\p{Extended_Pictographic}\p{Emoji_Component}]+$/u;
const HAS_PICTURE = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\u20e3/u;

/** True for a short run of emoji with no letters, spaces or plain digits around it. */
export function isReactionEmoji(value: string): boolean {
  return EMOJI_ONLY.test(value) && HAS_PICTURE.test(value);
}

export type ReactionToggle =
  | { readonly kind: "unchanged" }
  | { readonly kind: "add" }
  | { readonly kind: "remove" }
  | { readonly kind: "limit" };

/** What toggling `emoji` to `on` does to a message that already has `current`. */
export function toggleReaction(
  current: readonly string[],
  emoji: string,
  on: boolean,
): ReactionToggle {
  const present = current.includes(emoji);
  if (on) {
    if (present) return { kind: "unchanged" };
    return current.length >= MATE_MESSAGE_REACTIONS_MAX ? { kind: "limit" } : { kind: "add" };
  }
  return present ? { kind: "remove" } : { kind: "unchanged" };
}
