// display:contents and inline boxes report clientWidth 0 by spec, so skip them; a real box at zero width is a valid measurement.
export function findNearestMeasurableAncestor(element: HTMLElement): HTMLElement | null {
  let candidate = element.parentElement;
  while (candidate !== null) {
    const display = window.getComputedStyle(candidate).display;
    if (display !== "contents" && display !== "inline") {
      return candidate;
    }
    candidate = candidate.parentElement;
  }
  return null;
}
