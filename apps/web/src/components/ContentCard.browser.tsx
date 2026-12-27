import "../index.css";

import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";

import { ContentCard } from "./ContentCard";

const corners = (element: Element) => {
  const style = getComputedStyle(element);
  return [
    style.borderTopLeftRadius,
    style.borderTopRightRadius,
    style.borderBottomRightRadius,
    style.borderBottomLeftRadius,
  ];
};

describe("ContentCard", () => {
  it.each([
    { panel: "expanded", squareLeft: true },
    { panel: "collapsed", squareLeft: false },
  ])("clips with one radius and keeps its box when the panel is $panel", async (state) => {
    const screen = await render(
      <div data-sidebar-layout="rail" data-shell-sidebar-state={state.panel}>
        <ContentCard aria-label="card" />
      </div>,
    );
    const card = screen.getByLabelText("card").element();
    const clip = card.parentElement!;
    const frame = clip.parentElement!;

    expect(new Set(corners(clip)).size).toBe(1);
    expect(corners(clip)[0]).not.toBe("0px");

    const cardBox = card.getBoundingClientRect();
    const frameBox = frame.getBoundingClientRect();
    expect(cardBox.toJSON()).toEqual(frameBox.toJSON());

    const clipBox = clip.getBoundingClientRect();
    const radius = Number.parseFloat(corners(clip)[0]!);
    expect(frameBox.top - clipBox.top).toBeCloseTo(radius);
    expect(frameBox.left - clipBox.left).toBeCloseTo(state.squareLeft ? radius : 0);
    expect(clipBox.bottom).toBeCloseTo(frameBox.bottom);
    expect(clipBox.right).toBeCloseTo(frameBox.right);
  });
});
