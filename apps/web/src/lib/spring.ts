export interface SpringConfig {
  /** Seconds the spring takes to swing once (its period, undamped). */
  readonly response: number;
  /** 1 is critically damped (no overshoot); under 1 bounces a little. */
  readonly dampingFraction: number;
}

/** The step the integration takes, at most (seconds): stable for any frame rate. */
const MAX_STEP = 1 / 240;

/**
 * Advances one value by `dt` seconds: semi-implicit Euler in small steps, unit mass, with the
 * stiffness and damping the response and damping fraction give.
 */
export function stepSpring(
  value: number,
  velocity: number,
  target: number,
  config: SpringConfig,
  dt: number,
): { value: number; velocity: number } {
  const omega = (2 * Math.PI) / Math.max(1e-3, config.response);
  const stiffness = omega * omega;
  const damping = 2 * config.dampingFraction * omega;
  let x = value;
  let v = velocity;
  let remaining = Math.max(0, dt);
  while (remaining > 0) {
    const step = Math.min(MAX_STEP, remaining);
    v += (-stiffness * (x - target) - damping * v) * step;
    x += v * step;
    remaining -= step;
  }
  return { value: x, velocity: v };
}

/** Close enough to rest on the target that the next frame would not show a difference. */
export function isSpringAtRest(
  value: number,
  velocity: number,
  target: number,
  epsilon: { readonly value: number; readonly velocity: number },
): boolean {
  return Math.abs(value - target) <= epsilon.value && Math.abs(velocity) <= epsilon.velocity;
}

/** The stiffness (per s²) a config gives, for tests and tuning. */
export function springStiffness(config: SpringConfig): number {
  const omega = (2 * Math.PI) / config.response;
  return omega * omega;
}
