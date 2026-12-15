// FILE: useChatRecapsSidebar.ts
// Purpose: What the always-mounted sidebar needs from Inbox chat recaps (Beta): the live sync,
//          the unread count for the rail's Inbox badge (this computer's plus every connected
//          one's), and marking the open chat's recaps read when one arrives while the user watches.
// Layer: Inbox hooks
// Exports: useChatRecapsUnreadCount, useReadOpenChatRecap

import type { ThreadId } from "@synara/contracts";
import { useEffect } from "react";

import { CHAT_RECAPS_ON } from "~/betaFeatures";
import { useWorkspaceSessions } from "~/lib/hosts/workspaceSessions";

import { threadHasUnreadRecap } from "./chatRecaps.logic";
import { markChatRecapsRead, useChatRecapsLiveSync, useChatRecapsStore } from "./chatRecapsStore";

/** Unread recaps on this computer and every connected one; 0 where chat recaps are off. */
export function useChatRecapsUnreadCount(): number {
  useChatRecapsLiveSync();
  const local = useChatRecapsStore((store) => store.data.unreadCount);
  const sessions = useWorkspaceSessions();
  if (!CHAT_RECAPS_ON) return 0;
  return sessions.reduce(
    (sum, session) => sum + (session.summary?.chatRecaps?.unreadCount ?? 0),
    local,
  );
}

/**
 * The chat open in the main pane on this computer: its recaps are read as soon as one is written,
 * or when the window next takes focus (the user is looking at the chat), so the Inbox never
 * asks about what was just seen.
 */
export function useReadOpenChatRecap(threadId: ThreadId | null): void {
  const unread = useChatRecapsStore((store) =>
    threadId ? threadHasUnreadRecap(store.data, threadId) : false,
  );
  useEffect(() => {
    if (!CHAT_RECAPS_ON || !threadId || !unread || typeof window === "undefined") return;
    const read = () => void markChatRecapsRead([threadId]).catch(() => undefined);
    if (document.hasFocus()) {
      read();
      return;
    }
    // Written while the window was in the background: read once the user comes back to it.
    window.addEventListener("focus", read, { once: true });
    return () => window.removeEventListener("focus", read);
  }, [threadId, unread]);
}
