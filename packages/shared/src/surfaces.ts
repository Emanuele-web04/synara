// FILE: surfaces.ts
// Purpose: Names shared by the desktop main process and the renderer for surfaces: pages the
//          renderer draws into a child window of its own (one per surface) through a portal.
// Layer: Shared constants (desktop + web)

const SURFACE_FRAME_PREFIX = "synara-surface:";
const SURFACE_ID_PATTERN = /^[a-z0-9-]{1,64}$/;

/** The child window's name for a surface; the desktop app opens only these. */
export function surfaceFrameName(surfaceId: string): string {
  return `${SURFACE_FRAME_PREFIX}${surfaceId}`;
}

/** The surface a window name belongs to, or null for any other name. */
export function surfaceIdFromFrameName(frameName: string): string | null {
  if (!frameName.startsWith(SURFACE_FRAME_PREFIX)) return null;
  const id = frameName.slice(SURFACE_FRAME_PREFIX.length);
  return SURFACE_ID_PATTERN.test(id) ? id : null;
}

/** A collapsed surface is just its header bar. */
export const SURFACE_COLLAPSED_HEIGHT = 40;
export const SURFACE_MIN_WIDTH = 260;
