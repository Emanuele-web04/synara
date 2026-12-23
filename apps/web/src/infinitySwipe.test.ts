import { describe, expect, it } from "vitest";

import {
  INFINITY_SWIPE_END_MS,
  continueInfinitySwipe,
  decideInfinitySwipe,
  infinityRubberBand,
  infinitySwipeOffset,
  releaseInfinitySwipe,
  startInfinitySwipe,
  type InfinitySwipe,
} from "./infinitySwipe";

const PITCH = 459;
const both = () => true;
const none = () => false;

interface Recorded {
  readonly swipe: InfinitySwipe;
  /** When each event came. */
  readonly times: readonly number[];
}

/** Feeds `deltas`, `every` ms apart (a gap before index `gapAt` if given). */
function feed(
  deltas: readonly number[],
  every: number,
  gap?: { at: number; ms: number },
): Recorded {
  let time = 0;
  const times = [time];
  let swipe = startInfinitySwipe("x", time, deltas[0]!, false);
  for (let index = 1; index < deltas.length; index += 1) {
    time += every + (gap && gap.at === index ? gap.ms : 0);
    times.push(time);
    swipe = continueInfinitySwipe(swipe, time, deltas[index]!);
  }
  return { swipe, times };
}

/** `count` momentum deltas decaying from `from` by `ratio` each. */
const tail = (from: number, ratio: number, count: number) =>
  Array.from({ length: count }, (_, index) => from * ratio ** (index + 1));

const decide = (
  swipe: InfinitySwipe,
  hasPane: (direction: 1 | -1) => boolean = both,
  hasDesktop: (direction: 1 | -1) => boolean = none,
) => decideInfinitySwipe(swipe, { pitch: PITCH, hasPane, hasDesktop });

