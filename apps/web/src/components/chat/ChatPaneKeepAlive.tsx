import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";

import { type WorkspaceFileOpener, WorkspaceFileOpenerContext } from "~/lib/workspaceFileOpener";
import { ChatPaneDropOverlay } from "../chat-drop-overlay/ChatPaneDropOverlay";
import { SidebarInset } from "../ui/sidebar";

const ORPHAN_GRACE_MS = 50;

interface KeptPane {
  id: number;
  slotKey: string;
  threadId: string | null;
  host: HTMLDivElement;
  content: ReactNode;
  listeners: Set<() => void>;
  orphaned: boolean;
  orphanTimer: number | null;
  // Chromium drops scroll positions when a node is moved twice before a layout, and a plain append always drops them.
  scrollOffsets: ScrollOffsets | null;
  focus: {
    element: HTMLElement;
    selection: {
      anchorNode: Node;
      anchorOffset: number;
      focusNode: Node;
      focusOffset: number;
    } | null;
    inputSelection: {
      start: number;
      end: number;
      direction: "forward" | "backward" | "none";
    } | null;
  } | null;
}

interface ChatPaneKeepAlive {
  claim: (slotKey: string, threadId: string | null) => KeptPane;
  place: (pane: KeptPane, placeholder: HTMLElement) => void;
  release: (pane: KeptPane) => void;
  hold: () => () => void;
}

const ChatPaneKeepAliveContext = createContext<ChatPaneKeepAlive | null>(null);

type ScrollOffsets = [element: Element, scrollTop: number, scrollLeft: number][];

function captureScrollOffsets(root: HTMLElement): ScrollOffsets {
  const offsets: ScrollOffsets = [];
  for (const element of root.querySelectorAll("*")) {
    if (element.scrollTop !== 0 || element.scrollLeft !== 0) {
      offsets.push([element, element.scrollTop, element.scrollLeft]);
    }
  }
  return offsets;
}

// `moveBefore` keeps focus, iframes and animations across the move; scroll offsets survive neither way, so callers carry them.
function moveInto(parent: HTMLElement, node: HTMLElement) {
  if (node.parentNode === parent) {
    return;
  }
  const moveBefore = (parent as { moveBefore?: (node: Node, child: Node | null) => void })
    .moveBefore;
  if (moveBefore && node.isConnected && parent.isConnected) {
    try {
      moveBefore.call(parent, node, null);
      return;
    } catch {}
  }
  parent.append(node);
}

function KeptPaneContent({ pane }: { pane: KeptPane }) {
  return useSyncExternalStore(
    (listener) => {
      pane.listeners.add(listener);
      return () => pane.listeners.delete(listener);
    },
    () => pane.content,
  );
}

