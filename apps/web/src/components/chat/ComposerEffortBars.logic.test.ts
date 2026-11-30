import { describe, expect, it } from "vitest";

import {
  accumulateEffortWheel,
  EFFORT_WHEEL_STEP_PX,
  type EffortWheelState,
  INITIAL_EFFORT_WHEEL_STATE,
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
