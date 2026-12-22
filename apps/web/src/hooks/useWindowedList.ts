import { useCallback, useRef, useState, type SyntheticEvent } from "react";
import { setsEqual, useStableValue } from "./useStableValue";

const WINDOW_THRESHOLD = 48;

function slotKey(event: SyntheticEvent) {
  return event.target instanceof Element
    ? (event.target.closest<HTMLElement>("[data-window-key]")?.dataset.windowKey ?? null)
    : null;
}

export function useWindowedList(
  keys: readonly string[],
  axis: "horizontal" | "vertical" = "vertical",
) {
  const windowed = keys.length > WINDOW_THRESHOLD && typeof IntersectionObserver !== "undefined";
  const [nearby, setNearby] = useState<ReadonlySet<string> | null>(null);
  const [focusedKey, setFocusedKey] = useState<string | null>(null);
  const [nativeDragKey, setNativeDragKey] = useState<string | null>(null);
  const observerRef = useRef<IntersectionObserver | null>(null);
  const slots = useRef(new Set<Element>());
  const visible = useRef(new Set<string>());
  const observe = useCallback(
    (slot: HTMLElement | null) => {
      if (!slot) return;
      if (!observerRef.current) {
        const horizontal = axis === "horizontal";
        const root = horizontal
          ? slot.parentElement
          : slot.closest('[data-slot="scroll-area-viewport"]');
        observerRef.current = new IntersectionObserver(
          (changes, observer) => {
            if (observer !== observerRef.current) return;
            for (const change of changes) {
              const key = (change.target as HTMLElement).dataset.windowKey;
              if (!key || !slots.current.has(change.target)) continue;
              if (change.isIntersecting) visible.current.add(key);
              else visible.current.delete(key);
            }
            const next = new Set(visible.current);
            setNearby((previous) => (previous && setsEqual(previous, next) ? previous : next));
          },
          { root, rootMargin: horizontal ? "0px 320px" : "400px 0px" },
        );
      }
      slots.current.add(slot);
      observerRef.current.observe(slot);
      return () => {
        slots.current.delete(slot);
        visible.current.delete(slot.dataset.windowKey ?? "");
        observerRef.current?.unobserve(slot);
        if (slots.current.size === 0) {
          observerRef.current?.disconnect();
          observerRef.current = null;
        }
      };
    },
    [axis],
  );
  const initialCount = axis === "horizontal" ? 6 : 16;
  const mounted = useStableValue(
    windowed
      ? new Set(
          keys.filter(
            (key, index) =>
              (nearby?.has(key) ?? index < initialCount) ||
              key === focusedKey ||
              key === nativeDragKey,
          ),
        )
      : null,
    (previous, next) =>
      previous === next || (previous !== null && next !== null && setsEqual(previous, next)),
  );

  return {
    mounted,
    slotRef: windowed ? observe : undefined,
    handlers: windowed
      ? {
          onFocusCapture: (event: SyntheticEvent) => setFocusedKey(slotKey(event)),
          onBlurCapture: () => setFocusedKey(null),
          onDragStartCapture: (event: SyntheticEvent) => setNativeDragKey(slotKey(event)),
          onDragEndCapture: () => setNativeDragKey(null),
        }
      : {},
  };
}
