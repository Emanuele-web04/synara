import type { LegendListRef } from "@legendapp/list/react";

import type { RefObject } from "react";

export function readLegendListState(
  listRef: RefObject<LegendListRef | null>,
): ReturnType<NonNullable<LegendListRef["getState"]>> | undefined {
  return listRef.current?.getState?.();
}

export type TranscriptScrollTarget = Pick<LegendListRef, "scrollToEnd">;
export type TranscriptScrollCancellationTarget = Pick<
  LegendListRef,
  "getScrollableNode" | "scrollToOffset"
>;

export function stopTranscriptScrollAtCurrentOffset(
  target: TranscriptScrollCancellationTarget,
): Promise<void> {
  const scrollNode = target.getScrollableNode();
  const offset = scrollNode.scrollTop;
  scrollNode.scrollTo({ top: offset, behavior: "auto" });
  return target.scrollToOffset({
    offset,
    animated: false,
  });
}

export const ANCHOR_SLIDE_DURATION_MS = 320;

export function anchorSlideOffsetPx(input: {
  readonly fromPx: number;
  readonly toPx: number;
  readonly elapsedMs: number;
  readonly durationMs?: number;
}): number {
  const durationMs = input.durationMs ?? ANCHOR_SLIDE_DURATION_MS;
  if (!(durationMs > 0) || input.elapsedMs >= durationMs) {
    return input.toPx;
  }
  const progress = Math.max(0, input.elapsedMs) / durationMs;
  const eased = 1 - (1 - progress) ** 3;
  return input.fromPx + (input.toPx - input.fromPx) * eased;
}

/** A smooth jump can finish on estimated row sizes; re-issuing it without animation after measurement lands on the real end. */
export async function scrollTranscriptToSettledEnd(input: {
  readonly target: TranscriptScrollTarget;
  readonly isCurrent: () => boolean;
  readonly beforeFinalScroll?: () => void;
}): Promise<boolean> {
  await input.target.scrollToEnd({ animated: true });
  if (!input.isCurrent()) {
    return false;
  }

  input.beforeFinalScroll?.();
  await input.target.scrollToEnd({ animated: false });
  return input.isCurrent();
}

export function getElementLayoutScale(
  element: HTMLElement,
  rect = element.getBoundingClientRect(),
): number {
  const layoutWidth = element.offsetWidth;
  const scale = rect.width / layoutWidth;
  // Match LegendList's tolerance for fractional widths rounded by offsetWidth.
  return Number.isFinite(scale) && scale > 0 && Math.abs(scale - 1) > 0.01 ? scale : 1;
}

export function unscaledElementHeight(element: HTMLElement): number {
  const rect = element.getBoundingClientRect();
  return rect.height / getElementLayoutScale(element, rect);
}

export function transcriptAnchorOffset(container: HTMLElement, anchor: HTMLElement): number {
  const rect = container.getBoundingClientRect();
  return (anchor.getBoundingClientRect().top - rect.top) / getElementLayoutScale(container, rect);
}
