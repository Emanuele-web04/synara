import { describe, expect, it } from "vitest";

import {
  INFINITY_WHEEL_AXIS_DECIDE_PX,
  INFINITY_WHEEL_SIDEWAYS_RATIO,
  decideInfinityWheelAxis,
} from "./infinityWheelRouting";

describe("decideInfinityWheelAxis", () => {
  it("waits until the gesture has travelled far enough to tell", () => {
    expect(decideInfinityWheelAxis(2, 1, false)).toBeNull();
    expect(decideInfinityWheelAxis(0, INFINITY_WHEEL_AXIS_DECIDE_PX - 0.5, false)).toBeNull();
    expect(decideInfinityWheelAxis(0, INFINITY_WHEEL_AXIS_DECIDE_PX, false)).toBe("y");
  });

  it("reads a mouse wheel's notch at once", () => {
    expect(decideInfinityWheelAxis(0, 1, true)).toBe("y");
    expect(decideInfinityWheelAxis(1, 0, true)).toBe("x");
  });

  it("counts a gesture as sideways only when it clearly is", () => {
    // A scroll that leans sideways stays a scroll.
    expect(decideInfinityWheelAxis(6, 5, false)).toBe("y");
    expect(decideInfinityWheelAxis(INFINITY_WHEEL_SIDEWAYS_RATIO * 3 - 0.1, 3, false)).toBe("y");
    expect(decideInfinityWheelAxis(INFINITY_WHEEL_SIDEWAYS_RATIO * 3, 3, false)).toBe("x");
    expect(decideInfinityWheelAxis(-12, 1, false)).toBe("x");
  });
});
