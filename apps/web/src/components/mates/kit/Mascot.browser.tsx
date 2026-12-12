import "../../../index.css";

import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { MateMascot } from "./Mascot";

function middle(eye: SVGPathElement) {
  const box = eye.getBoundingClientRect();
  return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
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
    const work = near!.getAnimations()[0]!;
    expect((work as CSSAnimation).animationName).toBe("hb-mate-work");
    expect(getComputedStyle(near!).strokeLinecap).toBe("round");
    const pauseAt = (progress: number) => {
      for (const motion of motions) {
        motion.pause();
        motion.currentTime = Number(motion.effect!.getComputedTiming().duration) * progress;
      }
    };
    pauseAt(0);
    expect(near!.getBBox().width).toBeGreaterThan(0);
    const [nearAhead, farAhead] = [middle(near!), middle(far!)];
    pauseAt(0.25);
    expect(near!.getTotalLength()).toBeCloseTo(0);
    // Down and to the left over the round head: the eye nearer its middle travels further.
    const [nearDot, farDot] = [middle(near!), middle(far!)];
    expect(nearDot.x).toBeLessThan(nearAhead.x);
    expect(nearDot.y).toBeGreaterThan(nearAhead.y);
    expect(nearDot.x - nearAhead.x).toBeLessThan(farDot.x - farAhead.x);
    pauseAt(0.75);
    expect(near!.getBBox().width).toBeLessThan(0.5);
    expect(near!.getBBox().height).toBeGreaterThan(0);
  });

  it("turns the head on an idle glance, moving the logo-shaped eyes toward its rim", async () => {
    const screen = await render(<MateMascot shape="synara" color="blue" size="tile" mood="idle" />);
    const mate = screen.container.querySelector<HTMLElement>(".hb-mate")!;
    mate.style.setProperty("--hb-mate-phase", "0s");
    const far = mate.querySelectorAll<SVGPathElement>("path.hb-mate__eye")[1]!;
    const turn = far
      .getAnimations()
      .find((animation) => (animation as CSSAnimation).animationName === "hb-mate-turn")!;
    turn.pause();
    const duration = Number(turn.effect!.getComputedTiming().duration);
    turn.currentTime = 0;
    const ahead = far.getBoundingClientRect();
    turn.currentTime = duration * 0.6;
    const aside = far.getBoundingClientRect();
    expect(aside.left).toBeGreaterThan(ahead.left);
    expect(aside.width).toBeLessThan(ahead.width);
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
