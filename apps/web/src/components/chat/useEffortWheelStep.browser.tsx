// FILE: useEffortWheelStep.browser.tsx
// Purpose: Wheel capture, pass-through and accumulation of the shared effort wheel hook.
// Layer: Web browser tests
// Depends on: useEffortWheelStep and a real React/browser runtime.

import { afterEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

import { EFFORT_WHEEL_STEP_PX } from "./ComposerEffortBars.logic";
import { useEffortWheelStep } from "./useEffortWheelStep";

function WheelTarget(props: {
  disabled?: boolean;
  onWheel?: () => void;
  onStep: (direction: 1 | -1) => void;
}) {
  const ref = useEffortWheelStep<HTMLDivElement>(props);
  return (
    <div>
      <div ref={ref} data-testid="wheel-target" style={{ width: 40, height: 20 }} />
      <div data-testid="wheel-outside" style={{ width: 40, height: 20 }} />
    </div>
  );
}

// Returns whether the hook cancelled the event, i.e. kept the page from scrolling.
function wheelOver(testId: string, init: WheelEventInit): boolean {
  const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, ...init });
  page.getByTestId(testId).element().dispatchEvent(event);
  return event.defaultPrevented;
}

describe("useEffortWheelStep", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("steps once per notch, up for more effort and down for less", async () => {
    const onStep = vi.fn();
    const onWheel = vi.fn();
    const screen = await render(<WheelTarget onStep={onStep} onWheel={onWheel} />);
    try {
      expect(wheelOver("wheel-target", { deltaY: -100 })).toBe(true);
      expect(wheelOver("wheel-target", { deltaY: 100 })).toBe(true);
      expect(onStep.mock.calls).toEqual([[1], [-1]]);
      expect(onWheel).toHaveBeenCalledTimes(2);
    } finally {
      await screen.unmount();
    }
  });

  it("collects small trackpad deltas into one step", async () => {
    const onStep = vi.fn();
    const screen = await render(<WheelTarget onStep={onStep} />);
    try {
      for (let index = 0; index < 3; index += 1) {
        expect(wheelOver("wheel-target", { deltaY: -EFFORT_WHEEL_STEP_PX / 4 })).toBe(true);
      }
      expect(onStep).not.toHaveBeenCalled();
      wheelOver("wheel-target", { deltaY: -EFFORT_WHEEL_STEP_PX / 4 });
      expect(onStep.mock.calls).toEqual([[1]]);
    } finally {
      await screen.unmount();
    }
  });

  it("lets pinch-zoom and wheel elsewhere through", async () => {
    const onStep = vi.fn();
    const screen = await render(<WheelTarget onStep={onStep} />);
    try {
      expect(wheelOver("wheel-target", { deltaY: -100, ctrlKey: true })).toBe(false);
      expect(wheelOver("wheel-target", { deltaX: -100 })).toBe(false);
      expect(wheelOver("wheel-outside", { deltaY: -100 })).toBe(false);
      expect(onStep).not.toHaveBeenCalled();
    } finally {
      await screen.unmount();
    }
  });

  it("still holds the page while disabled but never steps", async () => {
    const onStep = vi.fn();
    const onWheel = vi.fn();
    const screen = await render(<WheelTarget disabled onStep={onStep} onWheel={onWheel} />);
    try {
      expect(wheelOver("wheel-target", { deltaY: -100 })).toBe(true);
      expect(onStep).not.toHaveBeenCalled();
      expect(onWheel).not.toHaveBeenCalled();
    } finally {
      await screen.unmount();
    }
  });
});
