// FILE: MiniChat.tsx
// Purpose: One chat in the mini chat window: the app's own chat, drawn into a small
//          native window that floats above other apps.
// Layer: Global runtime component (portals into the mini chat window)
// Depends on: miniChatWindow (the window and its styling), ChatView (the chat itself),
//             PortalContainerProvider (so its menus open in that window).

import type { ThreadId } from "@synara/contracts";
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { APP_DISPLAY_NAME } from "../branding";
import { DockPaneHeader } from "../components/chat/DockPaneHeader";
import { DOCK_HEADER_ICON_BUTTON_CLASS } from "../components/chat/chatHeaderControls";
import { ProviderIcon } from "../components/ProviderIcon";
import { IconButton } from "../components/ui/icon-button";
import { PortalContainerProvider } from "../components/ui/portalContainer";
import { useTranslation } from "../i18n";
import { ArrowUpRightIcon, WindowIcon } from "../lib/icons";
import { hasOpenDismissibleOverlay } from "../lib/editableEventTarget";
import { resolveThreadDisplayProvider } from "../lib/threadDisplayProvider";
import { useDesktopNotchIsland } from "../hooks/useDesktopNotchIsland";
import { useComposerDraftStore } from "../composerDraftStore";
import { useStore } from "../store";
import { retainThreadDetailSubscription } from "../threadDetailSubscriptionRetention";
import { acquireMiniChatWindow, type MiniChatWindowHost } from "./miniChatWindow";
import { shouldCloseQuickChatOnEscape } from "./quickDraft";

// The chat is the app's heaviest surface; it loads with the chat route, not the root.
const ChatView = lazy(() => import("../components/ChatView"));

export function MiniChat({ threadId, onClosed }: { threadId: ThreadId; onClosed: () => void }) {
  const [host, setHost] = useState<MiniChatWindowHost | null>(null);
  const started = useStore((store) => store.threadShellById?.[threadId] !== undefined);
  // A new chat (the quick chat shortcut) is a draft until its first message is sent.
  const isDraft = useComposerDraftStore(
    (store) => store.draftThreadsByThreadId[threadId] !== undefined,
  );
  // Once drawn, a chat stays drawn while its draft turns into a started chat.
  const drawnRef = useRef<ThreadId | null>(null);
  if (started || isDraft) drawnRef.current = threadId;
  const known = drawnRef.current === threadId;
  // A new chat with no message yet is only its composer; the window is sized to match.
  const compact = known && !started;

  // Messages and activity are only streamed for subscribed chats, and the main window
  // may be showing another one: hold this chat's for as long as the window draws it.
  useEffect(() => retainThreadDetailSubscription(threadId), [threadId]);

  useEffect(() => {
    const acquired = acquireMiniChatWindow(APP_DISPLAY_NAME);
    if (!acquired) {
      onClosed();
      return;
    }
    const child = acquired.host.window;
    // The red traffic light, or the app closing it.
    child.addEventListener("pagehide", onClosed);
    setHost(acquired.host);
    return () => {
      child.removeEventListener("pagehide", onClosed);
      setHost(null);
      acquired.release();
    };
  }, [onClosed]);

  useEffect(() => {
    if (host && known) window.desktopBridge?.miniChat?.setCompact(compact);
  }, [host, known, compact]);

  // Asked for again, or for another chat, while it is already open: come forward.
  useEffect(() => {
    host?.window.focus();
  }, [host, threadId]);

  // A compact window is exactly as tall as its composer: main is told the height the
  // title row and the composer need, with the same gap above the composer as below it.
  useEffect(() => {
    if (!host || !compact) return;
    const bridge = window.desktopBridge?.miniChat;
    // The observers have to be the mini chat window's own to see its layout.
    const child = host.window as Window & typeof globalThis;
    let measured: Element | null = null;
    const report = () => {
      const block = measured as HTMLElement | null;
      const frame = block?.parentElement;
      const titleRow = host.body.querySelector<HTMLElement>("[data-mini-chat-title-row]");
      if (!block || !frame || !titleRow) return;
      const gap = Number.parseFloat(child.getComputedStyle(frame).paddingBottom) || 0;
      bridge?.setCompactHeight?.(titleRow.offsetHeight + block.offsetHeight + gap * 2);
    };
    const sizes = new child.ResizeObserver(report);
    // The quick chat is called up to type. The chat's own focus handling follows the main
    // window, so the composer here is given the keyboard whenever this window has it
    // and nothing inside it does.
    const focusComposer = () => {
      const active = child.document.activeElement;
      if (!child.document.hasFocus() || (active && active !== child.document.body)) return;
      measured?.querySelector<HTMLElement>("[data-lexical-editor]")?.focus();
    };
    // The chat loads lazily: watch for its composer, then follow its size.
    const find = () => {
      const block = host.body.querySelector("[data-empty-landing-composer-block]");
      if (block === measured) return;
      if (measured) sizes.unobserve(measured);
      measured = block;
      if (!block) return;
      sizes.observe(block);
      focusComposer();
    };
    const mounts = new child.MutationObserver(find);
    mounts.observe(host.body, { childList: true, subtree: true });
    child.addEventListener("focus", focusComposer);
    find();
    return () => {
      child.removeEventListener("focus", focusComposer);
      mounts.disconnect();
      sizes.disconnect();
    };
  }, [host, compact]);

  useEffect(() => {
    if (!host || !compact) return;
    const child = host.window;
    // Capture phase: the editor can consume Escape before it bubbles. Menus and pickers
    // open inside the window take it first.
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        !shouldCloseQuickChatOnEscape({
          key: event.key,
          modifiers: event.metaKey || event.ctrlKey || event.altKey || event.shiftKey,
          defaultPrevented: event.defaultPrevented,
          isComposing: event.isComposing,
          overlayOpen: hasOpenDismissibleOverlay(null, child.document),
        })
      ) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      onClosed();
    };
    child.addEventListener("keydown", onKeyDown, true);
    return () => child.removeEventListener("keydown", onKeyDown, true);
  }, [host, compact, onClosed]);

  if (!host) return null;
  return createPortal(
    <PortalContainerProvider container={host.body}>
      <div
        data-mini-chat=""
        data-mini-chat-compact={compact ? "" : undefined}
        className="flex h-screen min-h-0 flex-col bg-background text-foreground"
      >
        <MiniChatTitleBar threadId={threadId} onClosed={onClosed} />
        <div className="flex min-h-0 flex-1 flex-col">
          <Suspense fallback={null}>
            {known ? (
              <ChatView
                key={threadId}
                threadId={threadId}
                hideHeader
                surfaceMode="split"
                paneScopeId="notch-island-mini-chat"
                isFocusedPane
              />
            ) : null}
          </Suspense>
        </div>
      </div>
    </PortalContainerProvider>,
    host.root,
  );
}

