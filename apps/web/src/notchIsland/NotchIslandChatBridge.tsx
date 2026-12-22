import type { DesktopNotchIslandRow, ThreadId } from "@synara/contracts";
import { lazy, Suspense, useEffect, useRef, useState } from "react";

import { replyToChat } from "../chatRecaps/chatRecapsStore";
import { respondToThreadApproval } from "../components/chat/respondToThreadApproval";
import { useComposerDraftStore } from "../composerDraftStore";
import { interruptThreadTurn } from "../lib/threadTurnInterrupt";
import { useStore } from "../store";
import type { bindIslandApproval } from "./bindIslandApproval";

const NotchIslandOpenChat = lazy(() => import("./NotchIslandOpenChat"));

export function NotchIslandChatBridge({ rows }: { rows: ReadonlyArray<DesktopNotchIslandRow> }) {
  const [openThreadId, setOpenThreadId] = useState<ThreadId | null>(null);
  // What the island may act on, read when a command arrives.
  const approvalRef = useRef<ReturnType<typeof bindIslandApproval>>(null);

  useEffect(() => {
    const subscribe = window.desktopBridge?.notchIsland?.onChatCommand;
    if (!subscribe) return;
    return subscribe((command) => {
      switch (command.type) {
        case "open":
          setOpenThreadId(command.threadId as ThreadId);
          return;
        case "close":
          setOpenThreadId(null);
          return;
        case "popout":
          // Desktop main hands the chat to the mini chat window (MiniChatHost).
          setOpenThreadId(null);
          return;
        case "send":
          void replyToChat(command.threadId as ThreadId, command.text).catch(reportFailure);
          return;
        case "stop":
          void interruptThreadTurn(command.threadId as ThreadId).catch(reportFailure);
          return;
        case "approval": {
          const threadId = command.threadId as ThreadId;
          const approval = approvalRef.current?.resolve(command);
          const thread = useStore.getState().threadShellById?.[threadId];
          // Only a request the island was shown, and that is still pending, is answered.
          if (!approval || !thread) return;
          void respondToThreadApproval({
            threadId,
            requestId: approval.requestId,
            decision: command.decision,
            lifecycleGeneration: approval.lifecycleGeneration,
            requestKind: approval.requestKind,
            runtimeMode:
              useComposerDraftStore.getState().draftsByThreadId[threadId]?.runtimeMode ??
              thread.runtimeMode,
          }).catch(reportFailure);
          return;
        }
      }
    });
  }, []);

  return (
    <>
      {openThreadId ? (
        <Suspense fallback={null}>
          <NotchIslandOpenChat
            key={openThreadId}
            threadId={openThreadId}
            row={rows.find((candidate) => candidate.threadId === openThreadId) ?? null}
            approvalRef={approvalRef}
          />
        </Suspense>
      ) : null}
    </>
  );
}

/** The thread reports its own failure; the island has no place to show one. */
function reportFailure(): void {}
