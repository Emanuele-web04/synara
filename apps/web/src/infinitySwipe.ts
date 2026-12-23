export const INFINITY_SWIPE_END_MS = 150;
export const INFINITY_SWIPE_RELEASE_MS = 90;
/** Released past this share of the pitch, the swipe goes to the next pane. */
export const INFINITY_SWIPE_SNAP_SHARE = 0.25;
/** Past the row's last pane, released past this share it switches desktop. */
export const INFINITY_SWIPE_DESKTOP_SHARE = 0.35;
/** A flick: released at least this fast (px per ms)… */
export const INFINITY_SWIPE_FLICK_SPEED = 0.5;
/** …after at least this share of the pitch goes to the next pane. */
export const INFINITY_SWIPE_FLICK_MIN_SHARE = 0.04;
/** A swipe's first event this large (px) is a mouse wheel's notch, not a trackpad. */
export const INFINITY_SWIPE_NOTCH_PX = 40;
/** The release velocity is measured over the user-driven events of this last stretch. */
export const INFINITY_SWIPE_VELOCITY_WINDOW_MS = 80;
/** Momentum decays each event by a ratio in this range, near-constant from event to event. */
const TAIL_RATIO_MIN = 0.8;
const TAIL_RATIO_MAX = 0.99;
const TAIL_RATIO_SPREAD = 0.08;
/** A pause at least this long before decaying deltas is the fingers lifting. */
const TAIL_GAP_MS = 32;
/** How far the rubber band can stretch, as a share of the pitch. */
const RUBBER_BAND_LIMIT_SHARE = 0.3;
/** The rubber band's stiffness (UIScrollView's constant). */
const RUBBER_BAND_STIFFNESS = 0.55;
/** Events kept for the release detection and velocity. */
const RECENT_EVENTS = 16;

export type InfinitySwipeAxis = "x" | "y";

interface SwipeEvent {
  readonly time: number;
  readonly delta: number;
  /** The travel after this event. */
  readonly travel: number;
}

export interface InfinitySwipe {
  readonly axis: InfinitySwipeAxis;
  /**
   * How far the content has been pushed, in screen px along the axis: positive moves it right
   * (or down), toward the pane before; negative toward the pane after.
   */
  readonly travel: number;
  /** A mouse wheel's notch (a line or page delta, or a large first step). */
  readonly notch: boolean;
  /**
   * Set once the fingers have lifted (the momentum tail started): when, and the content's
   * velocity then (px per ms, signed like `travel`), from the user-driven events.
   */
  readonly release: { readonly time: number; readonly velocity: number } | null;
  /** Decided: the rest of the swipe is swallowed until the wheel goes quiet. */
  readonly done: boolean;
  readonly recent: readonly SwipeEvent[];
}

/** A new swipe from its first event: `delta` is the content's move in px (fingers' way). */
export function startInfinitySwipe(
  axis: InfinitySwipeAxis,
  time: number,
  delta: number,
  lineOrPageDelta: boolean,
): InfinitySwipe {
  return {
    axis,
    travel: delta,
    notch: lineOrPageDelta || Math.abs(delta) >= INFINITY_SWIPE_NOTCH_PX,
    release: null,
    done: false,
    recent: [{ time, delta, travel: delta }],
  };
}

/** The content's velocity (px per ms) over the user-driven events up to index `last`. */
function userVelocity(events: readonly SwipeEvent[], last: number): number {
  const end = events[last];
  if (!end) return 0;
  let first = last;
  while (first > 0 && end.time - events[first - 1]!.time <= INFINITY_SWIPE_VELOCITY_WINDOW_MS) {
    first -= 1;
  }
  const start = events[first]!;
  const elapsed = end.time - start.time;
  // One event in the window: its own delta over a frame.
  if (elapsed <= 0) return end.delta / 16;
  // The travel between the window's first and last events, over the time between them.
  return (end.travel - start.travel) / elapsed;
}

const ratio = (events: readonly SwipeEvent[], index: number) => {
  const previous = events[index - 1]!;
  const current = events[index]!;
  if (previous.delta === 0 || Math.sign(previous.delta) !== Math.sign(current.delta)) return 0;
  return Math.abs(current.delta) / Math.abs(previous.delta);
};
const decaying = (value: number) => value >= TAIL_RATIO_MIN && value <= TAIL_RATIO_MAX;

/**
 * Where the momentum tail starts, if the events end in one: three decaying deltas at a
 * near-constant ratio, or a pause and then two decaying deltas. -1 otherwise.
 */
function tailStart(events: readonly SwipeEvent[]): number {
  const n = events.length;
  if (n >= 4) {
    const ratios = [ratio(events, n - 3), ratio(events, n - 2), ratio(events, n - 1)];
    if (ratios.every(decaying) && Math.max(...ratios) - Math.min(...ratios) <= TAIL_RATIO_SPREAD) {
      return n - 3;
    }
  }
  if (n >= 3) {
    const gap = events[n - 2]!.time - events[n - 3]!.time;
    if (gap >= TAIL_GAP_MS && decaying(ratio(events, n - 1))) return n - 2;
  }
  return -1;
}

