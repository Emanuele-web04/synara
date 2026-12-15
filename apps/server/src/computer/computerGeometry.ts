import type { ComputerPoint, ComputerRect, ComputerWindow } from "@synara/contracts";

import { ComputerBackendError } from "./ComputerBackend.ts";

export function windowsCoveringPoint(
  windows: readonly ComputerWindow[],
  windowId: string,
  point: ComputerPoint,
): readonly ComputerWindow[] {
  const depth = windows.find((window) => window.id === windowId)?.stackingIndex;
  if (depth === undefined) return [];
  return windows.filter(
    (window) =>
      window.id !== windowId &&
      window.visible &&
      !window.minimized &&
      window.stackingIndex !== undefined &&
      window.stackingIndex < depth &&
      rectContainsPoint(window.bounds, point),
  );
}

export function topmostWindowAtPoint(
  windows: readonly ComputerWindow[],
  point: ComputerPoint,
): ComputerWindow | undefined {
  const candidates = windows.filter(
    (window) => window.visible && !window.minimized && rectContainsPoint(window.bounds, point),
  );
  if (candidates.length <= 1) return candidates[0];
  if (candidates.some((window) => window.stackingIndex === undefined)) return undefined;
  return candidates.reduce((top, window) =>
    (window.stackingIndex as number) < (top.stackingIndex as number) ? window : top,
  );
}

export function rectsOverlap(first: ComputerRect, second: ComputerRect): boolean {
  return (
    first.x < second.x + second.width &&
    second.x < first.x + first.width &&
    first.y < second.y + second.height &&
    second.y < first.y + first.height
  );
}

export function rectContainsPoint(rect: ComputerRect | undefined, point: ComputerPoint): boolean {
  if (!rect) return false;
  return (
    point.x >= rect.x &&
    point.y >= rect.y &&
    point.x < rect.x + rect.width &&
    point.y < rect.y + rect.height
  );
}

export function requireWindowBounds(
  window: Pick<ComputerWindow, "id" | "bounds">,
  action: string,
): ComputerRect {
  if (window.bounds) return window.bounds;
  throw new ComputerBackendError(
    `This desktop reports no geometry for window ${JSON.stringify(window.id)}, so ${action} cannot be resolved. ` +
      "The display server exposes window titles and activation but no position or size " +
      "(capabilities.windowBounds is false); use full-screen capture and desktop coordinates instead.",
  );
}
