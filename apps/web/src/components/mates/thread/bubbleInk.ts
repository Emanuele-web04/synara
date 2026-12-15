import { relativeLuminance } from "~/lib/relativeLuminance";

import { MASCOT_TONES } from "../kit/mascotTones";

const WHITE = "#ffffff";
const INK = "#111111";

/** Accents kept as they are, with the older ink rule (user's pick, 2026-12-08). */
const KEPT_ACCENTS: ReadonlySet<string> = new Set(
  MASCOT_TONES.filter((tone) => tone.key === "teal" || tone.key === "yellow").map(
    (tone) => tone.color,
  ),
);

export const BUBBLE_TEXT_CONTRAST = 4.5;

export function contrastWithWhite(hex: string): number | null {
  const luminance = relativeLuminance(hex);
  return luminance === null ? null : 1.05 / (luminance + 0.05);
}

const toHex = (channels: readonly number[]) =>
  `#${channels.map((value) => Math.round(value).toString(16).padStart(2, "0")).join("")}`;

function darkened(hex: string, factor: number): string {
  const value = Number.parseInt(hex.replace(/^#/u, ""), 16);
  return toHex([(value >> 16) & 0xff, (value >> 8) & 0xff, value & 0xff].map((c) => c * factor));
}

/** The bubble's fill and text color for the accent `hex`: white text on the accent, darkened
 * (the least that reaches BUBBLE_TEXT_CONTRAST) when white would not read on it as it is. */
export function bubbleColors(hex: string): { readonly fill: string; readonly ink: string } {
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
