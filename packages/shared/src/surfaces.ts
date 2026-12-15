// FILE: surfaces.ts
// Purpose: Names shared by the desktop main process and the renderer for surfaces: pages the
//          renderer draws into a child window of its own (one per surface) through a portal.
// Layer: Shared constants (desktop + web)

const SURFACE_FRAME_PREFIX = "synara-surface:";
const SURFACE_ID_PATTERN = /^[a-z0-9-]{1,64}$/;
const SURFACE_FRAME_PATTERN = /^([a-z0-9-]{1,64})(?:~[a-z0-9]{1,16})?$/;

export function isSurfaceId(value: string): boolean {
  return SURFACE_ID_PATTERN.test(value);
}

/**
 * The child window's name for one opening of a surface; the desktop app opens only these.
 * `opening` makes each name new, so window.open never hands back a window still closing.
 */
export function surfaceFrameName(surfaceId: string, opening?: string): string {
  return `${SURFACE_FRAME_PREFIX}${surfaceId}${opening ? `~${opening}` : ""}`;
}

/** The surface a window name belongs to, or null for any other name. */
export function surfaceIdFromFrameName(frameName: string): string | null {
  if (!frameName.startsWith(SURFACE_FRAME_PREFIX)) return null;
  return SURFACE_FRAME_PATTERN.exec(frameName.slice(SURFACE_FRAME_PREFIX.length))?.[1] ?? null;
}

/** A collapsed surface is just its header bar. */
export const SURFACE_COLLAPSED_HEIGHT = 40;
export const SURFACE_MIN_WIDTH = 260;
