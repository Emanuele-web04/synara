// FILE: NotchIslandChatBridge.tsx
// Purpose: Mirror the chat the notch island has open (a right-click on the island) and
//          carry out what the user does there: reply, answer an approval, stop the turn.
// Layer: Global runtime component (renders nothing)
// Depends on: desktopBridge.notchIsland chat commands, the chat's own timeline derivation,
//             and the same reply / approval / stop helpers the app's other surfaces use.

import type {
  DesktopNotchIslandChat,
  DesktopNotchIslandChatApproval,
  DesktopNotchIslandRow,
  ThreadId,
} from "@synara/contracts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { replyToChat } from "../chatRecaps/chatRecapsStore";
import {
  approvalPromptKey,
  parseApprovalDetail,
} from "../components/chat/ComposerPendingApprovalPanel";
import { useThreadPendingApprovals } from "../components/chat/group/HubPendingApprovals";
import { respondToThreadApproval } from "../components/chat/respondToThreadApproval";
import { workEntryDisplayParts, workEntryLeftIcon } from "../components/chat/TimelineWorkEntryRow";
import { useComposerDraftStore } from "../composerDraftStore";
import { useTranslation } from "../i18n";
import { interruptThreadTurn } from "../lib/threadTurnInterrupt";
import { deriveTimelineEntries, deriveWorkLogEntries, hasLiveLatestTurn } from "../session-logic";
import { useStore } from "../store";
import type { Thread } from "../types";
import { bindIslandApproval, buildNotchIslandChat } from "./buildNotchIslandChat";
import { subscribeWorkIcons, workIconMarkup, workIconsVersion } from "./workIconMarkup";

/** Streamed text changes many times a second; the island needs only a few frames. */
const PUBLISH_INTERVAL_MS = 150;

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
        <OpenNotchIslandChat
          key={openThreadId}
          threadId={openThreadId}
          row={rows.find((candidate) => candidate.threadId === openThreadId) ?? null}
          approvalRef={approvalRef}
        />
      ) : null}
    </>
  );
}

/** The thread reports its own failure; the island has no place to show one. */
function reportFailure(): void {}

function useNotchIslandTimeline(thread: Thread | null) {
  const { t } = useTranslation();
  const activities = thread?.activities;
  const latestTurn = thread?.latestTurn ?? null;
  const working = thread ? hasLiveLatestTurn(latestTurn, thread.session) : false;
  const workEntries = useMemo(
    () =>
      activities
        ? deriveWorkLogEntries(activities, latestTurn?.turnId ?? undefined, {
            activeTurnId: working ? (latestTurn?.turnId ?? null) : null,
            activeTurnStartedAt: latestTurn?.startedAt ?? null,
            latestTurnState: latestTurn?.state ?? null,
            latestTurnCompletedAt: latestTurn?.completedAt ?? null,
            translate: t,
          })
        : [],
    [
      activities,
      latestTurn?.completedAt,
      latestTurn?.startedAt,
      latestTurn?.state,
      latestTurn?.turnId,
      t,
      working,
    ],
  );
  const messages = thread?.messages;
  const proposedPlans = thread?.proposedPlans;
  const timelineEntries = useMemo(
    () => (messages ? deriveTimelineEntries(messages, proposedPlans ?? [], workEntries) : []),
    [messages, proposedPlans, workEntries],
  );
  return { timelineEntries, working };
}

function OpenNotchIslandChat({
  threadId,
  row,
  approvalRef,
}: {
  threadId: ThreadId;
  row: DesktopNotchIslandRow | null;
  approvalRef: { current: ReturnType<typeof bindIslandApproval> };
}) {
  const { t } = useTranslation();
  // Also keeps the chat's detail subscribed while the island shows it.
  const { thread, approvals } = useThreadPendingApprovals(threadId);
  const { timelineEntries, working } = useNotchIslandTimeline(thread);

  const pending = approvals?.[0] ?? null;
  const binding = useMemo(
    () =>
      bindIslandApproval(
        threadId,
        pending?.requestId,
        pending?.lifecycleGeneration,
        pending?.requestKind,
        pending?.responseAttemptKey,
      ),
    [
      threadId,
      pending?.requestId,
      pending?.lifecycleGeneration,
      pending?.requestKind,
      pending?.responseAttemptKey,
    ],
  );
  useLayoutEffect(() => {
    approvalRef.current = binding;
    return () => {
      approvalRef.current = null;
    };
  }, [binding, approvalRef]);

  const approval = useMemo<DesktopNotchIslandChatApproval | null>(() => {
    if (!pending || !binding) return null;
    const parsed = parseApprovalDetail(pending.detail);
    const file = parsed.fileName
      ? [parsed.fileDir, parsed.fileName].filter(Boolean).join("/")
      : null;
    return {
      requestId: binding.token,
      summary: t(approvalPromptKey(pending)),
      detail: parsed.command ?? file ?? parsed.fallback ?? pending.detail ?? null,
    };
  }, [pending, binding, t]);

  // A glyph that had to be loaded rebuilds the transcript once it is there.
  const workIcons = useSyncExternalStore(subscribeWorkIcons, workIconsVersion);

  const chat = useMemo<DesktopNotchIslandChat | null>(() => {
    // Read so a newly loaded glyph rebuilds the transcript.
    void workIcons;
    return thread
      ? buildNotchIslandChat({
          threadId,
          title: thread.title,
          row,
          working,
          timelineEntries,
          describeWork: (entry) => workEntryDisplayParts(entry, t).displayText,
          workIcon: (entry) => workIconMarkup(workEntryLeftIcon(entry)),
          approval,
        })
      : null;
  }, [approval, row, t, thread, threadId, timelineEntries, working, workIcons]);

  const lastSentRef = useRef<string | null>(null);
  const pendingRef = useRef<DesktopNotchIslandChat | null>(chat);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    pendingRef.current = chat;
    if (timerRef.current) return;
    const publish = () => {
      timerRef.current = null;
      const next = pendingRef.current;
      if (!next) return;
      const serialized = JSON.stringify(next);
      if (serialized === lastSentRef.current) return;
      lastSentRef.current = serialized;
      window.desktopBridge?.notchIsland?.publishChat(next);
    };
    if (lastSentRef.current === null) {
      publish();
      return;
    }
    timerRef.current = setTimeout(publish, PUBLISH_INTERVAL_MS);
  }, [chat]);

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    },
    [],
  );

  return null;
}
