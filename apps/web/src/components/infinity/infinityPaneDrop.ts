import { stepSpring, type SpringConfig } from "~/lib/spring";

export const INFINITY_PANE_DROP_SPRING: SpringConfig = { response: 0.3, dampingFraction: 0.85 };

/**
 * Moves `element` from `offset` (world px from its cell, as a translate) to its cell, then
 * clears the drag styles. Returns a stop function (it lands at once).
 */
export function springInfinityPaneHome(
  element: HTMLElement,
  offset: { readonly x: number; readonly y: number },
  reducedMotion: boolean,
): () => void {
  const clear = () => {
    element.style.transform = "";
    element.style.zIndex = "";
    element.style.willChange = "";
  };
  if (reducedMotion || (Math.abs(offset.x) < 0.5 && Math.abs(offset.y) < 0.5)) {
    clear();
    return () => {};
  }
  let x = { value: offset.x, velocity: 0 };
  let y = { value: offset.y, velocity: 0 };
  let last = performance.now();
  let frame = 0;
  const step = (now: number) => {
    const dt = Math.min(1 / 30, Math.max(0, (now - last) / 1000));
    last = now;
    x = stepSpring(x.value, x.velocity, 0, INFINITY_PANE_DROP_SPRING, dt);
    y = stepSpring(y.value, y.velocity, 0, INFINITY_PANE_DROP_SPRING, dt);
    if (
      Math.abs(x.value) < 0.25 &&
      Math.abs(y.value) < 0.25 &&
      Math.abs(x.velocity) < 2 &&
      Math.abs(y.velocity) < 2
    ) {
      frame = 0;
      clear();
      return;
    }
    element.style.transform = `translate(${x.value}px, ${y.value}px)`;
    frame = requestAnimationFrame(step);
  };
  element.style.transform = `translate(${offset.x}px, ${offset.y}px)`;
  frame = requestAnimationFrame(step);
  return () => {
    if (frame) cancelAnimationFrame(frame);
    clear();
  };
}
