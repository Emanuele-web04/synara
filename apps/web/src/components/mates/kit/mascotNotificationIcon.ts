// FILE: mascotNotificationIcon.ts
// Purpose: A mate's notification picture: its mascot (baked body and eyes, in its shape and
//          colour) on a light tile cut like a macOS app icon, as a PNG data URL, so a system
//          notification from the mate reads as coming from the mate. One image per shape and
//          tone, drawn once per window and reused.
// Layer: SynMate kit
// Exports: mascotIconSpec, createMascotIconCache, mateNotificationIcon, MascotIconSpec

import type { Mate, MateMascotShape } from "@synara/contracts";

import { FIGURE_DROP, FIGURE_SCALE, MASCOT_FACES } from "./mascotFaces.generated";
import { mascotImageUrl } from "./mascotImages";
import { MASCOT_EYES, MATES_TONES, mascotToneKey } from "./mascotTones";

/** Image side in pixels, sharp at the sizes notification centres use. */
const ICON_PX = 256;
/** The tile on Apple's app icon grid: 824 of 1024, the margin left for its shadow. */
const TILE_PX = Math.round((ICON_PX * 824) / 1024);
/** How much of the tile the mascot's box takes (its image carries its own padding). */
const MASCOT_SHARE = 0.9;
/** Superellipse exponent close to the continuous corners of macOS icons. */
const SQUIRCLE_EXPONENT = 5;

export interface MascotIconSpec {
  readonly shape: MateMascotShape;
  /** The baked body's tone: a palette key, or SynMate's "ink". */
  readonly tone: string;
  readonly eyes: string;
}

type MateIconSource = Pick<Mate, "mascot">;

/**
 * What a mate's notification icon draws. SynMate is its grey ink body with pale eyes, as in its
 * chat on the light tile; an unknown shape draws as a circle, like the live mascot.
 */
export function mascotIconSpec(mate: MateIconSource): MascotIconSpec {
  const shape = mate.mascot.shape in MASCOT_FACES ? mate.mascot.shape : "circle";
  if (shape === "synara") {
    return { shape, tone: "ink", eyes: MATES_TONES.ink.eyes };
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

/** The app icon outline: a superellipse filling the `size` box at `origin`. */
function traceSquircle(context: CanvasRenderingContext2D, origin: number, size: number): void {
  const radius = size / 2;
  const centre = origin + radius;
  const steps = 128;
  context.beginPath();
  for (let step = 0; step < steps; step += 1) {
    const angle = (step / steps) * Math.PI * 2;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const x = centre + radius * Math.sign(cos) * Math.abs(cos) ** (2 / SQUIRCLE_EXPONENT);
    const y = centre + radius * Math.sign(sin) * Math.abs(sin) ** (2 / SQUIRCLE_EXPONENT);
    if (step === 0) context.moveTo(x, y);
    else context.lineTo(x, y);
  }
  context.closePath();
}

/** The light tile, shaded and lifted like an app icon. */
function drawTile(context: CanvasRenderingContext2D): void {
  const origin = (ICON_PX - TILE_PX) / 2;
  context.save();
  traceSquircle(context, origin, TILE_PX);
  context.shadowColor = "rgba(0, 0, 0, 0.28)";
  context.shadowBlur = ICON_PX * 0.035;
  context.shadowOffsetY = ICON_PX * 0.012;
  const fill = context.createLinearGradient(0, origin, 0, origin + TILE_PX);
  fill.addColorStop(0, "#ffffff");
  fill.addColorStop(1, "#e9e8ec");
  context.fillStyle = fill;
  context.fill();
  context.restore();
  context.save();
  traceSquircle(context, origin + 0.5, TILE_PX - 1);
  context.strokeStyle = "rgba(0, 0, 0, 0.08)";
  context.lineWidth = 1;
  context.stroke();
  context.restore();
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
  for (const eye of face.eyes) {
    context.save();
    context.translate(eye.x, eye.y);
    context.rotate((eye.turn * Math.PI) / 180);
    context.beginPath();
    context.ellipse(eye.cx, eye.cy, eye.rx, eye.ry, 0, 0, Math.PI * 2);
    context.fill();
    context.restore();
  }
  context.restore();
}

async function renderMascotIcon(spec: MascotIconSpec): Promise<string | null> {
  const url = mascotImageUrl(spec.shape, spec.tone, ICON_PX);
  if (!url || typeof document === "undefined") return null;
  const body = new Image();
  body.src = url;
  await body.decode();
  const canvas = document.createElement("canvas");
  canvas.width = ICON_PX;
  canvas.height = ICON_PX;
  const context = canvas.getContext("2d");
  if (!context) return null;
  drawTile(context);
  const mascotPx = TILE_PX * MASCOT_SHARE;
  drawMascot(context, body, spec, (ICON_PX - mascotPx) / 2, mascotPx);
  return canvas.toDataURL("image/png");
}

const cachedMascotIcon = createMascotIconCache(renderMascotIcon);

/** `mate`'s notification picture as a PNG data URL, or null when it cannot be drawn. */
export function mateNotificationIcon(mate: MateIconSource): Promise<string | null> {
  return cachedMascotIcon(mascotIconSpec(mate));
}
