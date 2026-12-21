import type { ResolvedKeybindingsConfig, ThreadId } from "@synara/contracts";
import { useEffect, useMemo, useRef, useState } from "react";

import { requestComposerFocus } from "../../composerFocusRequestStore";
import { resolveShortcutCommand } from "../../keybindings";
import { hasOpenDismissibleOverlay } from "../../lib/editableEventTarget";
import { isTerminalFocused } from "../../lib/terminalFocus";
import { selectRightDockState, useRightDockStore } from "../../rightDockStore";
import { scheduleDeferredChatMount } from "./deferredChatMount";
import {
  type RightDockHostId,
  type RightDockPane,
  resolveActivePane,
} from "../../rightDockStore.logic";

/** A dock shown open or closed by its host rather than by the thread's own flag. */
export interface RightDockVisibility {
  /** As rendered. */
  readonly open: boolean;
  /** Now, for event handlers. */
  readonly readOpen: () => boolean;
  readonly setOpen: (open: boolean) => void;
}

// The dock host owns the shortcut: the single-chat surface for its thread's sidechats, the
// GitHub inbox for the selected item's. Embedded ChatViews must not each create or toggle a
// sidechat in response to the same key event.
//
// Returns `focusSidechat`, which focuses a sidechat's composer once the dock shows it, for
// hosts that open one outside the shortcut (the inbox's Ask button).
export function useSidechatShortcut({
  threadId,
  enabled,
  keybindings,
  sidechats,
  createSidechat,
  revealSidechat,
  onHidden,
  visibility,
}: {
  threadId: RightDockHostId;
  enabled: boolean;
  keybindings: ResolvedKeybindingsConfig;
  sidechats: readonly { id: ThreadId; sidechatExpiredAt?: string | null }[];
  createSidechat: () => Promise<void>;
  revealSidechat: () => void;
  onHidden: () => void;
  /**
   * A host that shows the dock on its own terms (Synara Infinity's inspector): the dock reads
   * as open or closed from it, the shortcut opens and hides it through it, and the thread's
   * own open flag is left alone.
   */
  visibility?: RightDockVisibility | null;
}) {
  const storedDockState = useRightDockStore(
    useMemo(() => selectRightDockState(threadId), [threadId]),
  );
  const visibleOpen = visibility ? visibility.open : null;
  const dockState = useMemo(
    () =>
      visibleOpen === null || visibleOpen === storedDockState.open
        ? storedDockState
        : { ...storedDockState, open: visibleOpen },
    [storedDockState, visibleOpen],
  );
  const [focusRequest, setFocusRequest] = useState<{
    sourceId: RightDockHostId;
    targetId: ThreadId;
  } | null>(null);
  const creatingFor = useRef(new Set<RightDockHostId>());
  const currentSource = useRef<RightDockHostId | null>(threadId);
  useEffect(() => {
    currentSource.current = threadId;
    return () => {
      currentSource.current = null;
    };
  }, [threadId]);

  useEffect(() => {
    if (!focusRequest || focusRequest.sourceId !== threadId || !enabled) return;
    const activePane = resolveActivePane(dockState);
    if (!dockState.open || activePane?.threadId !== focusRequest.targetId) return;
    // A reopened dock may remount its composer and restore the saved Lexical draft; request focus after that commit.
    return scheduleDeferredChatMount(window, () => {
      requestComposerFocus(focusRequest.targetId);
      setFocusRequest(null);
    });
  }, [dockState, focusRequest, threadId, enabled]);

  useEffect(() => {
    if (!enabled) return;
    /** The dock as shown: the host's visibility over the thread's tabs. */
    const shownState = () => {
      const state = selectRightDockState(threadId)(useRightDockStore.getState());
      return visibility ? { ...state, open: visibility.readOpen() } : state;
    };
    const tabOptions = visibility ? { preserveOpen: true } : undefined;
    const hideSidechat = () => {
      if (visibility) visibility.setOpen(false);
      else useRightDockStore.getState().setDockOpen(threadId, false);
      setFocusRequest(null);
      onHidden();
    };
    const toggleSidechat = () => {
      const store = useRightDockStore.getState();
      const state = shownState();
      const activePane = resolveActivePane(state);
      if (state.open && activePane?.kind === "sidechat") {
        hideSidechat();
        return;
      }
      if (creatingFor.current.has(threadId)) return;
      revealSidechat();
      const latestLiveSidechatId =
        sidechats.find((thread) => !thread.sidechatExpiredAt)?.id ?? null;
      const isReusablePane = (pane: RightDockPane) =>
        pane.kind === "sidechat" &&
        pane.threadId !== null &&
        !sidechats.some((thread) => thread.id === pane.threadId && thread.sidechatExpiredAt);
      const existingPane =
        (activePane && isReusablePane(activePane) ? activePane : null) ??
        state.panes.find(
          (pane) => pane.kind === "sidechat" && pane.threadId === latestLiveSidechatId,
        ) ??
        state.panes.findLast(isReusablePane);
      const targetId = existingPane?.threadId ?? latestLiveSidechatId;
      if (targetId) {
        if (existingPane) store.setActivePane(threadId, existingPane.id, tabOptions);
        else store.openPane(threadId, { kind: "sidechat", threadId: targetId }, tabOptions);
        visibility?.setOpen(true);
        setFocusRequest({ sourceId: threadId, targetId });
        return;
      }
      creatingFor.current.add(threadId);
      void createSidechat().finally(() => {
        creatingFor.current.delete(threadId);
        if (currentSource.current !== threadId) return;
        const nextPane = resolveActivePane(shownState());
        if (nextPane?.kind === "sidechat" && nextPane.threadId) {
          setFocusRequest({ sourceId: threadId, targetId: nextPane.threadId });
        }
      });
    };
    // Editors can consume Escape before it bubbles, so handle it in capture phase after checking overlays.
    const capture = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.repeat ||
        hasOpenDismissibleOverlay()
      )
        return;
      if (
        event.key === "Escape" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        !event.shiftKey &&
        !isTerminalFocused()
      ) {
        const state = shownState();
        if (state.open && resolveActivePane(state)?.kind === "sidechat") {
          event.preventDefault();
          event.stopPropagation();
          hideSidechat();
        }
        return;
      }
      if (
        resolveShortcutCommand(event, keybindings, {
          context: { terminalFocus: isTerminalFocused() },
        }) !== "sidechat.toggle"
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      toggleSidechat();
    };
    window.addEventListener("keydown", capture, { capture: true });
    return () => window.removeEventListener("keydown", capture, { capture: true });
  }, [
    enabled,
    threadId,
    keybindings,
    sidechats,
    createSidechat,
    revealSidechat,
    onHidden,
    visibility,
  ]);

  return {
    focusSidechat: (targetId: ThreadId) => setFocusRequest({ sourceId: threadId, targetId }),
  };
}
