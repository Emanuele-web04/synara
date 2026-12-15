import type { ThreadId } from "@synara/contracts";
import { useEffect } from "react";

import { CHAT_RECAPS_ON } from "~/betaFeatures";
import { useWorkspaceSessions } from "~/lib/hosts/workspaceSessions";

import { threadHasUnreadRecap } from "./chatRecaps.logic";
import { markChatRecapsRead, useChatRecapsLiveSync, useChatRecapsStore } from "./chatRecapsStore";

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
    window.addEventListener("focus", read, { once: true });
    return () => window.removeEventListener("focus", read);
  }, [threadId, unread]);
}
