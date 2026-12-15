// FILE: voiceOverlay.ts
// Purpose: Show dictation feedback without activating Synara or accepting input.
// Layer: Desktop main process
// Exports: createVoiceOverlay

import { BaseWindow, screen, WebContentsView } from "electron";

import { VOICE_OVERLAY_HTML, voiceOverlayFrame, type VoiceOverlayPhase } from "./voiceOverlayView";
import { resolveVisibleWindowBounds } from "./windowState";

function overlayBounds() {
  // Wayland does not expose the global pointer position.
  const display =
    process.platform === "linux" && process.env.WAYLAND_DISPLAY
      ? screen.getPrimaryDisplay()
      : screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const { workArea } = display;
  const width = Math.min(workArea.width, 360);
  const height = 58;
  return resolveVisibleWindowBounds({
    savedBounds: {
      x: workArea.x + Math.round((workArea.width - width) / 2),
      y: workArea.y + workArea.height - height - 24,
      width,
      height,
    },
    displayWorkAreas: [workArea],
    minimumWidth: width,
    minimumHeight: height,
  });
}

function openPanel() {
  // Keep this out of the BrowserWindow.getAllWindows() app broadcasts in main.ts.
  const window = new BaseWindow({
    ...overlayBounds(),
    ...(process.platform === "darwin" ? { type: "panel", hiddenInMissionControl: true } : {}),
    title: "Synara dictation",
    show: false,
    focusable: false,
    frame: false,
    transparent: true,
    resizable: false,
    fullscreenable: false,
    hasShadow: false,
    skipTaskbar: true,
    alwaysOnTop: true,
  });
  const reposition = () => window.setBounds(overlayBounds());
  let page: Electron.WebContents | undefined;
  window.once("closed", () => {
    screen.off("display-metrics-changed", reposition);
    screen.off("display-removed", reposition);
    // BaseWindow does not close its WebContentsView automatically.
    if (page && !page.isDestroyed()) page.close();
  });

  try {
    window.setIgnoreMouseEvents(true);
    if (process.platform === "darwin") {
      window.excludedFromShownWindowsMenu = true;
      window.setVisibleOnAllWorkspaces(true, {
        visibleOnFullScreen: true,
        skipTransformProcessType: true,
      });
    }

    const view = new WebContentsView({
      webPreferences: {
        partition: "voice-overlay",
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        focusOnNavigation: false,
        devTools: false,
      },
    });
    page = view.webContents;
    view.setBackgroundColor("#00000000");
    window.setContentView(view);
    page.setWindowOpenHandler(() => ({ action: "deny" }));
    page.on("will-navigate", (event) => event.preventDefault());

    screen.on("display-metrics-changed", reposition);
    screen.on("display-removed", reposition);

    const ready = page.loadURL(
      `data:text/html;charset=utf-8,${encodeURIComponent(VOICE_OVERLAY_HTML)}`,
    );
    return {
      window,
      page,
      ready,
      pending: "",
      painting: false,
      preview: "",
      theme: undefined as unknown,
    };
  } catch (error) {
    if (!window.isDestroyed()) window.destroy();
    throw error;
  }
}

type VoicePanel = ReturnType<typeof openPanel>;

/** Only the external shortcut owner starts a session. No renderer exists while idle. */
export function createVoiceOverlay(onUnavailable?: () => void, onVisible?: () => void) {
  let panel: VoicePanel | undefined;
  let disposed = false;
  let dismiss: NodeJS.Timeout | undefined;

  function hide() {
    clearTimeout(dismiss);
    const current = panel;
    panel = undefined;
    if (current && !current.window.isDestroyed()) current.window.destroy();
  }

  function fail(current: VoicePanel | undefined) {
    if (current !== panel) return;
    console.warn("[desktop] dictation indicator unavailable");
    hide();
    onUnavailable?.();
  }

  async function paint(current: VoicePanel) {
    if (current.painting) return;
    current.painting = true;
    try {
      await current.ready;
      // Coalesce levels while loading or drawing. Never revive a cancelled session.
      while (current.pending) {
        if (current !== panel) return;
        const frame = current.pending;
        current.pending = "";
        await current.page.executeJavaScript(frame);
        if (current !== panel) return;
        if (!current.window.isVisible()) {
          current.window.showInactive();
          // Wait for the newly visible renderer to present its first frame.
          await current.page.executeJavaScript(
            "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))",
          );
          if (current === panel && current.window.isVisible()) onVisible?.();
        }
      }
    } catch {
      fail(current);
    } finally {
      current.painting = false;
    }
  }

  return {
    show(phase: VoiceOverlayPhase, level?: number, preview?: string, theme?: unknown) {
      if (disposed) return;
      clearTimeout(dismiss);
      if (!panel) {
        try {
          panel = openPanel();
        } catch {
          fail(undefined);
          return;
        }
        const current = panel;
        const lost = () => fail(current);
        current.page.once("render-process-gone", lost);
        current.page.once("destroyed", lost);
        current.page.once("unresponsive", lost);
        current.window.once("closed", lost);
        current.window.once("hide", lost);
      }
      if (theme) panel.theme = theme;
      if (preview !== undefined) panel.preview = preview;
      if (phase !== "recording") panel.preview = "";
      panel.pending = voiceOverlayFrame(phase, level, panel.preview, panel.theme);
      void paint(panel);
      if (phase === "error") dismiss = setTimeout(hide, 3_000);
    },
    hide,
    dispose() {
      disposed = true;
      hide();
    },
  };
}
