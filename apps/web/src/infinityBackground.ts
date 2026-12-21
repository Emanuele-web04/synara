/**
 * Behind panes full of text the wallpaper is a quieter backdrop: this share of the intensity
 * set in Settings (an empty desktop, like the empty chat, shows it as set).
 */
export const INFINITY_BACKDROP_DIM = 0.4;

/** The wallpaper's intensity (percent) on a desktop, from the one set in Settings. */
export function infinityBackdropIntensity(settingIntensity: number, hasPanes: boolean): number {
  if (!hasPanes) return settingIntensity;
  return Math.max(1, Math.round(settingIntensity * INFINITY_BACKDROP_DIM));
}

export interface InfinityDotView {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export interface InfinityDotLayer {
  /** Screen px between neighbouring dots. */
  readonly spacing: number;
  /** CSS background-position, so a dot sits on every world multiple of the spacing. */
  readonly offsetX: number;
  readonly offsetY: number;
  readonly opacity: number;
}

/** World px between dots at the finest level (100% zoom shows them 24px apart). */
export const INFINITY_DOT_WORLD_SPACING = 24;
/** The finer layer fades in between these screen spacings; below the first it is gone. */
const FINE_MIN_SCREEN_SPACING = 16;
const FINE_FULL_SCREEN_SPACING = 32;

const mod = (value: number, size: number) => ((value % size) + size) % size;
/** `raw`, eased toward ±`limit` instead of passing it. */
const softClamp = (raw: number, limit: number) => (limit > 0 ? limit * Math.tanh(raw / limit) : 0);

/**
 * The two dot layers for a view: the finer one (screen spacing in [16, 32)) fading in as it
 * grows, the coarser one (twice that) always shown. When zooming out pushes the finer layer
 * under 16px it has faded to nothing, and the levels shift: the old coarse layer becomes the
 * fine one at full opacity, so the dots never pop.
 */
export function infinityDotLayers(
  view: InfinityDotView,
): readonly [InfinityDotLayer, InfinityDotLayer] {
  const zoom = Number.isFinite(view.zoom) && view.zoom > 0 ? view.zoom : 1;
  const level = Math.ceil(Math.log2(FINE_MIN_SCREEN_SPACING / (INFINITY_DOT_WORLD_SPACING * zoom)));
  const fine = INFINITY_DOT_WORLD_SPACING * 2 ** level * zoom;
  const layer = (spacing: number, opacity: number): InfinityDotLayer => ({
    spacing,
    // The dot is drawn at the middle of each background tile.
    offsetX: mod(view.x - spacing / 2, spacing),
    offsetY: mod(view.y - spacing / 2, spacing),
    opacity,
  });
  const fineOpacity = Math.min(
    1,
    Math.max(
      0,
      (fine - FINE_MIN_SCREEN_SPACING) / (FINE_FULL_SCREEN_SPACING - FINE_MIN_SCREEN_SPACING),
    ),
  );
  return [layer(fine, fineOpacity), layer(fine * 2, 1)];
}

/** The wallpaper is drawn this much larger than the canvas, so its parallax shows no edge. */
export const INFINITY_BACKDROP_OVERSCALE = 1.12;
const MIN_BACKDROP_SCALE = 1.06;
/** The wallpaper moves this share of the camera's pan. */
const PARALLAX_FACTOR = 0.08;

/**
 * Where the wallpaper sits for a view: a fraction of the pan, softly clamped (tanh) inside the
 * margin the overscale leaves, so a long pan slows the wallpaper to a stop instead of showing
 * its edge, and a slight scale with the zoom. Measured from the view with the world's origin at
 * the canvas's centre.
 */
export function infinityBackdropParallax(
  view: InfinityDotView,
  size: { readonly width: number; readonly height: number },
): { readonly x: number; readonly y: number; readonly scale: number } {
  const zoom = Number.isFinite(view.zoom) && view.zoom > 0 ? view.zoom : 1;
  // Never so small that the pan's margin is gone.
  const scale = Math.max(MIN_BACKDROP_SCALE, INFINITY_BACKDROP_OVERSCALE * zoom ** 0.04);
  const margin = (scale - 1) / 2;
  return {
    x: softClamp((view.x - size.width / 2) * PARALLAX_FACTOR, size.width * margin * 0.9),
    y: softClamp((view.y - size.height / 2) * PARALLAX_FACTOR, size.height * margin * 0.9),
    scale,
  };
}
