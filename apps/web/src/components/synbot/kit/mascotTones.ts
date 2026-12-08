// FILE: mascotTones.ts
// Purpose: The colour each saved mascot colour is drawn in, and the names of the baked images.
//          The contract palette stays as saved; the soft 3D look gets a slightly deeper tone so
//          every bot carries white eyes. SynBot is the page's inverse: ink on light, paper on dark.
// Layer: SynBot kit (shared with scripts/generate-synbot-mascots.ts)
// Exports: MASCOT_TONES, SYNBOT_TONES, SYNBOT_ACCENT, botAccent, mascotToneKey, mascotTone

import { BOT_MASCOT_COLORS } from "@synara/contracts";

type ToneKey = "blue" | "orange" | "green" | "purple" | "red" | "teal" | "yellow" | "gray";

/** One entry per contract colour, in the contract's order. */
export const MASCOT_TONES: ReadonlyArray<{
  readonly key: ToneKey;
  readonly color: (typeof BOT_MASCOT_COLORS)[number];
  readonly tone: string;
}> = [
  { key: "blue", color: "#1a80fa", tone: "#2f86f6" },
  { key: "orange", color: "#ff6b0d", tone: "#ff7a1f" },
  { key: "green", color: "#2fb36b", tone: "#34b872" },
  { key: "purple", color: "#8b5cf6", tone: "#8f63f4" },
  { key: "red", color: "#e5484d", tone: "#ea5257" },
  { key: "teal", color: "#14a3a3", tone: "#1aaaa8" },
  { key: "yellow", color: "#d9a400", tone: "#d69e0c" },
  { key: "gray", color: "#8e8e93", tone: "#8c8c95" },
];

/** SynBot's body: dark on a light page, light on a dark page; its eyes take the other one. */
export const SYNBOT_TONES = {
  ink: { tone: "#2b2a30", eyes: "#f6f3ee" },
  paper: { tone: "#f6f3ee", eyes: "#17151d" },
} as const;

/** SynBot's accent (its user bubbles, mentions, reply note): its body colour, so it turns with
 * the theme like the mascot (holobot.css defines it). Other bots keep their saved colour. */
export const SYNBOT_ACCENT = "var(--synbot-accent)";

/** The accent a bot's chat pieces take. */
export function botAccent(bot: {
  readonly kind: string;
  readonly mascot: { readonly color: string };
}): string {
  return bot.kind === "main" ? SYNBOT_ACCENT : bot.mascot.color;
}

function channels(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** The palette entry for a saved colour; a colour outside the palette takes the nearest one. */
export function mascotToneKey(color: string): ToneKey {
  const exact = MASCOT_TONES.find((entry) => entry.color === color.toLowerCase());
  if (exact) return exact.key;
  const [r, g, b] = channels(/^#[0-9a-f]{6}$/i.test(color) ? color : "#8e8e93");
  let best = MASCOT_TONES[0]!;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const entry of MASCOT_TONES) {
    const [er, eg, eb] = channels(entry.color);
    const distance = (r - er) ** 2 + (g - eg) ** 2 + (b - eb) ** 2;
    if (distance < bestDistance) {
      best = entry;
      bestDistance = distance;
    }
  }
  return best.key;
}

/** The drawn tone of a saved colour (colour swatches use it, so they match the bots). */
export function mascotTone(color: string): string {
  const key = mascotToneKey(color);
  return MASCOT_TONES.find((entry) => entry.key === key)!.tone;
}
