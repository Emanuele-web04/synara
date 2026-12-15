// FILE: MiniChat.tsx
// Purpose: One chat in the mini chat window: the app's own chat, drawn into a small
//          native window that floats above other apps.
// Layer: Global runtime component (portals into the mini chat window)
// Depends on: miniChatWindow (the window and its styling), ChatView (the chat itself),
//             PortalContainerProvider (so its menus open in that window).

import type { ThreadId } from "@synara/contracts";
import { lazy, Suspense, useEffect, useState } from "react";
import { createPortal } from "react-dom";

import { APP_DISPLAY_NAME } from "../branding";
import { DockPaneHeader } from "../components/chat/DockPaneHeader";
import { DOCK_HEADER_ICON_BUTTON_CLASS } from "../components/chat/chatHeaderControls";
import { ProviderIcon } from "../components/ProviderIcon";
import { IconButton } from "../components/ui/icon-button";
import { PortalContainerProvider } from "../components/ui/portalContainer";
import { useTranslation } from "../i18n";
import { ArrowUpRightIcon, WindowIcon } from "../lib/icons";
import { resolveThreadDisplayProvider } from "../lib/threadDisplayProvider";
import { useDesktopNotchIsland } from "../hooks/useDesktopNotchIsland";
import { useStore } from "../store";
import { acquireMiniChatWindow, type MiniChatWindowHost } from "./miniChatWindow";

// The chat is the app's heaviest surface; it loads with the chat route, not the root.
const ChatView = lazy(() => import("../components/ChatView"));

export function MiniChat({ threadId, onClosed }: { threadId: ThreadId; onClosed: () => void }) {
  const [host, setHost] = useState<MiniChatWindowHost | null>(null);
  // A chat another window just started reaches this page a moment later.
  const known = useStore((store) => store.threadShellById?.[threadId] !== undefined);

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

  if (!host) return null;
  return createPortal(
    <PortalContainerProvider container={host.body}>
      <div
        data-mini-chat=""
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
    <div className="drag-region flex h-10 shrink-0 items-center border-b border-border/60 pr-2 pl-[84px]">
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
            {canDock ? (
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
            <IconButton
              size="icon-xs"
              variant="chrome"
              label={t("chat:miniChatOpenInApp", { app: APP_DISPLAY_NAME })}
              className={DOCK_HEADER_ICON_BUTTON_CLASS}
              onClick={() => bridge?.openThreadInApp(threadId)}
            >
              <ArrowUpRightIcon className="size-3.5" />
            </IconButton>
          </>
        }
      />
    </div>
  );
}
