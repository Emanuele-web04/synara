import { getScrollContainer } from "./useTailAnchorScroll";
import { TranscriptReadingContext } from "./transcriptReadingContext";
import { usePortalWindow } from "../ui/portalContainer";
import type { LegendListRef } from "@legendapp/list/react";
import { ThreadId } from "@synara/contracts";
import { Debouncer } from "@tanstack/react-pacer";
import type { RefObject } from "react";
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type WheelEvent,
} from "react";
import { isScrollContainerNearBottom } from "../../chat-scroll";
import { isEditableEventTarget } from "../../lib/editableEventTarget";
import type { TimelineEntry } from "../../session-logic";
import { buildTranscriptAutoFollowSignal, buildTranscriptTailKey } from "../ChatView.logic";
import {
  readLegendListState,
  scrollTranscriptToSettledEnd,
  stopTranscriptScrollAtCurrentOffset,
  transcriptAnchorOffset,
} from "./transcriptScroll";

interface ChatTranscriptScrollInput {
  activeThreadId: ThreadId | null;
  legendListRef: RefObject<LegendListRef | null>;
  timelineEntries: readonly TimelineEntry[];
  hasStreamingAssistantText: boolean;
  composerTranscriptInsetPx: number;
  isInactiveSplitPane: boolean;
}

