/** One mouse-wheel notch (about 100px in Chromium, 3 lines in Firefox) steps once; trackpad pans accumulate. */
export const EFFORT_WHEEL_STEP_PX = 40;
const WHEEL_LINE_PX = 16;
const WHEEL_PAGE_PX = 400;
const WHEEL_GESTURE_GAP_MS = 250;

export type EffortWheelState = {
  readonly accumulatedPx: number;
  readonly lastTimeStamp: number;
};

export const INITIAL_EFFORT_WHEEL_STATE: EffortWheelState = {
  accumulatedPx: 0,
  lastTimeStamp: Number.NEGATIVE_INFINITY,
};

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

export function stepEffortLadderIndex(
  index: number,
  direction: 1 | -1,
  levelCount: number,
): number | null {
  if (levelCount < 1) return null;
  return Math.min(Math.max(index + direction, 0), levelCount - 1);
}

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
