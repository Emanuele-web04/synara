// FILE: surfaceWindows.ts
// Purpose: Child windows the renderer draws into through a React portal (Point and ask's panel and
//          every surface), so they share its stores, server connection and auth. One allowlist:
//          each kind says which window names it owns, its window options and how it attaches.
//          Every kind's window stays inert (no navigation, popups or webviews).
// Layer: Desktop main process
// Exports: ChildWindowKind, childWindowKindFor, guardChildWindow, surfaceWindowOptions,
//          resolveSurfaceZoomShortcut, SurfaceWindows, SurfaceWindowGone

import type { BrowserWindow, BrowserWindowConstructorOptions } from "electron";
import {
  SURFACE_COLLAPSED_HEIGHT,
  SURFACE_MIN_WIDTH,
  isSurfaceId,
  surfaceIdFromFrameName,
} from "@synara/shared/surfaces";

import type { DesktopZoomShortcutAction } from "./menuShortcuts";
import { resolveVisibleWindowBounds, type DesktopWindowBounds } from "./windowState";

export interface ChildWindowKind {
  accepts(frameName: string): boolean;
  options(): BrowserWindowConstructorOptions;
  attach(window: BrowserWindow, frameName: string): void;
  /** The blank page reloaded: its renderer-drawn content is gone. */
  reloaded(window: BrowserWindow): void;
}

/** The kind that owns a renderer-opened blank window, or null (the window is refused). */
export function childWindowKindFor(
  kinds: readonly ChildWindowKind[],
  url: string,
  frameName: string,
): ChildWindowKind | null {
  if (url !== "about:blank") return null;
  return kinds.find((kind) => kind.accepts(frameName)) ?? null;
}

/** The window stays the blank page the renderer writes into. Its first navigation is that page
 *  loading; any later one is a reload. */