export function useChatTranscriptScroll({
  activeThreadId,
  legendListRef,
  timelineEntries,
  hasStreamingAssistantText,
  composerTranscriptInsetPx,
  isInactiveSplitPane,
}: ChatTranscriptScrollInput) {
  const ownerWindow = usePortalWindow();
  const reading = useContext(TranscriptReadingContext);
  const pendingReading = reading?.pending;
  const detachedOnMount = reading?.initial !== undefined;
  const [showScrollToBottom, setShowScrollToBottom] = useState(detachedOnMount);

  const isAtEndRef = useRef(!detachedOnMount);
  const autoFollowThreadIdRef = useRef<ThreadId | null>(null);
  const pendingInteractionAnchorRef = useRef<{
    element: HTMLElement;
    top: number;
  } | null>(null);
  const pendingInteractionAnchorFrameRef = useRef<number | null>(null);
  const pendingFollowCorrectionTimerRef = useRef<number | null>(null);
  const cancelPendingFollowCorrection = useCallback(() => {
    if (pendingFollowCorrectionTimerRef.current !== null) {
      window.clearTimeout(pendingFollowCorrectionTimerRef.current);
      pendingFollowCorrectionTimerRef.current = null;
    }
  }, []);
  // Created once: a ref's initial argument would build a discarded debouncer every render.
  const [scrollToBottomDebouncer] = useState(
    () => new Debouncer(() => setShowScrollToBottom(true), { wait: 150 }),
  );
  const showScrollDebouncer = useRef(scrollToBottomDebouncer);

  useEffect(() => {
    const scrollDebouncer = showScrollDebouncer.current;
    return () => {
      scrollDebouncer.cancel();
      cancelPendingFollowCorrection();
      const pendingFrame = pendingInteractionAnchorFrameRef.current;
      if (pendingFrame !== null) {
        window.cancelAnimationFrame(pendingFrame);
      }
    };
  }, [cancelPendingFollowCorrection]);

  const tailAnchorScrollInFlightRef = useRef(false);

  const programmaticScrollUntilRef = useRef(0);
  // React renders external-store changes before the next frame, and flushSync is rejected when a gesture lands inside a commit.
  const [detachedStore] = useState(() => createTranscriptDetachedStore(detachedOnMount));
  const isUserScrollDetached = useSyncExternalStore(
    detachedStore.subscribe,
    detachedStore.get,
    detachedStore.get,
  );
  const isUserScrollDetachedRef = useRef(isUserScrollDetached);
  const setTranscriptScrollDetached = useCallback(
    (detached: boolean) => {
      if (!detached && pendingReading) pendingReading.current = false;
      isUserScrollDetachedRef.current = detached;
      detachedStore.set(detached);
    },
    [detachedStore, pendingReading],
  );
  const pendingScrollGestureRef = useRef<{
    container: HTMLElement;
    scrollTop: number;
    wasFollowing: boolean;
    keyboard?: boolean;
  } | null>(null);
  const pendingPressRef = useRef<{
    container: HTMLElement;
    scrollTop: number;
    scrollHeight: number;
  } | null>(null);
  const pendingScrollGestureFrameRef = useRef<number | null>(null);
  const cancelPendingScrollGesture = useCallback(() => {
    pendingPressRef.current = null;
    const frameId = pendingScrollGestureFrameRef.current;
    if (frameId !== null) window.cancelAnimationFrame(frameId);
    pendingScrollGestureFrameRef.current = null;
    pendingScrollGestureRef.current = null;
  }, []);
  useEffect(() => cancelPendingScrollGesture, [activeThreadId, cancelPendingScrollGesture]);
  const settledScrollRequestRef = useRef(0);
  const settledScrollInFlightRef = useRef(false);
  const animateNextAutoFollowScrollRef = useRef(false);
  const scrollToEnd = useCallback(
    (animated = false) => {
      programmaticScrollUntilRef.current = performance.now() + 200;
      legendListRef.current?.scrollToEnd?.({ animated });
    },
    [legendListRef],
  );
  const armTranscriptAutoFollow = useCallback(
    (targetThreadId: ThreadId, animated = false) => {
      cancelPendingScrollGesture();
      cancelPendingFollowCorrection();
      autoFollowThreadIdRef.current = targetThreadId;
      animateNextAutoFollowScrollRef.current = animated;
      isAtEndRef.current = true;
      setTranscriptScrollDetached(false);
      showScrollDebouncer.current.cancel();
      setShowScrollToBottom(false);
    },
    [cancelPendingScrollGesture, cancelPendingFollowCorrection, setTranscriptScrollDetached],
  );
  const clearTranscriptAutoFollow = useCallback(() => {
    if (pendingReading) pendingReading.current = false;
    cancelPendingScrollGesture();
    cancelPendingFollowCorrection();
    const scrollTarget = settledScrollInFlightRef.current ? legendListRef.current : null;
    autoFollowThreadIdRef.current = null;
    animateNextAutoFollowScrollRef.current = false;
    settledScrollRequestRef.current += 1;
    settledScrollInFlightRef.current = false;
    programmaticScrollUntilRef.current = 0;
    tailAnchorScrollInFlightRef.current = false;
    const container = getScrollContainer(legendListRef);
    const detached = container !== null && container.scrollHeight > container.clientHeight + 1;
    if (detached !== isUserScrollDetachedRef.current) {
      setTranscriptScrollDetached(detached);
    }
    if (scrollTarget) {
      void stopTranscriptScrollAtCurrentOffset(scrollTarget);
    }
  }, [
    legendListRef,
    pendingReading,
    cancelPendingScrollGesture,
    cancelPendingFollowCorrection,
    setTranscriptScrollDetached,
  ]);
  const onTranscriptNavigate = useCallback(() => {
    clearTranscriptAutoFollow();
    isAtEndRef.current = false;
    showScrollDebouncer.current.maybeExecute();
  }, [clearTranscriptAutoFollow]);
  const { transcriptMessageCount, latestTranscriptMessage } = useMemo(() => {
    let count = 0;
    let latest: Extract<TimelineEntry, { kind: "message" }>["message"] | null = null;
    for (let index = 0; index < timelineEntries.length; index += 1) {
      const entry = timelineEntries[index];
      if (entry?.kind === "message") {
        count += 1;
        latest = entry.message;
      }
    }
    return { transcriptMessageCount: count, latestTranscriptMessage: latest };
  }, [timelineEntries]);
  const transcriptTailKey = buildTranscriptTailKey(latestTranscriptMessage);
  const transcriptAutoFollowSignal = buildTranscriptAutoFollowSignal({
    messageCount: transcriptMessageCount,
    tailKey: transcriptTailKey,
  });
  const onIsAtEndChange = useCallback(
    (isAtEnd: boolean) => {
      if (pendingReading?.current) return;
      const container = getScrollContainer(legendListRef);
      const pending = pendingScrollGestureRef.current;
      if (pending?.keyboard && container === pending.container) {
        // Native key scrolling can begin after keyup and after multiple frames.
        if (container.scrollTop >= pending.scrollTop || isScrollContainerNearBottom(container, 1))
          return;
        pendingScrollGestureRef.current = null;
      }
      if (!isAtEnd && !isUserScrollDetachedRef.current) {
        if (
          hasStreamingAssistantText &&
          container !== null &&
          !isScrollContainerNearBottom(container, 1) &&
          !tailAnchorScrollInFlightRef.current &&
          !settledScrollInFlightRef.current &&
          pendingFollowCorrectionTimerRef.current === null
        ) {
          // Preserve the only notification of a growing live row during the native-scroll guard; keep its throttle instead of retrying per frame.
          const request = settledScrollRequestRef.current;
          const correctAtEnd = () => {
            pendingFollowCorrectionTimerRef.current = null;
            if (
              request !== settledScrollRequestRef.current ||
              isUserScrollDetachedRef.current ||
              tailAnchorScrollInFlightRef.current ||
              settledScrollInFlightRef.current ||
              getScrollContainer(legendListRef) !== container ||
              isScrollContainerNearBottom(container, 1)
            )
              return;
            const remainingGuardMs = programmaticScrollUntilRef.current - performance.now();
            if (remainingGuardMs > 0) {
              pendingFollowCorrectionTimerRef.current = window.setTimeout(
                correctAtEnd,
                remainingGuardMs,
              );
              return;
            }
            scrollToEnd();
          };
          pendingFollowCorrectionTimerRef.current = window.setTimeout(
            correctAtEnd,
            Math.max(0, programmaticScrollUntilRef.current - performance.now()),
          );
        }
        return;
      }
      if (
        !isAtEnd &&
        (tailAnchorScrollInFlightRef.current ||
          settledScrollInFlightRef.current ||
          performance.now() < programmaticScrollUntilRef.current)
      ) {
        return;
      }
      // The list can report its content end while the viewport is still in the bottom inset; a detached reader resumes only at the true bottom.
      const atEnd =
        isAtEnd &&
        (!isUserScrollDetachedRef.current ||
          !container ||
          isScrollContainerNearBottom(container, 1));
      if (atEnd === isAtEndRef.current && (!atEnd || !isUserScrollDetachedRef.current)) return;
      if (atEnd) {
        setTranscriptScrollDetached(false);
        showScrollDebouncer.current.cancel();
        setShowScrollToBottom(false);
      } else {
        // Layout changes can briefly leave the end during output; only user gestures detach live follow.
        showScrollDebouncer.current.maybeExecute();
      }
      isAtEndRef.current = atEnd;
    },
    [
      legendListRef,
      pendingReading,
      hasStreamingAssistantText,
      scrollToEnd,
      setTranscriptScrollDetached,
    ],
  );
  const cancelPendingInteractionAnchorAdjustment = useCallback(() => {
    const pendingFrame = pendingInteractionAnchorFrameRef.current;
    if (pendingFrame === null) return;
    pendingInteractionAnchorFrameRef.current = null;
    window.cancelAnimationFrame(pendingFrame);
  }, []);
  const onMessagesClickCaptureBase = useCallback(
    (event: MouseEvent<HTMLDivElement>) => {
      const scrollContainer = getScrollContainer(legendListRef);
      if (!scrollContainer || !(event.target instanceof ownerWindow.Element)) return;

      const trigger = event.target.closest<HTMLElement>(
        "button, summary, [role='button'], [data-scroll-anchor-target]",
      );
      if (!trigger || !scrollContainer.contains(trigger)) return;
      if (trigger.closest("[data-scroll-anchor-ignore]")) return;

      pendingInteractionAnchorRef.current = {
        element: trigger,
        top: transcriptAnchorOffset(scrollContainer, trigger),
      };

      cancelPendingInteractionAnchorAdjustment();
      pendingInteractionAnchorFrameRef.current = window.requestAnimationFrame(() => {
        pendingInteractionAnchorFrameRef.current = null;
        const anchor = pendingInteractionAnchorRef.current;
        pendingInteractionAnchorRef.current = null;
        const activeScrollContainer = getScrollContainer(legendListRef);
        if (!activeScrollContainer || !anchor) return;
        if (!anchor.element.isConnected || !activeScrollContainer.contains(anchor.element)) return;

        const delta = transcriptAnchorOffset(activeScrollContainer, anchor.element) - anchor.top;
        if (Math.abs(delta) < 0.5) return;

        activeScrollContainer.scrollTop += delta;
      });
    },
    [ownerWindow, legendListRef, cancelPendingInteractionAnchorAdjustment],
  );
  const beginPress = useCallback(
    (event?: { type: string; target: EventTarget }) => {
      const container = getScrollContainer(legendListRef);
      // A single tap can dispatch both pointerdown and touchstart.
      if (event?.type === "touchstart" && pendingPressRef.current?.container === container) return;
      const wasFollowing =
        container &&
        isAtEndRef.current &&
        !isUserScrollDetachedRef.current &&
        isScrollContainerNearBottom(container, 1) &&
        !(
          event?.target instanceof ownerWindow.Element &&
          event.target.closest(
            "button, summary, a, input, textarea, select, [role='button'], [contenteditable='true'], [data-scroll-anchor-target]",
          )
        );
      clearTranscriptAutoFollow();
      if (wasFollowing) {
        pendingPressRef.current = {
          container,
          scrollTop: container.scrollTop,
          scrollHeight: container.scrollHeight,
        };
      }
    },
    [legendListRef, ownerWindow, clearTranscriptAutoFollow],
  );
  const releaseTranscriptScrollGesture = useCallback(() => {
    const state = readLegendListState(legendListRef);
    if (state) onIsAtEndChange(state.isAtEnd);
  }, [legendListRef, onIsAtEndChange]);
  const resumeStationaryFollow = useCallback(() => {
    setTranscriptScrollDetached(false);
    onIsAtEndChange(true);
    scrollToEnd();
  }, [setTranscriptScrollDetached, onIsAtEndChange, scrollToEnd]);
  const endPress = useCallback(() => {
    const origin = pendingPressRef.current;
    pendingPressRef.current = null;
    if (
      origin &&
      origin.container === getScrollContainer(legendListRef) &&
      origin.container.scrollTop === origin.scrollTop &&
      origin.container.scrollHeight > origin.scrollHeight &&
      !isScrollContainerNearBottom(origin.container, 1) &&
      origin.container.ownerDocument.getSelection()?.isCollapsed !== false
    ) {
      resumeStationaryFollow();
      return;
    }
    releaseTranscriptScrollGesture();
  }, [legendListRef, resumeStationaryFollow, releaseTranscriptScrollGesture]);
  const onMessagesPointerCancelBase = useCallback(() => {
    pendingPressRef.current = null;
    releaseTranscriptScrollGesture();
  }, [releaseTranscriptScrollGesture]);
  const onMessagesScrollBase = useCallback(() => {
    const origin = pendingPressRef.current;
    if (origin && origin.container.scrollTop !== origin.scrollTop) pendingPressRef.current = null;
  }, []);
  // A gesture starting over a viewport above the end is reading and must not snap back; layout can move a follower without a gesture.
  const isFollowingFromViewport = useCallback(
    (container: HTMLElement) =>
      isAtEndRef.current &&
      !isUserScrollDetachedRef.current &&
      isScrollContainerNearBottom(container, container.clientHeight),
    [],
  );
  const onMessagesScrollGesture = useCallback(
    (upward: boolean) => {
      const container = getScrollContainer(legendListRef);
      if (!container) return;
      if (!upward && isAtEndRef.current && isScrollContainerNearBottom(container, 1)) return;
      const pending = pendingScrollGestureRef.current;
      const origin =
        pending?.container === container
          ? pending
          : {
              container,
              scrollTop: container.scrollTop,
              wasFollowing:
                isFollowingFromViewport(container) &&
                (!upward || isScrollContainerNearBottom(container, 1)),
            };
      clearTranscriptAutoFollow();
      pendingScrollGestureRef.current = origin;
      pendingScrollGestureFrameRef.current = window.requestAnimationFrame(() => {
        pendingScrollGestureFrameRef.current = window.requestAnimationFrame(() => {
          pendingScrollGestureFrameRef.current = null;
          pendingScrollGestureRef.current = null;
          if (origin.wasFollowing && container.scrollTop >= origin.scrollTop) {
            // A nested or no-op wheel must not strand follow, even if new text increased the distance from the bottom.
            resumeStationaryFollow();
          } else {
            releaseTranscriptScrollGesture();
          }
        });
      });
    },
    [
      legendListRef,
      clearTranscriptAutoFollow,
      isFollowingFromViewport,
      releaseTranscriptScrollGesture,
      resumeStationaryFollow,
    ],
  );
  const onMessagesWheelBase = useCallback(
    (event: WheelEvent<HTMLDivElement>) => {
      if (event.ctrlKey || event.deltaY === 0) return;
      onMessagesScrollGesture(event.deltaY < 0);
    },
    [onMessagesScrollGesture],
  );
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      const container = getScrollContainer(legendListRef);
      if (
        !container ||
        !(event.target instanceof ownerWindow.Element) ||
        !container.contains(event.target) ||
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        isEditableEventTarget(event)
      )
        return;
      if (!["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "].includes(event.key))
        return;
      if (event.key === " " && event.target.closest("button, a, [role='button']")) return;
      const upward =
        event.key === "ArrowUp" ||
        event.key === "PageUp" ||
        event.key === "Home" ||
        (event.key === " " && event.shiftKey);
      if (upward) {
        if (container.scrollTop <= 0) return;
        const pending = pendingScrollGestureRef.current;
        const origin =
          pending?.keyboard && pending.container === container
            ? pending
            : {
                container,
                scrollTop: container.scrollTop,
                wasFollowing: isFollowingFromViewport(container),
                keyboard: true,
              };
        clearTranscriptAutoFollow();
        pendingScrollGestureRef.current = origin;
        isAtEndRef.current = false;
        showScrollDebouncer.current.maybeExecute();
      } else {
        onMessagesScrollGesture(false);
      }
    };
    const releaseKeyboardGesture = () => {
      const origin = pendingScrollGestureRef.current;
      if (!origin?.keyboard) return;
      const previousFrame = pendingScrollGestureFrameRef.current;
      if (previousFrame !== null) window.cancelAnimationFrame(previousFrame);
      const deadline = performance.now() + 150;
      const check = () => {
        pendingScrollGestureFrameRef.current = null;
        if (pendingScrollGestureRef.current !== origin) return;
        const movedUp = origin.container.scrollTop < origin.scrollTop - 1;
        if (!movedUp && performance.now() < deadline) {
          pendingScrollGestureFrameRef.current = window.requestAnimationFrame(check);
          return;
        }
        pendingScrollGestureRef.current = null;
        if (origin.wasFollowing && !movedUp) {
          resumeStationaryFollow();
        } else {
          releaseTranscriptScrollGesture();
        }
      };
      pendingScrollGestureFrameRef.current = window.requestAnimationFrame(check);
    };
    ownerWindow.addEventListener("keydown", onKeyDown);
    ownerWindow.addEventListener("keyup", releaseKeyboardGesture);
    ownerWindow.addEventListener("blur", releaseKeyboardGesture);
    return () => {
      ownerWindow.removeEventListener("keydown", onKeyDown);
      ownerWindow.removeEventListener("keyup", releaseKeyboardGesture);
      ownerWindow.removeEventListener("blur", releaseKeyboardGesture);
    };
  }, [
    ownerWindow,
    legendListRef,
    clearTranscriptAutoFollow,
    isFollowingFromViewport,
    onMessagesScrollGesture,
    releaseTranscriptScrollGesture,
    resumeStationaryFollow,
  ]);
  // Layout effect declared before the auto-follow effect, which reads the detached ref in the same commit; a passive reset runs too late.
  useLayoutEffect(() => {
    cancelPendingFollowCorrection();
    isAtEndRef.current = !detachedOnMount;
    settledScrollRequestRef.current += 1;
    settledScrollInFlightRef.current = false;
    programmaticScrollUntilRef.current = 0;
    setTranscriptScrollDetached(detachedOnMount);
    showScrollDebouncer.current.cancel();
    const settle = window.setTimeout(() => setShowScrollToBottom(detachedOnMount), 0);
    return () => window.clearTimeout(settle);
  }, [activeThreadId, cancelPendingFollowCorrection, setTranscriptScrollDetached, detachedOnMount]);

  useLayoutEffect(() => {
    if (!reading) return;
    return () => {
      if (!isUserScrollDetachedRef.current) {
        reading.save(null);
        return;
      }
      const state = readLegendListState(legendListRef);
      if (!state) return;
      const rowId: unknown = state.data[state.start]?.id;
      if (typeof rowId === "string") {
        reading.save({ rowId, viewOffset: state.positionAtIndex(state.start) - state.scroll });
      }
    };
  }, [reading, legendListRef]);
  useLayoutEffect(() => {
    const shouldFollowPendingTurn =
      activeThreadId !== null && autoFollowThreadIdRef.current === activeThreadId;
    if (isUserScrollDetachedRef.current || (!isAtEndRef.current && !shouldFollowPendingTurn)) {
      return;
    }
    const frameId = window.requestAnimationFrame(() => {
      if (tailAnchorScrollInFlightRef.current || isUserScrollDetachedRef.current) {
        return;
      }
      const shouldAnimate = animateNextAutoFollowScrollRef.current;
      animateNextAutoFollowScrollRef.current = false;
      scrollToEnd(shouldAnimate);
    });
    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [activeThreadId, scrollToEnd, transcriptAutoFollowSignal]);

  // Driven by the committed inset, not a ResizeObserver: the inset lands a render after measurement and would race the scroll.
  const previousComposerTranscriptInsetRef = useRef({
    threadId: activeThreadId ?? null,
    insetPx: composerTranscriptInsetPx,
  });
  useLayoutEffect(() => {
    const threadId = activeThreadId ?? null;
    const previous = previousComposerTranscriptInsetRef.current;
    previousComposerTranscriptInsetRef.current = {
      threadId,
      insetPx: composerTranscriptInsetPx,
    };
    if (previous.threadId !== threadId) return;

    const insetDeltaPx = composerTranscriptInsetPx - previous.insetPx;
    if (isInactiveSplitPane || Math.abs(insetDeltaPx) < 0.5) return;

    const scrollContainer = getScrollContainer(legendListRef);
    if (!scrollContainer) return;
    const wasNearEndBeforeResize = isScrollContainerNearBottom({
      scrollTop: scrollContainer.scrollTop,
      clientHeight: scrollContainer.clientHeight,
      scrollHeight: scrollContainer.scrollHeight - insetDeltaPx,
    });
    if (!wasNearEndBeforeResize) return;

    // Compensate by the exact inset delta: LegendList re-measures on its own schedule, so an end-scroll now would land short of the tail.
    programmaticScrollUntilRef.current = performance.now() + 200;
    scrollContainer.scrollTop += insetDeltaPx;
  }, [legendListRef, activeThreadId, composerTranscriptInsetPx, isInactiveSplitPane]);

  const onScrollToBottom = useCallback(() => {
    cancelPendingScrollGesture();
    cancelPendingFollowCorrection();
    tailAnchorScrollInFlightRef.current = false;
    setTranscriptScrollDetached(false);
    isAtEndRef.current = true;
    showScrollDebouncer.current.cancel();
    setShowScrollToBottom(false);
    const target = legendListRef.current;
    if (!target) {
      return;
    }

    const requestId = settledScrollRequestRef.current + 1;
    settledScrollRequestRef.current = requestId;
    settledScrollInFlightRef.current = true;
    programmaticScrollUntilRef.current = performance.now() + 200;
    void scrollTranscriptToSettledEnd({
      target,
      isCurrent: () =>
        settledScrollRequestRef.current === requestId && legendListRef.current === target,
      beforeFinalScroll: () => {
        programmaticScrollUntilRef.current = performance.now() + 200;
      },
    })
      .then((settled) => {
        if (settledScrollRequestRef.current !== requestId) {
          return;
        }
        settledScrollInFlightRef.current = false;
        if (!settled) {
          return;
        }
        isAtEndRef.current = true;
        showScrollDebouncer.current.cancel();
        setShowScrollToBottom(false);
      })
      .catch(() => {
        if (settledScrollRequestRef.current === requestId) {
          settledScrollInFlightRef.current = false;
        }
      });
  }, [
    legendListRef,
    cancelPendingScrollGesture,
    cancelPendingFollowCorrection,
    setTranscriptScrollDetached,
  ]);

  const previousThreadIdRef = useRef(activeThreadId);
  const pendingStreamingThreadRef = useRef<ThreadId | null>(null);
  useEffect(() => {
    if (previousThreadIdRef.current !== activeThreadId) {
      previousThreadIdRef.current = activeThreadId;
      pendingStreamingThreadRef.current = activeThreadId;
    }
    if (
      activeThreadId === null ||
      !hasStreamingAssistantText ||
      pendingStreamingThreadRef.current !== activeThreadId
    )
      return;
    pendingStreamingThreadRef.current = null;

    let cancelled = false;
    const settleAtEnd = async () => {
      const target = legendListRef.current;
      if (!target) return;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        if (
          cancelled ||
          tailAnchorScrollInFlightRef.current ||
          isUserScrollDetachedRef.current ||
          legendListRef.current !== target
        )
          return;
        programmaticScrollUntilRef.current = performance.now() + 200;
        await target.scrollToEnd({ animated: false });
        await new Promise<void>((resolve) => {
          window.requestAnimationFrame(() => resolve());
        });
        if (
          cancelled ||
          tailAnchorScrollInFlightRef.current ||
          isUserScrollDetachedRef.current ||
          legendListRef.current !== target
        )
          return;
        const node = getScrollContainer(legendListRef);
        if (node !== null && isScrollContainerNearBottom(node, 1)) return;
      }
    };
    const frameId = window.requestAnimationFrame(() => void settleAtEnd());
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frameId);
    };
  }, [activeThreadId, hasStreamingAssistantText, legendListRef]);

  return {
    showScrollToBottom,
    isUserScrollDetached,
    tailAnchorScrollInFlightRef,
    armTranscriptAutoFollow,
    onTranscriptNavigate,
    onIsAtEndChange,
    onScrollToBottom,
    onMessagesClickCaptureBase,
    onMessagesPointerDownBase: beginPress,
    onMessagesPointerUpBase: endPress,
    onMessagesPointerCancelBase,
    onMessagesScrollBase,
    onMessagesTouchEndBase: endPress,
    onMessagesTouchMoveBase: clearTranscriptAutoFollow,
    onMessagesTouchStartBase: beginPress,
    onMessagesWheelBase,
    onEmbeddedScrollIntent: onMessagesScrollGesture,
  };
}

interface TranscriptDetachedStore {
  get: () => boolean;
  set: (detached: boolean) => void;
  subscribe: (listener: () => void) => () => void;
}

function createTranscriptDetachedStore(initial: boolean): TranscriptDetachedStore {
  let detached = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => detached,
    set: (next) => {
      if (next === detached) return;
      detached = next;
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
