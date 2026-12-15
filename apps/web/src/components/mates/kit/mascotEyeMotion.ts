// The eyes' shape motion for engines that cannot animate CSS `d` (WebKit, so Safari and
// the web app there): holobot.css's idle glance (`hb-mate-turn`) and working's reading
// (`hb-mate-work`) as SMIL timelines with the same stops, length and easing, so
// Mascot.tsx plays the same turn over the round head on the eye's `d` attribute.
// Chromium and Electron animate CSS `d` and never use these.

export const CSS_PATH_MOTION = typeof CSS === "undefined" || CSS.supports("d", 'path("M 0 0")');

const EASE_IN_OUT = "0.42 0 0.58 1";

export interface EyeMotion {
  readonly name: string;
  readonly seconds: number;
  readonly stops: ReadonlyArray<readonly [offset: number, pose: number]>;
}

export const IDLE_TURN: EyeMotion = {
  name: "hb-mate-turn",
  seconds: 6,
  stops: [
    [0, 0],
    [0.4, 0],
    [0.48, 1],
    [0.7, 1],
    [0.78, 0],
    [1, 0],
  ],
};

export const WORKING_READ: EyeMotion = {
  name: "hb-mate-work",
  seconds: 7.2,
  stops: [
    [0, 0],
    [0.06, 0],
    [0.16, 1],
    [0.32, 1],
    [0.42, 2],
    [0.55, 2],
    [0.67, 3],
    [0.81, 3],
    [0.94, 0],
    [1, 0],
  ],
};

export function smilTimeline(motion: EyeMotion, pose: (index: number) => string | number) {
  return {
    dur: `${motion.seconds}s`,
    values: motion.stops.map(([, index]) => pose(index)).join(";"),
    keyTimes: motion.stops.map(([offset]) => offset).join(";"),
    calcMode: "spline",
    keySplines: motion.stops
      .slice(1)
      .map(() => EASE_IN_OUT)
      .join(";"),
  } as const;
}
