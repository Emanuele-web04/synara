// FILE: Mascot.tsx
// Purpose: SynBot's mascots: a soft 3D body baked ahead of time into an image
//          (scripts/generate-synbot-mascots.ts), a live SVG face on top, both moved with CSS
//          transforms only. No WebGL or per-frame script runs in the app.
// Layer: SynBot kit
// Exports: BotMascot, PebbleMascot, MascotSize, MascotMood

import type { BotMascotShape } from "@synara/contracts";
import type { CSSProperties } from "react";

import { FIGURE_DROP, FIGURE_SCALE, MASCOT_FACES } from "./mascotFaces.generated";
import { mascotToneKey } from "./mascotTones";
import type { MascotMood } from "./mood";
import "./holobot.css";

export type MascotSize = "tile" | "row" | "pill" | "card" | number;
export type { MascotMood } from "./mood";

const images = import.meta.glob<string>("./mascots/*.webp", {
  eager: true,
  query: "?no-inline",
  import: "default",
});

/** Css pixels per named slot (holobot.css sizes the slot; this only picks the image). */
const SLOT_PX: Record<Exclude<MascotSize, number>, number> = {
  tile: 62,
  row: 36,
  pill: 22,
  card: 18,
};

/** Below this a bot holds still: motion would not read and lists can hold many of them. */
const MIN_MOVING_PX = 32;

function image(shape: BotMascotShape, tone: string, px: number): string | undefined {
  const master = px <= 48 ? 96 : 256;
  return images[`./mascots/${shape}-${tone}-${master}.webp`];
}

function frame(size: MascotSize): { className: string; style?: CSSProperties; px: number } {
  return typeof size === "number"
    ? { className: "hb-mascot", style: { width: size, height: size }, px: size }
    : { className: `hb-mascot hb-mascot--${size}`, px: SLOT_PX[size] };
}

/** Staggers the bots' blinks and glances by id. */
function botPhase(seed: string): number {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash = Math.imul(hash ^ seed.charCodeAt(index), 16777619);
  }
  return ((hash >>> 0) % 8000) / 1000;
}

/** The two eyes, placed where they sit on the baked body. */
function Face({ shape }: { readonly shape: BotMascotShape }) {
  const face = MASCOT_FACES[shape] ?? MASCOT_FACES.circle;
  return (
    <svg className="hb-bot__face" viewBox="0 0 100 100" aria-hidden>
      <g
        transform={`translate(50 ${50 + FIGURE_DROP}) scale(${FIGURE_SCALE * face.fit}) translate(-50 -50)`}
      >
        <g className="hb-bot__eyes">
          {face.eyes.map((eye) => (
            <g
              key={`${eye.x}/${eye.y}`}
              transform={`translate(${eye.x} ${eye.y}) rotate(${eye.turn})`}
            >
              <ellipse className="hb-bot__eye" cx={eye.cx} cy={eye.cy} rx={eye.rx} ry={eye.ry} />
            </g>
          ))}
        </g>
      </g>
    </svg>
  );
}

export function BotMascot({
  shape,
  color,
  size,
  mood = "idle",
  seed,
  still = false,
}: {
  readonly shape: BotMascotShape;
  readonly color: string;
  readonly size: MascotSize;
  readonly mood?: MascotMood | undefined;
  readonly seed?: string | undefined;
  readonly still?: boolean | undefined;
}) {
  const box = frame(size);
  const known = shape in MASCOT_FACES ? shape : "circle";
  const phase = botPhase(seed ?? `${known}/${color}`);
  const alive = !still && box.px >= MIN_MOVING_PX;
  const synbot = known === "synara";
  return (
    <span
      className={`${box.className} hb-bot${alive ? " hb-bot--alive" : ""}${synbot ? " hb-bot--synbot" : ""}`}
      data-mood={mood}
      style={{ ...box.style, ["--hb-bot-phase" as string]: `${-phase}s` }}
      aria-hidden
    >
      <span className="hb-bot__shadow" />
      <span className="hb-bot__body">
        <span className="hb-bot__bob">
          {synbot ? (
            <>
              <img
                className="hb-bot__img hb-bot__img--ink"
                src={image(known, "ink", box.px)}
                alt=""
                draggable={false}
              />
              <img
                className="hb-bot__img hb-bot__img--paper"
                src={image(known, "paper", box.px)}
                alt=""
                draggable={false}
              />
            </>
          ) : (
            <img
              className="hb-bot__img"
              src={image(known, mascotToneKey(color), box.px)}
              alt=""
              draggable={false}
            />
          )}
          <Face shape={known} />
        </span>
      </span>
    </span>
  );
}

/** A removed bot uses a neutral placeholder, without any motion. */
export function PebbleMascot({ size }: { readonly size: MascotSize }) {
  const box = frame(size);
  return (
    <svg className={box.className} style={box.style} viewBox="0 0 100 100" aria-hidden>
      <ellipse cx="50" cy="50" rx="39" ry="35" fill="#8e8e93" />
      <ellipse cx="44" cy="45" rx="5.5" ry="10" fill="#f6f3ee" />
      <ellipse cx="62" cy="43" rx="5.5" ry="10" fill="#f6f3ee" />
    </svg>
  );
}
