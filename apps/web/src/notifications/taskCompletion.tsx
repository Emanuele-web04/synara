import { canvasDockHostId } from "~/rightDockStore.logic";
// FILE: taskCompletion.tsx
// Purpose: Bridges thread completion and attention-needed events to in-app toasts and OS notifications.
// Layer: Notification runtime
// Exports: TaskCompletionNotifications and browser permission helpers

import { ThreadId, type Mate } from "@synara/contracts";
import { useNavigate, useParams, useRouter } from "@tanstack/react-router";
import { useMemo, useEffect, useRef, useState } from "react";
import { toastManager } from "../components/ui/toast";
import { resolveVisibleToastThreadIds } from "../components/ui/toastRouteVisibility";
import { useAppSettings } from "../appSettings";
import { MATES_ON } from "../betaFeatures";
import { isElectron } from "../env";
import { useDiffRouteSearch } from "../hooks/useDiffRouteSearch";
import { selectSplitView, useSplitViewStore } from "../splitViewStore";
import { selectRightDockState, useRightDockStore } from "../rightDockStore";
import { useStore } from "../store";
import { getThreadFromState } from "../threadDerivation";
import {
  collectSnoozedThreadIds,
  createNotificationThreadsSelector,
  createSidebarThreadSummariesSelector,
} from "../storeSelectors";
import { useTerminalStateStore } from "../terminalStateStore";
import type { Thread } from "../types";
import {
  buildTerminalAttentionCopy,
  buildTerminalCompletionCopy,
  buildInputNeededCopy,
  buildMateCompletionCopy,
  buildTaskCompletionCopy,
  collectCompletedThreadCandidates,
  readTurnReply,
  completedThreadNotificationKey,
  collectCompletedTerminalCandidates,
  collectInputNeededThreadCandidates,
  collectTerminalAttentionCandidates,
  type CompletedThreadCandidate,
  collectSnoozeReminderCandidates,
  isNotificationRuntimeFreshTimestamp,
  shouldAttemptSystemTaskNotification,
  shouldShowThreadNotificationToast,
  type TurnReply,
} from "./taskCompletion.logic";
import { claimSnoozeReminder } from "./snoozeReminderReceipts";
import {
  mateCompletionNotice,
  matesNewlyWaiting,
  matesSpokeWithoutTurn,
  mateWaitReason,
  isMateOnScreen,
  matesPageForThread,
  type MateWaitReason,
} from "../mates/matesNotifications.logic";
import { mateById, matesPageThreadIdsAt } from "../mates/matesState.logic";
import { useMatesPageThreadIds } from "../mates/useMatesPageThreadIds";
import { useMatesStore } from "../mates/matesStore";
import { t } from "~/i18n";

export type BrowserNotificationPermissionState =
  | NotificationPermission
  | "unsupported"
  | "insecure";

function isBrowserNotificationSupported(): boolean {
  return typeof window !== "undefined" && "Notification" in window;
}

// Browsers require secure contexts and a user gesture before asking for permission.
export function readBrowserNotificationPermissionState(): BrowserNotificationPermissionState {
  if (typeof window === "undefined") {
    return "unsupported";
  }
  if (!isBrowserNotificationSupported()) {
    return "unsupported";
  }
  if (!window.isSecureContext) {
    return "insecure";
  }
  return Notification.permission;
}

export async function requestBrowserNotificationPermission(): Promise<BrowserNotificationPermissionState> {
  const current = readBrowserNotificationPermissionState();
  if (current === "unsupported" || current === "insecure" || current === "denied") {
    return current;
  }
  if (current === "granted") {
    return current;
  }
  return Notification.requestPermission();
}

function isWindowForeground(): boolean {
  if (typeof document === "undefined") {
    return true;
  }
  return document.visibilityState === "visible" && document.hasFocus();
}

interface ThreadNotificationCopy {
  title: string;
  body: string;
}

/** Who a system notification comes from when it is not the app: a mate, shown by its mascot. */
type NotificationSender = Pick<Mate, "mascot">;

