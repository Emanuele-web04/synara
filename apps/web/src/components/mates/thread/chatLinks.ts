// FILE: chatLinks.ts
// Purpose: Where a Synara chat embedded in the Mates page (a mate's thread, a task's thread)
//          sends what it cannot show itself: a turn's diff and a browser URL open in that
//          thread's own view with its diff or browser panel, as ChatView does on its own route;
//          a thread link opens the mate's thread when it is a mate's, else the task pane (the user
//          stays on the Mates page).
// Layer: SynMate thread hooks
// Exports: useEmbeddedChatPanels, useOpenThreadLink

import type { ThreadId, TurnId } from "@synara/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useCallback } from "react";

import { mateByThreadId } from "~/mates/matesState.logic";
import { useMatesStore } from "~/mates/matesStore";

import { useOpenMate, useOpenTask } from "../matesNav";

/** A turn's diff and a browser URL of `threadId`'s chat, in that thread's own view. */
export function useEmbeddedChatPanels(threadId: ThreadId) {
  const navigate = useNavigate();
  const openTurnDiff = useCallback(
    (turnId: TurnId, filePath?: string) =>
      void navigate({
        to: "/$threadId",
        params: { threadId },
        // A fresh search: the Mates page's own (`mate`, `task`) means nothing there.
        search: {
          panel: "diff",
          diff: "1",
          diffTurnId: turnId,
          ...(filePath ? { diffFilePath: filePath } : {}),
        },
      }),
    [navigate, threadId],
  );
  // ChatView has already handed the URL to the in-app browser; this shows its panel.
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

/** A thread link in a mate chat: a mate's own thread opens that mate, any other the task pane. */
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
