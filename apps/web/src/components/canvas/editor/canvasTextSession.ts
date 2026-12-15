import { useSyncExternalStore } from "react";
import type { LayerItem } from "./canvasSelection";

export type CanvasTextSegment = {
  element: HTMLElement;
  style: string;
};

export type CanvasTextSession = {
  item: LayerItem;
  element: HTMLElement;
  segments: () => CanvasTextSegment[] | null;
  preview: (patch: Readonly<Record<string, string | null>>) => void;
  apply: (patch: Readonly<Record<string, string | null>>) => void;
};

type Snapshot = { session: CanvasTextSession | null; version: number };

const EMPTY: Snapshot = { session: null, version: 0 };
let snapshot: Snapshot = EMPTY;
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};
let inspectorPress: { event: Event | null; at: number } = { event: null, at: -Infinity };
const PRESS_FOCUS_MS = 500;

export const INSPECTOR_ROOT_ATTRIBUTE = "data-canvas-inspector";

export const canvasTextSession = {
  set(session: CanvasTextSession | null) {
    if (snapshot.session === session) return;
    snapshot = { session, version: snapshot.version + 1 };
    notify();
  },
  clear(session: CanvasTextSession) {
    if (snapshot.session === session) canvasTextSession.set(null);
  },
  changed(session: CanvasTextSession) {
    if (snapshot.session !== session) return;
    snapshot = { session, version: snapshot.version + 1 };
    notify();
  },
  get: (): Snapshot => snapshot,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  /** Capture phase, so it runs before the edit hears of the press or the focus move it causes; portaled popup presses arrive here too. */
  notePress(event: Event) {
    inspectorPress = { event, at: performance.now() };
  },
  isInspectorPress: (event: Event) => inspectorPress.event === event,
  isInspectorFocus(next: EventTarget | null) {
    if (next instanceof Element && next.closest(`[${INSPECTOR_ROOT_ATTRIBUTE}]`)) return true;
    return performance.now() - inspectorPress.at < PRESS_FOCUS_MS;
  },
};

export function useCanvasTextSession(): Snapshot {
  return useSyncExternalStore(canvasTextSession.subscribe, canvasTextSession.get, () => EMPTY);
}
