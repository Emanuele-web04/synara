import type { ThreadId, TurnId } from "@synara/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";

import { mateByThreadId } from "~/mates/matesState.logic";
import { useMatesStore } from "~/mates/matesStore";

import { useOpenMate, useOpenTask } from "../matesNav";

export function useEmbeddedChatPanels(threadId: ThreadId) {
  const navigate = useNavigate();
  const openTurnDiff = useCallback(
    (turnId: TurnId, filePath?: string) =>
      void navigate({
        to: "/$threadId",
        params: { threadId },
        search: {
          panel: "diff",
          diff: "1",
          diffTurnId: turnId,
          ...(filePath ? { diffFilePath: filePath } : {}),
        },
      }),
    [navigate, threadId],
  );
  const openBrowserUrl = useCallback(
    () =>
      void navigate({
        to: "/$threadId",
        params: { threadId },
        search: { panel: "browser" },
      }),
    [navigate, threadId],
  );
  return { openTurnDiff, openBrowserUrl };
}

export function useOpenThreadLink() {
  const openMate = useOpenMate();
  const openTask = useOpenTask();
  return useCallback(
    (threadId: ThreadId) => {
      const mate = mateByThreadId(useMatesStore.getState().data, threadId);
      if (mate) openMate(mate);
      else openTask(threadId);
    },
    [openMate, openTask],
  );
}
