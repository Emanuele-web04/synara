/** The canvas counts as moving this long after its last frame (a wheel's events leave gaps). */
export const CANVAS_MOTION_QUIET_MS = 120;
/** Work held for a moving canvas runs anyway after this long, so a long pan never starves it. */
export const CANVAS_MOTION_MAX_HOLD_MS = 1_000;

let movingUntil = 0;

/** A canvas moved its camera or a pane this frame. */
export function noteCanvasMotion(): void {
  movingUntil = performance.now() + CANVAS_MOTION_QUIET_MS;
}

export function isCanvasMoving(): boolean {
  return performance.now() < movingUntil;
}

export function resetCanvasMotion(): void {
  movingUntil = 0;
}

export interface CanvasMotionHold {
  /** Runs the work now, or once the canvas rests (or has held it long enough). */
  readonly request: () => void;
  readonly cancel: () => void;
}

/** Wraps recurring work that would drop frames while a canvas moves. */
export function createCanvasMotionHold(work: () => void): CanvasMotionHold {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const attempt = (deadline: number) => {
    timer = null;
    const now = performance.now();
    const waitMs = Math.min(movingUntil, deadline) - now;
    if (waitMs > 0) {
      timer = setTimeout(attempt, waitMs, deadline);
      return;
    }
    work();
  };
  return {
    request: () => {
      if (timer === null) attempt(performance.now() + CANVAS_MOTION_MAX_HOLD_MS);
    },
    cancel: () => {
      if (timer !== null) clearTimeout(timer);
      timer = null;
    },
  };
}
