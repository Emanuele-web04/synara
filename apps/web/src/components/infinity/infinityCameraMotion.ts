import type { InfinityCamera } from "~/infinity.logic";
import { stepSpring, type SpringConfig } from "~/lib/spring";
import type { CanvasLiveCamera } from "../canvas/editor/canvasCamera";

/** Critically damped: the camera never overshoots its target. */
export const INFINITY_CAMERA_SPRING: SpringConfig = { response: 0.34, dampingFraction: 1 };

/** Screen px per second the camera moves (x, y) and zoom per second (zoom). */
export interface InfinityCameraVelocity {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

const NO_VELOCITY: InfinityCameraVelocity = { x: 0, y: 0, zoom: 0 };

interface Point {
  readonly x: number;
  readonly y: number;
}

/**
 * The screen point showing the same world point under both cameras (the point a zoom between
 * them scales about); with no zoom change there is none, and `fallback` is used.
 */
export function infinityCameraFixedPoint(
  from: InfinityCamera,
  to: InfinityCamera,
  fallback: Point,
): Point {
  const dz = to.zoom - from.zoom;
  if (Math.abs(dz) < 1e-6) return fallback;
  return {
    x: (from.x * to.zoom - to.x * from.zoom) / dz,
    y: (from.y * to.zoom - to.y * from.zoom) / dz,
  };
}

interface Anchored {
  readonly wx: number;
  readonly wy: number;
  readonly lz: number;
}

function toAnchored(camera: InfinityCamera, anchor: Point): Anchored {
  return {
    wx: (anchor.x - camera.x) / camera.zoom,
    wy: (anchor.y - camera.y) / camera.zoom,
    lz: Math.log(camera.zoom),
  };
}

function fromAnchored(state: Anchored, anchor: Point): InfinityCamera {
  const zoom = Math.exp(state.lz);
  return { zoom, x: anchor.x - state.wx * zoom, y: anchor.y - state.wy * zoom };
}

/** A camera velocity as the anchored state's (world units and log-zoom per second). */
function velocityToAnchored(
  camera: InfinityCamera,
  velocity: InfinityCameraVelocity,
  anchor: Point,
): Anchored {
  const wx = (anchor.x - camera.x) / camera.zoom;
  const wy = (anchor.y - camera.y) / camera.zoom;
  return {
    wx: -(velocity.x + wx * velocity.zoom) / camera.zoom,
    wy: -(velocity.y + wy * velocity.zoom) / camera.zoom,
    lz: velocity.zoom / camera.zoom,
  };
}

/** The camera's velocity (screen px and zoom per second) from the anchored state's. */
function velocityFromAnchored(state: Anchored, velocity: Anchored): InfinityCameraVelocity {
  const zoom = Math.exp(state.lz);
  const dz = zoom * velocity.lz;
  return {
    zoom: dz,
    x: -(velocity.wx * zoom + state.wx * dz),
    y: -(velocity.wy * zoom + state.wy * dz),
  };
}

export interface InfinityCameraMotion {
  /**
   * Moves toward `target`, from where the camera shows now (a running move is retargeted and
   * keeps its velocity; `velocity` hands one over, a swipe's). `onEnd` gets the exact target.
   */
  readonly to: (
    target: InfinityCamera,
    onEnd: (camera: InfinityCamera) => void,
    velocity?: InfinityCameraVelocity,
  ) => void;
  /** Stops where it is (no end). */
  readonly stop: () => void;
  /** Where the running move ends, or null. */
  readonly target: () => InfinityCamera | null;
}

export function createInfinityCameraMotion(input: {
  readonly live: CanvasLiveCamera;
  /** The default anchor for moves without a zoom change: the canvas's middle. */
  readonly centre: () => Point;
  /** The canvas's width: under Reduce Motion, a move longer than it crossfades. */
  readonly width: () => number;
  readonly reducedMotion: () => boolean;
  /** Fades the world layer in at the destination (Reduce Motion's long move). */
  readonly crossfade: () => void;
  readonly config?: SpringConfig;
}): InfinityCameraMotion {
  const config = input.config ?? INFINITY_CAMERA_SPRING;
  let frame = 0;
  let running: {
    target: InfinityCamera;
    anchor: Point;
    state: Anchored;
    velocity: Anchored;
    goal: Anchored;
    shown: InfinityCamera;
    last: number;
    onEnd: (camera: InfinityCamera) => void;
  } | null = null;

  const stop = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    running = null;
  };

  const step = (now: number) => {
    frame = 0;
    const motion = running;
    if (!motion) return;
    // Someone else moved the camera (a wheel, a pan): they have it now.
    if (input.live.get() !== motion.shown) {
      running = null;
      return;
    }
    const dt = Math.min(1 / 30, Math.max(0, (now - motion.last) / 1000));
    motion.last = now;
    const x = stepSpring(motion.state.wx, motion.velocity.wx, motion.goal.wx, config, dt);
    const y = stepSpring(motion.state.wy, motion.velocity.wy, motion.goal.wy, config, dt);
    const z = stepSpring(motion.state.lz, motion.velocity.lz, motion.goal.lz, config, dt);
    motion.state = { wx: x.value, wy: y.value, lz: z.value };
    motion.velocity = { wx: x.velocity, wy: y.velocity, lz: z.velocity };
    const camera = fromAnchored(motion.state, motion.anchor);
    const target = motion.target;
    const speed = Math.hypot(motion.velocity.wx, motion.velocity.wy) * camera.zoom;
    const atRest =
      Math.abs(camera.x - target.x) < 0.25 &&
      Math.abs(camera.y - target.y) < 0.25 &&
      Math.abs(motion.state.lz - motion.goal.lz) < 1e-4 &&
      speed < 4 &&
      Math.abs(motion.velocity.lz) < 1e-3;
    if (atRest) {
      // Exactly on target, then committed.
      running = null;
      input.live.preview(target);
      motion.onEnd(target);
      return;
    }
    input.live.preview(camera);
    motion.shown = input.live.get();
    frame = requestAnimationFrame(step);
  };

  return {
    to: (target, onEnd, velocity) => {
      const from = input.live.get();
      if (input.reducedMotion()) {
        stop();
        // How far the content in the middle travels, on screen.
        const centre = input.centre();
        const wx = (centre.x - from.x) / from.zoom;
        const wy = (centre.y - from.y) / from.zoom;
        const travel = Math.hypot(
          wx * target.zoom + target.x - centre.x,
          wy * target.zoom + target.y - centre.y,
        );
        const zoomed = Math.abs(Math.log(target.zoom / from.zoom)) > Math.log(2);
        input.live.preview(target);
        onEnd(target);
        if (travel > input.width() || zoomed) input.crossfade();
        return;
      }
      // The velocity it moves with now, in screen terms, carries into the new target.
      const current = running;
      const handed = velocity ?? NO_VELOCITY;
      const carried = current ? velocityFromAnchored(current.state, current.velocity) : NO_VELOCITY;
      const cameraVelocity = {
        x: carried.x + handed.x,
        y: carried.y + handed.y,
        zoom: carried.zoom + handed.zoom,
      };
      const anchor = infinityCameraFixedPoint(from, target, input.centre());
      running = {
        target,
        anchor,
        state: toAnchored(from, anchor),
        velocity: velocityToAnchored(from, cameraVelocity, anchor),
        goal: toAnchored(target, anchor),
        shown: from,
        last: performance.now(),
        onEnd,
      };
      if (!frame) frame = requestAnimationFrame(step);
    },
    stop,
    target: () => running?.target ?? null,
  };
}