describe("infinitySwipe", () => {
  it("releases where the momentum tail starts, with the user phase's velocity", () => {
    // Fingers left for 10 events of 12px, 8ms apart, then macOS's tail at 0.93 per event.
    const user = Array.from({ length: 10 }, () => -12);
    const recorded = feed([...user, ...tail(-12, 0.93, 40)], 8);
    const release = recorded.swipe.release!;
    // Recognised on the third decaying event, long before the tail's silence.
    expect(release.time).toBe(recorded.times[user.length + 2]);
    expect(release.time).toBeLessThan(recorded.times.at(-1)! + INFINITY_SWIPE_END_MS);
    // 12px per 8ms, the content moving left.
    expect(release.velocity).toBeCloseTo(-1.5, 1);
    expect(decide(recorded.swipe)).toEqual({ kind: "pane", direction: 1 });
  });

  it("follows the fingers until released: never decided mid-gesture, however far", () => {
    const dragging = feed(
      Array.from({ length: 40 }, () => -12),
      8,
    );
    expect(Math.abs(dragging.swipe.travel) / PITCH).toBeGreaterThan(0.5);
    expect(dragging.swipe.release).toBeNull();
    expect(decide(dragging.swipe)).toEqual({ kind: "follow" });
  });

  it("springs back after a slow drag released short of a quarter of the pitch", () => {
    const slow = feed(
      Array.from({ length: 20 }, () => -2),
      16,
    );
    expect(slow.swipe.release).toBeNull();
    // No tail: the wheel's quiet is the release.
    const released = releaseInfinitySwipe(slow.swipe, slow.times.at(-1)! + INFINITY_SWIPE_END_MS);
    expect(Math.abs(released.release!.velocity)).toBeLessThan(0.2);
    expect(decide(released)).toEqual({ kind: "back" });
  });

  it("goes on a fast flick short of the quarter, and never against it", () => {
    const flick = feed([-20, -20, -20, ...tail(-20, 0.93, 30)], 8);
    expect(Math.abs(flick.swipe.travel) / PITCH).toBeLessThan(0.25);
    expect(flick.swipe.release!.velocity).toBeLessThan(-0.5);
    expect(decide(flick.swipe)).toEqual({ kind: "pane", direction: 1 });
    // Pushed one way, then flicked back: the velocity points away from the travel.
    const back = feed(
      [
        ...Array.from({ length: 6 }, () => -30),
        ...Array.from({ length: 10 }, () => 12),
        ...tail(12, 0.93, 3),
      ],
      8,
    );
    expect(back.swipe.travel).toBeLessThan(0);
    expect(back.swipe.release!.velocity).toBeGreaterThan(0);
    expect(decide(back.swipe)).toEqual({ kind: "back" });
  });

  it("releases on a pause followed by decaying deltas", () => {
    const paused = feed([-10, -10, -10, -10, -10, -9, -8.4], 8, { at: 5, ms: 40 });
    expect(paused.swipe.release?.time).toBe(paused.times[6]);
    expect(paused.swipe.release!.velocity).toBeCloseTo(-1.25, 1);
  });

  it("steps one pane on a mouse wheel's notch at once", () => {
    expect(decide(startInfinitySwipe("x", 0, 100, false))).toEqual({
      kind: "pane",
      direction: -1,
    });
    // Line deltas are a mouse wheel too, however small.
    expect(decide(startInfinitySwipe("y", 0, -16, true))).toEqual({ kind: "pane", direction: 1 });
  });

  it("stretches a rubber band past the row's end, and switches desktop past a larger overscroll", () => {
    const long = feed([...Array.from({ length: 15 }, () => -12), ...tail(-12, 0.93, 4)], 8);
    expect(Math.abs(long.swipe.travel) / PITCH).toBeGreaterThan(0.35);
    const offset = infinitySwipeOffset(long.swipe, PITCH, none);
    expect(offset).toBeLessThan(0);
    expect(Math.abs(offset)).toBeLessThan(Math.abs(long.swipe.travel) / 2);
    expect(decide(long.swipe, none, both)).toEqual({ kind: "desktop", direction: 1 });
    // No desktop that way: back, and never up or down.
    expect(decide(long.swipe, none, none)).toEqual({ kind: "back" });
    expect(decide({ ...long.swipe, axis: "y" }, none, both)).toEqual({ kind: "back" });
    // A quarter is not enough to leave the desktop.
    const quarter = feed([...Array.from({ length: 10 }, () => -12), ...tail(-12, 0.93, 4)], 8);
    expect(decide(quarter.swipe, none, both)).toEqual({ kind: "back" });
  });

  it("swallows everything after the release", () => {
    const released = feed([-12, -12, -12, ...tail(-12, 0.93, 4)], 8).swipe;
    expect(continueInfinitySwipe(released, 500, -400)).toBe(released);
  });

  it("eases long swipes toward one adjacent pane without crossing its centre", () => {
    for (const sign of [-1, 1]) {
      const offset = (px: number) =>
        infinitySwipeOffset(startInfinitySwipe("x", 0, sign * px, false), PITCH, both) * sign;
      expect(offset(60)).toBe(60);
      expect(offset(322) - offset(321)).toBeCloseTo(1, 1);
      expect(offset(825)).toBeGreaterThan(offset(400));
      expect(offset(825)).toBeLessThanOrEqual(PITCH);
    }
  });

  it("accumulates a fast trackpad swipe at the desktop boundary", () => {
    const start = startInfinitySwipe("x", 0, -50, false);
    expect(decide(start, none, both)).toEqual({ kind: "follow" });
    expect(decide(releaseInfinitySwipe(start, 150), none, both)).toEqual({ kind: "back" });
    const fast = feed([-50, -50, -50, -50], 12);
    expect(decide(releaseInfinitySwipe(fast.swipe, 190), none, both)).toEqual({
      kind: "desktop",
      direction: 1,
    });
  });

  it("never stretches the band past its limit", () => {
    expect(infinityRubberBand(0, 100)).toBe(0);
    expect(infinityRubberBand(10_000, 100)).toBeLessThan(100);
    expect(infinityRubberBand(-50, 100)).toBeLessThan(0);
    expect(infinityRubberBand(50, 100)).toBeLessThan(infinityRubberBand(100, 100));
  });
});
