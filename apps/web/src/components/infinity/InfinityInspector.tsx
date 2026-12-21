import type { ThreadId, TurnId } from "@synara/contracts";
import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from "react";

import { useBrowserPanelDesktopBridge } from "~/hooks/useBrowserPanelDesktopBridge";
import { useInfinityStore } from "~/infinityStore";
import { selectRightDockState, useRightDockStore } from "~/rightDockStore";
import { ThreadRightDock, useThreadRightDock } from "../chat/ThreadRightDock";
import type { RightDockVisibility } from "../chat/useSidechatShortcut";
import { useInfinityPaneThread } from "./useInfinityThreads";

/**
 * The dock's own resize persistence, under one key for the canvas: the inspector keeps its
 * width as the selection moves between threads.
 */
export const INFINITY_INSPECTOR_WIDTH_STORAGE_KEY = "chat_right_dock_width:infinity";
/** The canvas never gets narrower than this while the inspector is resized. */
const INFINITY_MIN_CANVAS_WIDTH = 320;

function acceptInspectorWidth({ nextWidth, wrapper }: { nextWidth: number; wrapper: HTMLElement }) {
  const shell = wrapper.parentElement;
  return !shell || shell.clientWidth - nextWidth >= INFINITY_MIN_CANVAS_WIDTH;
}

/** What a pane's chat header (or its shortcuts) asks of the inspector for that pane's thread. */
export type InfinityDockAction =
  | "toggle-panel"
  | "open-panel"
  | "toggle-diff"
  | "toggle-browser"
  | "toggle-device"
  | "toggle-terminal"
  | "open-browser"
  | { readonly kind: "open-turn-diff"; readonly turnId: TurnId; readonly filePath?: string };

/** The mounted inspector: whose dock it shows and how to act on it. */
export interface InfinityInspectorHandle {
  readonly threadId: ThreadId;
  readonly run: (action: InfinityDockAction) => void;
}

export function InfinityInspector({
  desktopId,
  threadId,
  open,
  handleRef,
  pendingActionRef,
}: {
  /** The desktop shown: every open or close is written to it, never to another one. */
  desktopId: string;
  /** The focused pane's thread. */
  threadId: ThreadId;
  /** The desktop's inspector state. */
  open: boolean;
  handleRef: RefObject<InfinityInspectorHandle | null>;
  /** An action for a pane that was just focused: run once the inspector shows its thread. */
  pendingActionRef: RefObject<{ threadId: ThreadId; action: InfinityDockAction } | null>;
}) {
  const thread = useInfinityPaneThread(threadId);
  // Open/closed is the desktop's: the dock is shown as the desktop says, and its toggles,
  // tabs and collapse write the desktop, never the thread's own flag (how that chat's dock
  // opens in a normal chat stays as it was).
  const visibility = useMemo<RightDockVisibility>(
    () => ({
      open,
      readOpen: () => readInspectorOpen(desktopId),
      setOpen: (next) => useInfinityStore.getState().setInspectorOpen(desktopId, next),
    }),
    [desktopId, open],
  );
  const dock = useThreadRightDock({
    threadId,
    projectId: thread.kind === "missing" ? null : thread.projectId,
    sidechatShortcutEnabled: true,
    visibility,
  });
  // The desktop app's menu toggles the browser of the chat on screen: the focused pane's here.
  useBrowserPanelDesktopBridge({ onToggle: dock.toggleBrowser, onOpen: null });

  // A path that does not know about the inspector (a /side command in the pane's composer)
  // still opens the thread's own dock: the inspector shows it instead, and the thread's flag
  // goes back to what it was.
  const desktopIdRef = useRef(desktopId);
  useLayoutEffect(() => {
    desktopIdRef.current = desktopId;
  });
  const baseline = useRef<{ threadId: ThreadId; open: boolean } | null>(null);
  useLayoutEffect(() => {
    baseline.current = {
      threadId,
      open: selectRightDockState(threadId)(useRightDockStore.getState()).open,
    };
  }, [threadId]);
  useEffect(() => {
    let restoring = false;
    return useRightDockStore.subscribe((store) => {
      const current = baseline.current;
      if (restoring || !current) return;
      const stored = store.dockStateByThreadId[current.threadId]?.open ?? false;
      if (stored === current.open) return;
      useInfinityStore.getState().setInspectorOpen(desktopIdRef.current, stored);
      restoring = true;
      try {
        store.setDockOpen(current.threadId, current.open);
      } finally {
        restoring = false;
      }
    });
  }, []);
  const run = (action: InfinityDockAction) => {
    if (action === "toggle-panel") return visibility.setOpen(!open);
    if (action === "open-panel") return visibility.setOpen(true);
    if (action === "toggle-diff") return dock.toggleDiff();
    if (action === "toggle-browser") return dock.toggleBrowser();
    if (action === "toggle-device") return dock.toggleDevice();
    if (action === "toggle-terminal") return dock.toggleDockTerminal();
    if (action === "open-browser") return dock.openBrowserUrl();
    dock.openTurnDiff(action.turnId, action.filePath);
  };
  useLayoutEffect(() => {
    handleRef.current = { threadId, run };
  });
  useLayoutEffect(
    () => () => {
      handleRef.current = null;
    },
    [handleRef],
  );
  // A header button on a pane that was not focused: it is now, so its action runs here.
  useEffect(() => {
    const pending = pendingActionRef.current;
    if (!pending || pending.threadId !== threadId) return;
    pendingActionRef.current = null;
    run(pending.action);
  });

  return (
    <ThreadRightDock
      dock={dock}
      widthStorageKey={INFINITY_INSPECTOR_WIDTH_STORAGE_KEY}
      shouldAcceptWidth={acceptInspectorWidth}
      // Until resized, the dock's own default width, the one a normal chat's dock declares.
      openWidthFraction={0}
    />
  );
}

function readInspectorOpen(desktopId: string): boolean {
  return (
    useInfinityStore.getState().desktops.find((desktop) => desktop.id === desktopId)
      ?.inspectorOpen ?? false
  );
}
