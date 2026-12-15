import { describe, expect, it, vi } from "vitest";

import {
  createMascotIconCache,
  mascotIconSpec,
  type MascotIconSpec,
} from "./mascotNotificationIcon";
import { MASCOT_EYES, MATES_TONES } from "./mascotTones";

describe("mascotIconSpec", () => {
  it("draws a mate in its shape and its colour's tone, with pale eyes", () => {
    expect(mascotIconSpec({ mascot: { shape: "clover", color: "#14a3a3" } }, false)).toEqual({
      shape: "clover",
      tone: "teal",
      eyes: MASCOT_EYES,
    });
  });

  it("takes the nearest tone for a colour outside the palette", () => {
    expect(mascotIconSpec({ mascot: { shape: "circle", color: "#1b7ff0" } }, true).tone).toBe(
      "blue",
    );
  });

  it("draws SynMate as the theme's inverse: ink on light, paper on dark", () => {
    const synmate = { mascot: { shape: "synara", color: "#1a80fa" } } as const;
    expect(mascotIconSpec(synmate, false)).toEqual({
      shape: "synara",
      tone: "ink",
      eyes: MATES_TONES.ink.eyes,
    });
    expect(mascotIconSpec(synmate, true)).toEqual({
      shape: "synara",
      tone: "paper",
      eyes: MATES_TONES.paper.eyes,
    });
  });

  it("draws an unknown shape as a circle, like the live mascot", () => {
    const mate = { mascot: { shape: "not-a-shape", color: "#e5484d" } } as unknown as Parameters<
      typeof mascotIconSpec
    >[0];
    expect(mascotIconSpec(mate, false).shape).toBe("circle");
  });
});

describe("createMascotIconCache", () => {
  const spec = (shape: MascotIconSpec["shape"], tone: string): MascotIconSpec => ({
    shape,
    tone,
    eyes: MASCOT_EYES,
  });

  it("draws each shape and tone once and reuses it", async () => {
    const render = vi.fn(async (input: MascotIconSpec) => `png:${input.shape}-${input.tone}`);
    const icon = createMascotIconCache(render);

    expect(await icon(spec("circle", "blue"))).toBe("png:circle-blue");
    expect(await icon(spec("circle", "blue"))).toBe("png:circle-blue");
    expect(await icon(spec("circle", "red"))).toBe("png:circle-red");
    expect(await icon(spec("square", "blue"))).toBe("png:square-blue");
    expect(render).toHaveBeenCalledTimes(3);
  });

  it("shares one drawing between notifications that arrive together", async () => {
    const render = vi.fn(async () => "png");
    const icon = createMascotIconCache(render);
    await Promise.all([icon(spec("circle", "blue")), icon(spec("circle", "blue"))]);
    expect(render).toHaveBeenCalledTimes(1);
  });

  it("forgets a failed drawing so the next notification retries it", async () => {
    const render = vi
      .fn<(input: MascotIconSpec) => Promise<string | null>>()
      .mockRejectedValueOnce(new Error("decode failed"))
      .mockResolvedValueOnce(null)
      .mockResolvedValue("png");
    const icon = createMascotIconCache(render);

    expect(await icon(spec("circle", "blue"))).toBeNull();
    expect(await icon(spec("circle", "blue"))).toBeNull();
    expect(await icon(spec("circle", "blue"))).toBe("png");
    expect(await icon(spec("circle", "blue"))).toBe("png");
    expect(render).toHaveBeenCalledTimes(3);
  });
});
