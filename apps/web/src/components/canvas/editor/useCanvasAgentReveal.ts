import type { DesignFrame, DesignViewport } from "@synara/contracts";
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { canvasActivityKey, useCanvasActivityStore } from "../canvasStores";
import { INSPECTOR_ROOT_ATTRIBUTE } from "./canvasTextSession";
import type { useCanvasCameraCommands } from "./useCanvasCamera";

export const CANVAS_REVEAL_IDLE_MS = 1500;
const MIN_CONTEXT_ZOOM_SHARE = 0.5;
export const CANVAS_REVEAL_MIN_VISIBLE_SHARE = 0.25;

type Rect = Pick<DesignFrame, "x" | "y" | "width" | "height">;

const visibleShare = (rect: Rect, view: DesignViewport, width: number, height: number) => {
  const left = view.x + rect.x * view.zoom;
  const top = view.y + rect.y * view.zoom;
  const right = left + rect.width * view.zoom;
  const bottom = top + rect.height * view.zoom;
  const area = (right - left) * (bottom - top);
  if (area <= 0) return 0;
  const shownWidth = Math.max(0, Math.min(right, width) - Math.max(left, 0));
  const shownHeight = Math.max(0, Math.min(bottom, height) - Math.max(top, 0));
  return (shownWidth * shownHeight) / area;
};
const onScreen = (rect: Rect, view: DesignViewport, width: number, height: number) =>
  visibleShare(rect, view, width, height) > 0;

export function mostlyOutOfView(
  rects: readonly Rect[],
  view: DesignViewport,
  width: number,
  height: number,
): boolean {
  if (rects.length === 0) return false;
  const left = Math.min(...rects.map((rect) => rect.x));
  const top = Math.min(...rects.map((rect) => rect.y));
  const bounds = {
    x: left,
    y: top,
    width: spanOf(rects, "x", "width"),
    height: spanOf(rects, "y", "height"),
  };
  return visibleShare(bounds, view, width, height) < CANVAS_REVEAL_MIN_VISIBLE_SHARE;
}

function editingAField(root: HTMLElement): boolean {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement)) return false;
  if (!active.isContentEditable && !active.matches("input, textarea, select")) return false;
  return (
    root.contains(active) ||
    active.closest(`[${INSPECTOR_ROOT_ATTRIBUTE}], [data-canvas-side-panel]`) !== null ||
    active.closest("[data-slot=popover-popup], [data-slot=menu-popup], [role=dialog]") !== null
  );
}

export function useCanvasAgentReveal({
  root,
  workId,
  pageId,
  frames,
  cameraPlaced,
  camera,
  commands,
  busy,
}: {
  root: RefObject<HTMLElement | null>;
  workId: string;
  pageId: string;
  frames: readonly (Rect & { id: string })[];
  cameraPlaced: boolean;
  camera: { get: () => DesignViewport };
  commands: ReturnType<typeof useCanvasCameraCommands>;
  busy: () => boolean;
}) {
  const latest = useRef({ frames, cameraPlaced, commands, busy });
  useLayoutEffect(() => {
    latest.current = { frames, cameraPlaced, commands, busy };
  });
  const handled = useRef(new Set<string>());
  const lastInput = useRef(0);
  const checkNow = useRef<() => void>(() => {});

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const note = () => {
      lastInput.current = performance.now();
    };
    for (const type of ["pointerdown", "keydown", "wheel"] as const)
      element.addEventListener(type, note, { capture: true, passive: true });
    return () => {
      for (const type of ["pointerdown", "keydown", "wheel"] as const)
        element.removeEventListener(type, note, { capture: true });
    };
  }, [root]);

  const key = canvasActivityKey(workId, pageId);
  useEffect(() => {
    handled.current.clear();
    const check = () => {
      const element = root.current;
      const current = latest.current;
      if (!element) return;
      const entries = useCanvasActivityStore.getState().frames[key] ?? {};
      const now = Date.now();
      const live = Object.entries(entries).filter(([, entry]) => entry.expiresAt > now);
      const threads = new Set(live.map(([, entry]) => entry.threadId as string));
      for (const pair of handled.current)
        if (!threads.has(pair.slice(0, pair.indexOf("\n")))) handled.current.delete(pair);
      const frameById = new Map(current.frames.map((item) => [item.id, item]));
      for (const [frameId, entry] of live) {
        const pair = `${entry.threadId}\n${frameId}`;
        if (handled.current.has(pair)) continue;
        const frame = frameById.get(frameId);
        // The activity can arrive before the new frame does; look again when it lands.
        if (!frame) continue;
        handled.current.add(pair);
        const width = element.clientWidth;
        const height = element.clientHeight;
        const view = camera.get();
        if (!current.cameraPlaced || width < 40 || height < 40) continue;
        if (!mostlyOutOfView([frame], view, width, height)) continue;
        if (
          current.busy() ||
          editingAField(element) ||
          performance.now() - lastInput.current < CANVAS_REVEAL_IDLE_MS
        )
          continue;
        const context = current.frames.filter(
          (item) => item.id !== frameId && onScreen(item, view, width, height),
        );
        const rects = [...context, frame];
        const zoomWithContext = Math.min(
          view.zoom,
          (width - 160) / Math.max(1, spanOf(rects, "x", "width")),
          (height - 160) / Math.max(1, spanOf(rects, "y", "height")),
        );
        current.commands.fit(
          zoomWithContext >= view.zoom * MIN_CONTEXT_ZOOM_SHARE ? rects : [frame],
          { maxZoom: view.zoom },
        );
      }
    };
    checkNow.current = check;
    check();
    return useCanvasActivityStore.subscribe(check);
  }, [camera, key, root]);

  useEffect(() => checkNow.current(), [frames.length]);
}

function spanOf(rects: readonly Rect[], axis: "x" | "y", size: "width" | "height") {
  const start = Math.min(...rects.map((rect) => rect[axis]));
  const end = Math.max(...rects.map((rect) => rect[axis] + rect[size]));
  return end - start;
}
