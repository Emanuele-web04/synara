// FILE: miniChatWindow.ts
// Purpose: The mini chat window: a see-through native macOS window (no frame, always on
//          top) that the app's own page fills with one chat, so it shows the same chat
//          the main window would. The quick chat shortcut opens it as one line, the size
//          of the composer until the first message; the notch island pops a chat out
//          into it.
// Layer: Desktop main helpers
// Exports: resolveMiniChatWindowOptions, attachMiniChatWindow, setMiniChatCompact,
//          setMiniChatCompactHeight, miniChatBoundsOver, MINI_CHAT_WINDOW_SIZE,
//          MINI_CHAT_COMPACT_SIZE
//
// The window is a blank child of the main window, opened by the page itself. It runs no
// page of its own and gets no second connection to the server: the main page renders into
// it. That is why it may only ever be `about:blank`, and why it closes with its opener.

import {
  DESKTOP_MINI_CHAT_HANDLE_WINDOW_NAME,
  DESKTOP_MINI_CHAT_WINDOW_NAME,
  type DesktopScreenEdge,
} from "@synara/contracts";
import type { BrowserWindow, BrowserWindowConstructorOptions, Rectangle } from "electron";

export const MINI_CHAT_WINDOW_SIZE = { width: 420, height: 580 } as const;
const MINI_CHAT_WINDOW_MIN_SIZE = { width: 340, height: 360 } as const;
/** Nothing asked yet: one line, exactly the composer. */
export const MINI_CHAT_COMPACT_SIZE = { width: 420, height: 48 } as const;
/** The height is the page's to say (setMiniChatCompactHeight); this is only a floor. */
const MINI_CHAT_COMPACT_MIN_SIZE = { width: 340, height: 44 } as const;
/** Long enough for the page to have painted the new size. */
const MINI_CHAT_SHADOW_DELAY_MS = 80;
const MINI_CHAT_SHADOW_FRAME_MS = 16;
const MAX_MINI_CHAT_OUTLINE_MOVE_MS = 1_000;

/**
 * The mini chat's frame at `size`, over the frame it has now: the same top edge and
 * centre, kept inside the display's work area.
 */
export function miniChatBoundsOver(
  source: Rectangle,
  workArea: Rectangle,
  size: { readonly width: number; readonly height: number } = MINI_CHAT_WINDOW_SIZE,
): Rectangle {
  const width = Math.min(size.width, workArea.width);
  const height = Math.min(size.height, workArea.height);
  const x = source.x + Math.round((source.width - width) / 2);
  return {
    x: Math.max(workArea.x, Math.min(x, workArea.x + workArea.width - width)),
    y: Math.max(workArea.y, Math.min(source.y, workArea.y + workArea.height - height)),
    width,
    height,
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
  /**
   * The frame to open in (the quick chat's compact one); the system places a window of
   * the usual size when absent.
   */
  readonly openAt?: Rectangle | null;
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
    ...(input.openAt ?? MINI_CHAT_WINDOW_SIZE),
    // A panel takes the keyboard over another app without bringing the app's other
    // windows forward, so the quick chat can be typed into from anywhere.
    type: "panel",
    frame: false,
    roundedCorners: false,
    transparent: true,
    backgroundColor: "#00000000",
    resizable: input.openAt == null,
    alwaysOnTop: true,
    fullscreenable: false,
    maximizable: false,
    skipTaskbar: true,
    show: true,
  };
}

export const MINI_CHAT_HANDLE_SIZE = { width: 52, height: 104, peekWidth: 232 } as const;

export function nearestScreenEdge(window: Rectangle, workArea: Rectangle): DesktopScreenEdge {
  return window.x + window.width / 2 < workArea.x + workArea.width / 2 ? "left" : "right";
}

export function miniChatHandleBounds(
  window: Rectangle,
  workArea: Rectangle,
  edge: DesktopScreenEdge,
  peek: boolean,
): Rectangle {
  const { height, peekWidth } = MINI_CHAT_HANDLE_SIZE;
  const width = peek ? peekWidth : MINI_CHAT_HANDLE_SIZE.width;
  const y = window.y + Math.round((window.height - height) / 2);
  return {
    x: edge === "left" ? workArea.x : workArea.x + workArea.width - width,
    y: Math.max(workArea.y, Math.min(y, workArea.y + workArea.height - height)),
    width,
    height,
  };
}

