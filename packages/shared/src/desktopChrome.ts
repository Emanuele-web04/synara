// Native traffic lights (Electron main) and the web header must agree on height and dot size; hand-synced numbers drifted before.

/** Keep even: native traffic lights take whole points, so an odd height cannot center them; the web side uses a literal `h-[44px]`. */
export const CHAT_SURFACE_HEADER_HEIGHT_PX = 44;

export const MAC_TRAFFIC_LIGHT_INSET_X_PX = 16;

/** The dot measures ~14px across, so the radius is 7; 6 misaligned the lights. */
export const MAC_TRAFFIC_LIGHT_DOT_RADIUS_PX = 7;

export function getMacTrafficLightPosition(): { x: number; y: number } {
  return {
    x: MAC_TRAFFIC_LIGHT_INSET_X_PX,
    y: Math.round(CHAT_SURFACE_HEADER_HEIGHT_PX / 2 - MAC_TRAFFIC_LIGHT_DOT_RADIUS_PX),
  };
}

/** Native traffic lights do not scale with `webContents` zoom, so callers divide this by the live zoom factor. */
export const MAC_DESKTOP_TOP_BAR_TRAFFIC_LIGHT_GUTTER_CSS_PX = 90;

export const DESKTOP_TOP_BAR_TRAFFIC_LIGHT_GUTTER_CSS_VAR =
  "--desktop-top-bar-traffic-light-gutter";

/** Zoom is untrusted (missing bridge, stale IPC): a bogus value degrades to no zoom instead of collapsing geometry to 0 or NaN. */
export function normalizeDesktopZoomFactor(zoomFactor: unknown): number {
  return typeof zoomFactor === "number" && Number.isFinite(zoomFactor) && zoomFactor > 0
    ? zoomFactor
    : 1;
}

export function resolveMacDesktopTopBarTrafficLightGutterCssPx(zoomFactor: number): number {
  return Math.round(
    MAC_DESKTOP_TOP_BAR_TRAFFIC_LIGHT_GUTTER_CSS_PX / normalizeDesktopZoomFactor(zoomFactor),
  );
}

export interface DesktopRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** At zoom z one CSS px is z DIPs and native views are never zoomed, so raw CSS numbers miss the DOM slot by 1/z. */
export function resolveDesktopDipRectFromCssRect(
  rect: DesktopRect,
  zoomFactor: number,
): DesktopRect {
  const safeZoom = normalizeDesktopZoomFactor(zoomFactor);
  if (safeZoom === 1) {
    return rect;
  }
  return {
    x: rect.x * safeZoom,
    y: rect.y * safeZoom,
    width: rect.width * safeZoom,
    height: rect.height * safeZoom,
  };
}
