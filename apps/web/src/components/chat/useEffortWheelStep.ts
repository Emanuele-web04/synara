// FILE: useEffortWheelStep.ts
// Purpose: Mouse-wheel stepping for the composer effort controls (the bars beside the model
//   trigger and the model picker's effort slider): one effort level per wheel notch or short
//   trackpad travel, with the page held still only while the pointer is over the control.
// Layer: Chat composer interaction hook
// Depends on: the pure wheel accumulator in ComposerEffortBars.logic.

import { type RefObject, useEffect, useEffectEvent, useRef } from "react";

import {
  accumulateEffortWheel,
  type EffortWheelState,
  INITIAL_EFFORT_WHEEL_STATE,
} from "./ComposerEffortBars.logic";

type EffortWheelStepOptions = {
  /** Wheel over the control is still captured (so nothing scrolls under it) but never steps. */
  disabled?: boolean | undefined;
  /** Runs for every captured, enabled wheel event, before any step it completes. */
  onWheel?: (() => void) | undefined;
  /** +1 is more effort (wheel up), -1 is less. Clamping at the ladder ends is the caller's. */
  onStep: (direction: 1 | -1) => void;
};

// Attach the returned ref to the control's element; it must be mounted with the component.
export function useEffortWheelStep<T extends HTMLElement>(
  options: EffortWheelStepOptions,
): RefObject<T | null> {
  const elementRef = useRef<T | null>(null);
  const wheelStateRef = useRef<EffortWheelState>(INITIAL_EFFORT_WHEEL_STATE);

  const handleWheel = useEffectEvent((event: WheelEvent) => {
    // Pinch-zoom arrives as ctrl+wheel; leave it to the browser.
    if (event.ctrlKey || event.deltaY === 0) return;
    // Only this element listens, so the page scrolls normally everywhere else.
    event.preventDefault();
    if (options.disabled) return;
    options.onWheel?.();
    const step = accumulateEffortWheel(wheelStateRef.current, event);
    wheelStateRef.current = step.state;
    if (step.direction !== null) options.onStep(step.direction);
  });

  useEffect(() => {
    const element = elementRef.current;
    if (!element) return;
    // React's onWheel is passive and cannot cancel the scroll, so listen natively.
    const listener = (event: WheelEvent) => handleWheel(event);
    element.addEventListener("wheel", listener, { passive: false });
    return () => element.removeEventListener("wheel", listener);
  }, []);

  return elementRef;
}
