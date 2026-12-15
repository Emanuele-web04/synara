// FILE: MiniChatHost.tsx
// Purpose: Draws the chat desktop main asks for in the mini chat window: the one the
//          quick chat just started, or the one the notch island popped out.
// Layer: Global runtime component (renders null until a chat is asked for)
// Depends on: desktopBridge.miniChat (absent in browsers and older desktops).

import type { ThreadId } from "@synara/contracts";
import { useCallback, useEffect, useState } from "react";

import { MiniChat } from "./MiniChat";

export function MiniChatHost() {
  const [threadId, setThreadId] = useState<ThreadId | null>(null);
  const close = useCallback(() => setThreadId(null), []);

  useEffect(
    () => window.desktopBridge?.miniChat?.onOpen((next) => setThreadId(next as ThreadId)),
    [],
  );

  return threadId ? <MiniChat threadId={threadId} onClosed={close} /> : null;
}