export function guardChildWindow(window: BrowserWindow, kind: ChildWindowKind): void {
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.on("will-attach-webview", (event) => event.preventDefault());
  let loaded = false;
  window.webContents.on("did-start-navigation", (navigation) => {
    if (!navigation.isMainFrame || navigation.isSameDocument) return;
    if (loaded) kind.reloaded(window);
    loaded = true;
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
}

export function surfaceWindowOptions(): BrowserWindowConstructorOptions {
  return {
    // Size and position come from the renderer's window.open features (its saved bounds).
    frame: false,
    resizable: true,
    minWidth: SURFACE_MIN_WIDTH,
    minHeight: SURFACE_COLLAPSED_HEIGHT,
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    // No `webPreferences` here: the renderer can draw into the window only while it shares the
    // main window's renderer process, which different preferences would split.
  };
}

/** How a surface window went away without its surface being closed in the app. */
export type SurfaceWindowGone = "closed" | "lost";

/** Matches the renderer's cap on open surfaces. */
const MAX_SURFACE_WINDOWS = 8;

/** ⌘/Ctrl with = + - 0 (and the numpad keys): zoom for the surface, never the page. */
export function resolveSurfaceZoomShortcut(
  platform: NodeJS.Platform,
  input: Pick<Electron.Input, "type" | "key" | "code" | "meta" | "control" | "alt">,
): DesktopZoomShortcutAction | null {
  const modifier = platform === "darwin" ? input.meta : input.control;
  if (input.type !== "keyDown" || !modifier || input.alt) return null;
  if (input.key === "=" || input.key === "+" || input.code === "NumpadAdd") return "zoomIn";
  if (input.key === "-" || input.key === "_" || input.code === "NumpadSubtract") return "zoomOut";
  if (input.key === "0" || input.code === "Numpad0") return "resetZoom";
  return null;
}

export class SurfaceWindows implements ChildWindowKind {
  /** Surfaces the renderer registered, with whether each stays above other apps. */
  readonly #allowed = new Map<string, { alwaysOnTop: boolean }>();
  readonly #windows = new Map<string, BrowserWindow>();
  readonly #workAreas: () => readonly DesktopWindowBounds[];
  readonly #onZoom: (surfaceId: string, action: DesktopZoomShortcutAction) => void;
  readonly #onGone: (surfaceId: string, how: SurfaceWindowGone) => void;
  readonly #appLeaving: () => boolean;
  #closingAll = false;

  constructor(options: {
    readonly workAreas: () => readonly DesktopWindowBounds[];
    /** A zoom shortcut pressed in a surface: the renderer zooms that surface (CSS), not the page. */
    readonly onZoom: (surfaceId: string, action: DesktopZoomShortcutAction) => void;
    /**
     * "closed": the user closed the window (⌘W, the window menu), so the surface is done.
     * "lost": the window had to go (it reloaded) and the renderer should open it again.
     */
    readonly onGone: (surfaceId: string, how: SurfaceWindowGone) => void;
    /** Quitting closes every window too, but the surfaces must come back on the next launch. */
    readonly appLeaving: () => boolean;
  }) {
    this.#workAreas = options.workAreas;
    this.#onZoom = options.onZoom;
    this.#onGone = options.onGone;
    this.#appLeaving = options.appLeaving;
  }

  /** The renderer registers a surface before opening its window; only registered names open. */
  prepare(surfaceId: string, alwaysOnTop: boolean): boolean {
    if (!isSurfaceId(surfaceId)) return false;
    if (!this.#allowed.has(surfaceId) && this.#allowed.size >= MAX_SURFACE_WINDOWS) return false;
    this.#allowed.set(surfaceId, { alwaysOnTop });
    return true;
  }

  accepts(frameName: string): boolean {
    const id = surfaceIdFromFrameName(frameName);
    return id !== null && this.#allowed.has(id);
  }

  owns(window: BrowserWindow): boolean {
    for (const surface of this.#windows.values()) if (surface === window) return true;
    return false;
  }

  options(): BrowserWindowConstructorOptions {
    return surfaceWindowOptions();
  }

  attach(window: BrowserWindow, frameName: string): void {
    const id = surfaceIdFromFrameName(frameName);
    const allowed = id ? this.#allowed.get(id) : undefined;
    if (!id || !allowed) {
      window.destroy();
      return;
    }
    const previous = this.#windows.get(id);
    if (previous && previous !== window && !previous.isDestroyed()) previous.destroy();
    this.#windows.set(id, window);
    // Saved bounds can point at a display that is gone or smaller now.
    window.setBounds(
      resolveVisibleWindowBounds({
        savedBounds: window.getBounds(),
        displayWorkAreas: this.#workAreas(),
        minimumWidth: SURFACE_MIN_WIDTH,
        minimumHeight: SURFACE_COLLAPSED_HEIGHT,
      }),
    );
    this.setAlwaysOnTop(id, allowed.alwaysOnTop);
    // Page zoom is per site, so the View menu's zoom would reach the main window too.
    window.webContents.on("before-input-event", (event, input) => {
      const action = resolveSurfaceZoomShortcut(process.platform, input);
      if (!action) return;
      event.preventDefault();
      this.#onZoom(id, action);
    });
    // "closed" fires however the window went (⌘W, the window menu, its page closing itself). A
    // window replaced, reloaded or closed with the rest is no longer this id's by then.
    window.once("closed", () => {
      if (this.#windows.get(id) !== window) return;
      this.#windows.delete(id);
      if (this.#closingAll || this.#appLeaving()) return;
      this.#allowed.delete(id);
      this.#onGone(id, "closed");
    });
  }

  reloaded(window: BrowserWindow): void {
    // An empty window helps no one: drop it and let the renderer draw a fresh one.
    for (const [id, surface] of this.#windows) {
      if (surface !== window) continue;
      this.#windows.delete(id);
      this.#onGone(id, "lost");
    }
    window.destroy();
  }

  setAlwaysOnTop(surfaceId: string, onTop: boolean): void {
    const allowed = this.#allowed.get(surfaceId);
    if (allowed) allowed.alwaysOnTop = onTop;
    const window = this.#windows.get(surfaceId);
    if (!window || window.isDestroyed()) return;
    window.setAlwaysOnTop(onTop, "floating");
    window.setVisibleOnAllWorkspaces(onTop, {
      visibleOnFullScreen: onTop,
      skipTransformProcessType: true,
    });
  }

  /** Sets the window's height (collapse to the header strip, or back): a page's own
   *  window.resizeTo stops at Chromium's 100 px floor. */
  setHeight(surfaceId: string, height: number): void {
    const window = this.#windows.get(surfaceId);
    if (!window || window.isDestroyed() || !Number.isFinite(height)) return;
    const [width = SURFACE_MIN_WIDTH] = window.getSize();
    window.setSize(width, Math.max(SURFACE_COLLAPSED_HEIGHT, Math.round(height)));
  }

  /** The renderer that drew them reloaded, died or closed: their documents are gone, so are
   *  they. Their surfaces stay saved and reopen (registered anew) with the renderer. */
  closeAll(): void {
    this.#closingAll = true;
    try {
      for (const window of this.#windows.values()) if (!window.isDestroyed()) window.destroy();
    } finally {
      this.#closingAll = false;
    }
    this.#windows.clear();
    this.#allowed.clear();
  }
}
