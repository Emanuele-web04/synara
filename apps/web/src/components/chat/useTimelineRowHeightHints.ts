import type { LegendListRef } from "@legendapp/list/react";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";

import {
  DEFAULT_TIMELINE_ROW_WIDTH_PX,
  createTimelineRowHeightEstimator,
  rememberTimelineRowHeight,
} from "./timelineRowHeight.logic";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

// Read the root's inline typography variables instead of forcing a synchronous full-document style recalculation.
function readTimelineFontKey(): string {
  if (typeof document === "undefined") return "";
  const root = document.documentElement;
  const inlineStyle = root?.style;
  const inlineSize = inlineStyle?.getPropertyValue?.("--app-font-size-ui") ?? "";
  if (inlineSize) {
    return JSON.stringify([
      "inline",
      inlineStyle?.getPropertyValue?.("--theme-font-ui-family") ?? "",
      inlineSize,
    ]);
  }
  if (!root || typeof getComputedStyle === "undefined") return "";
  const style = getComputedStyle(root);
  return JSON.stringify([
    style.getPropertyValue("--font-ui-family"),
    style.getPropertyValue("--font-display-family"),
    style.getPropertyValue("--app-font-size-ui"),
  ]);
}

export function useTimelineRowHeightHints(
  listRef: RefObject<LegendListRef | null>,
  chatFontSizePx: number,
  namespace: string | undefined,
  canRememberRow: (row: MessagesTimelineRow) => boolean,
) {
  const rowWidthPxRef = useRef(DEFAULT_TIMELINE_ROW_WIDTH_PX);
  const rowWidthMeasuredRef = useRef(false);
  const [initialFontKey] = useState(readTimelineFontKey);
  const fontKeyRef = useRef(initialFontKey);
  useLayoutEffect(() => {
    fontKeyRef.current = initialFontKey;
  }, [initialFontKey]);

  const measureRowWidth = useCallback(() => {
    const node: unknown = listRef.current?.getScrollableNode?.();
    if (!(node instanceof HTMLElement)) return;
    const row = node.querySelector<HTMLElement>("[data-timeline-row-kind]");
    const width = row ? row.offsetWidth || row.getBoundingClientRect().width : 0;
    if (width > 0) {
      rowWidthPxRef.current = width;
      rowWidthMeasuredRef.current = true;
      fontKeyRef.current = readTimelineFontKey();
    }
  }, [listRef]);

  useLayoutEffect(() => {
    const node: unknown = listRef.current?.getScrollableNode?.();
    if (!(node instanceof HTMLElement) || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measureRowWidth);
    observer.observe(node);
    return () => observer.disconnect();
  }, [listRef, measureRowWidth]);

  const getEstimatedItemSize = useMemo(
    () =>
      createTimelineRowHeightEstimator(
        () => ({
          rowWidthPx: rowWidthPxRef.current,
          chatFontSizePx,
          fontKey: fontKeyRef.current,
        }),
        { namespace, canRememberRow },
      ),
    [chatFontSizePx, namespace, canRememberRow],
  );

  const onItemSizeChanged = useCallback(
    ({
      itemKey,
      itemData,
      size,
    }: {
      itemKey: string;
      itemData: MessagesTimelineRow | undefined;
      size: number;
    }) => {
      // LegendList can measure a mounted row after it left `data`, since its index map is rebuilt after render.
      if (itemData?.id !== itemKey) return;
      if (!rowWidthMeasuredRef.current) measureRowWidth();
      fontKeyRef.current = readTimelineFontKey();
      rememberTimelineRowHeight(
        itemKey,
        { rowWidthPx: rowWidthPxRef.current, chatFontSizePx, fontKey: fontKeyRef.current },
        size,
        { namespace, row: itemData, allowed: canRememberRow(itemData) },
      );
    },
    [chatFontSizePx, measureRowWidth, namespace, canRememberRow],
  );

  return { getEstimatedItemSize, onItemSizeChanged };
}
