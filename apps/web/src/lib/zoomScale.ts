// FILE: zoomScale.ts
// Purpose: Shared zoom ladder helpers for the PDF viewer and diagram viewer.
// Layer: Web UI utility

export function clampZoomScale(scale: number, min: number, max: number): number {
  if (!Number.isFinite(scale) || scale <= 0) {
    return 1;
  }
  return Math.min(max, Math.max(min, scale));
}

export function nextZoomStep(
  scale: number,
  presets: readonly number[],
  min: number,
  max: number,
): number {
  for (const preset of presets) {
    if (preset > scale + 0.001) {
      return clampZoomScale(preset, min, max);
    }
  }
  return clampZoomScale(max, min, max);
}

export function previousZoomStep(
  scale: number,
  presets: readonly number[],
  min: number,
  max: number,
): number {
  for (let index = presets.length - 1; index >= 0; index -= 1) {
    const preset = presets[index];
    if (preset !== undefined && preset < scale - 0.001) {
      return clampZoomScale(preset, min, max);
    }
  }
  return clampZoomScale(min, min, max);
}

export function formatZoomPercent(scale: number): string {
  return `${Math.round(scale * 100)}%`;
}
