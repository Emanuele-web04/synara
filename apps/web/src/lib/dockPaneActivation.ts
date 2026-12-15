import type { ThreadId } from "@synara/contracts";

import type { RightDockPaneKind } from "~/rightDockStore.logic";

export type DockPaneActivationReason = "explicit" | "restore";
export type DockPaneRuntimeMode = "live" | "preview";

const DOCK_PANE_DEFERRED_HYDRATION_FRAMES = 2;
// Chromium suspends requestAnimationFrame for offscreen documents, so a frame-only promotion could leave a pane in preview forever.
export const DOCK_PANE_DEFERRED_HYDRATION_TIMEOUT_MS = 250;

export interface DeferredDockPaneHydrationScheduler {
  readonly requestFrame: (callback: () => void) => number;
  readonly cancelFrame: (frameId: number) => void;
  readonly setTimer: (callback: () => void, delayMs: number) => number;
  readonly clearTimer: (timerId: number) => void;
}

export function scheduleDeferredDockPaneHydration(input: {
  readonly onHydrate: () => void;
  readonly scheduler: DeferredDockPaneHydrationScheduler;
  readonly frames?: number;
  readonly timeoutMs?: number;
}): () => void {
  const frames = Math.max(0, input.frames ?? DOCK_PANE_DEFERRED_HYDRATION_FRAMES);
  const timeoutMs = Math.max(0, input.timeoutMs ?? DOCK_PANE_DEFERRED_HYDRATION_TIMEOUT_MS);
  let completed = false;
  let frameId: number | null = null;
  let timerId: number | null = null;
  let framesRemaining = frames;

  function clearScheduledWork(): void {
    if (frameId !== null) {
      input.scheduler.cancelFrame(frameId);
      frameId = null;
    }
    if (timerId !== null) {
      input.scheduler.clearTimer(timerId);
      timerId = null;
    }
  }

  const finish = () => {
    if (completed) return;
    completed = true;
    clearScheduledWork();
    input.onHydrate();
  };

  const tick = () => {
    frameId = null;
    if (completed) return;
    framesRemaining -= 1;
    if (framesRemaining <= 0) {
      finish();
      return;
    }
    frameId = input.scheduler.requestFrame(tick);
  };

  timerId = input.scheduler.setTimer(finish, timeoutMs);
  if (framesRemaining <= 0) {
    finish();
  } else {
    frameId = input.scheduler.requestFrame(tick);
  }

  return () => {
    if (completed) return;
    completed = true;
    clearScheduledWork();
  };
}

// The device pane holds a WebCodecs decoder and a frame socket, so a restored tab stays in preview until the user looks at it.
const DEFERRED_RUNTIME_PANE_KINDS: ReadonlySet<RightDockPaneKind> = new Set<RightDockPaneKind>([
  "browser",
  "device",
  "sidechat",
  "terminal",
]);

// Unmounting a terminal detaches xterm and a re-attach double-fits (flicker); explorer and file panes keep DOM scroll position.
const KEEP_MOUNTED_PANE_KINDS: ReadonlySet<RightDockPaneKind> = new Set<RightDockPaneKind>([
  "terminal",
  "explorer",
  "file",
]);

export function dockPaneActivationKey(input: {
  threadId: ThreadId;
  paneId: string;
  kind: RightDockPaneKind;
}): string {
  return `${input.threadId}\u0000${input.paneId}\u0000${input.kind}`;
}

function isDeferredRuntimePaneKind(kind: RightDockPaneKind): boolean {
  return DEFERRED_RUNTIME_PANE_KINDS.has(kind);
}

function isKeepMountedPaneKind(kind: RightDockPaneKind): boolean {
  return KEEP_MOUNTED_PANE_KINDS.has(kind);
}

export const EMPTY_PANE_ID_SET: ReadonlySet<string> = new Set<string>();

export function reconcileKeepMountedPaneIds(input: {
  previous: ReadonlySet<string>;
  panes: readonly { id: string; kind: RightDockPaneKind }[];
  activePaneId: string | null;
  activePaneKind: RightDockPaneKind | null;
}): ReadonlySet<string> {
  const livePaneIds = new Set(input.panes.map((pane) => pane.id));
  const next = new Set<string>();
  for (const paneId of input.previous) {
    if (livePaneIds.has(paneId)) {
      next.add(paneId);
    }
  }
  if (
    input.activePaneId !== null &&
    input.activePaneKind !== null &&
    isKeepMountedPaneKind(input.activePaneKind) &&
    livePaneIds.has(input.activePaneId)
  ) {
    next.add(input.activePaneId);
  }
  return next;
}

export function resolveDockPaneRuntimeMode(input: {
  kind: RightDockPaneKind;
  reason: DockPaneActivationReason;
  hydrated: boolean;
}): DockPaneRuntimeMode {
  if (!isDeferredRuntimePaneKind(input.kind)) {
    return "live";
  }
  if (input.reason === "explicit" || input.hydrated) {
    return "live";
  }
  return "preview";
}
