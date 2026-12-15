import { useMemo } from "react";

import { CHAT_RECAPS_ON } from "~/betaFeatures";
import type { WorkspaceChatRecapsSummary } from "~/lib/hosts/workspaceFrame";

import { orderedChatRecaps } from "./chatRecaps.logic";
import { useChatRecapsLiveSync, useChatRecapsStore } from "./chatRecapsStore";

export const FRAME_CHAT_RECAPS_LIMIT = 30;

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
