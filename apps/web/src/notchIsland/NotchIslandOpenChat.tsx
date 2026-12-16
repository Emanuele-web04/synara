import type {
  DesktopNotchIslandChat,
  DesktopNotchIslandChatApproval,
  DesktopNotchIslandRow,
  ThreadId,
} from "@synara/contracts";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import { useAppSettings } from "../appSettings";
import {
  approvalPromptKey,
  parseApprovalDetail,
} from "../components/chat/ComposerPendingApprovalPanel";
import { useThreadPendingApprovals } from "../components/chat/group/HubPendingApprovals";
import { toolCallGroupIcon } from "../components/chat/ToolCallGroupSummaryRow";
import { useTranslation } from "../i18n";
import type { PendingApproval } from "../session-logic";
import type { Thread } from "../types";
import { bindIslandApproval } from "./bindIslandApproval";
import { buildNotchIslandChat } from "./buildNotchIslandChat";
import { describeIslandWork, describeLiveIslandWork } from "./describeIslandWork";
import { useNotchIslandTimeline } from "./useNotchIslandTimeline";
import { subscribeWorkIcons, workIconMarkup, workIconsVersion } from "./workIconMarkup";

/** Streamed text changes many times a second; the island needs only a few frames. */
const PUBLISH_INTERVAL_MS = 150;

interface NotchIslandOpenChatProps {
  threadId: ThreadId;
  row: DesktopNotchIslandRow | null;
  approvalRef: { current: ReturnType<typeof bindIslandApproval> };
}

export default function NotchIslandOpenChat(props: NotchIslandOpenChatProps) {
  const { thread, approvals } = useThreadPendingApprovals(props.threadId);
  return thread ? (
    <PublishedIslandChat {...props} thread={thread} pending={approvals?.[0] ?? null} />
  ) : null;
}

function useOpenItems(threadId: ThreadId): ReadonlySet<string> {
  const [openItemIds, setOpenItemIds] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(
    () =>
      window.desktopBridge?.notchIsland?.onChatCommand((command) => {
        if (command.type !== "toggle" || command.threadId !== threadId) return;
        setOpenItemIds((current) => {
          const next = new Set(current);
          if (command.open) next.add(command.itemId);
          else next.delete(command.itemId);
          return next;
        });
      }),
    [threadId],
  );
  return openItemIds;
}

function PublishedIslandChat({
  threadId,
  row,
  approvalRef,
  thread,
  pending,
}: NotchIslandOpenChatProps & { thread: Thread; pending: PendingApproval | null }) {
  const { t, formatLocale } = useTranslation();
  const { settings } = useAppSettings();
  const { timestampFormat } = settings;
  const openItemIds = useOpenItems(threadId);
  const timeline = useNotchIslandTimeline(thread, pending !== null);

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

  const workIcons = useSyncExternalStore(subscribeWorkIcons, workIconsVersion);
  const { activeTurnInProgress, liveSubagentRunEntryIds, timelineRows, working, workingLabel } =
    timeline;
  const { title } = thread;
  const nowMs = useSecondTicks(working && openItemIds.size > 0);

  const chat = useMemo<DesktopNotchIslandChat>(() => {
    // Read so a newly loaded glyph rebuilds the transcript.
    void workIcons;
    return buildNotchIslandChat({
      threadId,
      title,
      row,
      working,
      timelineRows,
      openItemIds,
      activeTurnInProgress,
      workingLabel,
      liveSubagentRunEntryIds,
      describeWork: (entry) =>
        describeIslandWork(entry, t, { timestampFormat, locale: formatLocale, nowMs }),
      describeLiveWork: (entry) => describeLiveIslandWork(entry, t),
      groupIcon: (summary) => workIconMarkup(toolCallGroupIcon(summary)),
      approval,
      translate: t,
    });
  }, [
    activeTurnInProgress,
    approval,
    formatLocale,
    liveSubagentRunEntryIds,
    nowMs,
    openItemIds,
    row,
    t,
    threadId,
    timelineRows,
    timestampFormat,
    title,
    workIcons,
    working,
    workingLabel,
  ]);

  usePublishedChat(chat);
  return null;
}

/** An opened call that still runs shows its elapsed time, even while the app's window is hidden. */
function useSecondTicks(active: boolean): number {
  const [nowMs, setNowMs] = useState(Date.now);
  useEffect(() => {
    if (!active) return;
    setNowMs(Date.now());
    const interval = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(interval);
  }, [active]);
  return nowMs;
}

function usePublishedChat(chat: DesktopNotchIslandChat): void {
  const lastSentRef = useRef<string | null>(null);
  const lastSentAtRef = useRef(Number.NEGATIVE_INFINITY);
  const pendingRef = useRef(chat);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    pendingRef.current = chat;
    if (timerRef.current) return;
    const publish = () => {
      timerRef.current = null;
      const serialized = JSON.stringify(pendingRef.current);
      if (serialized === lastSentRef.current) return;
      lastSentRef.current = serialized;
      lastSentAtRef.current = performance.now();
      window.desktopBridge?.notchIsland?.publishChat(pendingRef.current);
    };
    const wait = PUBLISH_INTERVAL_MS - (performance.now() - lastSentAtRef.current);
    if (wait <= 0) publish();
    else timerRef.current = setTimeout(publish, wait);
  }, [chat]);

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
    },
    [],
  );
}
