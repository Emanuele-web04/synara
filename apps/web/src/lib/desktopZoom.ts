import { normalizeDesktopZoomFactor } from "@synara/shared/desktopChrome";
import { readWorkspaceFrame } from "./hosts/workspaceFrame";

export function readDesktopZoomFactor(): number {
  const presentation = readWorkspaceFrame()?.controller.presentation;
  if (presentation) return normalizeDesktopZoomFactor(presentation.readZoomFactor());
  const bridge = window.desktopBridge;
  if (!bridge?.getZoomFactor) return 1;
  return normalizeDesktopZoomFactor(bridge.getZoomFactor());
}

export function subscribeDesktopZoomFactor(listener: (zoomFactor: number) => void): () => void {
  const presentation = readWorkspaceFrame()?.controller.presentation;
  if (presentation) {
    return presentation.subscribeZoomFactor((zoomFactor) => {
      listener(normalizeDesktopZoomFactor(zoomFactor));
    });
  }
  const bridge = window.desktopBridge;
  const unsubscribe = bridge?.onZoomFactorChange?.((zoomFactor) => {
    listener(normalizeDesktopZoomFactor(zoomFactor));
  });
  return () => {
    unsubscribe?.();
  };
}