/** Only opens while the mini chat is being tucked away: main sets `openAt` for that moment. */
export function resolveMiniChatHandleOptions(input: {
  readonly url: string;
  readonly frameName: string;
  readonly openAt: Rectangle | null;
}): BrowserWindowConstructorOptions | null {
  if (
    !input.openAt ||
    input.url !== "about:blank" ||
    input.frameName !== DESKTOP_MINI_CHAT_HANDLE_WINDOW_NAME
  ) {
    return null;
  }
  return {
    ...input.openAt,
    type: "panel",
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    resizable: false,
    focusable: false,
    acceptFirstMouse: true,
    alwaysOnTop: true,
    fullscreenable: false,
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
  /** Whether it opened compact, on a new chat with no message yet. */
  readonly compact: boolean;
}): void {
  const minSize = input.compact ? MINI_CHAT_COMPACT_MIN_SIZE : MINI_CHAT_WINDOW_MIN_SIZE;
  const { child } = input;
  child.setMinimumSize(minSize.width, minSize.height);
  // macOS draws a see-through window's shadow around what it showed when last asked.
  let shadow: ReturnType<typeof setTimeout> | undefined;
  const refreshShadow = () => {
    clearTimeout(shadow);
    shadow = setTimeout(() => child.invalidateShadow(), MINI_CHAT_SHADOW_DELAY_MS);
  };
  child.on("resize", refreshShadow);
  child.on("show", refreshShadow);
  child.webContents.on("did-finish-load", refreshShadow);
  child.once("closed", () => clearTimeout(shadow));
  attachPageSurface(input);
}

/** Redraws the shadow with every frame while the page moves the shape it draws. */
export function followMiniChatOutline(
  child: Pick<BrowserWindow, "invalidateShadow" | "isDestroyed">,
  durationMs: unknown,
): void {
  if (typeof durationMs !== "number" || !(durationMs > 0)) return;
  const until = Date.now() + Math.min(durationMs, MAX_MINI_CHAT_OUTLINE_MOVE_MS);
  const timer = setInterval(() => {
    if (child.isDestroyed()) return clearInterval(timer);
    child.invalidateShadow();
    if (Date.now() > until + MINI_CHAT_SHADOW_DELAY_MS) clearInterval(timer);
  }, MINI_CHAT_SHADOW_FRAME_MS);
}

export function attachPageSurface(input: {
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

/**
 * Resizes the mini chat between its two shapes: compact for a new chat with no message
 * yet, full once the chat is open. It grows and shrinks in place, from its top edge,
 * unless `at` names the frame to take (the quick chat's spot on the display).
 */
export function setMiniChatCompact(input: {
  readonly child: Pick<
    BrowserWindow,
    "getBounds" | "setBounds" | "setMinimumSize" | "setResizable"
  >;
  readonly compact: boolean;
  readonly workArea: Rectangle;
  /** How far down the open window its line sits. */
  readonly lineTop?: number;
  readonly at?: Rectangle | null;
}): void {
  const { child, compact } = input;
  const from = child.getBounds();
  const minSize = compact ? MINI_CHAT_COMPACT_MIN_SIZE : MINI_CHAT_WINDOW_MIN_SIZE;
  const bounds =
    input.at ??
    miniChatBoundsOver(
      { ...from, y: from.y + (compact ? (input.lineTop ?? 0) : 0) },
      input.workArea,
      compact ? MINI_CHAT_COMPACT_SIZE : MINI_CHAT_WINDOW_SIZE,
    );
  // The smaller minimum has to be in place before the window can shrink to it, and the
  // larger one only once the window has grown past it.
  if (compact) child.setMinimumSize(minSize.width, minSize.height);
  child.setResizable(!compact);
  // Never animated here: the page moves the shape it draws, inside a window already in place.
  child.setBounds(bounds, false);
  if (!compact) child.setMinimumSize(minSize.width, minSize.height);
}

/**
 * Fits a compact mini chat to the height its composer and what hangs below it need, from its
 * top edge. Too low on the display for all of it, it moves up just enough.
 */
export function setMiniChatCompactHeight(input: {
  readonly child: Pick<BrowserWindow, "getBounds" | "setBounds">;
  readonly height: number;
  readonly workArea: Rectangle;
}): void {
  const bounds = input.child.getBounds();
  const height = Math.round(Math.max(MINI_CHAT_COMPACT_MIN_SIZE.height, input.height));
  if (height === bounds.height) return;
  input.child.setBounds(
    miniChatBoundsOver(bounds, input.workArea, { width: bounds.width, height }),
    false,
  );
}
