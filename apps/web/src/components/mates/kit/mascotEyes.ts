// FILE: mascotEyes.ts
// Purpose: The mascots' eyes in SynMate's logo shape, as SynaraIOS draws them
//          (MatesMascotFace.eyeOutlines): the logo's two rounded pills, the far one bent along
//          the head, taken into each face's eye frame and scaled to its length, so every mascot
//          has SynMate's eyes in the same proportions. Laid on a round head, a look to the side
//          turns it, so the eyes narrow and lean toward its rim. Outputs SVG path data in the
//          eye's own frame (Mascot.tsx's `translate(x y) rotate(turn)`), computed once per pose.
//          Working's stroked eye reads around on the same head, so it bends along it too.
// Layer: SynMate kit
// Exports: mascotEyePath, mascotWorkingEyePath, MascotGaze, IDLE_GLANCE, WORKING_EYE_PATH,
//          WORKING_LOOKS

import { MASCOT_FACES, type MascotEye } from "./mascotFaces.generated";

type Point = readonly [number, number];

interface Outline {
  readonly start: Point;
  /** (control 1, control 2, end) per segment. */
  readonly cubics: ReadonlyArray<readonly [Point, Point, Point]>;
}

/** The logo's own two eye pills, leaning and a little bent, in its 100 x 100 box: SynMate's
 * face frame, where MASCOT_FACES.synara places its eyes. */
const LOGO_EYES: readonly [Outline, Outline] = [
  {
    start: [62.1, 51.25],
    cubics: [
      [
        [64.78, 50.36],
        [66.4, 47.59],
        [65.97, 44.63],
      ],
      [
        [65.68, 42.58],
        [64.44, 39.64],
        [62.28, 35.88],
      ],
      [
        [59.1, 30.31],
        [57.22, 28.02],
        [54.9, 26.85],
      ],
      [
        [50.73, 24.75],
        [45.97, 27.45],
        [45.97, 31.92],
      ],
      [
        [45.97, 33.65],
        [46.54, 35.1],
        [48.57, 38.52],
      ],
      [
        [49.27, 39.69],
        [50.52, 41.83],
        [51.37, 43.29],
      ],
      [
        [53.89, 47.65],
        [54.2, 48.11],
        [55.39, 49.32],
      ],
      [
        [56.25, 50.2],
        [56.66, 50.52],
        [57.34, 50.85],
      ],
      [
        [58.95, 51.64],
        [60.54, 51.77],
        [62.1, 51.25],
      ],
    ],
  },
  {
    start: [81.99, 42.19],
    cubics: [
      [
        [83.34, 41.53],
        [84.2, 40.16],
        [84.3, 38.49],
      ],
      [
        [84.38, 37.21],
        [84.19, 36.11],
        [83.58, 34.31],
      ],
      [
        [82.69, 31.66],
        [81.23, 28.8],
        [79.22, 25.77],
      ],
      [
        [76.55, 21.73],
        [74.42, 19.6],
        [72.31, 18.87],
      ],
      [
        [70.05, 18.09],
        [67.66, 18.89],
        [66.66, 20.77],
      ],
      [
        [66.4, 21.27],
        [66.36, 21.49],
        [66.36, 22.39],
      ],
      [
        [66.36, 23.36],
        [66.38, 23.48],
        [66.79, 24.28],
      ],
      [
        [67.02, 24.75],
        [67.71, 25.76],
        [68.31, 26.52],
      ],
      [
        [70.87, 29.73],
        [72.65, 32.61],
        [74.93, 37.21],
      ],
      [
        [76.23, 39.83],
        [76.65, 40.58],
        [77.15, 41.12],
      ],
      [
        [78.47, 42.59],
        [80.34, 43],
        [81.99, 42.19],
      ],
    ],
  },
];

/** A look, in SynaraIOS's units (MatesMascotMotion.eyesOffset): right and down are positive. */
export interface MascotGaze {
  readonly x: number;
  readonly y: number;
}

/** Idle's glance aside (holobot.css `hb-mate-turn`): to the right and a little up, as far as
 * SynaraIOS's idle look reaches. */
export const IDLE_GLANCE: MascotGaze = { x: 2.6, y: -0.6 };

/** The head the eyes sit on, in the face's box: a sphere this wide about the body's middle. */
const HEAD_CENTER: Point = [50, 50];
const HEAD_RADIUS = 46;
/** How far the head turns per unit of gaze, in degrees. */
const GAZE_DEGREES = 2.6;

const RADIANS = Math.PI / 180;

/** `point` (face frame) in `eye`'s own frame: undoes `translate(x y) rotate(turn)`. */
function toEye(eye: MascotEye, [x, y]: Point): Point {
  const angle = -eye.turn * RADIANS;
  const dx = x - eye.x;
  const dy = y - eye.y;
  return [dx * Math.cos(angle) - dy * Math.sin(angle), dx * Math.sin(angle) + dy * Math.cos(angle)];
}

/** `point` (`eye`'s frame) in the face frame. */
function toFace(eye: MascotEye, [x, y]: Point): Point {
  const angle = eye.turn * RADIANS;
  return [
    eye.x + x * Math.cos(angle) - y * Math.sin(angle),
    eye.y + x * Math.sin(angle) + y * Math.cos(angle),
  ];
}

/** `point` laid on the head and turned with it: around the vertical axis (a look to the side),
 * then the horizontal one (up or down), seen from the front. */
