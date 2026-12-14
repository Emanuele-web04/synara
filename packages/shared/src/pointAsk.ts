// FILE: pointAsk.ts
// Purpose: Point and ask's names shared by the desktop main process and the renderer:
//          the child window the renderer opens for the ask panel.
// Layer: Shared constants (desktop + web)

const POINT_ASK_FRAME_PREFIX = "synara-point-ask:";

/** One window name per ask, so a panel still closing is never reused for the next one. */
export function pointAskFrameName(requestId: string): string {
  return `${POINT_ASK_FRAME_PREFIX}${requestId}`;
}

/** The face in its edge cradle is the whole native hit area while tucked away. */
export const POINT_ASK_HANDLE = { width: 52, height: 104 } as const;