/** The swipe after another event along its axis (a decided swipe stays as it is). */
export function continueInfinitySwipe(
  swipe: InfinitySwipe,
  time: number,
  delta: number,
): InfinitySwipe {
  if (swipe.done || swipe.release) return swipe;
  const travel = swipe.travel + delta;
  const recent = [...swipe.recent, { time, delta, travel }].slice(-RECENT_EVENTS);
  const start = tailStart(recent);
  const release = start > 0 ? { time, velocity: userVelocity(recent, start - 1) } : swipe.release;
  return { ...swipe, travel, recent, release };
}

/** The wheel went quiet with no tail seen: released now, at the last events' velocity. */
export function releaseInfinitySwipe(swipe: InfinitySwipe, time: number): InfinitySwipe {
  if (swipe.release) return swipe;
  const last = swipe.recent.at(-1);
  // A pause before the quiet means the fingers had stopped: no velocity left.
  const stopped = !last || time - last.time > INFINITY_SWIPE_END_MS + 50;
  return {
    ...swipe,
    release: {
      time,
      velocity: stopped ? 0 : userVelocity(swipe.recent, swipe.recent.length - 1),
    },
  };
}

export type InfinitySwipeDecision =
  /** Still undecided: the camera follows the fingers. */
  | { readonly kind: "follow" }
  /** To the next pane that way (1: right or down, -1: left or up). */
  | { readonly kind: "pane"; readonly direction: 1 | -1 }
  /** To the next desktop that way. */
  | { readonly kind: "desktop"; readonly direction: 1 | -1 }
  /** Back to the focused pane. */
  | { readonly kind: "back" };

/**
 * What the swipe means: undecided until it is released (or a notch), then the next pane past
 * a quarter of the pitch or on a flick, the next desktop past a larger overscroll at the
 * row's end, else back.
 */
export function decideInfinitySwipe(
  swipe: InfinitySwipe,
  input: {
    /** The on-screen distance between neighbouring panes along the axis. */
    readonly pitch: number;
    readonly hasPane: (direction: 1 | -1) => boolean;
    readonly hasDesktop: (direction: 1 | -1) => boolean;
  },
): InfinitySwipeDecision {
  if (!swipe.notch && !swipe.release) return { kind: "follow" };
  if (swipe.travel === 0 || input.pitch <= 0) return { kind: "back" };
  // Content pushed left (negative) shows what is to the right: the pane after.
  const direction: 1 | -1 = swipe.travel < 0 ? 1 : -1;
  const share = Math.abs(swipe.travel) / input.pitch;
  if (input.hasPane(direction)) {
    if (swipe.notch) return { kind: "pane", direction };
    const velocity = swipe.release?.velocity ?? 0;
    const flick =
      Math.abs(velocity) >= INFINITY_SWIPE_FLICK_SPEED &&
      Math.sign(velocity) === Math.sign(swipe.travel) &&
      share >= INFINITY_SWIPE_FLICK_MIN_SHARE;
    return share >= INFINITY_SWIPE_SNAP_SHARE || flick
      ? { kind: "pane", direction }
      : { kind: "back" };
  }
  if (swipe.axis === "x" && input.hasDesktop(direction)) {
    if (share >= INFINITY_SWIPE_DESKTOP_SHARE) return { kind: "desktop", direction };
    // A fast trackpad swipe can start with a mouse-sized delta.
    if (!swipe.release) return { kind: "follow" };
  }
  return { kind: "back" };
}

/**
 * Overscroll past the last pane: the content moves less and less the further the fingers go
 * (UIScrollView's curve), never past `limit`.
 */
export function infinityRubberBand(
  overscroll: number,
  limit: number,
  stiffness = RUBBER_BAND_STIFFNESS,
): number {
  if (limit <= 0) return 0;
  const distance = Math.abs(overscroll);
  return Math.sign(overscroll) * (1 - 1 / ((distance * stiffness) / limit + 1)) * limit;
}

export function infinitySwipeOffset(
  swipe: InfinitySwipe,
  pitch: number,
  hasPane: (direction: 1 | -1) => boolean,
): number {
  if (swipe.travel === 0) return 0;
  const direction: 1 | -1 = swipe.travel < 0 ? 1 : -1;
  const limit = pitch * RUBBER_BAND_LIMIT_SHARE;
  if (!hasPane(direction)) return infinityRubberBand(swipe.travel, limit);
  const free = pitch - limit;
  const excess = Math.abs(swipe.travel) - free;
  if (excess <= 0) return swipe.travel;
  return Math.sign(swipe.travel) * (free + infinityRubberBand(excess, limit, 1));
}
