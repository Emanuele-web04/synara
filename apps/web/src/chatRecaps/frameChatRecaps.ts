// FILE: frameChatRecaps.ts
// Purpose: This computer's chat recaps as another computer's Inbox chat shows them. A connected
//          computer runs in its own frame with its own recap store; the frame publishes its newest
//          recaps in its workspace summary and answers mark-read through its navigation, so the
//          controlling window's Inbox chat shows every computer's recaps together (as it does SynMate's mates).
// Layer: Inbox hooks
// Exports: useFrameChatRecaps, FRAME_CHAT_RECAPS_LIMIT

import { useMemo } from "react";

import { CHAT_RECAPS_ON } from "~/betaFeatures";
import type { WorkspaceChatRecapsSummary } from "~/lib/hosts/workspaceFrame";

import { orderedChatRecaps } from "./chatRecaps.logic";
import { useChatRecapsLiveSync, useChatRecapsStore } from "./chatRecapsStore";

/** Newest recaps a frame publishes; older ones stay on their computer. */
export const FRAME_CHAT_RECAPS_LIMIT = 30;

/** The recaps to publish, or undefined while chat recaps are off or not loaded. */
export function useFrameChatRecaps(): WorkspaceChatRecapsSummary | undefined {
  useChatRecapsLiveSync();
  const status = useChatRecapsStore((store) => store.status);
  const data = useChatRecapsStore((store) => store.data);
  return useMemo(() => {
    if (!CHAT_RECAPS_ON || status !== "ready") return undefined;
    return {
      recaps: orderedChatRecaps(data).slice(-FRAME_CHAT_RECAPS_LIMIT),
      unreadCount: data.unreadCount,
    };
  }, [data, status]);
}
