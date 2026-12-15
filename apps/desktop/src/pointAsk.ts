// FILE: pointAsk.ts
// Purpose: Point and ask (macOS): the global shortcut, the capture of what the pointer is
//          on, and the floating ask panel by the pointer. The main window's renderer draws the
//          panel: it opens a child window named for the ask (pointAskFrameName) and renders into it, so the
//          panel shares the app's stores, components and styles. This service owns where that
//          window sits, when it shows, and the capture it is about.
// Layer: Desktop main-process service
// Depends on: Electron shortcut/screen/window types and the AppSnap manager's pointer capture.

import * as Crypto from "node:crypto";

import type {
  BrowserWindow,
  BrowserWindowConstructorOptions,
  GlobalShortcut,
  Point,
  Rectangle,
} from "electron";
import type {
  DesktopAppSnapCapture,
  DesktopPointAskEvent,
  DesktopPointAskSelection,
  DesktopPointAskLayout,
  PointAskShortcut,
  DesktopPointAskState,
} from "@synara/contracts";
import { POINT_ASK_SHORTCUTS } from "@synara/contracts";
import { POINT_ASK_HANDLE, pointAskFrameName } from "@synara/shared/pointAsk";

/** The panel's window, shadow margin included (the renderer draws the card and its shadow). */
export const POINT_ASK_PANEL_WIDTH = 464;
const PANEL_MIN_HEIGHT = 64;
const PANEL_MAX_HEIGHT = 560;
/** Room between the pointer and the card's edge, and from the screen's edges. */
const POINTER_GAP = 10;
const SCREEN_MARGIN = 8;
/** The card's inset inside the window: its left edge lines up just left of the pointer. */
const CARD_INSET = 16;

export interface PointAskPlacement {
  readonly anchor: Point;
  readonly workArea: Rectangle;
  /** Chosen once per ask so the panel grows away from the pointer instead of jumping. */
  readonly above: boolean;
}

/** Below the pointer when the tallest panel fits there, else above it when that fits better. */
export function placePointAskPanel(anchor: Point, workArea: Rectangle): PointAskPlacement {
  const roomBelow = workArea.y + workArea.height - SCREEN_MARGIN - (anchor.y + POINTER_GAP);
  const roomAbove = anchor.y - POINTER_GAP - (workArea.y + SCREEN_MARGIN);
  const above = roomBelow < PANEL_MAX_HEIGHT && roomAbove > roomBelow;
  return { anchor, workArea, above };
}

export function pointAskPanelBounds(placement: PointAskPlacement, height: number): Rectangle {
  const { anchor, workArea, above } = placement;
  const size = panelSize(workArea, height);
  return fitPanel(
    {
      x: anchor.x - CARD_INSET - 12,
      y: above ? anchor.y - POINTER_GAP - size.height : anchor.y + POINTER_GAP,
      ...size,
    },
    workArea,
    SCREEN_MARGIN,
  );
}

function panelSize(area: Rectangle, height: number) {
  return {
    width: Math.min(POINT_ASK_PANEL_WIDTH, area.width - 2 * SCREEN_MARGIN),
    height: Math.round(
      Math.min(
        area.height - 2 * SCREEN_MARGIN,
        PANEL_MAX_HEIGHT,
        Math.max(PANEL_MIN_HEIGHT, Number.isFinite(height) ? height : 0),
      ),
    ),
  };
}

function fitPanel(bounds: Rectangle, area: Rectangle, inset = 0): Rectangle {
  return {
    ...bounds,
    x: Math.round(
      Math.max(area.x + inset, Math.min(bounds.x, area.x + area.width - bounds.width - inset)),
    ),
    y: Math.round(
      Math.max(area.y + inset, Math.min(bounds.y, area.y + area.height - bounds.height - inset)),
    ),
  };
}

/** The child window the renderer opens for the panel: frameless, see-through, above every app. */
export function pointAskPanelWindowOptions(): BrowserWindowConstructorOptions {
  return {
    show: false,
    width: POINT_ASK_PANEL_WIDTH,
    height: PANEL_MIN_HEIGHT,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    // An NSPanel takes keys without activating Synara, so the app the user pointed at stays
    // frontmost and gets focus back when the panel closes.
    ...(process.platform === "darwin" ? { type: "panel" as const } : {}),
    // No `webPreferences` here: the renderer can draw into the panel only while it shares the
    // main window's renderer process, which different preferences would split. main.ts blocks
    // webviews, navigation and popups in it instead.
  };
}

