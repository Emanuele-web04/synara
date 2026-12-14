// FILE: pointAsk.ts
// Purpose: Point and ask SynMate's names shared by the desktop main process and the renderer:
//          the shortcut and the child window the renderer opens for the ask panel.
// Layer: Shared constants (desktop + web)

/** Electron accelerator for Point and ask; the settings row shows it as ⌥ Space. */
export const POINT_ASK_ACCELERATOR = "Alt+Space";

const POINT_ASK_FRAME_PREFIX = "synara-point-ask:";

/** One window name per ask, so a panel still closing is never reused for the next one. */
export function pointAskFrameName(requestId: string): string {
  return `${POINT_ASK_FRAME_PREFIX}${requestId}`;
}
