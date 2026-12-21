import type { DesktopWindowSwipeDirection } from "@synara/contracts";

import { DESKTOP_IPC_CHANNELS } from "./ipcChannels";

/** The parts of a BrowserWindow the forwarding uses. */
export interface WindowSwipeSource {
  on(event: "swipe", listener: (event: unknown, direction: string) => void): unknown;
  isDestroyed(): boolean;
  readonly webContents: { send(channel: string, ...args: unknown[]): void };
}

/** "left" or "right"; up and down (and anything unknown) are not forwarded. */
export function horizontalWindowSwipe(direction: unknown): DesktopWindowSwipeDirection | null {
  return direction === "left" || direction === "right" ? direction : null;
}

export function attachWindowSwipeForwarding(
  window: WindowSwipeSource,
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform !== "darwin") return;
  window.on("swipe", (_event, direction) => {
    const horizontal = horizontalWindowSwipe(direction);
    if (!horizontal || window.isDestroyed()) return;
    window.webContents.send(DESKTOP_IPC_CHANNELS.windowSwipe, horizontal);
  });
}
