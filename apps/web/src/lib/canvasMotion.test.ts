import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CANVAS_MOTION_MAX_HOLD_MS,
  CANVAS_MOTION_QUIET_MS,
  createCanvasMotionHold,
  isCanvasMoving,
  noteCanvasMotion,
  resetCanvasMotion,
} from "./canvasMotion";

describe("canvasMotion", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetCanvasMotion();
  });

  afterEach(() => {
    resetCanvasMotion();
    vi.useRealTimers();
  });

  it("runs work at once while the canvas is still", () => {
    const work = vi.fn();
    createCanvasMotionHold(work).request();
    expect(work).toHaveBeenCalledTimes(1);
  });

  it("holds repeated requests while the canvas moves and runs them once when it rests", () => {
    const work = vi.fn();
    const hold = createCanvasMotionHold(work);
    for (let elapsed = 0; elapsed < 320; elapsed += 16) {
      noteCanvasMotion();
      hold.request();
      vi.advanceTimersByTime(16);
    }
    expect(isCanvasMoving()).toBe(true);
    expect(work).not.toHaveBeenCalled();
    vi.advanceTimersByTime(CANVAS_MOTION_QUIET_MS);
    expect(isCanvasMoving()).toBe(false);
    expect(work).toHaveBeenCalledTimes(1);
    hold.request();
    expect(work).toHaveBeenCalledTimes(2);
  });

  it("never holds work longer than the cap, however long the canvas moves", () => {
    const work = vi.fn();
    const hold = createCanvasMotionHold(work);
    noteCanvasMotion();
    hold.request();
    for (let elapsed = 0; elapsed <= CANVAS_MOTION_MAX_HOLD_MS; elapsed += 20) {
      noteCanvasMotion();
      vi.advanceTimersByTime(20);
    }
    expect(work).toHaveBeenCalledTimes(1);
  });

  it("drops held work when cancelled", () => {
    const work = vi.fn();
    const hold = createCanvasMotionHold(work);
    noteCanvasMotion();
    hold.request();
    hold.cancel();
    vi.advanceTimersByTime(CANVAS_MOTION_MAX_HOLD_MS);
    expect(work).not.toHaveBeenCalled();
  });
});
