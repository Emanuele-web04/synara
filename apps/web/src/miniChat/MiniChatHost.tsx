// FILE: MiniChatHost.tsx
// Purpose: Draws the chat asked for in the mini chat window: the one the notch island or
//          a chat's context menu popped out, or the new chat the quick chat shortcut
//          starts.
// Layer: Global runtime component (renders null until a chat is asked for)
// Depends on: desktopBridge.miniChat (absent in browsers and older desktops).

import type { DesktopMiniChatOpenRequest, ThreadId } from "@synara/contracts";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";

import { useComposerDraftStore } from "../composerDraftStore";
import { useStore } from "../store";
import { onMiniChatRequest } from "./miniChatRequests";
import { startQuickDraftThread } from "./quickDraft";

const MiniChat = lazy(() => import("./MiniChat").then((module) => ({ default: module.MiniChat })));

/** Whether a quick chat draft is still waiting for its first message. */
function isUnsentDraft(threadId: ThreadId): boolean {
  return (
    useComposerDraftStore.getState().draftThreadsByThreadId[threadId] !== undefined &&
    useStore.getState().threadShellById?.[threadId] === undefined
  );
}

export function MiniChatHost() {
  const [threadId, setThreadId] = useState<ThreadId | null>(null);
  const close = useCallback(() => setThreadId(null), []);
  // The quick chat's last new chat: what the user typed is still there on the next press.
  const quickDraftRef = useRef<ThreadId | null>(null);

  useEffect(() => {
    let disposed = false;
    const open = (request: DesktopMiniChatOpenRequest) => {
      if (request.kind === "thread") {
        setThreadId(request.threadId as ThreadId);
        return;
      }
      const kept = quickDraftRef.current;
      if (kept && isUnsentDraft(kept)) {
        setThreadId(kept);
        return;
      }
      void startQuickDraftThread().then((created) => {
        if (disposed || !created) return;
        quickDraftRef.current = created;
        setThreadId(created);
      });
    };
    const unsubscribeDesktop = window.desktopBridge?.miniChat?.onOpen(open);
    const unsubscribeApp = onMiniChatRequest(open);
    return () => {
      disposed = true;
      unsubscribeDesktop?.();
      unsubscribeApp();
    };
  }, []);

  return threadId ? (
    <Suspense fallback={null}>
      <MiniChat threadId={threadId} onClosed={close} />
    </Suspense>
  ) : null;
}
