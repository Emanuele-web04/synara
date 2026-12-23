// Deltas land in ~100ms clumps (__root.tsx Throttler); commits are quantized since a setState per frame is the dominant streaming CPU cost.

import { type RefObject, startTransition, useEffect, useRef, useState } from "react";
import { isCanvasMoving } from "../lib/canvasMotion";
import { useMediaQuery } from "./useMediaQuery";

// Kept above the ~100ms network flush so a small backlog cushion remains and the reveal does not run dry.
const DRAIN_WINDOW_SECONDS = 0.16;
const MAX_CHARS_PER_SECOND = 2000;
const VELOCITY_LERP = 0.15;
// Clamp the frame delta so returning from a backgrounded tab (rAF paused) does not dump the whole backlog in one frame.
const MAX_FRAME_SECONDS = 0.05;
export const MIN_EMIT_INTERVAL_MS = 40;

export interface SmoothRevealState {
  shown: number;
  velocity: number;
  lastFrameAt: number;
  lastEmitAt: number;
}

export function createSmoothRevealState(shown: number): SmoothRevealState {
  return { shown, velocity: 0, lastFrameAt: 0, lastEmitAt: 0 };
}

export interface SmoothRevealStep {
  emitCount: number | null;
  done: boolean;
}

export function stepSmoothReveal(
  state: SmoothRevealState,
  nowMs: number,
  targetLength: number,
  emittedCount: number,
  revealAll = false,
): SmoothRevealStep {
  const previousFrameAt = state.lastFrameAt;
  const dt = previousFrameAt ? Math.min((nowMs - previousFrameAt) / 1000, MAX_FRAME_SECONDS) : 0;
  state.lastFrameAt = nowMs;

  if (state.shown > targetLength) state.shown = targetLength;

  const backlog = targetLength - state.shown;
  if (backlog <= 0) {
    state.velocity = 0;
    state.lastFrameAt = 0;
    return { emitCount: null, done: true };
  }

  const targetVelocity = Math.min(MAX_CHARS_PER_SECOND, backlog / DRAIN_WINDOW_SECONDS);
  state.velocity += (targetVelocity - state.velocity) * VELOCITY_LERP;
  state.shown = revealAll
    ? targetLength
    : Math.min(targetLength, state.shown + state.velocity * dt);
  // At high refresh rates the damped tail can approach the target without reaching it, leaving rAF running; settle below 1/1000 char.
  if (targetLength - state.shown < 0.001) {
    state.shown = targetLength;
  }

  const nextCount = Math.floor(state.shown);
  const caughtUp = nextCount >= targetLength;
  const emitDue =
    nextCount !== emittedCount &&
    (caughtUp || state.lastEmitAt === 0 || nowMs - state.lastEmitAt >= MIN_EMIT_INTERVAL_MS);
  if (emitDue) {
    state.lastEmitAt = nowMs;
  }

  const done = targetLength - state.shown <= 0;
  if (done) {
    state.velocity = 0;
    state.lastFrameAt = 0;
  }
  return { emitCount: emitDue ? nextCount : null, done };
}

function cancelRevealFrame(rafRef: RefObject<number | null>): void {
  if (rafRef.current != null) {
    cancelAnimationFrame(rafRef.current);
    rafRef.current = null;
  }
}

function scheduleRevealFrame(
  rafRef: RefObject<number | null>,
  tickRef: RefObject<(now: number) => void>,
): void {
  if (rafRef.current != null) {
    return;
  }
  rafRef.current = requestAnimationFrame((now) => {
    rafRef.current = null;
    tickRef.current(now);
  });
}

export function useSmoothStreamedText(text: string, isStreaming: boolean): string {
  const reduceMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  // jsdom/vitest has no rAF or has mocked timers, so smooth reveal would never settle; fall back to immediate text.
  const isTestableEnv =
    typeof window === "undefined" ||
    typeof (window as unknown as { requestAnimationFrame?: unknown }).requestAnimationFrame !==
      "function" ||
    (typeof process !== "undefined" &&
      (process.env.VITEST === "true" || process.env.NODE_ENV === "test"));
  const animate = isStreaming && !reduceMotion && !isTestableEnv;

  const [revealed, setRevealed] = useState(text);

  const targetRef = useRef(text);
  const [initialRevealState] = useState(() => createSmoothRevealState(text.length));
  const stateRef = useRef<SmoothRevealState>(initialRevealState);
  const emittedRef = useRef(text.length);
  const rafRef = useRef<number | null>(null);
  const tickRef = useRef<(now: number) => void>(() => undefined);

  // Installed in an effect: a render-time write would make the whole hook ineligible for React Compiler.
  useEffect(() => {
    tickRef.current = (now: number) => {
      const target = targetRef.current;
      const step = stepSmoothReveal(
        stateRef.current,
        now,
        target.length,
        emittedRef.current,
        // One commit: each step of a reveal parses Markdown, which would stall a moving canvas.
        isCanvasMoving(),
      );
      if (step.emitCount !== null) {
        emittedRef.current = step.emitCount;
        const nextText = step.emitCount >= target.length ? target : target.slice(0, step.emitCount);
        startTransition(() => setRevealed(nextText));
      }
      if (!step.done) {
        scheduleRevealFrame(rafRef, tickRef);
      }
    };
  }, []);

  useEffect(() => {
    const previousTarget = targetRef.current;
    const isAppendOnly = text.length >= previousTarget.length && text.startsWith(previousTarget);
    targetRef.current = text;

    if (!animate || !isAppendOnly) {
      cancelRevealFrame(rafRef);
      stateRef.current = createSmoothRevealState(text.length);
      emittedRef.current = text.length;
      setRevealed(text);
      return;
    }

    if (text.length > stateRef.current.shown) {
      scheduleRevealFrame(rafRef, tickRef);
    }
  }, [animate, text]);

  useEffect(() => () => cancelRevealFrame(rafRef), []);

  return animate ? revealed : text;
}