export interface DesktopPointAskOptions {
  readonly shortcuts: Pick<GlobalShortcut, "register" | "unregister">;
  readonly cursor: () => Point;
  readonly workAreaAt: (point: Point) => Rectangle;
  /** Captures the window under `pointer` (global points at the press). */
  readonly capture: (requestId: string, pointer: Point) => Promise<DesktopAppSnapCapture>;
  readonly select: (requestId: string) => Promise<DesktopAppSnapCapture>;
  readonly cancelCapture: (requestId: string) => void;
  /** Sends to the main window's renderer; false when it cannot take events yet. */
  readonly send: (event: DesktopPointAskEvent) => boolean;
  /** Keeps the main renderer awake while the panel shows (it draws the panel). */
  readonly setRendererAwake: (awake: boolean) => void;
  readonly showSynara: () => void;
  readonly onError?: (message: string) => void;
}

interface PointAskSession {
  readonly requestId: string;
  readonly placement: PointAskPlacement;
  lastBounds?: Rectangle;
  positioned?: boolean;
  selectionId?: string | undefined;
  edge?: DesktopPointAskLayout["edge"];
}

export class DesktopPointAsk {
  readonly #options: DesktopPointAskOptions;
  #enabled = false;
  #registered = false;
  #accelerator: PointAskShortcut = POINT_ASK_SHORTCUTS[0];
  #session: PointAskSession | null = null;
  #panel: BrowserWindow | null = null;
  /** The helper takes one capture at a time: a new ask's waits for the cancelled one to let go. */
  #capturing: Promise<unknown> = Promise.resolve();

  constructor(options: DesktopPointAskOptions) {
    this.#options = options;
  }

  get state(): DesktopPointAskState {
    return {
      enabled: this.#enabled,
      accelerator: this.#accelerator,
      registered: this.#registered,
    };
  }

  setEnabled(
    enabled: boolean,
    shortcut: PointAskShortcut = this.#accelerator,
  ): DesktopPointAskState {
    if (this.#registered && (!enabled || shortcut !== this.#accelerator)) {
      this.#options.shortcuts.unregister(this.#accelerator);
      this.#registered = false;
    }
    this.#accelerator = shortcut;
    if (!enabled) this.#end();
    this.#enabled = enabled;
    if (enabled && !this.#registered) {
      try {
        this.#registered = this.#options.shortcuts.register(this.#accelerator, () => this.#start());
      } catch (error) {
        this.#registered = false;
        this.#options.onError?.(error instanceof Error ? error.message : String(error));
      }
    }
    return this.state;
  }

  /** Whether a child window the renderer opens is the panel of the ask in progress. */
  acceptsPanel(frameName: string): boolean {
    return this.#session !== null && frameName === pointAskFrameName(this.#session.requestId);
  }

