import { MATE_MESSAGE_REACTIONS_MAX } from "@synara/contracts";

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