/** Mates (Beta): the line a mate that starts waiting on the user notifies with. */
function mateWaitText(reason: MateWaitReason): string {
  switch (reason.kind) {
    case "start":
      return t("mates:notifyStart", { brief: reason.brief.split("\n")[0] });
    case "approval":
      return t("mates:notifyApproval");
    case "question":
      return t("mates:notifyQuestion");
    case "task":
      return t("mates:notifyTask", { title: reason.title });
    case "unknown":
      return t("mates:status_waiting");
  }
}

/** Waits this long before naming why a mate waits, so the hand-off behind it has arrived. */
const MATE_WAIT_SETTLE_MS = 1_200;

/** How long a mate's done notification waits for its reply's text before it notifies without it. */
const MATE_REPLY_WAIT_MS = 3_000;

/**
 * A mate's reply in `turnId`. A turn can settle a moment before its reply's text reaches the
 * store, so this waits (up to MATE_REPLY_WAIT_MS) until the text arrives or a later turn starts,
 * and resolves "pending" when neither happens.
 */
function awaitMateReply(
  threadId: Thread["id"],
  turnId: CompletedThreadCandidate["turnId"],
): Promise<TurnReply> {
  const read = () => readTurnReply(getThreadFromState(useStore.getState(), threadId), turnId);
  const ready = read();
  if (ready.kind !== "pending") return Promise.resolve(ready);
  return new Promise((resolve) => {
    const finish = (reply: TurnReply) => {
      unsubscribe();
      window.clearTimeout(timer);
      resolve(reply);
    };
    const unsubscribe = useStore.subscribe(() => {
      const reply = read();
      if (reply.kind !== "pending") finish(reply);
    });
    const timer = window.setTimeout(() => finish({ kind: "pending" }), MATE_REPLY_WAIT_MS);
  });
}

// Notification opens are generic thread activations, so they clear splitViewId
// instead of resurrecting a hidden split pairing. A mate's chat (or one of its tasks' threads)
// opens on the Mates page.
function focusThread(threadId: Thread["id"], navigate: ReturnType<typeof useNavigate>): void {
  const matesPage = MATES_ON ? matesPageForThread(useMatesStore.getState().data, threadId) : null;
  if (matesPage) {
    void navigate({ to: "/mates", search: matesPage });
    return;
  }
  void navigate({
    to: "/$threadId",
    params: { threadId },
    search: (previous) => ({ ...previous, splitViewId: undefined }),
  });
}

async function showSystemThreadNotification(
  copy: ThreadNotificationCopy,
  threadId: Thread["id"],
  navigate: ReturnType<typeof useNavigate>,
  sender?: NotificationSender | null,
): Promise<boolean> {
  const { body, title } = copy;
  const senderIcon = async () => {
    if (!sender) return null;
    return import("../components/mates/kit/mascotNotificationIcon")
      .then(({ mateNotificationIcon }) => mateNotificationIcon(sender))
      .catch(() => null);
  };

  if (window.desktopBridge) {
    const supported = await window.desktopBridge.notifications.isSupported();
    if (!supported) {
      return false;
    }
    const icon = await senderIcon();
    return window.desktopBridge.notifications.show({
      title,
      body,
      silent: false,
      suppressWhenForeground: true,
      threadId,
      ...(icon ? { icon } : {}),
    });
  }

  if (readBrowserNotificationPermissionState() !== "granted") {
    return false;
  }
  const icon = await senderIcon();

  const notification = new Notification(title, {
    body,
    tag: `thread-notification:${threadId}`,
    ...(icon ? { icon } : {}),
  });
  notification.addEventListener("click", () => {
    window.focus();
    focusThread(threadId, navigate);
  });
  return true;
}

function showThreadToast(
  copy: ThreadNotificationCopy,
  threadId: Thread["id"],
  tone: "success" | "warning",
  navigate: ReturnType<typeof useNavigate>,
): void {
  const { body, title } = copy;
  toastManager.add({
    type: tone,
    title,
    description: body,
    data: {
      allowCrossThreadVisibility: true,
      compactContextual: true,
      threadId,
      dismissAfterVisibleMs: 8000,
    },
    actionProps: {
      "aria-label": t("common:open", { title }),
      children: t("onboarding:notification_open"),
      onClick: () => focusThread(threadId, navigate),
    },
  });
}

