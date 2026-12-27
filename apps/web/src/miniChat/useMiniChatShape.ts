import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

import type { MiniChatWindowHost } from "./miniChatWindow";
import {
  CLOSE_CHAT_MS,
  EASE_ARRIVE,
  type LineGeometry,
  measureLine,
  moveBetweenLineAndCard,
  OPEN_CHAT_MS,
  prefersReducedMotion,
  RESIZE_LINE_MS,
} from "./miniChatMotion";

const LINE_SELECTOR = "[data-chat-composer-column]";
const HANGS_BELOW_SELECTOR =
  "[data-mini-chat-switcher-size], [data-composer-command-menu], [data-chat-column-banner]";
/** `--mini-chat-gap` in index.css. */
const HANGS_BELOW_GAP = 7;
/** A window that does not answer with a resize has the size it needs already. */
const RESIZE_TIMEOUT_MS = 150;
/** The line follows typing at once; only what else changes its height is seen to move. */
const TYPING_MS = 150;

function afterResize(view: Window, run: () => void): () => void {
  const done = () => {
    cancel();
    run();
  };
  const timer = setTimeout(done, RESIZE_TIMEOUT_MS);
  const cancel = () => {
    clearTimeout(timer);
    view.removeEventListener("resize", done);
  };
  view.addEventListener("resize", done);
  return cancel;
}

/**
 * How far down the window that just grew its line sits: main moves the window up to keep it
 * on the display. `screenY` only says so a frame later.
 */
function lineTopIn(view: Window, screenTop: number): number {
  const { availHeight, availTop = 0 } = view.screen as Screen & { availTop?: number };
  return Math.max(0, screenTop + view.innerHeight - (availTop + availHeight));
}

/** The line is drawn where it is on screen, and stays there while the window closes in on it. */
function shrinkToLine({ window: child, body }: MiniChatWindowHost, top: number): () => void {
  const frame = body.querySelector<HTMLElement>("[data-mini-chat-frame]");
  if (frame) frame.style.translate = `0 ${top}px`;
  window.desktopBridge?.miniChat?.setCompact(true, top);
  const placed = () => {
    if (frame) frame.style.translate = "";
  };
  const cancel = afterResize(child, placed);
  return () => {
    cancel();
    placed();
  };
}

/**
 * The quick chat is called up to type. The chat's own focus handling follows the main window,
 * so the composer here is given the keyboard whenever this window has it and nothing inside
 * it does.
 */
function focusIdleComposer({ window: child, body }: MiniChatWindowHost): void {
  const active = child.document.activeElement;
  if (!child.document.hasFocus() || (active && active !== child.document.body)) return;
  body.querySelector<HTMLElement>("[data-lexical-editor]")?.focus();
}

/**
 * Draws the mini chat as one line or as a card. The window takes its new size first, unseen,
 * and the shape moves inside it; on the way back the window shrinks once the shape has.
 */
