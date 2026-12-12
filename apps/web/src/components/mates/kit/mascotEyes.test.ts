import { describe, expect, it } from "vitest";

import {
  IDLE_GLANCE,
  mascotEyePath,
  mascotWorkingEyePath,
  WORKING_EYE_PATH,
  WORKING_LOOKS,
} from "./mascotEyes";
import { MASCOT_FACES, type MascotEye } from "./mascotFaces.generated";

/** The path's points, taken from `eye`'s frame (scaled by `scale`) into the face frame. */
function facePoints(eye: MascotEye, data: string, scale = 1): Array<[number, number]> {
  const numbers = (data.match(/-?\d*\.?\d+/g) ?? []).map((value) => Number(value) * scale);
  const angle = (eye.turn * Math.PI) / 180;
  const points: Array<[number, number]> = [];
  for (let index = 0; index < numbers.length; index += 2) {
    const x = numbers[index]!;
    const y = numbers[index + 1]!;
    points.push([
      eye.x + x * Math.cos(angle) - y * Math.sin(angle),
      eye.y + x * Math.sin(angle) + y * Math.cos(angle),
    ]);
  }
  return points;
}

/** The path's commands, without its numbers. */
function commands(data: string): string {
  return data.replace(/[-\d. ]+/g, "");
}

function horizontalExtent(points: ReadonlyArray<[number, number]>) {
  const xs = points.map(([x]) => x);
  return {
    left: Math.min(...xs),
    right: Math.max(...xs),
    width: Math.max(...xs) - Math.min(...xs),
  };
}

describe("mascotEyePath", () => {
  it("draws SynMate's eyes as the logo's pills where the logo has them", () => {
    const [near, far] = MASCOT_FACES.synara.eyes;
    const [nearStart] = facePoints(near, mascotEyePath(near, 0));
    const [farStart] = facePoints(far, mascotEyePath(far, 1));
    expect(nearStart![0]).toBeCloseTo(62.1, 1);
    expect(nearStart![1]).toBeCloseTo(51.25, 1);
    expect(farStart![0]).toBeCloseTo(81.99, 1);
    expect(farStart![1]).toBeCloseTo(42.19, 1);
  });

  it("turns the eyes over the head on a glance aside: the far one, nearing the rim, narrows", () => {
    for (const shape of ["synara", "circle", "triangle"] as const) {
      const [near, far] = MASCOT_FACES[shape].eyes;
      const ahead = mascotEyePath(far, 1);
      const aside = mascotEyePath(far, 1, IDLE_GLANCE);
      // CSS moves between the two poses, so both must have the same commands.
      expect(aside.replace(/[-\d. ]+/g, "")).toBe(ahead.replace(/[-\d. ]+/g, ""));
      const farBefore = horizontalExtent(facePoints(far, ahead));
      const farAfter = horizontalExtent(facePoints(far, aside));
      const nearShift =
        horizontalExtent(facePoints(near, mascotEyePath(near, 0, IDLE_GLANCE))).left -
        horizontalExtent(facePoints(near, mascotEyePath(near, 0))).left;
      expect(farAfter.left).toBeGreaterThan(farBefore.left + 2);
      expect(farAfter.left - farBefore.left).toBeLessThan(nearShift);
      expect(farAfter.width).toBeLessThan(farBefore.width * 0.98);
    }
  });
});

describe("mascotWorkingEyePath", () => {
  it("keeps the ahead eye's commands in every look, so CSS can move between them", () => {
    for (const face of Object.values(MASCOT_FACES)) {
      for (const eye of face.eyes) {
        for (const look of WORKING_LOOKS) {
          expect(commands(mascotWorkingEyePath(eye, look))).toBe(commands(WORKING_EYE_PATH));
        }
      }
    }
  });

  it("turns the eyes over the head as it reads aside instead of sliding them flat", () => {
    const [dotLook] = WORKING_LOOKS;
    for (const shape of ["synara", "circle", "triangle"] as const) {
      const shifts = MASCOT_FACES[shape].eyes.map((eye) => {
        const [[x, y]] = facePoints(eye, mascotWorkingEyePath(eye, dotLook), eye.ry / 10) as [
          [number, number],
        ];
        return { x: x - eye.x, y: y - eye.y };
      });
      const [near, far] = shifts as [{ x: number; y: number }, { x: number; y: number }];
      // Down and to the left, about as far as the flat slide it replaces (8 across, 7 down)…
      expect(near.x).toBeLessThan(-6);
      expect(near.y).toBeGreaterThan(5);
      expect(Math.hypot(near.x, near.y)).toBeLessThan(12);
      // …but on a round head: the eye nearer its middle moves further than the one by the rim.
      expect(far.x).toBeLessThan(0);
      expect(near.x).toBeLessThan(far.x - 0.1);
    }
  });
});
