import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { InfinityCamera } from "~/infinity.logic";
import { createLiveCamera } from "../canvas/editor/canvasCamera";
import { createInfinityCameraMotion, infinityCameraFixedPoint } from "./infinityCameraMotion";

let frames: ((time: number) => void)[] = [];
let now = 0;

function tick(ms = 16) {
  now += ms;
  const run = frames;
  frames = [];
  for (const callback of run) callback(now);
}

function setup(reduced = false) {
  const live = createLiveCamera("d", { x: 0, y: 0, zoom: 1 }, () => {});
  const crossfade = vi.fn();
  const motion = createInfinityCameraMotion({
    live,
    centre: () => ({ x: 500, y: 400 }),
    width: () => 1000,
    reducedMotion: () => reduced,
    crossfade,
  });
  return { live, motion, crossfade };
}

/** World point under a screen point. */
const worldAt = (camera: InfinityCamera, x: number, y: number) => ({
  x: (x - camera.x) / camera.zoom,
  y: (y - camera.y) / camera.zoom,
});

describe("infinityCameraMotion", () => {
  beforeEach(() => {
    frames = [];
    now = 0;
    vi.stubGlobal("requestAnimationFrame", (callback: (time: number) => void) => {
      frames.push(callback);
      return frames.length;
    });
    vi.stubGlobal("cancelAnimationFrame", () => {
      frames = [];
    });
    vi.spyOn(performance, "now").mockImplementation(() => now);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("finds the point a zoom between two cameras scales about", () => {
    const from = { x: 0, y: 0, zoom: 1 };
    const to = { x: -300, y: -200, zoom: 2 };
    const point = infinityCameraFixedPoint(from, to, { x: 0, y: 0 });
    expect(worldAt(from, point.x, point.y)).toEqual(worldAt(to, point.x, point.y));
  });

  it("zooms about a point without swimming, and ends exactly on target before saving", () => {
    const { live, motion } = setup();
    // 1x to 2x about the screen point (300, 200).
    const target = { x: -300, y: -200, zoom: 2 };
    const onEnd = vi.fn();
    motion.to(target, onEnd);
    const anchorWorld = worldAt(live.get(), 300, 200);
    let frame = 0;
    while (onEnd.mock.calls.length === 0 && frame < 200) {
      tick();
      frame += 1;
      if (onEnd.mock.calls.length === 0) {
        const shown = worldAt(live.get(), 300, 200);
        expect(shown.x).toBeCloseTo(anchorWorld.x, 6);
        expect(shown.y).toBeCloseTo(anchorWorld.y, 6);
      }
    }
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledWith(target);
    expect(live.get()).toEqual(target);
    expect(motion.target()).toBeNull();
  });

  it("keeps its velocity when retargeted mid-flight, approaching each target monotonically", () => {
    const { live, motion } = setup();
    motion.to({ x: -400, y: 0, zoom: 1 }, () => {});
    const xs: number[] = [live.get().x];
    for (let index = 0; index < 6; index += 1) {
      tick();
      xs.push(live.get().x);
    }
    const before = xs.at(-1)! - xs.at(-2)!;
    // The next pane: further on, same direction.
    motion.to({ x: -800, y: 0, zoom: 1 }, () => {});
    tick();
    const after = live.get().x - xs.at(-1)!;
    // No stop and restart: the step after the retarget is at least as fast as the one before.
    expect(after).toBeLessThanOrEqual(before);
    let previous = live.get().x;
    for (let index = 0; index < 120; index += 1) {
      tick();
      expect(live.get().x).toBeLessThanOrEqual(previous + 1e-9);
      previous = live.get().x;
    }
    expect(live.get().x).toBe(-800);
  });

  it("carries a swipe's velocity, even springing back to where it started", () => {
    const { live, motion } = setup();
    motion.to({ x: 0, y: 0, zoom: 1 }, () => {}, { x: -1500, y: 0, zoom: 0 });
    tick();
    // Thrown left first, then back.
    expect(live.get().x).toBeLessThan(-5);
    for (let index = 0; index < 120; index += 1) tick();
    expect(live.get().x).toBe(0);
  });

  it("stops when anything else moves the camera", () => {
    const { live, motion } = setup();
    const onEnd = vi.fn();
    motion.to({ x: -400, y: 0, zoom: 1 }, onEnd);
    tick();
    live.preview({ x: 10, y: 10, zoom: 1 });
    for (let index = 0; index < 60; index += 1) tick();
    expect(live.get()).toEqual({ x: 10, y: 10, zoom: 1 });
    expect(onEnd).not.toHaveBeenCalled();
  });

  it("lands at once under Reduce Motion, crossfading only a move longer than the canvas", () => {
    const { live, motion, crossfade } = setup(true);
    const onEnd = vi.fn();
    motion.to({ x: -200, y: 0, zoom: 1 }, onEnd);
    expect(live.get()).toEqual({ x: -200, y: 0, zoom: 1 });
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(crossfade).not.toHaveBeenCalled();
    motion.to({ x: -3000, y: 0, zoom: 1 }, onEnd);
    expect(crossfade).toHaveBeenCalledTimes(1);
  });
});
