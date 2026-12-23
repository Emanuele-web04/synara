/** Zoom per pixel of wheel delta: a pinch sends small deltas, a mouse wheel large ones. */
const PINCH_ZOOM_RATE = 0.01;
const WHEEL_ZOOM_RATE = 0.002;

export type CameraWheelMove =
  /** Zoom by `factor` about (x, y), in px from the element's top-left corner. */
  | { readonly kind: "zoom"; readonly factor: number; readonly x: number; readonly y: number }
  /** Move the camera by (dx, dy) screen px: the content follows the fingers. */
  | { readonly kind: "pan"; readonly dx: number; readonly dy: number };

/**
 * The camera move a wheel event asks for over `element`. `ctrlHeld` is whether the Ctrl key is
 * physically down (see trackHeldCtrlKey), which tells Ctrl+wheel from a trackpad pinch.
 */
export function readCameraWheel(
  event: WheelEvent,
  element: HTMLElement,
  ctrlHeld: boolean,
): CameraWheelMove {
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? element.clientHeight : 1;
  if (event.ctrlKey || event.metaKey) {
    const rect = element.getBoundingClientRect();
    const pinch = event.ctrlKey && !ctrlHeld;
    return {
      kind: "zoom",
      factor: Math.exp(-event.deltaY * unit * (pinch ? PINCH_ZOOM_RATE : WHEEL_ZOOM_RATE)),
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
  }
  return {
    kind: "pan",
    dx: -(event.shiftKey ? event.deltaY : event.deltaX) * unit,
    dy: -(event.shiftKey ? 0 : event.deltaY) * unit,
  };
}

/** Follows whether the Ctrl key is down, for readCameraWheel. Call the result to stop. */
export function trackHeldCtrlKey(): { readonly held: () => boolean; readonly dispose: () => void } {
  let down = false;
  const keys = (event: KeyboardEvent) => {
    down = event.ctrlKey;
  };
  const blur = () => {
    down = false;
  };
  window.addEventListener("keydown", keys, true);
  window.addEventListener("keyup", keys, true);
  window.addEventListener("blur", blur);
  return {
    held: () => down,
    dispose: () => {
      window.removeEventListener("keydown", keys, true);
      window.removeEventListener("keyup", keys, true);
      window.removeEventListener("blur", blur);
    },
  };
}
