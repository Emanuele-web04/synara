/** Pointer travel before a press becomes a drag (a click or double-click stays one). */
export const DRAG_SLOP_PX = 4;

/**
 * Captures `pointerId` on `element` and reports its moves until it is released (`end(true)`),
 * cancelled, loses capture or the window loses focus (`end(false)`). Returns a stop function
 * that ends the follow without calling `end`.
 */
export function followPointer(
  element: HTMLElement,
  pointerId: number,
  handlers: {
    readonly move: (event: PointerEvent) => void;
    readonly end: (released: boolean) => void;
  },
): () => void {
  try {
    element.setPointerCapture(pointerId);
  } catch {
    // The pointer is no longer active (already released): the window listeners still end it.
  }
  let following = true;
  const stop = () => {
    if (!following) return;
    following = false;
    window.removeEventListener("pointermove", onMove, true);
    window.removeEventListener("pointerup", onUp, true);
    window.removeEventListener("pointercancel", onCancel, true);
    window.removeEventListener("blur", onBlur);
    element.removeEventListener("lostpointercapture", onCancel);
    if (element.hasPointerCapture(pointerId)) element.releasePointerCapture(pointerId);
  };
  const finish = (released: boolean) => {
    if (!following) return;
    stop();
    handlers.end(released);
  };
  function onMove(event: PointerEvent) {
    if (event.pointerId === pointerId) handlers.move(event);
  }
  function onUp(event: PointerEvent) {
    if (event.pointerId === pointerId) finish(true);
  }
  function onCancel(event: PointerEvent) {
    if (event.pointerId === pointerId) finish(false);
  }
  function onBlur() {
    finish(false);
  }
  window.addEventListener("pointermove", onMove, true);
  window.addEventListener("pointerup", onUp, true);
  window.addEventListener("pointercancel", onCancel, true);
  window.addEventListener("blur", onBlur);
  element.addEventListener("lostpointercapture", onCancel);
  return stop;
}

/** Calls `cancel` on Esc while `active()`, before anything else sees the key. Returns a stop function. */
export function cancelOnEscape(active: () => boolean, cancel: () => void): () => void {
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || !active()) return;
    event.preventDefault();
    event.stopPropagation();
    cancel();
  };
  window.addEventListener("keydown", onKeyDown, true);
  return () => window.removeEventListener("keydown", onKeyDown, true);
}
