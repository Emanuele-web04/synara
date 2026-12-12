// FILE: Mascot.tsx
// Purpose: SynMate's mascots: a soft 3D body baked ahead of time into an image
//          (scripts/generate-mates-mascots.ts) with a live SVG face animated by CSS.
//          No WebGL or per-frame script runs in the app.
// Layer: SynMate kit
// Exports: MateMascot, PebbleMascot, MascotSize, MascotMood

import type { MateMascotShape } from "@synara/contracts";
import type { CSSProperties } from "react";

import { FIGURE_DROP, FIGURE_SCALE, MASCOT_FACES } from "./mascotFaces.generated";
import { mascotImageUrl } from "./mascotImages";
import { mascotToneKey } from "./mascotTones";
import type { MascotMood } from "./mood";
import "./holobot.css";

export type MascotSize = "tile" | "row" | "pill" | "card" | number;
export type { MascotMood } from "./mood";

/** Css pixels per named slot (holobot.css sizes the slot; this only picks the image). */
const SLOT_PX: Record<Exclude<MascotSize, number>, number> = {
  tile: 62,
  row: 44,
  pill: 22,
  card: 18,
};

/** Below this a mate holds still: motion would not read and lists can hold many of them. */
const MIN_MOVING_PX = 32;

function frame(size: MascotSize): { className: string; style?: CSSProperties; px: number } {
  return typeof size === "number"
    ? { className: "hb-mascot", style: { width: size, height: size }, px: size }
    : { className: `hb-mascot hb-mascot--${size}`, px: SLOT_PX[size] };
}

/** Staggers the mates' blinks and glances by id. */
function matePhase(seed: string): number {
  let hash = 2166136261;
  for (let index = 0; index < seed.length; index += 1) {
    hash = Math.imul(hash ^ seed.charCodeAt(index), 16777619);
  }
  return ((hash >>> 0) % 8000) / 1000;
}

/** A working eye is a round-ended curve. Shortening it to a point makes a circle.
 * A happy mate also carries the ^ ^ arcs used in the intro. */
function Face({ shape, mood }: { readonly shape: MateMascotShape; readonly mood: MascotMood }) {
  const face = MASCOT_FACES[shape] ?? MASCOT_FACES.circle;
  return (
    <svg className="hb-mate__face" viewBox="0 0 100 100" aria-hidden>
      <g
        transform={`translate(50 ${50 + FIGURE_DROP}) scale(${FIGURE_SCALE * face.fit}) translate(-50 -50)`}
      >
        <g className="hb-mate__eyes">
          {face.eyes.map((eye) => (
            <g
              key={`${eye.x}/${eye.y}`}
              transform={`translate(${eye.x} ${eye.y}) rotate(${eye.turn})`}
            >
              {mood === "working" ? (
                <path
                  className="hb-mate__eye"
                  transform={`scale(${eye.ry / 10})`}
                  d="M -0.6 -5 Q 1.8 0 -0.6 5"
                  strokeWidth={(20 * eye.rx) / eye.ry}
                />
              ) : (
                <ellipse className="hb-mate__eye" cx={eye.cx} cy={eye.cy} rx={eye.rx} ry={eye.ry} />
              )}
              {mood === "happy" ? (
                <path
                  className="hb-mate__smile"
                  d={smileArc(eye)}
                  strokeWidth={Math.max(eye.rx * 0.75, 2.6)}
                />
              ) : null}
            </g>
          ))}
        </g>
      </g>
    </svg>
  );
}

/** An upturned arc as wide as the eye, sitting where the eye's lower half was. */
function smileArc(eye: {
  readonly cx: number;
  readonly cy: number;
  readonly rx: number;
  readonly ry: number;
}): string {
  const halfWidth = eye.rx * 1.25;
  const rise = eye.ry * 0.55;
  const x = eye.cx;
  const y = eye.cy;
  return `M ${x - halfWidth} ${y + rise * 0.5} Q ${x} ${y - rise * 1.3} ${x + halfWidth} ${y + rise * 0.5}`;
}

export function MateMascot({
  shape,
  color,
  size,
  mood = "idle",
  seed,
  still = false,
}: {
  readonly shape: MateMascotShape;
  readonly color: string;
  readonly size: MascotSize;
  readonly mood?: MascotMood | undefined;
  readonly seed?: string | undefined;
  readonly still?: boolean | undefined;
}) {
  const box = frame(size);
  const known = shape in MASCOT_FACES ? shape : "circle";
  const phase = matePhase(seed ?? `${known}/${color}`);
  const alive = !still && box.px >= MIN_MOVING_PX;
  const mates = known === "synara";
  return (
    <span
      className={`${box.className} hb-mate${alive ? " hb-mate--alive" : ""}${mates ? " hb-mate--mates" : ""}`}
      data-mood={mood}
      style={{ ...box.style, ["--hb-mate-phase" as string]: `${-phase}s` }}
      aria-hidden
    >
      <span className="hb-mate__body">
        <span className="hb-mate__bob">
          {mates ? (
            <>
              <img
                className="hb-mate__img hb-mate__img--ink"
                src={mascotImageUrl(known, "ink", box.px)}
                alt=""
                draggable={false}
              />
              <img
                className="hb-mate__img hb-mate__img--paper"
                src={mascotImageUrl(known, "paper", box.px)}
                alt=""
                draggable={false}
              />
            </>
          ) : (
            <img
              className="hb-mate__img"
              src={mascotImageUrl(known, mascotToneKey(color), box.px)}
              alt=""
              draggable={false}
            />
          )}
          <Face shape={known} mood={mood} />
        </span>
      </span>
    </span>
  );
}

/** A removed mate uses a neutral placeholder, without any motion. */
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
