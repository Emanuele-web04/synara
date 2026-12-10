// FILE: bubbleInk.ts
// Purpose: The fill and text color of a user bubble in the mate's accent: white text, as in a
//          messaging app, on the accent darkened just enough for white to read at 4.5:1 (a bright
//          orange #ff6b0d becomes a deep orange near #c2410c; an accent that already reads keeps
//          its color). SynMate's themed accent keeps its own fill and eye-colored ink. Teal and
//          yellow keep their own color and its older ink (white from 3:1, else near-black): the
//          user kept them (darkened, the yellow read as a muddy gold).
// Layer: SynMate thread UI (pure)
// Exports: BUBBLE_TEXT_CONTRAST, contrastWithWhite, bubbleColors

import { relativeLuminance } from "~/lib/relativeLuminance";

import { MASCOT_TONES, MATES_ACCENT } from "../kit/mascotTones";

const WHITE = "#ffffff";
const INK = "#111111";

/** Accents kept as they are, with the older ink rule (user's pick, 2026-12-08). */
const KEPT_ACCENTS: ReadonlySet<string> = new Set(
  MASCOT_TONES.filter((tone) => tone.key === "teal" || tone.key === "yellow").map(
    (tone) => tone.color,
  ),
);

/** WCAG AA for body text. */
export const BUBBLE_TEXT_CONTRAST = 4.5;

/** The contrast of white text on `hex` (`#rrggbb`), or null for anything else. */
export function contrastWithWhite(hex: string): number | null {
  const luminance = relativeLuminance(hex);
  return luminance === null ? null : 1.05 / (luminance + 0.05);
}

const toHex = (channels: readonly number[]) =>
  `#${channels.map((value) => Math.round(value).toString(16).padStart(2, "0")).join("")}`;

/** `hex` scaled toward black by `factor` (1: as it is), keeping its hue. */
function darkened(hex: string, factor: number): string {
  const value = Number.parseInt(hex.replace(/^#/u, ""), 16);
  return toHex([(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff].map((c) => c * factor));
}

/** The bubble's fill and text color for the accent `hex`: white text on the accent, darkened
 * (the least that reaches BUBBLE_TEXT_CONTRAST) when white would not read on it as it is. */
export function bubbleColors(hex: string): { readonly fill: string; readonly ink: string } {
  if (hex === MATES_ACCENT) return { fill: hex, ink: "var(--mates-accent-ink)" };
  const contrast = contrastWithWhite(hex);
  if (KEPT_ACCENTS.has(hex))
    return { fill: hex, ink: contrast !== null && contrast < 3 ? INK : WHITE };
  if (contrast === null || contrast >= BUBBLE_TEXT_CONTRAST) return { fill: hex, ink: WHITE };
  // The largest factor (least darkening) whose rounded color still reaches the contrast.
  let low = 0;
  let high = 1;
  for (let step = 0; step < 16; step += 1) {
    const middle = (low + high) / 2;
    if ((contrastWithWhite(darkened(hex, middle)) ?? 0) >= BUBBLE_TEXT_CONTRAST) low = middle;
    else high = middle;
  }
  return { fill: darkened(hex, low), ink: WHITE };
}