  attachPanel(panel: BrowserWindow, frameName: string): void {
    if (!this.acceptsPanel(frameName)) {
      panel.destroy();
      return;
    }
    if (this.#panel && this.#panel !== panel && !this.#panel.isDestroyed()) this.#panel.destroy();
    this.#panel = panel;
    panel.setAlwaysOnTop(true, "pop-up-menu");
    panel.setVisibleOnAllWorkspaces(true, {
      visibleOnFullScreen: true,
      skipTransformProcessType: true,
    });
    panel.once("closed", () => {
      if (this.#panel === panel) {
        this.#panel = null;
        this.#end();
      }
    });
  }

  present({ requestId, height, edge, folding }: DesktopPointAskLayout): void {
    const session = this.#session;
    const panel = this.#panel;
    if (!session || session.requestId !== requestId || !panel || panel.isDestroyed()) return;
    const previous = session.lastBounds;
    const current = panel.getBounds();
    // Native drags move the actual window. Once moved, growing replies must never
    // snap it back to the pointer (which may be on a different display now).
    if (edge || (previous && (current.x !== previous.x || current.y !== previous.y))) {
      session.positioned = true;
    }
    let bounds: Rectangle;
    if (session.positioned) {
      const area = this.#options.workAreaAt({
        x: current.x + Math.floor(current.width / 2),
        y: current.y + Math.floor(current.height / 2),
      });
      const size = edge && !folding ? POINT_ASK_HANDLE : panelSize(area, height);
      const side = edge ?? session.edge;
      const x =
        side === "right" ? area.x + area.width - size.width : side === "left" ? area.x : current.x;
      bounds = fitPanel({ x, y: current.y, ...size }, area);
    } else {
      bounds = pointAskPanelBounds(session.placement, height);
    }
    session.edge = edge;
    session.lastBounds = bounds;
    panel.setBounds(bounds, !!folding && current.x !== bounds.x);
    if (!session.selectionId && !panel.isVisible()) {
      panel.show();
      panel.focus();
    }
  }

  /** Hide the ask, keeping its renderer and draft alive until the native picker ends. */
  async select(requestId: string): Promise<DesktopPointAskSelection> {
    const session = this.#session;
    const panel = this.#panel;
    if (
      !session ||
      session.requestId !== requestId ||
      session.selectionId ||
      !panel ||
      !panel.isVisible()
    ) {
      return { type: "cancelled" };
    }
    const selectionId = Crypto.randomUUID();
    session.selectionId = selectionId;
    panel.hide();
    const capture = this.#capturing.then(() =>
      this.#session === session ? this.#options.select(selectionId) : null,
    );
    this.#capturing = capture.catch(() => undefined);
    try {
      const selected = await capture;
      if (!selected || this.#session !== session) return { type: "cancelled" };
      return { type: "selected", capture: selected };
    } catch (error) {
      const code =
        error instanceof Error && "code" in error && typeof error.code === "string"
          ? error.code
          : null;
      return code === "selection_cancelled" ? { type: "cancelled" } : { type: "failed", code };
    } finally {
      session.selectionId = undefined;
      if (this.#session === session && !panel.isDestroyed()) {
        panel.show();
        panel.focus();
      }
    }
  }

  dismiss(requestId: string): void {
    if (this.#session?.requestId === requestId) this.#end();
  }

  openSynara(): void {
    this.#end();
    this.#options.showSynara();
  }

  /** Ends the ask in progress: the renderer that drew its panel reloaded or went away. */
  reset(): void {
    this.#end();
  }

  dispose(): void {
    this.setEnabled(false);
    this.#end();
  }

  #start(): void {
    // A second press starts over at the new spot.
    this.#end();
    const anchor = this.#options.cursor();
    const requestId = Crypto.randomUUID();
    this.#session = {
      requestId,
      placement: placePointAskPanel(anchor, this.#options.workAreaAt(anchor)),
    };
    this.#options.setRendererAwake(true);
    if (!this.#options.send({ type: "opened", requestId })) {
      this.#session = null;
      this.#options.setRendererAwake(false);
      return;
    }
    const capture = this.#capturing.then(() =>
      this.#session?.requestId === requestId
        ? this.#options.capture(requestId, anchor)
        : Promise.reject(new Error("Point and ask was replaced.")),
    );
    this.#capturing = capture.catch(() => undefined);
    capture.then(
      (capture) => {
        if (this.#session?.requestId === requestId) {
          this.#options.send({ type: "captured", requestId, capture });
        }
      },
      (error: unknown) => {
        if (this.#session?.requestId !== requestId) return;
        const code =
          error && typeof error === "object" && "code" in error && typeof error.code === "string"
            ? error.code
            : null;
        const message = error instanceof Error ? error.message : String(error);
        this.#options.send({ type: "failed", requestId, code, message });
      },
    );
  }

  #end(): void {
    const session = this.#session;
    this.#session = null;
    if (session) this.#options.cancelCapture(session.selectionId ?? session.requestId);
    const panel = this.#panel;
    this.#panel = null;
    if (panel && !panel.isDestroyed()) panel.close();
    if (session) this.#options.setRendererAwake(false);
  }
}
