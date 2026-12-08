// FILE: bubbleInk.ts
// Purpose: The text color on a user bubble filled with the bot's accent: white, as in a
//          messaging app, unless white falls under 3:1 on that color (a yellow, an orange, a
//          light green); then a near-black ink.
// Layer: SynBot thread UI (pure)
// Exports: bubbleInk

import { relativeLuminance } from "~/lib/relativeLuminance";

import { SYNBOT_ACCENT } from "../kit/mascotTones";

const WHITE = "#ffffff";
const INK = "#111111";

/** The text color for a bubble of `hex` (`#rrggbb`); SynBot's themed accent takes its eye colour;
 * white for anything else. */
export function bubbleInk(hex: string): string {
  if (hex === SYNBOT_ACCENT) return "var(--synbot-accent-ink)";
  const luminance = relativeLuminance(hex);
  if (luminance === null) return WHITE;
  return 1.05 / (luminance + 0.05) >= 3 ? WHITE : INK;
}
