import { useSyncExternalStore } from "react";

export type LiveGeometry = Readonly<Partial<Record<"x" | "y" | "width" | "height", number>>>;

type Snapshot = ReadonlyMap<string, LiveGeometry>;

const EMPTY: Snapshot = new Map();
let snapshot: Snapshot = EMPTY;
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};

export const canvasLiveGeometry = {
  set(entries: Iterable<readonly [string, LiveGeometry]>) {
    snapshot = new Map(entries);
    notify();
  },
  clear() {
    if (snapshot === EMPTY) return;
    snapshot = EMPTY;
    notify();
  },
  get: (): Snapshot => snapshot,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};

export function useCanvasLiveGeometry(): Snapshot {
  return useSyncExternalStore(canvasLiveGeometry.subscribe, canvasLiveGeometry.get, () => EMPTY);
}