export function ChatPaneKeepAliveProvider({ children }: { children: ReactNode }) {
  const panesRef = useRef<KeptPane[]>([]);
  const nextIdRef = useRef(0);
  const holdsRef = useRef(0);
  const parkingRef = useRef<HTMLDivElement>(null);
  const [panes, setPanes] = useState<readonly KeptPane[]>([]);

  const keepAlive = useMemo<ChatPaneKeepAlive>(() => {
    const publish = () => setPanes([...panesRef.current]);
    const cancelDisposal = (pane: KeptPane) => {
      if (pane.orphanTimer !== null) {
        window.clearTimeout(pane.orphanTimer);
        pane.orphanTimer = null;
      }
    };
    const scheduleDisposal = (pane: KeptPane) => {
      cancelDisposal(pane);
      pane.orphanTimer = window.setTimeout(() => {
        pane.orphanTimer = null;
        panesRef.current = panesRef.current.filter((entry) => entry !== pane);
        publish();
        pane.host.remove();
      }, ORPHAN_GRACE_MS);
    };
    return {
      claim: (slotKey, threadId) => {
        const existing =
          panesRef.current.find((pane) => pane.slotKey === slotKey) ??
          (threadId === null
            ? undefined
            : panesRef.current.find((pane) => pane.orphaned && pane.threadId === threadId));
        if (existing) {
          cancelDisposal(existing);
          existing.orphaned = false;
          existing.slotKey = slotKey;
          return existing;
        }
        const host = document.createElement("div");
        host.className = "contents";
        const pane: KeptPane = {
          id: (nextIdRef.current += 1),
          slotKey,
          threadId,
          host,
          content: null,
          listeners: new Set(),
          orphaned: false,
          orphanTimer: null,
          scrollOffsets: null,
          focus: null,
        };
        panesRef.current.push(pane);
        publish();
        return pane;
      },
      place: (pane, placeholder) => {
        moveInto(placeholder, pane.host);
        queueMicrotask(() => {
          if (pane.host.parentNode !== placeholder) return;
          const focus = pane.focus;
          pane.focus = null;
          // Parking is inert and append blurs without moveBefore; restore only our former focus, never a new one elsewhere.
          if (
            focus &&
            pane.host.contains(focus.element) &&
            document.activeElement === document.body
          ) {
            focus.element.focus({ preventScroll: true });
            if (
              focus.inputSelection &&
              (focus.element instanceof HTMLInputElement ||
                focus.element instanceof HTMLTextAreaElement)
            ) {
              const { start, end, direction } = focus.inputSelection;
              focus.element.setSelectionRange(start, end, direction);
            }
            if (
              !focus.inputSelection &&
              focus.selection &&
              pane.host.contains(focus.selection.anchorNode) &&
              pane.host.contains(focus.selection.focusNode)
            ) {
              const { anchorNode, anchorOffset, focusNode, focusOffset } = focus.selection;
              document
                .getSelection()
                ?.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
            }
          }
          for (const [element, scrollTop, scrollLeft] of pane.scrollOffsets ?? []) {
            element.scrollTop = scrollTop;
            element.scrollLeft = scrollLeft;
          }
          pane.scrollOffsets = null;
        });
      },
      release: (pane) => {
        if (pane.scrollOffsets == null) pane.scrollOffsets = captureScrollOffsets(pane.host);
        const activeElement = document.activeElement;
        if (activeElement instanceof HTMLElement && pane.host.contains(activeElement)) {
          const currentSelection = document.getSelection();
          // Range objects are live and append retargets them to the old parent, so carry nodes and offsets instead.
          const selection =
            currentSelection?.anchorNode &&
            currentSelection.focusNode &&
            pane.host.contains(currentSelection.anchorNode) &&
            pane.host.contains(currentSelection.focusNode)
              ? {
                  anchorNode: currentSelection.anchorNode,
                  anchorOffset: currentSelection.anchorOffset,
                  focusNode: currentSelection.focusNode,
                  focusOffset: currentSelection.focusOffset,
                }
              : null;
          const inputSelection =
            (activeElement instanceof HTMLInputElement ||
              activeElement instanceof HTMLTextAreaElement) &&
            activeElement.selectionStart !== null &&
            activeElement.selectionEnd !== null
              ? {
                  start: activeElement.selectionStart,
                  end: activeElement.selectionEnd,
                  direction: activeElement.selectionDirection ?? "none",
                }
              : null;
          pane.focus = { element: activeElement, selection, inputSelection };
        }
        if (parkingRef.current) {
          moveInto(parkingRef.current, pane.host);
        }
        pane.orphaned = true;
        if (holdsRef.current === 0) {
          scheduleDisposal(pane);
        } else {
          cancelDisposal(pane);
        }
      },
      hold: () => {
        holdsRef.current += 1;
        for (const pane of panesRef.current) {
          cancelDisposal(pane);
        }
        return () => {
          holdsRef.current -= 1;
          if (holdsRef.current > 0) return;
          for (const pane of panesRef.current) {
            if (pane.orphaned) scheduleDisposal(pane);
          }
        };
      },
    };
  }, []);

  useEffect(
    () => () => {
      for (const pane of panesRef.current) {
        if (pane.orphanTimer !== null) {
          window.clearTimeout(pane.orphanTimer);
        }
      }
    },
    [],
  );

  return (
    <ChatPaneKeepAliveContext.Provider value={keepAlive}>
      {children}
      <div
        ref={parkingRef}
        aria-hidden
        inert
        className="pointer-events-none invisible fixed inset-0 flex"
      />
      {panes.map((pane) => createPortal(<KeptPaneContent pane={pane} />, pane.host, pane.id))}
    </ChatPaneKeepAliveContext.Provider>
  );
}

export function KeptChatPane({
  slotKey,
  threadId,
  children,
}: {
  slotKey: string;
  threadId: string | null;
  children: ReactNode;
}) {
  const keepAlive = useContext(ChatPaneKeepAliveContext);
  const placeholderRef = useRef<HTMLDivElement>(null);
  const paneRef = useRef<KeptPane | null>(null);
  const threadIdRef = useRef(threadId);

  useLayoutEffect(() => {
    if (!keepAlive || !placeholderRef.current) {
      return;
    }
    const pane = keepAlive.claim(slotKey, threadIdRef.current);
    paneRef.current = pane;
    keepAlive.place(pane, placeholderRef.current);
    return () => {
      paneRef.current = null;
      keepAlive.release(pane);
    };
  }, [keepAlive, slotKey]);

  useLayoutEffect(() => {
    threadIdRef.current = threadId;
    const pane = paneRef.current;
    if (!pane) {
      return;
    }
    pane.threadId = threadId;
    pane.content = children;
    for (const listener of pane.listeners) {
      listener();
    }
  });

  if (!keepAlive) {
    return <>{children}</>;
  }
  return <div ref={placeholderRef} className="contents" />;
}

export function KeptChatPanesHold() {
  const keepAlive = useContext(ChatPaneKeepAliveContext);
  useLayoutEffect(() => keepAlive?.hold(), [keepAlive]);
  return null;
}

export function ChatPaneBody({
  fileOpener,
  dropOverlay,
  inset,
  children,
}: {
  fileOpener: WorkspaceFileOpener | null;
  dropOverlay: Omit<ComponentProps<typeof ChatPaneDropOverlay>, "children">;
  inset: Omit<ComponentProps<typeof SidebarInset>, "children">;
  children: ReactNode;
}) {
  return (
    <WorkspaceFileOpenerContext.Provider value={fileOpener}>
      <ChatPaneDropOverlay {...dropOverlay}>
        <SidebarInset {...inset}>{children}</SidebarInset>
      </ChatPaneDropOverlay>
    </WorkspaceFileOpenerContext.Provider>
  );
}
