// FILE: MiniChatHost.tsx
// Purpose: Draws the chat asked for in the mini chat window: the one the notch island or
//          a chat's context menu popped out, or the new chat the quick chat shortcut
//          starts.
// Layer: Global runtime component (renders null until a chat is asked for)
// Depends on: desktopBridge.miniChat (absent in browsers and older desktops).

import type { ThreadId } from "@synara/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

import { useComposerDraftStore } from "../composerDraftStore";
import { useStore } from "../store";
import { MiniChat } from "./MiniChat";
import { onMiniChatPopOutRequest } from "./miniChatRequests";
import { startQuickDraftThread } from "./quickDraft";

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
    const unsubscribe = window.desktopBridge?.miniChat?.onOpen((request) => {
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
    });
    return () => {
      disposed = true;
      unsubscribe?.();
    };
  }, []);

  // "Pop out in new window" on a chat in the app.
  useEffect(() => onMiniChatPopOutRequest(setThreadId), []);

  return threadId ? <MiniChat threadId={threadId} onClosed={close} /> : null;
}