function onHead([px, py]: Point, gaze: MascotGaze): Point {
  const yaw = gaze.x * GAZE_DEGREES * RADIANS;
  const pitch = gaze.y * GAZE_DEGREES * RADIANS;
  const x = px - HEAD_CENTER[0];
  const y = py - HEAD_CENTER[1];
  const z = Math.sqrt(Math.max(HEAD_RADIUS * HEAD_RADIUS - x * x - y * y, 0));
  const turnedX = x * Math.cos(yaw) + z * Math.sin(yaw);
  const turnedZ = z * Math.cos(yaw) - x * Math.sin(yaw);
  const turnedY = y * Math.cos(pitch) + turnedZ * Math.sin(pitch);
  return [HEAD_CENTER[0] + turnedX, HEAD_CENTER[1] + turnedY];
}

function mapOutline(outline: Outline, map: (point: Point) => Point): Outline {
  return {
    start: map(outline.start),
    cubics: outline.cubics.map(([c1, c2, end]) => [map(c1), map(c2), map(end)] as const),
  };
}

/** The logo's eyes in the frame of SynMate's placed eyes, in units of their length. */
const UNIT_EYES = LOGO_EYES.map((outline, index) => {
  const eye = MASCOT_FACES.synara.eyes[index as 0 | 1];
  return mapOutline(outline, (point) => {
    const [x, y] = toEye(eye, point);
    return [(x - eye.cx) / eye.ry, (y - eye.cy) / eye.ry];
  });
}) as unknown as readonly [Outline, Outline];

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function pathData(outline: Outline): string {
  const point = ([x, y]: Point) => `${round(x)} ${round(y)}`;
  const curves = outline.cubics.map((cubic) => `C${cubic.map(point).join(" ")}`).join("");
  return `M${point(outline.start)}${curves}Z`;
}

function quadraticData([start, control, end]: readonly [Point, Point, Point]): string {
  const point = ([x, y]: Point) => `${round(x)} ${round(y)}`;
  return `M${point(start)}Q${point(control)} ${point(end)}`;
}

const cache = new Map<string, string>();

/**
 * The eye at `index` (0 the near, 1 the far) as SVG path data in `eye`'s frame: SynMate's eye at
 * its place, scaled to its length; with `gaze`, laid on the head (in the face's frame, where the
 * eyes are placed) and turned, so it narrows and leans as it nears the rim. Its curves are the
 * same in every pose, so CSS can move between them.
 */
export function mascotEyePath(eye: MascotEye, index: 0 | 1, gaze?: MascotGaze): string {
  const key = `${eye.x}/${eye.y}/${eye.turn}/${eye.cx}/${eye.cy}/${eye.ry}/${index}/${gaze?.x ?? 0}/${gaze?.y ?? 0}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const placed = mapOutline(UNIT_EYES[index], ([x, y]): Point => {
    const local: Point = [eye.cx + x * eye.ry, eye.cy + y * eye.ry];
    return gaze ? toEye(eye, onHead(toFace(eye, local), gaze)) : local;
  });
  const data = pathData(placed);
  cache.set(key, data);
  return data;
}

/** Working's eye looking ahead: a round-ended stroke, slightly bowed, in its own frame (Mascot.tsx
 * scales it by the eye's length over 10). */
const WORKING_EYE: readonly [Point, Point, Point] = [
  [-0.6, -5],
  [1.8, 0],
  [-0.6, 5],
];

/** One of working's looks while it reads: where it looks, and the stroke its eye becomes there. */
export interface WorkingLook {
  readonly gaze: MascotGaze;
  readonly stroke: readonly [Point, Point, Point];
}

/** Working's three looks, in the order holobot.css `hb-mate-work` holds them: down and to the
 * left narrowed to a dot, nearly ahead and lower as a shorter bow, then left and a little up as a
 * straight line. The gazes reach as far as its earlier flat slide did (8, 5 and 6 units). */
export const WORKING_LOOKS: readonly [WorkingLook, WorkingLook, WorkingLook] = [
  {
    gaze: { x: -3.8, y: 3.4 },
    stroke: [
      [0, 0],
      [0, 0],
      [0, 0],
    ],
  },
  {
    gaze: { x: 0.5, y: 2.4 },
    stroke: [
      [-0.5, -4.5],
      [1.5, 0],
      [-0.5, 4.5],
    ],
  },
  {
    gaze: { x: -2.9, y: -0.5 },
    stroke: [
      [0, -5.5],
      [0, 0],
      [0, 5.5],
    ],
  },
];

/**
 * Working's eye at `eye` in `look` as SVG path data in the stroke's own frame (`eye`'s frame
 * scaled by its length over 10): the look's stroke laid on the head and turned with its gaze, so
 * it bends and narrows toward the rim instead of sliding flat. Every look has WORKING_EYE's
 * commands, so CSS can move between them.
 */
export function mascotWorkingEyePath(eye: MascotEye, look: WorkingLook): string {
  const scale = eye.ry / 10;
  const key = `work/${eye.x}/${eye.y}/${eye.turn}/${eye.ry}/${look.gaze.x}/${look.gaze.y}/${look.stroke.join("/")}`;
  const cached = cache.get(key);
  if (cached) return cached;
  const laid = look.stroke.map(([x, y]): Point => {
    const [eyeX, eyeY] = toEye(eye, onHead(toFace(eye, [x * scale, y * scale]), look.gaze));
    return [eyeX / scale, eyeY / scale];
  }) as unknown as readonly [Point, Point, Point];
  const data = quadraticData(laid);
  cache.set(key, data);
  return data;
}

/** WORKING_EYE as SVG path data, in the same commands as mascotWorkingEyePath. */
export const WORKING_EYE_PATH = quadraticData(WORKING_EYE);
