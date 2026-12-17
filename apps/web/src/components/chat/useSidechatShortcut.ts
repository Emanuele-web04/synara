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

export function useSidechatShortcut({
  threadId,
  enabled,
  keybindings,
  sidechats,
  createSidechat,
  revealSidechat,
  onHidden,
}: {
  threadId: RightDockHostId;
  enabled: boolean;
  keybindings: ResolvedKeybindingsConfig;
  sidechats: readonly { id: ThreadId; sidechatExpiredAt?: string | null }[];
  createSidechat: () => Promise<void>;
  revealSidechat: () => void;
  onHidden: () => void;
}) {
  const dockState = useRightDockStore(useMemo(() => selectRightDockState(threadId), [threadId]));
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
    const hideSidechat = () => {
      useRightDockStore.getState().setDockOpen(threadId, false);
      setFocusRequest(null);
      onHidden();
    };
    const toggleSidechat = () => {
      const store = useRightDockStore.getState();
      const state = selectRightDockState(threadId)(store);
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
        if (existingPane) store.setActivePane(threadId, existingPane.id);
        else store.openPane(threadId, { kind: "sidechat", threadId: targetId });
        setFocusRequest({ sourceId: threadId, targetId });
        return;
      }
      creatingFor.current.add(threadId);
      void createSidechat().finally(() => {
        creatingFor.current.delete(threadId);
        if (currentSource.current !== threadId) return;
        const nextPane = resolveActivePane(
          selectRightDockState(threadId)(useRightDockStore.getState()),
        );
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
        const state = selectRightDockState(threadId)(useRightDockStore.getState());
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
  }, [enabled, threadId, keybindings, sidechats, createSidechat, revealSidechat, onHidden]);

  return {
    focusSidechat: (targetId: ThreadId) => setFocusRequest({ sourceId: threadId, targetId }),
  };
}
