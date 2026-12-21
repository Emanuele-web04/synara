import { describe, expect, it } from "vitest";

import { isSpringAtRest, stepSpring } from "./spring";

function run(config: { response: number; dampingFraction: number }, velocity = 0) {
  let state = { value: 0, velocity };
  const values: number[] = [];
  for (let frame = 0; frame < 120; frame += 1) {
    state = stepSpring(state.value, state.velocity, 100, config, 1 / 60);
    values.push(state.value);
  }
  return { values, state };
}

describe("spring", () => {
  it("comes to rest on its target without overshoot when critically damped", () => {
    const { values, state } = run({ response: 0.34, dampingFraction: 1 });
    expect(Math.max(...values)).toBeLessThanOrEqual(100 + 1e-6);
    // Monotonic approach.
    for (let index = 1; index < values.length; index += 1) {
      expect(values[index]!).toBeGreaterThanOrEqual(values[index - 1]! - 1e-9);
    }
    expect(isSpringAtRest(state.value, state.velocity, 100, { value: 0.25, velocity: 1 })).toBe(
      true,
    );
  });

  it("overshoots a little when under-damped", () => {
    const { values } = run({ response: 0.3, dampingFraction: 0.85 });
    expect(Math.max(...values)).toBeGreaterThan(100);
    expect(Math.max(...values)).toBeLessThan(105);
  });

  it("carries a starting velocity", () => {
    const resting = stepSpring(0, 0, 100, { response: 0.34, dampingFraction: 1 }, 1 / 60);
    const thrown = stepSpring(0, 2000, 100, { response: 0.34, dampingFraction: 1 }, 1 / 60);
    expect(thrown.value).toBeGreaterThan(resting.value + 20);
  });
});