/** The row beside the traffic lights: which chat this is, and where to take it next. */
function MiniChatTitleBar({ threadId, onClosed }: { threadId: ThreadId; onClosed: () => void }) {
  const { t } = useTranslation();
  const shell = useStore((store) => store.threadShellById?.[threadId]);
  const bridge = window.desktopBridge?.miniChat;
  // The island is a Synara Alto feature; the mini chat is not. Offer it only where it runs.
  const island = useDesktopNotchIsland().state;
  const canDock = island !== null && island.supported && island.enabled && island.entitled;
  return (
    <div
      data-mini-chat-title-row=""
      className="drag-region flex h-10 shrink-0 items-center border-b border-border/60 pr-2 pl-[84px]"
    >
      <DockPaneHeader
        variant="embedded"
        title={shell?.title ?? ""}
        leadingIcon={
          shell ? (
            <ProviderIcon provider={resolveThreadDisplayProvider(shell)} className="size-3.5" />
          ) : null
        }
        actions={
          <>
            {shell && canDock ? (
              <IconButton
                size="icon-xs"
                variant="chrome"
                label={t("chat:miniChatDockInNotch")}
                className={DOCK_HEADER_ICON_BUTTON_CLASS}
                onClick={() => {
                  bridge?.dockChat(threadId);
                  onClosed();
                }}
              >
                <WindowIcon className="size-3.5" />
              </IconButton>
            ) : null}
            {shell ? (
              <IconButton
                size="icon-xs"
                variant="chrome"
                label={t("chat:miniChatOpenInApp", { app: APP_DISPLAY_NAME })}
                className={DOCK_HEADER_ICON_BUTTON_CLASS}
                onClick={() => bridge?.openThreadInApp(threadId)}
              >
                <ArrowUpRightIcon className="size-3.5" />
              </IconButton>
            ) : null}
          </>
        }
      />
    </div>
  );
}
