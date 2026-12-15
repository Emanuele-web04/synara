// FILE: miniChatWindow.ts
// Purpose: The mini chat window: a small native macOS window (traffic lights, always on
//          top) that the app's own page fills with one chat, so it shows the same chat
//          the main window would. The quick chat window turns into it once a chat has
//          started, and the notch island pops a chat out into it.
// Layer: Desktop main helpers
// Exports: resolveMiniChatWindowOptions, attachMiniChatWindow, miniChatPositionOver,
//          MINI_CHAT_WINDOW_SIZE
//
// The window is a blank child of the main window, opened by the page itself. It runs no
// page of its own and gets no second connection to the server: the main page renders into
// it. That is why it may only ever be `about:blank`, and why it closes with its opener.

import { DESKTOP_MINI_CHAT_WINDOW_NAME } from "@synara/contracts";
import type { BrowserWindow, BrowserWindowConstructorOptions, Rectangle } from "electron";

export const MINI_CHAT_WINDOW_SIZE = { width: 440, height: 640 } as const;
const MINI_CHAT_WINDOW_MIN_SIZE = { width: 360, height: 420 } as const;
/** Centers the lights in the mini chat's 40px title row. */
const MINI_CHAT_TRAFFIC_LIGHT_POSITION = { x: 14, y: 13 } as const;

/**
 * Where the mini chat goes when it takes over from another window (the quick chat): the
 * same top edge and centre, kept inside the display's work area.
 */
export function miniChatPositionOver(
  source: Rectangle,
  workArea: Rectangle,
): { readonly x: number; readonly y: number } {
  const width = Math.min(MINI_CHAT_WINDOW_SIZE.width, workArea.width);
  const height = Math.min(MINI_CHAT_WINDOW_SIZE.height, workArea.height);
  const x = source.x + Math.round((source.width - width) / 2);
  return {
    x: Math.max(workArea.x, Math.min(x, workArea.x + workArea.width - width)),
    y: Math.max(workArea.y, Math.min(source.y, workArea.y + workArea.height - height)),
  };
}

/**
 * The window options for a mini chat the page asks to open, or null when the request is
 * anything else. Only the named blank window is ever allowed, and only where the mini
 * chat is available.
 */
export function resolveMiniChatWindowOptions(input: {
  readonly url: string;
  readonly frameName: string;
  readonly platform: NodeJS.Platform;
  readonly available: boolean;
  readonly alreadyOpen: boolean;
  /** Where to open it; the system places it when absent. */
  readonly position?: { readonly x: number; readonly y: number } | null;
}): BrowserWindowConstructorOptions | null {
  if (
    input.platform !== "darwin" ||
    !input.available ||
    input.alreadyOpen ||
    input.frameName !== DESKTOP_MINI_CHAT_WINDOW_NAME ||
    input.url !== "about:blank"
  ) {
    return null;
  }
  return {
    ...MINI_CHAT_WINDOW_SIZE,
    ...(input.position ? { x: input.position.x, y: input.position.y } : {}),
    minWidth: MINI_CHAT_WINDOW_MIN_SIZE.width,
    minHeight: MINI_CHAT_WINDOW_MIN_SIZE.height,
    titleBarStyle: "hiddenInset",
    trafficLightPosition: MINI_CHAT_TRAFFIC_LIGHT_POSITION,
    alwaysOnTop: true,
    fullscreenable: false,
    maximizable: false,
    skipTaskbar: true,
    show: true,
  };
}

/**
 * Keeps the mini chat a blank surface of its opener: it floats above other apps, never
 * navigates or opens windows, and goes away when the page that draws it does. While it
 * is open the opener keeps running at full speed even when hidden, since the opener is
 * what draws the chat.
 */
export function attachMiniChatWindow(input: {
  readonly opener: BrowserWindow;
  readonly child: BrowserWindow;
  readonly onClosed: () => void;
}): void {
  const { opener, child } = input;
  child.setAlwaysOnTop(true, "floating");
  // It follows the user like the island does: every Space, and over full-screen apps.
  // The app keeps its Dock icon and activation policy (no process-type change).
  child.setVisibleOnAllWorkspaces(true, {
    visibleOnFullScreen: true,
    skipTransformProcessType: true,
  });
  // The chat keeps streaming while another window covers it.
  child.webContents.setBackgroundThrottling(false);
  child.webContents.on("will-navigate", (event) => event.preventDefault());
  child.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  const openerContents = opener.webContents;
  openerContents.setBackgroundThrottling(false);

  const close = () => {
    if (!child.isDestroyed()) child.destroy();
  };
  // A reloaded or crashed page can no longer draw into the window it opened.
  const onNavigate = (
    _event: unknown,
    _url: string,
    _code: number,
    _status: string,
    isMainFrame?: boolean,
  ) => {
    if (isMainFrame !== false) close();
  };
  opener.once("closed", close);
  openerContents.on("did-navigate", onNavigate);
  openerContents.once("render-process-gone", close);

  child.once("closed", () => {
    opener.removeListener("closed", close);
    if (!openerContents.isDestroyed()) {
      openerContents.removeListener("did-navigate", onNavigate);
      openerContents.removeListener("render-process-gone", close);
      openerContents.setBackgroundThrottling(true);
    }
    input.onClosed();
  });
}
