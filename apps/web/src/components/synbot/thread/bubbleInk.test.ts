import { describe, expect, it } from "vitest";

import { MASCOT_TONES, SYNBOT_ACCENT } from "../kit/mascotTones";
import { BUBBLE_TEXT_CONTRAST, bubbleColors, contrastWithWhite } from "./bubbleInk";

describe("bubbleColors", () => {
  it("darkens the bright orange into a deep orange that carries white text", () => {
    const { fill, ink } = bubbleColors("#ff6b0d");
    expect(ink).toBe("#ffffff");
    expect(contrastWithWhite(fill)).toBeGreaterThanOrEqual(BUBBLE_TEXT_CONTRAST);
    // Still an orange: red leads, then green, then blue.
    const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(fill.slice(at, at + 2), 16));
    expect(r).toBeGreaterThan(g!);
    expect(g).toBeGreaterThan(b!);
    expect(fill).not.toBe("#ff6b0d");
  });

  it("darkens no more than it needs to", () => {
    for (const accent of ["#ff6b0d", "#2fb36b", "#8e8e93"]) {
      expect(contrastWithWhite(bubbleColors(accent).fill)).toBeLessThan(
        BUBBLE_TEXT_CONTRAST + 0.15,
      );
    }
  });

  it("gives every other mascot accent white text at 4.5:1", () => {
    for (const { key, color } of MASCOT_TONES) {
      if (key === "teal" || key === "yellow") continue;
      const { fill, ink } = bubbleColors(color);
      expect(ink).toBe("#ffffff");
      expect(contrastWithWhite(fill)).toBeGreaterThanOrEqual(BUBBLE_TEXT_CONTRAST);
    }
  });

  it("keeps teal and yellow as they are, with the older ink", () => {
    const tone = (key: string) => MASCOT_TONES.find((item) => item.key === key)!.color;
    expect(bubbleColors(tone("teal"))).toEqual({ fill: tone("teal"), ink: "#ffffff" });
    expect(bubbleColors(tone("yellow"))).toEqual({ fill: tone("yellow"), ink: "#111111" });
  });

  it("keeps an accent white already reads on", () => {
    expect(bubbleColors("#1d4ed8")).toEqual({ fill: "#1d4ed8", ink: "#ffffff" });
  });

  it("keeps SynBot's themed accent and a value that is not a hex color", () => {
    expect(bubbleColors(SYNBOT_ACCENT)).toEqual({
      fill: SYNBOT_ACCENT,
      ink: "var(--synbot-accent-ink)",
    });
    expect(bubbleColors("blue")).toEqual({ fill: "blue", ink: "#ffffff" });
  });
});