export function TaskCompletionNotifications() {
  const { settings } = useAppSettings();
  const navigate = useNavigate();
  const canvasWorkId = useParams({ strict: false, select: (params) => params.workId ?? null });
  const activeThreadId = useParams({
    strict: false,
    select: (params) =>
      typeof params.threadId === "string" ? ThreadId.makeUnsafe(params.threadId) : null,
  });
  const routeSearch = useDiffRouteSearch();
  const splitView = useSplitViewStore(
    useMemo(() => selectSplitView(routeSearch.splitViewId ?? null), [routeSearch.splitViewId]),
  );
  const rightDockState = useRightDockStore(
    useMemo(
      () => selectRightDockState(canvasWorkId ? canvasDockHostId(canvasWorkId) : activeThreadId),
      [activeThreadId, canvasWorkId],
    ),
  );
  const [notificationThreadsSelector] = useState(() => createNotificationThreadsSelector());
  const threads = useStore(notificationThreadsSelector);
  const [sidebarSummariesSelector] = useState(() => createSidebarThreadSummariesSelector());
  const sidebarSummaries = useStore(sidebarSummariesSelector);
  const snoozedThreadIds = useMemo(
    () => collectSnoozedThreadIds(sidebarSummaries),
    [sidebarSummaries],
  );
  const threadsHydrated = useStore((store) => store.threadsHydrated);
  const terminalStateByThreadId = useTerminalStateStore((store) => store.terminalStateByThreadId);
  // Mates (Beta): the Mates page shows a mate's chat and a task without a `$threadId` route.
  const matesPageThreadIds = useMatesPageThreadIds();
  const visibleThreadIds = resolveVisibleToastThreadIds({
    activeThreadId,
    splitView,
    rightDockRendered: routeSearch.view !== "editor",
    rightDockState,
    pageThreadIds: matesPageThreadIds,
  });
  const matesMates = useMatesStore((store) => store.data.mates);
  const router = useRouter();
  const previousThreadsRef = useRef<readonly Thread[]>([]);
  const previousTerminalStateRef = useRef(terminalStateByThreadId);
  // Lazy state init: evaluated once, keeping the impure Date.now() call out
  // of re-renders (useRef(Date.now()) re-evaluates its argument every render).
  const [runtimeStartedAtMs] = useState(() => Date.now());
  const readyRef = useRef(false);
  const notifiedCompletionKeysRef = useRef(new Set<string>());
  const notifiedSnoozeKeysRef = useRef(new Set<string>());
  const previousMateStatusRef = useRef<ReadonlyMap<string, Mate["status"]> | null>(null);
  const previousMateSpokeRef = useRef<ReadonlyMap<string, string | null> | null>(null);
  const notifiedMateSpokeKeysRef = useRef(new Set<string>());

  useEffect(() => {
    const onMenuAction = window.desktopBridge?.onMenuAction;
    if (typeof onMenuAction !== "function") {
      return;
    }

    const unsubscribe = onMenuAction((action) => {
      const prefix = "notification-open-thread:";
      if (!action.startsWith(prefix)) {
        return;
      }
      const threadId = action.slice(prefix.length).trim();
      if (threadId.length === 0) {
        return;
      }
      focusThread(threadId as Thread["id"], navigate);
    });

    return () => {
      unsubscribe?.();
    };
  }, [navigate]);

  useEffect(() => {
    if (!threadsHydrated) return;
    // Parent ToastProvider subscribes in its passive effect, after this child.
    // Deliver after those effects so hydration cannot consume a lost toast.
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      let storage: Storage | undefined;
      try {
        storage = window.localStorage;
      } catch {
        // In-memory receipts keep this runtime usable with storage blocked.
      }
      const systemEnabled = shouldAttemptSystemTaskNotification({
        enabled: settings.enableSystemTaskCompletionNotifications,
        isWindowForeground: isWindowForeground(),
      });
      for (const reminder of collectSnoozeReminderCandidates(sidebarSummaries)) {
        const key = `${reminder.threadId}:${reminder.reminderAt}`;
        if (notifiedSnoozeKeysRef.current.has(key)) continue;
        notifiedSnoozeKeysRef.current.add(key);
        if (!claimSnoozeReminder(reminder.threadId, reminder.reminderAt, storage)) continue;
        const copy = {
          title: reminder.title.trim() || t("workspace:searchPalette_untitledThread"),
          body: t("common:readyToPickThisThreadBackUp"),
        };
        if (settings.enableTaskCompletionToasts) {
          showThreadToast(copy, reminder.threadId, "success", navigate);
        }
        if (systemEnabled) {
          void showSystemThreadNotification(copy, reminder.threadId, navigate);
        }
      }
    });
    return () => {
      cancelled = true;
    };
  }, [
    navigate,
    settings.enableSystemTaskCompletionNotifications,
    settings.enableTaskCompletionToasts,
    sidebarSummaries,
    threadsHydrated,
  ]);

  // Mates (Beta): a mate that starts waiting on the user (a Start, an approval, a question, a
  // task) notifies once, as the mate. Its status is the signal: a mate chat's requests are only
  // loaded while that chat is open.
  useEffect(() => {
    if (!MATES_ON) return;
    const previous = previousMateStatusRef.current;
    previousMateStatusRef.current = new Map(matesMates.map((mate) => [mate.id, mate.status]));
    const entered = previous ? matesNewlyWaiting(previous, matesMates) : [];
    if (entered.length === 0) return;
    // Not cleared on the next change: a later mate event must not drop this one.
    window.setTimeout(() => {
      const data = useMatesStore.getState().data;
      const systemEnabled = shouldAttemptSystemTaskNotification({
        enabled: settings.enableSystemTaskCompletionNotifications,
        isWindowForeground: isWindowForeground(),
      });
      const pageThreadIds = matesPageThreadIdsAt(data, router.state.location);
      for (const { id } of entered) {
        const mate = mateById(data, id);
        if (!mate || mate.status !== "waiting") continue;
        const reason = mateWaitReason(
          data,
          mate,
          useStore.getState().threadShellById?.[mate.threadId],
        );
        const copy = { title: mate.name, body: mateWaitText(reason) };
        // A task's request opens next to the mate's chat, in the task pane.
        const threadId =
          reason.kind === "task" && reason.threadId ? reason.threadId : mate.threadId;
        if (settings.enableTaskCompletionToasts && !isMateOnScreen(mate, pageThreadIds)) {
          showThreadToast(copy, threadId, "warning", navigate);
        }
        if (systemEnabled) {
          void showSystemThreadNotification(copy, threadId, navigate, mate);
        }
      }
    }, MATE_WAIT_SETTLE_MS);
  }, [
    navigate,
    router,
    settings.enableSystemTaskCompletionNotifications,
    settings.enableTaskCompletionToasts,
    matesMates,
  ]);

  // Mates (Beta): Synara's own recap, written when a mate's recap turns stayed silent, has no
  // turn whose completion could notify; the mate's `lastSpokeAt` moving past its chat's last
  // turn is the signal. Checked after a settle, so a turn's reply racing its turn's shell update
  // never reads as turnless.
  useEffect(() => {
    if (!MATES_ON) return;
    const previous = previousMateSpokeRef.current;
    previousMateSpokeRef.current = new Map(
      matesMates.map((mate) => [mate.id, mate.lastSpokeAt ?? null]),
    );
    if (!previous) return;
    window.setTimeout(() => {
      const data = useMatesStore.getState().data;
      const spoke = matesSpokeWithoutTurn(
        previous,
        data.mates,
        (threadId) => useStore.getState().threadTurnStateById?.[threadId]?.latestTurn,
      );
      if (spoke.length === 0) return;
      const systemEnabled = shouldAttemptSystemTaskNotification({
        enabled: settings.enableSystemTaskCompletionNotifications,
        isWindowForeground: isWindowForeground(),
      });
      const pageThreadIds = matesPageThreadIdsAt(data, router.state.location);
      for (const mate of spoke) {
        const key = `${mate.id}:${mate.lastSpokeAt}`;
        if (notifiedMateSpokeKeysRef.current.has(key)) continue;
        notifiedMateSpokeKeysRef.current.add(key);
        const copy = buildMateCompletionCopy(mate, {
          assistantFirstLine: null,
          assistantSummary: null,
        });
        if (settings.enableTaskCompletionToasts && !isMateOnScreen(mate, pageThreadIds)) {
          showThreadToast(copy, mate.threadId, "success", navigate);
        }
        if (systemEnabled) {
          void showSystemThreadNotification(copy, mate.threadId, navigate, mate);
        }
      }
    }, MATE_WAIT_SETTLE_MS);
  }, [
    navigate,
    router,
    settings.enableSystemTaskCompletionNotifications,
    settings.enableTaskCompletionToasts,
    matesMates,
  ]);

  useEffect(() => {
    if (!threadsHydrated) {
      return;
    }

    if (!readyRef.current) {
      previousThreadsRef.current = threads;
      previousTerminalStateRef.current = terminalStateByThreadId;
      readyRef.current = true;
      return;
    }

    const completions = collectCompletedThreadCandidates(previousThreadsRef.current, threads, {
      waitForSubagents: settings.notifyAfterSubagentsFinish,
    }).filter(
      (candidate) =>
        isNotificationRuntimeFreshTimestamp(candidate.completedAt, runtimeStartedAtMs) &&
        !snoozedThreadIds.has(candidate.threadId) &&
        !notifiedCompletionKeysRef.current.has(completedThreadNotificationKey(candidate)),
    );
    const terminalCompletions = collectCompletedTerminalCandidates(
      previousTerminalStateRef.current,
      terminalStateByThreadId,
    ).filter((candidate) => !snoozedThreadIds.has(candidate.threadId));
    const inputNeededCandidates = collectInputNeededThreadCandidates(
      previousThreadsRef.current,
      threads,
    ).filter(
      (candidate) =>
        isNotificationRuntimeFreshTimestamp(candidate.createdAt, runtimeStartedAtMs) &&
        !snoozedThreadIds.has(candidate.threadId),
    );
    const terminalAttentionCandidates = collectTerminalAttentionCandidates(
      previousTerminalStateRef.current,
      terminalStateByThreadId,
    ).filter((candidate) => !snoozedThreadIds.has(candidate.threadId));
    previousThreadsRef.current = threads;
    previousTerminalStateRef.current = terminalStateByThreadId;

    if (
      completions.length === 0 &&
      inputNeededCandidates.length === 0 &&
      terminalCompletions.length === 0 &&
      terminalAttentionCandidates.length === 0
    ) {
      return;
    }

    const shouldAttemptSystemNotification = shouldAttemptSystemTaskNotification({
      enabled: settings.enableSystemTaskCompletionNotifications,
      isWindowForeground: isWindowForeground(),
    });
    // The Mates page's chat and task count as on screen like a chat route's thread.
    const shouldToast = (threadId: Thread["id"]) =>
      shouldShowThreadNotificationToast({ threadId, visibleThreadIds });

    for (const completion of completions) {
      notifiedCompletionKeysRef.current.add(completedThreadNotificationKey(completion));
      // Mates (Beta): a mate's task never notifies on its own (its mate speaks for it), and a
      // mate's turn that handed work out or started a task stays quiet: the report or recap that
      // follows once that work settles is the one that notifies. A mate's chat notifies as it.
      const notice = MATES_ON
        ? mateCompletionNotice(
            useMatesStore.getState().data,
            completion.threadId,
            completion.turnId,
          )
        : ({ kind: "thread" } as const);
      if (notice.kind === "quiet") continue;
      const mate = notice.kind === "mate" ? notice.mate : null;
      const toast = settings.enableTaskCompletionToasts && shouldToast(completion.threadId);
      const deliver = (copy: ThreadNotificationCopy) => {
        if (toast) {
          showThreadToast(copy, completion.threadId, "success", navigate);
        }
        if (shouldAttemptSystemNotification) {
          void showSystemThreadNotification(copy, completion.threadId, navigate, mate);
        }
      };
      if (!mate) {
        deliver(buildTaskCompletionCopy(completion));
        continue;
      }
      // Mates (Beta): a mate's chat notifies as the mate, with the opening line of its reply.
      if (completion.assistantSummary !== null) {
        deliver(buildMateCompletionCopy(mate, completion));
        continue;
      }
      void awaitMateReply(completion.threadId, completion.turnId).then((reply) => {
        // A later turn started meanwhile (a queued follow-up, say): it notifies when it settles.
        if (reply.kind === "superseded") return;
        // The mate may have handed work out or started a task since: that work's report notifies.
        const current = mateCompletionNotice(
          useMatesStore.getState().data,
          completion.threadId,
          completion.turnId,
        );
        if (current.kind !== "mate") return;
        deliver(
          buildMateCompletionCopy(
            current.mate,
            reply.kind === "arrived" ? reply : { assistantFirstLine: null, assistantSummary: null },
          ),
        );
      });
    }

    for (const candidate of inputNeededCandidates) {
      // A mate's request (its chat's or one of its tasks') notifies through its waiting status.
      if (MATES_ON && matesPageForThread(useMatesStore.getState().data, candidate.threadId)) {
        continue;
      }
      const copy = buildInputNeededCopy(candidate);
      if (settings.enableTaskCompletionToasts && shouldToast(candidate.threadId)) {
        showThreadToast(copy, candidate.threadId, "warning", navigate);
      }

      if (shouldAttemptSystemNotification) {
        void showSystemThreadNotification(copy, candidate.threadId, navigate);
      }
    }

    for (const completion of terminalCompletions) {
      const copy = buildTerminalCompletionCopy(completion);
      if (
        settings.enableTaskCompletionToasts &&
        shouldShowThreadNotificationToast({
          threadId: completion.threadId,
          visibleThreadIds,
        })
      ) {
        showThreadToast(copy, completion.threadId, "success", navigate);
      }

      if (shouldAttemptSystemNotification) {
        void showSystemThreadNotification(copy, completion.threadId, navigate);
      }
    }

    for (const candidate of terminalAttentionCandidates) {
      const copy = buildTerminalAttentionCopy(candidate);
      if (
        settings.enableTaskCompletionToasts &&
        shouldShowThreadNotificationToast({
          threadId: candidate.threadId,
          visibleThreadIds,
        })
      ) {
        showThreadToast(copy, candidate.threadId, "warning", navigate);
      }

      if (shouldAttemptSystemNotification) {
        void showSystemThreadNotification(copy, candidate.threadId, navigate);
      }
    }
  }, [
    navigate,
    settings.enableSystemTaskCompletionNotifications,
    settings.enableTaskCompletionToasts,
    settings.notifyAfterSubagentsFinish,
    runtimeStartedAtMs,
    terminalStateByThreadId,
    snoozedThreadIds,
    threads,
    threadsHydrated,
    visibleThreadIds,
  ]);

  return null;
}

export function buildNotificationSettingsSupportText(
  permissionState: BrowserNotificationPermissionState,
): string {
  if (isElectron) {
    return t("common:desktopAppNotificationsUseYourOperatingSystemNotificationCenter");
  }
  switch (permissionState) {
    case "granted":
      return t("common:browserNotificationsAreEnabledForThisApp");
    case "denied":
      return t("common:browserNotificationsAreBlockedReEnableThemInYour");
    case "insecure":
      return t("common:browserNotificationsNeedASecureContextLocalhostWorksPlain");
    case "unsupported":
      return t("common:thisBrowserDoesNotSupportDesktopNotifications");
    case "default":
      return t("common:allowBrowserNotificationsToGetAlertsWhenChatsOr");
  }
}
