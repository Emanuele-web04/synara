// FILE: mascotNotificationIcon.ts
// Purpose: A mate's notification picture: its mascot alone (baked body and eyes, in its shape and
//          colour), cropped to fill the image, as a PNG data URL, so a system notification from
//          the mate reads as coming from the mate. One image per shape and tone, drawn once per
//          window and reused.
// Layer: SynMate kit
// Exports: mascotIconSpec, createMascotIconCache, mateNotificationIcon, MascotIconSpec

import type { Mate, MateMascotShape } from "@synara/contracts";

import { mascotEyePath } from "./mascotEyes";
import { FIGURE_DROP, FIGURE_SCALE, MASCOT_FACES } from "./mascotFaces.generated";
import { mascotImageUrl } from "./mascotImages";
import { MASCOT_EYES, MATES_TONES, mascotToneKey } from "./mascotTones";

/** Image side in pixels, sharp at the sizes notification centres use. */
const ICON_PX = 256;
/** Room left around the figure once it is cropped to fill the image. */
const ICON_PADDING = 0.02;
/** Alpha above which a pixel belongs to the figure (its soft edge included). */
const FIGURE_ALPHA = 8;

export interface MascotIconSpec {
  readonly shape: MateMascotShape;
  /** The baked body's tone: a palette key, or SynMate's "ink"/"paper". */
  readonly tone: string;
  readonly eyes: string;
}

type MateIconSource = Pick<Mate, "mascot">;

/**
 * What a mate's notification icon draws. SynMate is the theme's inverse like on the page (ink on
 * light, paper on dark), so it reads on the notification; an unknown shape draws as a circle,
 * like the live mascot.
 */
export function mascotIconSpec(mate: MateIconSource, dark: boolean): MascotIconSpec {
  const shape = mate.mascot.shape in MASCOT_FACES ? mate.mascot.shape : "circle";
  if (shape === "synara") {
    const side = dark ? "paper" : "ink";
    return { shape, tone: side, eyes: MATES_TONES[side].eyes };
  }
  return { shape, tone: mascotToneKey(mate.mascot.color), eyes: MASCOT_EYES };
}

/** Draws each spec once; a failed drawing is forgotten so the next notification retries it. */
export function createMascotIconCache(
  render: (spec: MascotIconSpec) => Promise<string | null>,
): (spec: MascotIconSpec) => Promise<string | null> {
  const cache = new Map<string, Promise<string | null>>();
  return (spec) => {
    const key = `${spec.shape}-${spec.tone}`;
    const cached = cache.get(key);
    if (cached) return cached;
    const drawing = render(spec)
      .catch(() => null)
      .then((icon) => {
        if (icon === null) cache.delete(key);
        return icon;
      });
    cache.set(key, drawing);
    return drawing;
  };
}

/** The live mascot's figure (Mascot.tsx's body and face) in the `size` box at `origin`. */
function drawMascot(
  context: CanvasRenderingContext2D,
  body: HTMLImageElement,
  spec: MascotIconSpec,
  origin: number,
  size: number,
): void {
  context.save();
  context.drawImage(body, origin, origin, size, size);
  // The face's 100 x 100 box, placed as Mascot.tsx's <Face> places it.
  const face = MASCOT_FACES[spec.shape];
  context.translate(origin, origin);
  context.scale(size / 100, size / 100);
  context.translate(50, 50 + FIGURE_DROP);
  context.scale(FIGURE_SCALE * face.fit, FIGURE_SCALE * face.fit);
  context.translate(-50, -50);
  context.fillStyle = spec.eyes;
  face.eyes.forEach((eye, index) => {
    context.save();
    context.translate(eye.x, eye.y);
    context.rotate((eye.turn * Math.PI) / 180);
    context.fill(new Path2D(mascotEyePath(eye, index as 0 | 1)));
    context.restore();
  });
  context.restore();
}

/** The opaque part of `canvas`: the figure's box, or null when nothing was drawn. */
function figureBounds(
  canvas: HTMLCanvasElement,
): { x: number; y: number; width: number; height: number } | null {
  const context = canvas.getContext("2d");
  if (!context) return null;
  const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3]! <= FIGURE_ALPHA) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  return right < 0 ? null : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

function squareCanvas(): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = ICON_PX;
  canvas.height = ICON_PX;
  return canvas;
}

async function renderMascotIcon(spec: MascotIconSpec): Promise<string | null> {
  const url = mascotImageUrl(spec.shape, spec.tone, ICON_PX);
  if (!url || typeof document === "undefined") return null;
  const body = new Image();
  body.src = url;
  await body.decode();
  // The figure as the app draws it, then cropped so it fills the picture: a notification shows
  // it small, and the baked image keeps room around the body for its motion.
  const figure = squareCanvas();
  const figureContext = figure.getContext("2d");
  if (!figureContext) return null;
  drawMascot(figureContext, body, spec, 0, ICON_PX);
  const bounds = figureBounds(figure);
  if (!bounds) return null;
  const icon = squareCanvas();
  const context = icon.getContext("2d");
  if (!context) return null;
  const scale = (ICON_PX * (1 - ICON_PADDING * 2)) / Math.max(bounds.width, bounds.height);
  const width = bounds.width * scale;
  const height = bounds.height * scale;
  context.drawImage(
    figure,
    bounds.x,
    bounds.y,
    bounds.width,
    bounds.height,
    (ICON_PX - width) / 2,
    (ICON_PX - height) / 2,
    width,
    height,
  );
  return icon.toDataURL("image/png");
}

const cachedMascotIcon = createMascotIconCache(renderMascotIcon);

function prefersDark(): boolean {
  return (
    typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: dark)").matches
  );
}

/** `mate`'s notification picture as a PNG data URL, or null when it cannot be drawn. */
export function mateNotificationIcon(mate: MateIconSource): Promise<string | null> {
  return cachedMascotIcon(mascotIconSpec(mate, prefersDark()));
}
