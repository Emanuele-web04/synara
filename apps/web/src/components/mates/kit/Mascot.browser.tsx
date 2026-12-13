import "../../../index.css";

import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { MateMascot } from "./Mascot";
import { CSS_PATH_MOTION, IDLE_TURN, WORKING_READ } from "./mascotEyeMotion";

function middle(eye: SVGPathElement) {
  const box = eye.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
}

/** Holds `mate`'s motion `progress` of the way through its loop: its CSS animations, and its
 * eyes' SMIL ones where the engine cannot animate CSS `d` (WebKit). */
function pauseAt(mate: HTMLElement, progress: number) {
  for (const motion of mate.getAnimations({ subtree: true })) {
    motion.pause();
    motion.currentTime = Number(motion.effect!.getComputedTiming().duration) * progress;
  }
  const face = mate.querySelector<SVGSVGElement>("svg.hb-mate__face")!;
  const smil = face.querySelector<SVGAnimationElement>("animate");
  if (!smil) return;
  face.pauseAnimations();
  const loop = smil.getSimpleDuration();
  const time = smil.getStartTime() + loop * progress;
  face.setCurrentTime(time < 0 ? time + loop * Math.ceil(-time / loop) : time);
}

/** The stops of holobot.css's keyframes called `name`, as offsets from 0 to 1. */
function keyframeOffsets(name: string): number[] {
  for (const sheet of document.styleSheets) {
    for (const rule of sheet.cssRules) {
      if (rule instanceof CSSKeyframesRule && rule.name === name) {
        return [...rule.cssRules]
          .flatMap((frame) => (frame as CSSKeyframeRule).keyText.split(","))
          .map((key) => Number.parseFloat(key) / 100)
          .toSorted((a, b) => a - b);
      }
    }
  }
  throw new Error(`No @keyframes ${name}`);
}

describe("MateMascot", () => {
  it("moves only the eyes while working and keeps small faces still", async () => {
    const screen = await render(
      <>
        <MateMascot shape="square" color="blue" size="row" mood="working" />
        <MateMascot shape="square" color="blue" size="pill" mood="working" />
        <MateMascot shape="square" color="blue" size="tile" mood="working" still />
      </>,
    );
    const mate = screen.container.querySelector<HTMLElement>(".hb-mate")!;
    mate.style.setProperty("--hb-mate-phase", "0s");
    const eyes = mate.querySelector(".hb-mate__eyes")!;
    const motions = eyes.getAnimations({ subtree: true });
    expect(screen.container.getAnimations({ subtree: true })).toEqual(motions);
    expect(eyes.getAnimations()).toEqual([]);

    const [near, far] = eyes.querySelectorAll<SVGPathElement>("path.hb-mate__eye");
    const smil = [...screen.container.querySelectorAll("animate")];
    if (CSS_PATH_MOTION) {
      expect(smil).toEqual([]);
      const work = near!.getAnimations()[0]!;
      expect((work as CSSAnimation).animationName).toBe("hb-mate-work");
    } else {
      // WebKit: the same reading through SMIL, on the moving mate's eyes only.
      expect(motions).toEqual([]);
      expect(smil.length).toBe(4);
      expect(smil.every((animation) => eyes.contains(animation))).toBe(true);
    }
    expect(getComputedStyle(near!).strokeLinecap).toBe("round");
    pauseAt(mate, 0);
    expect(near!.getBBox().width).toBeGreaterThan(0);
    const [nearAhead, farAhead] = [middle(near!), middle(far!)];
    pauseAt(mate, 0.25);
    expect(near!.getTotalLength()).toBeCloseTo(0);
    // Down and to the left over the round head: the eye nearer its middle travels further.
    const [nearDot, farDot] = [middle(near!), middle(far!)];
    expect(nearDot.x).toBeLessThan(nearAhead.x);
    expect(nearDot.y).toBeGreaterThan(nearAhead.y);
    expect(nearDot.x - nearAhead.x).toBeLessThan(farDot.x - farAhead.x);
    pauseAt(mate, 0.75);
    expect(near!.getBBox().width).toBeLessThan(0.5);
    expect(near!.getBBox().height).toBeGreaterThan(0);
  });

  it("turns the head on an idle glance, moving the logo-shaped eyes toward its rim", async () => {
    const screen = await render(<MateMascot shape="synara" color="blue" size="tile" mood="idle" />);
    const mate = screen.container.querySelector<HTMLElement>(".hb-mate")!;
    mate.style.setProperty("--hb-mate-phase", "0s");
    const far = mate.querySelectorAll<SVGPathElement>("path.hb-mate__eye")[1]!;
    pauseAt(mate, 0);
    const ahead = far.getBoundingClientRect();
    pauseAt(mate, 0.6);
    const aside = far.getBoundingClientRect();
    expect(aside.left).toBeGreaterThan(ahead.left);
    expect(aside.width).toBeLessThan(ahead.width);
  });

  it("times the eyes' SMIL motion (WebKit) as holobot.css times their CSS one", async () => {
    const screen = await render(
      <>
        <MateMascot shape="circle" color="blue" size="tile" mood="idle" />
        <MateMascot shape="circle" color="blue" size="tile" mood="working" />
      </>,
    );
    const [idle, working] = screen.container.querySelectorAll<HTMLElement>(".hb-mate");
    for (const [mate, motion] of [
      [idle!, IDLE_TURN],
      [working!, WORKING_READ],
    ] as const) {
      expect(keyframeOffsets(motion.name)).toEqual(motion.stops.map(([offset]) => offset));
      const eye = mate.querySelector(".hb-mate__eye")!;
      if (CSS_PATH_MOTION) {
        const style = getComputedStyle(eye);
        const names = style.animationName.split(", ");
        const durations = style.animationDuration.split(", ");
        expect(durations[names.indexOf(motion.name)]).toBe(`${motion.seconds}s`);
      } else {
        expect(eye.querySelector("animate")!.getAttribute("dur")).toBe(`${motion.seconds}s`);
      }
    }
  });

  it("keeps each slot's size outside the kit's `.hb` scope (Settings → Mates lists faces there)", async () => {
    const screen = await render(
      <div data-testid="outside-kit">
        <MateMascot shape="circle" color="blue" size="tile" still />
        <MateMascot shape="circle" color="blue" size="row" still />
        <MateMascot shape="circle" color="blue" size="pill" still />
        <MateMascot shape="circle" color="blue" size="card" still />
      </div>,
    );
    const sizes = [...screen.container.querySelectorAll<HTMLElement>(".hb-mascot")].map((face) => {
      const box = face.getBoundingClientRect();
      return [Math.round(box.width), Math.round(box.height)];
    });
    expect(sizes).toEqual([
      [62, 62],
      [44, 44],
      [22, 22],
      [18, 18],
    ]);
  });
});
