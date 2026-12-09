// FILE: ComposerEffortBars.logic.ts
// Purpose: Turns raw wheel and keyboard input over the composer effort controls (the bars
//   beside the model trigger and the picker's effort slider) into discrete effort steps.
// Layer: Chat composer state helpers
// Depends on: nothing; pure so wheel feel is unit-testable without a browser.

/** Wheel travel, in CSS pixels, that counts as one effort step. One mouse-wheel notch
 *  (about 100px in Chromium, 3 lines in Firefox) steps once; trackpad pans accumulate. */
export const EFFORT_WHEEL_STEP_PX = 40;
const WHEEL_LINE_PX = 16;
const WHEEL_PAGE_PX = 400;
/** A pause this long starts a fresh gesture, so stale trackpad remainders never step. */
const WHEEL_GESTURE_GAP_MS = 250;

export type EffortWheelState = {
  readonly accumulatedPx: number;
  readonly lastTimeStamp: number;
};

export const INITIAL_EFFORT_WHEEL_STATE: EffortWheelState = {
  accumulatedPx: 0,
  lastTimeStamp: Number.NEGATIVE_INFINITY,
};

// Wheel up (negative deltaY) means more effort, wheel down means less. Reversing
// direction drops the travel collected the other way, so a reversal answers at once.
export function accumulateEffortWheel(
  state: EffortWheelState,
  event: Pick<WheelEvent, "deltaY" | "deltaMode" | "timeStamp">,
): { readonly state: EffortWheelState; readonly direction: 1 | -1 | null } {
  const unit = event.deltaMode === 1 ? WHEEL_LINE_PX : event.deltaMode === 2 ? WHEEL_PAGE_PX : 1;
  const deltaPx = event.deltaY * unit;
  const freshGesture = event.timeStamp - state.lastTimeStamp > WHEEL_GESTURE_GAP_MS;
  const carriedPx =
    freshGesture || Math.sign(state.accumulatedPx) === -Math.sign(deltaPx)
      ? 0
      : state.accumulatedPx;
  const accumulatedPx = carriedPx + deltaPx;
  if (Math.abs(accumulatedPx) < EFFORT_WHEEL_STEP_PX) {
    return { state: { accumulatedPx, lastTimeStamp: event.timeStamp }, direction: null };
  }
  return {
    state: { accumulatedPx: 0, lastTimeStamp: event.timeStamp },
    direction: accumulatedPx < 0 ? 1 : -1,
  };
}

// One step along a ladder of `levelCount` levels from `index`: +1 is more effort, -1 less.
// Clamps at both ends; null for an empty ladder.
export function stepEffortLadderIndex(
  index: number,
  direction: 1 | -1,
  levelCount: number,
): number | null {
  if (levelCount < 1) return null;
  return Math.min(Math.max(index + direction, 0), levelCount - 1);
}

// Slider keys over the bars: ArrowUp/ArrowRight raise one level, ArrowDown/ArrowLeft lower
// one, Home/End jump to the ends. Returns the target ladder index, clamped, or null for a
// key the bars do not handle.
export function resolveEffortSliderKeyIndex(
  key: string,
  index: number,
  levelCount: number,
): number | null {
  const lastIndex = levelCount - 1;
  if (lastIndex < 0) return null;
  switch (key) {
    case "ArrowUp":
    case "ArrowRight":
      return stepEffortLadderIndex(index, 1, levelCount);
    case "ArrowDown":
    case "ArrowLeft":
      return stepEffortLadderIndex(index, -1, levelCount);
    case "Home":
      return 0;
    case "End":
      return lastIndex;
    default:
      return null;
  }
}
