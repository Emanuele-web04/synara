/** Travel (px) a gesture over a chat makes before its axis is read. */
export const INFINITY_WHEEL_AXIS_DECIDE_PX = 4;
/** Sideways only when the horizontal travel is at least this many times the vertical. */
export const INFINITY_WHEEL_SIDEWAYS_RATIO = 2;

/**
 * The axis of a gesture over a chat from its travel so far (`dx`, `dy`, summed), or null
 * while it is still too short to tell. A mouse wheel's notch (`notch`) is read at once.
 */
export function decideInfinityWheelAxis(dx: number, dy: number, notch: boolean): "x" | "y" | null {
  if (!notch && Math.hypot(dx, dy) < INFINITY_WHEEL_AXIS_DECIDE_PX) return null;
  return Math.abs(dx) >= INFINITY_WHEEL_SIDEWAYS_RATIO * Math.abs(dy) && dx !== 0 ? "x" : "y";
}

/** The pane under `target` whose live chat takes a plain wheel (`data-infinity-wheel="native"`). */
export function infinityChatRegion(target: EventTarget | null): Element | null {
  return target instanceof Element ? target.closest('[data-infinity-wheel="native"]') : null;
}

const SCROLLING_OVERFLOW = new Set(["auto", "scroll", "overlay"]);

/** Whether an element between `target` and `boundary` (inclusive) scrolls sideways. */
export function scrollsSideways(target: Element, boundary: Element): boolean {
  for (let node: Element | null = target; node; node = node.parentElement) {
    if (node.scrollWidth > node.clientWidth + 1) {
      const overflow = getComputedStyle(node).overflowX;
      if (SCROLLING_OVERFLOW.has(overflow)) return true;
    }
    if (node === boundary) break;
  }
  return false;
}
