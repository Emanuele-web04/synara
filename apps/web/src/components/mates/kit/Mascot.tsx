// FILE: Mascot.tsx
// Purpose: SynMate's mascots: a soft 3D body baked ahead of time into an image
//          (scripts/generate-mates-mascots.ts) with a live SVG face animated by CSS. The eyes
//          are the logo's (mascotEyes.ts), laid on a round head that a glance turns. Where CSS
//          cannot animate a path's shape (WebKit), the eyes play the same motion through SMIL
//          (mascotEyeMotion.ts). No WebGL or per-frame script runs in the app.
// Layer: SynMate kit
// Exports: MateMascot, PebbleMascot, MascotSize, MascotMood

import type { MateMascotShape } from "@synara/contracts";
import type { CSSProperties } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";

import {
  IDLE_GLANCE,
  mascotEyePath,
  mascotWorkingEyePath,
  WORKING_EYE_PATH,
  WORKING_LOOKS,
} from "./mascotEyes";
import {
  CSS_PATH_MOTION,
  type EyeMotion,
  IDLE_TURN,
  smilTimeline,
  WORKING_READ,
} from "./mascotEyeMotion";
import { FIGURE_DROP, FIGURE_SCALE, MASCOT_FACES, type MascotEye } from "./mascotFaces.generated";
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

/** One attribute an eye motion moves, and its value in each of the motion's poses. */
interface MotionTrack {
  readonly attribute: string;
  readonly poses: ReadonlyArray<string | number>;
}

/** holobot.css's eye motion played through SMIL, for engines without CSS `d` (mascotEyeMotion.ts):
 * the same stops and easing, started as far into its loop as the mate's phase. Left out under
 * reduced motion, as the CSS is. */
function SmilMotion({
  motion,
  tracks,
  phase,
}: {
  readonly motion: EyeMotion;
  readonly tracks: ReadonlyArray<MotionTrack>;
  readonly phase: number;
}) {
  const reduced = useMediaQuery("(prefers-reduced-motion: reduce)");
  if (reduced) return null;
  return tracks.map((track) => (
    <animate
      key={track.attribute}
      attributeName={track.attribute}
      {...smilTimeline(motion, (pose) => track.poses[pose]!)}
      begin={`${-phase}s`}
      repeatCount="indefinite"
    />
  ));
}

/** An eye in the logo's shape, looking ahead. Idle also carries the pose of its glance aside,
 * for holobot.css to turn the head to (or SMIL, given the mate's `smilPhase`). */
function LogoEye({
  eye,
  index,
  glances,
  smilPhase,
}: {
  readonly eye: MascotEye;
  readonly index: 0 | 1;
  readonly glances: boolean;
  readonly smilPhase: number | null;
}) {
  const ahead = mascotEyePath(eye, index);
  if (!glances) return <path className="hb-mate__eye" d={ahead} />;
  const aside = mascotEyePath(eye, index, IDLE_GLANCE);
  const style = {
    "--hb-mate-eye-ahead": `path("${ahead}")`,
    "--hb-mate-eye-aside": `path("${aside}")`,
  } as CSSProperties;
  return (
    <path className="hb-mate__eye" d={ahead} style={style}>
      {smilPhase === null ? null : (
        <SmilMotion
          motion={IDLE_TURN}
          tracks={[{ attribute: "d", poses: [ahead, aside] }]}
          phase={smilPhase}
        />
      )}
    </path>
  );
}

/** Working's stroke width at each look (holobot.css `hb-mate-work`), after looking ahead. */
const WORKING_LOOK_STROKES = [10, 9, 11] as const;

/** A working eye is a round-ended curve looking ahead. It also carries its looks while it reads,
 * laid on the round head (mascotEyes.ts), for holobot.css to move between (or SMIL, given the
 * mate's `smilPhase`): shortening it to a point makes a circle. */
function WorkingEye({
  eye,
  smilPhase,
}: {
  readonly eye: MascotEye;
  readonly smilPhase: number | null;
}) {
  const strokeWidth = (20 * eye.rx) / eye.ry;
  const looks = WORKING_LOOKS.map((look) => mascotWorkingEyePath(eye, look));
  const style: Record<string, string> = {
    "--hb-mate-eye-ahead": `path("${WORKING_EYE_PATH}")`,
    "--hb-mate-eye-stroke": `${strokeWidth}px`,
  };
  looks.forEach((look, index) => {
    style[`--hb-mate-eye-look-${index + 1}`] = `path("${look}")`;
  });
  return (
    <path
      className="hb-mate__eye"
      transform={`scale(${eye.ry / 10})`}
      d={WORKING_EYE_PATH}
      strokeWidth={strokeWidth}
      style={style as CSSProperties}
    >
      {smilPhase === null ? null : (
        <SmilMotion
          motion={WORKING_READ}
          tracks={[
            { attribute: "d", poses: [WORKING_EYE_PATH, ...looks] },
            { attribute: "stroke-width", poses: [strokeWidth, ...WORKING_LOOK_STROKES] },
          ]}
          phase={smilPhase}
        />
      )}
    </path>
  );
}

/** A happy mate also carries the ^ ^ arcs used in the intro. `smilPhase` is the moving mate's
 * phase where its eyes' shape moves through SMIL, otherwise null. */
function Face({
  shape,
  mood,
  smilPhase,
}: {
  readonly shape: MateMascotShape;
  readonly mood: MascotMood;
  readonly smilPhase: number | null;
}) {
  const face = MASCOT_FACES[shape] ?? MASCOT_FACES.circle;
  return (
    <svg className="hb-mate__face" viewBox="0 0 100 100" aria-hidden>
      <g
        transform={`translate(50 ${50 + FIGURE_DROP}) scale(${FIGURE_SCALE * face.fit}) translate(-50 -50)`}
      >
        <g className="hb-mate__eyes">
          {face.eyes.map((eye, index) => (
            <g
              key={`${eye.x}/${eye.y}`}
              transform={`translate(${eye.x} ${eye.y}) rotate(${eye.turn})`}
            >
              {mood === "working" ? (
                <WorkingEye eye={eye} smilPhase={smilPhase} />
              ) : (
                <LogoEye
                  eye={eye}
                  index={index as 0 | 1}
                  glances={mood === "idle"}
                  smilPhase={smilPhase}
                />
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
          <Face shape={known} mood={mood} smilPhase={alive && !CSS_PATH_MOTION ? phase : null} />
        </span>
      </span>
    </span>
  );
}

/** The placeholder's two eyes, upright, in the logo's shape like every mascot's. */
const PEBBLE_EYES: readonly [MascotEye, MascotEye] = [
  { x: 44, y: 45, turn: 0, cx: 0, cy: 0, rx: 5.5, ry: 10 },
  { x: 62, y: 43, turn: 0, cx: 0, cy: 0, rx: 5.5, ry: 10 },
];

/** A removed mate uses a neutral placeholder, without any motion. */
export function PebbleMascot({ size }: { readonly size: MascotSize }) {
  const box = frame(size);
  return (
    <svg className={box.className} style={box.style} viewBox="0 0 100 100" aria-hidden>
      <ellipse cx="50" cy="50" rx="39" ry="35" fill="#8e8e93" />
      {PEBBLE_EYES.map((eye, index) => (
        <path
          key={`${eye.x}/${eye.y}`}
          transform={`translate(${eye.x} ${eye.y})`}
          d={mascotEyePath(eye, index as 0 | 1)}
          fill="#f6f3ee"
        />
      ))}
    </svg>
  );
}
