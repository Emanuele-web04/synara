import { describe, expect, it } from "vitest";

import {
  accumulateEffortWheel,
  EFFORT_WHEEL_STEP_PX,
  type EffortWheelState,
  INITIAL_EFFORT_WHEEL_STATE,
  resolveEffortSliderKeyIndex,
  stepEffortLadderIndex,
} from "./ComposerEffortBars.logic";

function wheel(deltaY: number, timeStamp: number, deltaMode = 0) {
  return { deltaY, deltaMode, timeStamp };
}

describe("accumulateEffortWheel", () => {
  it("maps wheel up to more effort and wheel down to less", () => {
    expect(accumulateEffortWheel(INITIAL_EFFORT_WHEEL_STATE, wheel(-100, 0)).direction).toBe(1);
    expect(accumulateEffortWheel(INITIAL_EFFORT_WHEEL_STATE, wheel(100, 0)).direction).toBe(-1);
  });

  it("steps once per Firefox line-mode notch", () => {
    expect(accumulateEffortWheel(INITIAL_EFFORT_WHEEL_STATE, wheel(3, 0, 1)).direction).toBe(-1);
  });

  it("collects small trackpad deltas into one step and then starts over", () => {
    let state: EffortWheelState = INITIAL_EFFORT_WHEEL_STATE;
    const directions: Array<1 | -1 | null> = [];
    for (let index = 0; index < 5; index += 1) {
      const result = accumulateEffortWheel(state, wheel(-EFFORT_WHEEL_STEP_PX / 4, index * 16));
      state = result.state;
      directions.push(result.direction);
    }
    expect(directions).toEqual([null, null, null, 1, null]);
    expect(state.accumulatedPx).toBe(-EFFORT_WHEEL_STEP_PX / 4);
  });

  it("drops travel collected the other way or before a pause", () => {
    const partial = accumulateEffortWheel(
      INITIAL_EFFORT_WHEEL_STATE,
      wheel(-(EFFORT_WHEEL_STEP_PX - 1), 0),
    ).state;

    expect(accumulateEffortWheel(partial, wheel(1, 16))).toEqual({
      state: { accumulatedPx: 1, lastTimeStamp: 16 },
      direction: null,
    });
    expect(accumulateEffortWheel(partial, wheel(-1, 1_000)).direction).toBeNull();
    expect(accumulateEffortWheel(partial, wheel(-1, 16)).direction).toBe(1);
  });
});

describe("stepEffortLadderIndex", () => {
  it("moves one level up or down", () => {
    expect(stepEffortLadderIndex(1, 1, 4)).toBe(2);
    expect(stepEffortLadderIndex(1, -1, 4)).toBe(0);
  });

  it("clamps at both ends", () => {
    expect(stepEffortLadderIndex(3, 1, 4)).toBe(3);
    expect(stepEffortLadderIndex(0, -1, 4)).toBe(0);
  });

  it("has no step on an empty ladder", () => {
    expect(stepEffortLadderIndex(0, 1, 0)).toBeNull();
  });
});

describe("resolveEffortSliderKeyIndex", () => {
  it.each([
    ["ArrowUp", 1, 2],
    ["ArrowRight", 1, 2],
    ["ArrowDown", 1, 0],
    ["ArrowLeft", 1, 0],
    ["Home", 2, 0],
    ["End", 1, 3],
  ] as const)("maps %s from level %i to %i", (key, index, expected) => {
    expect(resolveEffortSliderKeyIndex(key, index, 4)).toBe(expected);
  });

  it("clamps at both ends", () => {
    expect(resolveEffortSliderKeyIndex("ArrowUp", 3, 4)).toBe(3);
    expect(resolveEffortSliderKeyIndex("ArrowLeft", 0, 4)).toBe(0);
  });

  it("ignores other keys and an empty ladder", () => {
    expect(resolveEffortSliderKeyIndex("Enter", 1, 4)).toBeNull();
    expect(resolveEffortSliderKeyIndex("PageUp", 1, 4)).toBeNull();
    expect(resolveEffortSliderKeyIndex("ArrowUp", 0, 0)).toBeNull();
  });
});
