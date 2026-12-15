// FILE: surfaceWindows.ts
// Purpose: Child windows the renderer draws into through a React portal (Point and ask's panel and
//          every surface), so they share its stores, server connection and auth. One allowlist:
//          each kind says which window names it owns, its window options and how it attaches.
//          Every kind's window stays inert (no navigation, popups or webviews).
// Layer: Desktop main process
// Exports: ChildWindowKind, childWindowKindFor, guardChildWindow, surfaceWindowOptions,
//          SurfaceWindows

import type { BrowserWindow, BrowserWindowConstructorOptions } from "electron";
import {
  SURFACE_COLLAPSED_HEIGHT,
  SURFACE_MIN_WIDTH,
  surfaceIdFromFrameName,
} from "@synara/shared/surfaces";

import { resolveDesktopZoomShortcutAction, type DesktopZoomShortcutAction } from "./menuShortcuts";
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

export class SurfaceWindows implements ChildWindowKind {
  readonly #windows = new Map<string, BrowserWindow>();
  readonly #workAreas: () => readonly DesktopWindowBounds[];
  readonly #onZoom: (surfaceId: string, action: DesktopZoomShortcutAction) => void;
  readonly #onClosedByUser: (surfaceId: string) => void;
  readonly #appLeaving: () => boolean;
  #closingAll = false;

  constructor(options: {
    readonly workAreas: () => readonly DesktopWindowBounds[];
    /** A zoom shortcut pressed in a surface: the renderer zooms that surface (CSS), not the page. */
    readonly onZoom: (surfaceId: string, action: DesktopZoomShortcutAction) => void;
    /** The user closed a surface's window (⌘W, the window menu): it is gone for good. */
    readonly onClosedByUser: (surfaceId: string) => void;
    /** Quitting closes every window too, but the surfaces must come back on the next launch. */
    readonly appLeaving: () => boolean;
  }) {
    this.#workAreas = options.workAreas;
    this.#onZoom = options.onZoom;
    this.#onClosedByUser = options.onClosedByUser;
    this.#appLeaving = options.appLeaving;
  }

  accepts(frameName: string): boolean {
    return surfaceIdFromFrameName(frameName) !== null;
  }

  options(): BrowserWindowConstructorOptions {
    return surfaceWindowOptions();
  }

  attach(window: BrowserWindow, frameName: string): void {
    const id = surfaceIdFromFrameName(frameName);
    if (!id) {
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
    this.setAlwaysOnTop(id, true);
    // Page zoom is per site, so the View menu's zoom would reach the main window too.
    window.webContents.on("before-input-event", (event, input) => {
      const action = resolveDesktopZoomShortcutAction(process.platform, input);
      if (!action) return;
      event.preventDefault();
      this.#onZoom(id, action);
    });
    window.on("close", () => {
      if (!this.#closingAll && !this.#appLeaving() && this.#windows.get(id) === window) {
        this.#onClosedByUser(id);
      }
    });
    window.once("closed", () => {
      if (this.#windows.get(id) === window) this.#windows.delete(id);
    });
  }

  reloaded(window: BrowserWindow): void {
    // An empty window helps no one; the renderer reopens its surfaces from their saved state.
    window.destroy();
  }

  setAlwaysOnTop(surfaceId: string, onTop: boolean): void {
    const window = this.#windows.get(surfaceId);
    if (!window || window.isDestroyed()) return;
    window.setAlwaysOnTop(onTop, "floating");
    window.setVisibleOnAllWorkspaces(onTop, {
      visibleOnFullScreen: onTop,
      skipTransformProcessType: true,
    });
  }

  /** The renderer that drew them reloaded, died or closed: their documents are gone, so are
   *  they. Their surfaces stay saved and reopen with the renderer. */
  closeAll(): void {
    this.#closingAll = true;
    try {
      for (const window of this.#windows.values()) if (!window.isDestroyed()) window.destroy();
    } finally {
      this.#closingAll = false;
    }
    this.#windows.clear();
  }
}
