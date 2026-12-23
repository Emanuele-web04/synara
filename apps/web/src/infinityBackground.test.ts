import { describe, expect, it } from "vitest";

import {
  INFINITY_DOT_WORLD_SPACING,
  infinityBackdropIntensity,
  infinityBackdropParallax,
  infinityDotLayers,
} from "./infinityBackground";

const view = (x: number, y: number, zoom: number) => ({ x, y, zoom });

describe("infinityDotLayers", () => {
  it("draws the world grid at 100%: dots 24px apart, the finer layer half faded in", () => {
    const [fine, coarse] = infinityDotLayers(view(0, 0, 1));
    expect(fine.spacing).toBe(INFINITY_DOT_WORLD_SPACING);
    expect(fine.opacity).toBeCloseTo(0.5);
    expect(coarse.spacing).toBe(INFINITY_DOT_WORLD_SPACING * 2);
    expect(coarse.opacity).toBe(1);
  });

  it("keeps a dot on the world's origin wherever the camera is", () => {
    for (const camera of [view(0, 0, 1), view(137.5, -42, 1), view(-911, 300, 0.37)]) {
      for (const layer of infinityDotLayers(camera)) {
        // A dot sits at offset + spacing / 2 + n * spacing; the origin is at camera.x/y.
        const fromDot = (camera.x - (layer.offsetX + layer.spacing / 2)) / layer.spacing;
        expect(Math.abs(fromDot - Math.round(fromDot))).toBeLessThan(1e-9);
      }
    }
  });

  it("thins the dots out as the view zooms out instead of packing them tighter", () => {
    for (const zoom of [0.1, 0.25, 0.5, 1, 1.5, 2]) {
      const [fine, coarse] = infinityDotLayers(view(0, 0, zoom));
      expect(fine.spacing).toBeGreaterThanOrEqual(16);
      expect(fine.spacing).toBeLessThan(32);
      expect(coarse.spacing).toBe(fine.spacing * 2);
    }
  });

  it("never pops across a level change: the coarse layer becomes the fine one, fully shown", () => {
    // The finer layer reaches 16px exactly at this zoom; just above and below it the levels swap.
    const threshold = 16 / INFINITY_DOT_WORLD_SPACING;
    const [fineAbove, coarseAbove] = infinityDotLayers(view(0, 0, threshold * 1.0001));
    const [fineBelow] = infinityDotLayers(view(0, 0, threshold * 0.9999));
    expect(fineAbove.opacity).toBeLessThan(0.01);
    expect(fineBelow.spacing).toBeCloseTo(coarseAbove.spacing, 1);
    expect(fineBelow.opacity).toBeGreaterThan(0.99);
  });
});

describe("infinityBackdropParallax", () => {
  const size = { width: 1400, height: 840 };

  it("rests in place when the world's origin is at the canvas's centre", () => {
    const shift = infinityBackdropParallax(view(700, 420, 1), size);
    expect(shift.x).toBeCloseTo(0);
    expect(shift.y).toBeCloseTo(0);
  });

  it("moves a small share of the pan, the same way as the content", () => {
    const shift = infinityBackdropParallax(view(700 - 200, 420 + 100, 1), size);
    expect(shift.x).toBeLessThan(0);
    expect(shift.x).toBeGreaterThan(-20);
    expect(shift.y).toBeGreaterThan(0);
  });

  it("never shows the wallpaper's edge, however far the camera travels or zooms", () => {
    for (const zoom of [0.1, 1, 2]) {
      for (const far of [-1e6, 1e6]) {
        const shift = infinityBackdropParallax(view(far, -far, zoom), size);
        const marginX = (size.width * (shift.scale - 1)) / 2;
        const marginY = (size.height * (shift.scale - 1)) / 2;
        expect(shift.scale).toBeGreaterThan(1);
        expect(Math.abs(shift.x)).toBeLessThanOrEqual(marginX);
        expect(Math.abs(shift.y)).toBeLessThanOrEqual(marginY);
      }
    }
  });
});

describe("infinityBackdropIntensity", () => {
  it("dims the wallpaper behind panes, from the intensity set in Settings", () => {
    expect(infinityBackdropIntensity(100, true)).toBe(40);
    expect(infinityBackdropIntensity(50, true)).toBe(20);
    // Never gone entirely while it is on.
    expect(infinityBackdropIntensity(1, true)).toBe(1);
  });

  it("shows an empty desktop's wallpaper as set, like the empty chat", () => {
    expect(infinityBackdropIntensity(100, false)).toBe(100);
    expect(infinityBackdropIntensity(30, false)).toBe(30);
  });
});