export function useMiniChatShape({
  host,
  line,
  instantRef,
}: {
  host: MiniChatWindowHost | null;
  /** The shape asked for; null until there is a chat to draw. */
  line: boolean | null;
  /** Set for a change the keyboard made: it happens at once. */
  instantRef: RefObject<boolean>;
}): { readonly drawnLine: boolean; readonly lineHeight: number | null } {
  const [drawnLine, setDrawnLine] = useState<boolean | null>(null);
  const geometryRef = useRef<LineGeometry | null>(null);
  const playingRef = useRef<Animation[]>([]);

  useEffect(() => {
    if (!host || line === null || line === drawnLine) return;
    const bridge = window.desktopBridge?.miniChat;
    if (drawnLine === null) {
      if (!line) bridge?.setCompact(false);
      setDrawnLine(line);
      return;
    }
    if (!line) {
      const measured = measureLine(host.body);
      const screenTop = host.window.screenY;
      let opened = false;
      bridge?.setCompact(false);
      const cancel = afterResize(host.window, () => {
        opened = true;
        geometryRef.current = measured && { ...measured, top: lineTopIn(host.window, screenTop) };
        setDrawnLine(false);
      });
      return () => {
        cancel();
        if (!opened) bridge?.setCompact(true);
      };
    }
    let settled = false;
    let turnedAround = false;
    const close = () => {
      if (settled || turnedAround) return;
      settled = true;
      setDrawnLine(true);
    };
    if (instantRef.current) {
      instantRef.current = false;
      close();
      return;
    }
    bridge?.outlineMoves?.(CLOSE_CHAT_MS);
    const opening = playingRef.current.filter(
      ({ playState }) => playState === "running" || playState === "paused",
    );
    if (opening.length > 0) {
      const speed = OPEN_CHAT_MS / CLOSE_CHAT_MS;
      for (const animation of opening) {
        animation.onfinish = null;
        animation.updatePlaybackRate(-speed);
      }
    } else {
      playingRef.current = moveBetweenLineAndCard(host.body, geometryRef.current, false);
    }
    const closing = playingRef.current;
    void Promise.all(closing.map(({ finished }) => finished)).then(close, () => undefined);
    return () => {
      if (settled) return;
      turnedAround = true;
      // Asked to open again halfway: it turns around from where it is.
      bridge?.outlineMoves?.(CLOSE_CHAT_MS);
      for (const animation of closing) {
        animation.reverse();
        animation.onfinish = () => animation.cancel();
      }
    };
  }, [host, line, drawnLine, instantRef]);

  useLayoutEffect(() => {
    if (!host || drawnLine === null) return;
    for (const animation of playingRef.current) animation.cancel();
    playingRef.current = [];
    if (drawnLine) return shrinkToLine(host, geometryRef.current?.top ?? 0);
    if (!geometryRef.current) return;
    if (instantRef.current) {
      instantRef.current = false;
      return;
    }
    const opening = moveBetweenLineAndCard(host.body, geometryRef.current, true);
    playingRef.current = opening;
    for (const animation of opening) {
      animation.pause();
      animation.onfinish = () => animation.cancel();
    }
    // Laying the chat out takes the first frame. The move starts after it, so none is dropped.
    const frame = host.window.requestAnimationFrame(() =>
      host.window.requestAnimationFrame(() => {
        if (playingRef.current !== opening) return;
        window.desktopBridge?.miniChat?.outlineMoves?.(OPEN_CHAT_MS);
        for (const animation of opening) animation.play();
      }),
    );
    return () => host.window.cancelAnimationFrame(frame);
  }, [host, drawnLine, instantRef]);

  // The button that opened or folded it is gone, and took the keyboard along.
  useEffect(() => {
    if (!host || drawnLine === null) return;
    const frame = host.window.requestAnimationFrame(() =>
      host.window.requestAnimationFrame(() => focusIdleComposer(host)),
    );
    return () => host.window.cancelAnimationFrame(frame);
  }, [host, drawnLine]);

  // The window is exactly the line, and whatever hangs below it: who to ask, or the composer's
  // own menus. Main is told how tall that is.
  const [lineHeight, setLineHeight] = useState<number | null>(null);
  const isLine = drawnLine === true;
  useEffect(() => {
    if (!host || !isLine) return;
    const bridge = window.desktopBridge?.miniChat;
    // The observers have to be the mini chat window's own to see its layout.
    const child = host.window as Window & typeof globalThis;
    let lastLine: number | null = null;
    let lastWindow = 0;
    let lastTyped = 0;
    let shrinking: ReturnType<typeof setTimeout> | undefined;
    const resizeWindow = (height: number) => {
      lastWindow = height;
      bridge?.setCompactHeight?.(height);
    };
    const report = () => {
      const composer = host.body.querySelector<HTMLElement>(LINE_SELECTOR);
      const height = composer?.getBoundingClientRect().height;
      if (!composer || !height) return;
      const box = host.body.querySelector("[data-mini-chat]");
      if (
        lastLine !== null &&
        lastLine !== height &&
        performance.now() - lastTyped > TYPING_MS &&
        !prefersReducedMotion(child)
      ) {
        const timing = { duration: RESIZE_LINE_MS, easing: EASE_ARRIVE };
        bridge?.outlineMoves?.(RESIZE_LINE_MS);
        box?.animate([{ height: `${lastLine}px` }, { height: `${height}px` }], timing);
        // Its last row stays on the lower edge, and what is new comes in above it.
        composer.animate(
          [{ transform: `translateY(${lastLine - height}px)` }, { transform: "translateY(0px)" }],
          timing,
        );
      }
      lastLine = height;
      setLineHeight(height);
      const below = [...host.body.querySelectorAll<HTMLElement>(HANGS_BELOW_SELECTOR)].map(
        (element) => height + HANGS_BELOW_GAP + element.offsetHeight,
      );
      const next = Math.ceil(Math.max(height, ...below));
      clearTimeout(shrinking);
      // Bigger at once, smaller only when what is inside has finished getting there.
      if (next >= lastWindow) resizeWindow(next);
      else shrinking = setTimeout(resizeWindow, RESIZE_LINE_MS + 20, next);
    };
    const sizes = new child.ResizeObserver(report);
    const observed = new Set<Element>();
    const focusComposer = () => focusIdleComposer(host);
    // The composer and its menus come and go: follow what is there now.
    const find = () => {
      const current = new Set(
        host.body.querySelectorAll(`${LINE_SELECTOR}, ${HANGS_BELOW_SELECTOR}`),
      );
      for (const element of observed) {
        if (current.has(element)) continue;
        sizes.unobserve(element);
        observed.delete(element);
        report();
        focusComposer();
      }
      for (const element of current) {
        if (observed.has(element)) continue;
        observed.add(element);
        sizes.observe(element);
        if (!element.matches(LINE_SELECTOR)) continue;
        lastLine = null;
        focusComposer();
      }
    };
    const onInput = () => {
      lastTyped = performance.now();
    };
    const mounts = new child.MutationObserver(find);
    mounts.observe(host.body, { childList: true, subtree: true });
    child.addEventListener("focus", focusComposer);
    child.document.addEventListener("beforeinput", onInput, true);
    find();
    return () => {
      clearTimeout(shrinking);
      child.document.removeEventListener("beforeinput", onInput, true);
      child.removeEventListener("focus", focusComposer);
      mounts.disconnect();
      sizes.disconnect();
    };
  }, [host, isLine]);

  return { drawnLine: drawnLine ?? line ?? true, lineHeight };
}
