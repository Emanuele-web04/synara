import type { MouseEvent } from "react";

export function resolveTabAfterClose<T>(remaining: readonly T[], removedIndex: number): T | null {
  if (remaining.length === 0) {
    return null;
  }
  return remaining[Math.min(Math.max(removedIndex, 0), remaining.length - 1)] ?? null;
}

// Scroll only the strip itself (not `scrollIntoView`, which would also scroll every
// scrollable ancestor such as the dock or chat column when the strip mounts offscreen).
export function scrollTabIntoView(strip: HTMLElement, tab: HTMLElement): void {
  const stripRect = strip.getBoundingClientRect();
  const tabRect = tab.getBoundingClientRect();
  const left = tabRect.left - stripRect.left + strip.scrollLeft;
  const right = left + tabRect.width;
  if (left < strip.scrollLeft) {
    strip.scrollLeft = left;
  } else if (right > strip.scrollLeft + strip.clientWidth) {
    strip.scrollLeft = right - strip.clientWidth;
  }
}

export function middleClickCloseHandlers(onClose: (() => void) | undefined) {
  if (!onClose) return {};
  return {
    onMouseDown: (event: MouseEvent) => {
      // Browsers start autoscroll (or an X11 paste) on middle-button press, before auxclick.
      if (event.button === 1) event.preventDefault();
    },
    onAuxClick: (event: MouseEvent) => {
      if (event.button !== 1) return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    },
  };
}
